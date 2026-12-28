import type { ResolvedConfig } from "./config.ts";
import { decide } from "./config.ts";
import {
  COLLECTION, KINDS, applyEdits, canHoldEdge, canHoldNote, currentValue, diffDocuments, edgesOf, getObject, kindOf,
  nodesIn, origin, sameActor,
} from "./document.ts";
import { equalJson, own, pathsOverlap, withPath } from "./json.ts";
import { contains } from "./layout.ts";
import { KIND_NAME, actorName, fieldName, quoteValue } from "./text.ts";
import type {
  Actor, CanvasBox, CanvasDocument, CanvasEdge, CanvasNode, CanvasNote, CanvasObject, Change, ConflictInfo, Edit,
  Endpoint, Json, ObjectKind, PermissionRequest, Placement, Point, Rect, SkipCode, Skipped,
} from "./types.ts";

type SetEdit = Extract<Edit, { op: "set" }>;
type ObjectEdit = Exclude<Edit, SetEdit>;
interface Touch {
  change: Change;
  edit: Edit;
}

// ---------------------------------------------------------------------------
// Which change comes next
// ---------------------------------------------------------------------------

/**
 * Finds the actor's next change to undo, reading its own changes from newest to oldest.
 * An undo takes its target off the stack, and taking back a redo puts nothing back on it.
 */
export function nextToUndo(changes: readonly Change[], actor: Actor): Change | undefined {
  const gone = new Set<string>();
  for (const change of [...changes].reverse()) {
    if (!sameActor(change.actor, actor)) continue;
    if (change.kind === "undo" || change.kind === "redo") gone.add(change.target as string);
    if (change.kind === "undo" || change.undoable === false || gone.has(change.id)) continue;
    return change;
  }
  return undefined;
}

/** The actor's latest undo that has not been redone, unless it has done something new since. */
export function nextToRedo(changes: readonly Change[], actor: Actor): Change | undefined {
  const gone = new Set<string>();
  for (const change of [...changes].reverse()) {
    if (!sameActor(change.actor, actor)) continue;
    if (change.kind === "redo") gone.add(change.target as string);
    else if (change.kind !== "undo") return undefined;
    else if (!gone.has(change.id)) return change;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Taking a change back
// ---------------------------------------------------------------------------

export interface ReverseInput {
  document: CanvasDocument;
  actor: Actor;
  target: Change;
  /** Every change after the target, oldest first. */
  later: readonly Change[];
  mode: "undo" | "redo" | "revert";
  items?: readonly string[] | undefined;
  resolve?: Readonly<Record<string, "keep" | "revert">> | undefined;
  /** Objects the host refused, with its reason. */
  denied?: ReadonlyMap<string, string>;
}

export interface Reverse {
  edits: Edit[];
  document: CanvasDocument;
  skipped: Skipped[];
  conflicts: { info: ConflictInfo; message: string }[];
  asks: PermissionRequest[];
  /** Names in `items` or `resolve` that match nothing in the change. */
  unknown: string[];
}

export function planReverse(input: ReverseInput, config: ResolvedConfig): Reverse {
  return new Reverser(input, config).run();
}

export const editKey = (edit: Edit): string => (edit.op === "set" ? `${edit.id}:${edit.path}` : edit.id);

class Reverser {
  readonly #in: ReverseInput;
  readonly #config: ResolvedConfig;
  readonly #doc: CanvasDocument;
  readonly #live: Touch[];
  readonly #skipped: Skipped[] = [];
  readonly #conflicts: Reverse["conflicts"] = [];
  /** The document once deleted objects and old values are back, before new objects are taken away. */
  #now: CanvasDocument;

  constructor(input: ReverseInput, config: ResolvedConfig) {
    this.#in = input;
    this.#config = config;
    this.#doc = input.document;
    this.#now = input.document;
    this.#live = liveTouches(input.target, input.later);
  }

  run(): Reverse {
    const { target, items, resolve } = this.#in;
    const known = new Set(target.edits.flatMap((edit) => [edit.id, editKey(edit)]));
    const unknown = [...(items ?? []), ...Object.keys(resolve ?? {})].filter((item) => !known.has(item));
    const chosen = items ? this.#select(items) : target.edits;

    const restored = this.#restore(chosen.filter((edit) => edit.op === "remove"));
    let doc = applyEdits(this.#doc, restored);
    doc = this.#setBack(doc, chosen.filter((edit) => edit.op === "set"));
    doc = this.#takeAway(doc, chosen.filter((edit) => edit.op === "add"));
    doc = this.#keepContentsInside(doc);

    const edits = diffDocuments(this.#doc, doc, this.#config.derivedEdges);
    return {
      edits,
      document: edits.length > 0 ? { ...doc, version: this.#doc.version + 1 } : this.#doc,
      skipped: this.#skipped,
      conflicts: this.#conflicts,
      asks: asksFor(this.#doc, doc, edits, this.#in.actor, this.#in.mode, this.#in.target),
      unknown,
    };
  }

  /** The edits named by `items`; an object that comes back brings its edges and notes. */
  #select(items: readonly string[]): Edit[] {
    const names = new Set(items);
    const { edits } = this.#in.target;
    const chosen = new Set(edits.filter((edit) => names.has(edit.id) || names.has(editKey(edit))));
    const back = new Set([...chosen].filter((edit) => edit.op === "remove").map((edit) => edit.id));
    for (let grew = true; grew; ) {
      grew = false;
      for (const edit of edits) {
        if (edit.op !== "remove" || back.has(edit.id)) continue;
        const holders = edit.kind === "edge"
          ? [(edit.value as CanvasEdge).from.id, (edit.value as CanvasEdge).to.id]
          : edit.kind === "note" ? [(edit.value as CanvasNote).on, (edit.value as CanvasNote).replyTo ?? ""] : [];
        if (!holders.some((id) => back.has(id))) continue;
        chosen.add(edit);
        back.add(edit.id);
        grew = true;
      }
    }
    return edits.filter((edit) => chosen.has(edit));
  }

  #skip(code: SkipCode, edit: { kind: ObjectKind | "canvas"; id: string; path?: string }, message: string, touch?: Touch): void {
    const { kind, id, path } = edit;
    const skipped: Skipped = { code, key: path === undefined ? id : `${id}:${path}`, kind, id, message };
    if (path !== undefined) skipped.path = path;
    if (touch) {
      skipped.by = touch.change.actor;
      skipped.version = touch.change.version;
    }
    this.#skipped.push(skipped);
  }

  /** True when the host or a read-only flag forbids touching the object, which is then reported. */
  #blocked(edit: { kind: ObjectKind | "canvas"; id: string; path?: string }, object: CanvasObject | undefined): boolean {
    const reason = this.#in.denied?.get(edit.id);
    if (reason !== undefined) {
      this.#skip("denied", edit, `${nameOf(edit)}没有改回：${reason}`);
      return true;
    }
    if (edit.path === "readonly") return false;
    // Being locked by the very change that is taken back does not protect against taking it back.
    const unlocks = (id: string) => this.#in.target.edits.some((other) => other.id === id && (other.op === "set"
      ? other.path === "readonly" && other.after === true
      : other.op === "add" && (other.value as CanvasNode).readonly === true));
    const locked = (this.#doc.readonly && !unlocks("canvas")) || this.#homes(edit.kind, object).some((id) => {
      const holder = own(this.#doc.boxes, id) ?? own(this.#doc.nodes, id);
      return holder?.readonly === true && !unlocks(id);
    });
    if (locked) this.#skip("read_only", edit, `${nameOf(edit)}现在是只读的，没有改回`);
    return locked;
  }

  /** The objects whose read-only flag covers this one. */
  #homes(kind: ObjectKind | "canvas", object: CanvasObject | undefined): string[] {
    if (!object) return [];
    if (kind === "node") return [object.id, (object as CanvasNode).at.box ?? ""];
    if (kind === "box") return [object.id];
    if (kind !== "edge") return [];
    const { from, to } = object as CanvasEdge;
    const [a, b] = [from, to].map((end) => own(this.#doc.nodes, end.id)?.at.box ?? null);
    return a && a === b ? [a] : [];
  }

  #lastTouch(id: string, path: string): Touch | undefined {
    return this.#live.filter(({ edit }) => edit.id === id && (edit.op !== "set" || pathsOverlap(edit.path, path))).at(-1);
  }

  /**
   * Decides about something changed since. Undo leaves it alone; revert asks, and then does what
   * the answer says. Returns whether to go on.
   */
  #decide(
    code: "changed_later" | "in_use", edit: { kind: ObjectKind | "canvas"; id: string; path?: string },
    touch: Touch | undefined, message: string, values: { current?: Json | undefined; proposed?: Json | undefined },
  ): boolean {
    if (this.#in.mode !== "revert") {
      this.#skip(code, edit, message, touch);
      return false;
    }
    const key = edit.path === undefined ? edit.id : `${edit.id}:${edit.path}`;
    const answers = this.#in.resolve ?? {};
    const answer = own(answers, key) ?? own(answers, edit.id);
    if (answer === "keep") {
      this.#skip("kept", edit, `${nameOf(edit)}按选择保留现在的值`, touch);
      return false;
    }
    const canOverwrite = this.#mayOverwrite(touch);
    if (answer === "revert" && canOverwrite) return true;
    const info: ConflictInfo = {
      key, why: code === "in_use" ? "in_use" : "field_changed", kind: edit.kind, id: edit.id, canOverwrite,
    };
    if (edit.path !== undefined) info.path = edit.path;
    if (edit.path !== "at") {
      if (values.current !== undefined) info.current = values.current;
      if (values.proposed !== undefined) info.proposed = values.proposed;
    }
    if (touch) Object.assign(info, { by: touch.change.actor, at: touch.change.at, version: touch.change.version });
    this.#conflicts.push({ info, message });
    return false;
  }

  #mayOverwrite(touch: Touch | undefined): boolean {
    const { actor } = this.#in;
    if (actor.kind === "user") return true;
    return touch !== undefined && decide(this.#config.allowRevert(actor, touch.change)).allow;
  }

  // --- putting deleted objects back ------------------------------------------------

  #restore(removed: Edit[]): Edit[] {
    const result: Edit[] = [];
    const back = new Set<string>();
    const exists = (id: string, test: (doc: CanvasDocument, id: string) => boolean) => back.has(id) || test(this.#doc, id);
    const byKind = KINDS.flatMap((kind) => removed.filter((edit) => edit.kind === kind)) as ObjectEdit[];
    // A reply can only come back after the note it answers.
    byKind.sort((a, b) => rankOf(a) - rankOf(b));
    for (const edit of byKind) {
      const { kind, id } = edit;
      let value = edit.value;
      if (kindOf(this.#doc, id)) {
        this.#skip("already_exists", edit, `${nameOf(edit)}已经恢复过了`);
        continue;
      }
      if (this.#blocked(edit, value)) continue;
      if (kind === "node") {
        const node = value as CanvasNode;
        const { box } = node.at;
        if (box !== null && !exists(box, (doc, b) => own(doc.boxes, b) !== undefined)) {
          const corner = this.#lastCorner(box);
          value = { ...node, at: { box: null, x: node.at.x + corner.x, y: node.at.y + corner.y, by: node.at.by } };
          this.#skip("box_gone", { kind, id, path: "at" }, `${id} 原来的盒子 ${box} 已不存在，放在了画布上`);
        }
      } else if (kind === "edge") {
        const { from, to } = value as CanvasEdge;
        const missing = [from, to].find((end) =>
          !exists(end.id, canHoldEdge) || (!back.has(end.id) && !this.#hasItem(end)));
        if (missing) {
          this.#skip("endpoint_gone", edit, `连线 ${id} 的另一端 ${missing.id} 已不存在，没有恢复`);
          continue;
        }
      } else if (kind === "note") {
        const note = value as CanvasNote;
        if (!exists(note.on, canHoldNote)) {
          this.#skip("object_gone", edit, `批注 ${id} 所在的 ${note.on} 已不存在，没有恢复`);
          continue;
        }
        if (note.replyTo !== undefined && !exists(note.replyTo, (doc, n) => own(doc.notes, n) !== undefined)) {
          const { replyTo: _, ...alone } = note;
          value = alone;
        }
      }
      back.add(id);
      result.push({ op: "add", kind, id, value });
    }
    return result;
  }

  #hasItem(end: Endpoint): boolean {
    if (end.item === undefined) return true;
    const node = own(this.#doc.nodes, end.id);
    const items = node && this.#config.types.items(node);
    return !items || items.some((item) => item.id === end.item);
  }

  /** Where a box that no longer exists was last. */
  #lastCorner(box: string): Point {
    const all = [this.#in.target, ...this.#in.later];
    for (const change of [...all].reverse()) {
      const edit = change.edits.find((e) => e.op === "remove" && e.id === box);
      if (edit?.op === "remove") return (edit.value as CanvasBox).at;
    }
    return { x: 0, y: 0 };
  }

  // --- setting fields back -----------------------------------------------------------

  #setBack(start: CanvasDocument, edits: Edit[]): CanvasDocument {
    let doc = start;
    for (const edit of edits as SetEdit[]) {
      const { kind, id, path } = edit;
      const wanted = edit.before;
      const object = kind === "canvas" ? undefined : getObject(this.#doc, kind, id);
      if (kind !== "canvas" && !object) {
        this.#skip("object_gone", edit, `${nameOf({ kind, id })}已不存在，${fieldName(path)}没有改回`);
        continue;
      }
      if (this.#blocked(edit, object)) continue;
      const current = currentValue(this.#doc, kind, id, path);
      if (equalJson(current, wanted)) continue;
      const touch = this.#lastTouch(id, path);
      if (touch || !equalJson(current, edit.after)) {
        const who = touch ? `在版本 ${touch.change.version} 被${actorName(touch.change.actor)}改过` : "后来又变过";
        const now = path === "at" ? "" : `，现在是 ${quoteValue(current)}`;
        const message = `${nameOf(edit)}${who}${now}`;
        if (this.#isGrowth(edit)) {
          this.#skip("changed_later", edit, message, touch);
          continue;
        }
        if (!this.#decide("changed_later", edit, touch, message, { current, proposed: wanted })) continue;
      }
      if (path === "at") {
        const { box } = wanted as unknown as Placement;
        if (box !== null && !own(doc.boxes, box)) {
          this.#skip("box_gone", edit, `${id} 原来的盒子 ${box} 已不存在，位置没有改回`);
          continue;
        }
        if (box !== null && own(this.#doc.boxes, box)?.readonly && box !== (object as CanvasNode).at.box) {
          this.#skip("read_only", edit, `盒子 ${box} 现在是只读的，${id} 没有移回去`);
          continue;
        }
      }
      if (path === "from" || path === "to") {
        const end = wanted as unknown as Endpoint;
        if (!canHoldEdge(doc, end.id) || !this.#hasItem(end)) {
          this.#skip("endpoint_gone", edit, `连线 ${id} 原来的${fieldName(path)} ${end.id} 已不存在，没有改回`);
          continue;
        }
      }
      if (kind !== "canvas" && !withPath(object as CanvasObject, path, wanted)) {
        this.#skip("changed_later", edit, `${nameOf(edit)}的上一级已不存在，没有改回`, touch);
        continue;
      }
      const write: SetEdit = { op: "set", kind, id, path };
      if (wanted !== undefined) write.after = wanted;
      doc = applyEdits(doc, [write]);
    }
    return doc;
  }

  /** A box that grew only because this change put something into it. */
  #isGrowth(edit: SetEdit): boolean {
    return edit.kind === "box" && edit.path === "size" && this.#in.target.edits.some((other) =>
      other.kind === "node" && (other.op === "add"
        ? (other.value as CanvasNode).at.box === edit.id
        : other.op === "set" && other.path === "at" && (other.after as unknown as Placement).box === edit.id));
  }

  // --- taking new objects away --------------------------------------------------------

  #takeAway(start: CanvasDocument, added: Edit[]): CanvasDocument {
    this.#now = start;
    const going = new Map<string, ObjectEdit>();
    for (const edit of added as ObjectEdit[]) {
      const object = getObject(this.#doc, edit.kind, edit.id);
      if (!object) this.#skip("object_gone", edit, `${nameOf(edit)}已经被删除`);
      else if (!this.#blocked(edit, object)) going.set(edit.id, edit);
    }
    for (const [id, edit] of [...going]) {
      const use = this.#usedBy(edit.kind, id, new Set());
      if (!use) continue;
      const who = use.touch ? actorName(use.touch.change.actor) : "别人";
      if (this.#decide("in_use", edit, use.touch, `${nameOf(edit)}已经被${who}用上：${use.how}`, {})) continue;
      going.delete(id);
    }
    // Whatever stays also needs what holds it; and nothing may go that drags a refused object along.
    for (let changed = true; changed; ) {
      changed = false;
      for (const [id, edit] of [...going]) {
        const stays = this.#holdsKept(edit.kind, id, going, added);
        const dragged = [...this.#attached(id), ...(edit.kind === "box" ? nodesIn(start, id) : [])]
          .find((object) => this.#in.denied?.has(object.id));
        if (!stays && !dragged) continue;
        going.delete(id);
        changed = true;
        if (dragged) this.#skip("denied", edit, `${nameOf(edit)}没有删除：${this.#in.denied?.get(dragged.id)}`);
        else this.#skip("in_use", edit, `${nameOf(edit)}还装着或连着保留下来的 ${stays}，一起保留`);
      }
    }

    const removals: Edit[] = [];
    const moves: Edit[] = [];
    const done = new Set<string>();
    const drop = (kind: ObjectKind, id: string) => {
      if (done.has(id)) return;
      done.add(id);
      for (const object of this.#attached(id)) drop(kindOf(start, object.id) as ObjectKind, object.id);
      removals.push({ op: "remove", kind, id, value: getObject(start, kind, id) as CanvasObject });
    };
    for (const edit of going.values()) if (edit.kind !== "box") drop(edit.kind, edit.id);
    for (const edit of going.values()) {
      if (edit.kind !== "box") continue;
      for (const node of nodesIn(start, edit.id)) {
        if (done.has(node.id)) continue;
        const at: Placement = { box: null, ...origin(start, node.at), by: node.at.by };
        moves.push({ op: "set", kind: "node", id: node.id, path: "at", after: at as unknown as Json });
      }
      drop("box", edit.id);
    }
    return applyEdits(start, [...moves, ...removals]);
  }

  /** Edges and notes that cannot exist without this object. Derived edges are not ours to handle. */
  #attached(id: string): CanvasObject[] {
    return [
      ...edgesOf(this.#now, id).filter((edge) => !this.#config.derivedEdges.includes(edge.type)),
      ...Object.values(this.#now.notes).filter((note) => note.on === id || note.replyTo === id),
    ];
  }

  #holdsKept(kind: ObjectKind, id: string, going: Map<string, ObjectEdit>, added: Edit[]): string | undefined {
    const kept = (other: string) => !going.has(other) && added.some((edit) => edit.id === other);
    if (kind === "box") {
      const node = nodesIn(this.#now, id).find((n) => kept(n.id));
      if (node) return node.id;
    }
    return this.#attached(id).find((object) => kept(object.id))?.id;
  }

  /**
   * Requirement C-15: whether anybody but its maker connected, filled in or commented on a new
   * object, or put a node into it. Moving and resizing it does not count.
   */
  #usedBy(kind: ObjectKind, id: string, seen: Set<string>): { how: string; touch: Touch | undefined } | undefined {
    if (seen.has(id)) return undefined;
    seen.add(id);
    const maker = this.#in.target.actor;
    const filled = this.#live.filter(({ change, edit }) =>
      edit.id === id && edit.op === "set" && edit.path !== "at" && edit.path !== "size" && !sameActor(change.actor, maker)).at(-1);
    if (filled) return { how: `改了${fieldName((filled.edit as SetEdit).path)}`, touch: filled };
    for (const object of this.#attached(id)) {
      const objectKind = kindOf(this.#now, object.id) as ObjectKind;
      const birth = this.#birth(object.id);
      if (!birth.byMaker) return { how: objectKind === "edge" ? `连线 ${object.id}` : `批注 ${object.id}`, touch: birth.touch };
      const deeper = this.#usedBy(objectKind, object.id, seen);
      if (deeper) return { how: `${objectKind === "edge" ? "连线" : "批注"} ${object.id} ${deeper.how}`, touch: deeper.touch };
    }
    if (kind === "box") {
      for (const node of nodesIn(this.#now, id)) {
        const moved = this.#live.filter(({ edit }) => edit.id === node.id && edit.op === "set" && edit.path === "at").at(-1);
        const birth = this.#birth(node.id);
        const own = moved ? sameActor(moved.change.actor, maker) : birth.byMaker || this.#movedByTarget(node.id);
        if (!own) return { how: `里面放了 ${node.id}`, touch: moved ?? birth.touch };
      }
    }
    return undefined;
  }

  #movedByTarget(id: string): boolean {
    return this.#in.target.edits.some((edit) => edit.op === "set" && edit.id === id && edit.path === "at");
  }

  /** Whether the maker of the target also made this object, in the target or later. */
  #birth(id: string): { byMaker: boolean; touch: Touch | undefined } {
    const { target, later } = this.#in;
    if (target.edits.some((edit) => edit.op === "add" && edit.id === id)) return { byMaker: true, touch: undefined };
    for (const change of later) {
      const edit = change.edits.find((e) => e.op === "add" && e.id === id);
      if (!edit) continue;
      // An object that first shows up by being restored is older than the target.
      return { byMaker: change.kind === "edit" && sameActor(change.actor, target.actor), touch: { change, edit } };
    }
    return { byMaker: false, touch: this.#live.filter(({ edit }) => edit.id === id).at(-1) };
  }

  // --- boxes keep holding what is in them -----------------------------------------------

  /** Making a box small again must not leave out something that was put there since. */
  #keepContentsInside(doc: CanvasDocument): CanvasDocument {
    let result = doc;
    for (const box of Object.values(doc.boxes)) {
      const before = own(this.#doc.boxes, box.id);
      if (!before || (box.size.w >= before.size.w && box.size.h >= before.size.h)) continue;
      const inside = (size: { w: number; h: number }, rect: Rect) => contains({ x: 0, y: 0, w: size.w, h: size.h }, rect);
      const lost = nodesIn(doc, box.id).some((node) => {
        if (!this.#live.some(({ edit }) => edit.id === node.id)) return false;
        const rect = { x: node.at.x, y: node.at.y, ...this.#config.types.size(node).size };
        return inside(before.size, rect) && !inside(box.size, rect);
      });
      if (lost) result = { ...result, boxes: { ...result.boxes, [box.id]: { ...box, size: before.size } } };
    }
    return result;
  }
}

/**
 * What later changes did that still counts. A change that was itself taken back afterwards cancels
 * out, field by field, so the values below it are as they were.
 */
function liveTouches(target: Change, later: readonly Change[]): Touch[] {
  const ids = new Set(later.map((change) => change.id));
  const cancelled = new Set<string>();
  const live: Touch[] = [];
  for (const change of [...later].reverse()) {
    for (const edit of change.edits) {
      const key = editKey(edit);
      if (cancelled.has(`${change.id} ${key}`)) continue;
      if (change.target !== undefined && change.target !== target.id && ids.has(change.target)) {
        const undone = later.find((c) => c.id === change.target)?.edits.some((e) => editKey(e) === key);
        if (undone) {
          cancelled.add(`${change.target} ${key}`);
          continue;
        }
      }
      live.push({ change, edit });
    }
  }
  return live.reverse();
}

const rankOf = (edit: ObjectEdit): number =>
  KINDS.indexOf(edit.kind) * 2 + (edit.kind === "note" && (edit.value as CanvasNote).replyTo !== undefined ? 1 : 0);

function nameOf(edit: { kind: ObjectKind | "canvas"; id: string; path?: string }): string {
  const object = edit.kind === "canvas" ? "画布" : `${KIND_NAME[edit.kind]} ${edit.id} `;
  return edit.path === undefined ? object : `${object}的${fieldName(edit.path)}`;
}

/** The permission questions for edits that do not come from operations. */
function asksFor(
  before: CanvasDocument, after: CanvasDocument, edits: readonly Edit[], actor: Actor,
  via: "undo" | "redo" | "revert", target: Change,
): PermissionRequest[] {
  const asks = new Map<string, PermissionRequest>();
  const direct = new Set(target.edits.map((edit) => edit.id));
  for (const edit of edits) {
    const action = edit.op === "add" ? "create" : edit.op === "remove" ? "delete"
      : edit.path === "at" ? "move" : edit.path === "size" ? "resize" : "update";
    const key = `${action} ${edit.id}`;
    let ask = asks.get(key);
    if (!ask) {
      ask = { actor, action, via, kind: edit.kind, id: edit.id };
      if (edit.kind !== "canvas") {
        const old = own(before[COLLECTION[edit.kind]] as Record<string, CanvasObject>, edit.id);
        const now = own(after[COLLECTION[edit.kind]] as Record<string, CanvasObject>, edit.id);
        const subject = (now ?? old) as CanvasObject;
        if (edit.kind === "node") ask.nodeType = (subject as CanvasNode).type;
        if (edit.kind === "edge") ask.edgeType = (subject as CanvasEdge).type;
        if (edit.kind === "node" || edit.kind === "box") {
          ask.box = (old as CanvasNode | undefined)?.at.box ?? null;
          ask.toBox = (now as CanvasNode | undefined)?.at.box ?? null;
        }
      }
      if (!direct.has(edit.id)) ask.cascade = true;
      asks.set(key, ask);
    }
    if (edit.op === "set" && action === "update") (ask.fields ??= []).push(edit.path);
  }
  return [...asks.values()];
}
