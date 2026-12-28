import { COLLECTION, getObject, origin, sameActor } from "./document.ts";
import { own } from "./json.ts";
import { boundsOf } from "./layout.ts";
import type { NodeTypes } from "./nodes.ts";
import { KIND_NAME, actorName, fieldName, quote, quoteValue } from "./text.ts";
import type {
  CanvasBox, CanvasDocument, CanvasEdge, CanvasNode, CanvasNote, CanvasObject, Change, Edit, Json, ObjectKind,
  Placement, Rect,
} from "./types.ts";

/** What one change did to one object, ready for a list of changes in an interface. */
export interface ChangeItem {
  kind: ObjectKind | "canvas";
  id: string;
  action: "added" | "changed" | "removed";
  title: string;
  fields: { path: string; name: string; before?: Json; after?: Json }[];
  /** Whether the object is there now. */
  exists: boolean;
  /** Where to look on the canvas: the object, or the place it had before it was removed. */
  rect?: Rect;
}

export function describeChange(change: Change, doc: CanvasDocument, types: NodeTypes): ChangeItem[] {
  const items = new Map<string, ChangeItem>();
  for (const edit of change.edits) {
    let item = items.get(edit.id);
    if (!item) {
      const now = edit.kind === "canvas" ? undefined : getObject(doc, edit.kind, edit.id);
      const object = now ?? (edit.op === "set" ? undefined : edit.value);
      item = {
        kind: edit.kind, id: edit.id,
        action: edit.op === "add" ? "added" : edit.op === "remove" ? "removed" : "changed",
        title: edit.kind === "canvas" ? doc.title : object ? titleOf(object) : "",
        fields: [], exists: edit.kind === "canvas" || now !== undefined,
      };
      const rect = object && edit.kind !== "canvas" ? locate(doc, types, edit.kind, object) : undefined;
      if (rect) item.rect = rect;
      items.set(edit.id, item);
    }
    if (edit.op === "set") {
      const { path, before, after } = edit;
      item.fields.push({
        path, name: fieldName(path), ...(before !== undefined && { before }), ...(after !== undefined && { after }),
      });
    }
  }
  return [...items.values()];
}

function locate(doc: CanvasDocument, types: NodeTypes, kind: ObjectKind, object: CanvasObject): Rect | undefined {
  switch (kind) {
    case "box": {
      const { at, size } = object as CanvasBox;
      return { x: at.x, y: at.y, w: size.w, h: size.h };
    }
    case "node":
      return { ...origin(doc, (object as CanvasNode).at), ...types.size(object as CanvasNode).size };
    case "edge": {
      const { from, to } = object as CanvasEdge;
      return boundsOf([from, to].flatMap((end) => locateId(doc, types, end.id) ?? []));
    }
    case "note":
      return locateId(doc, types, (object as CanvasNote).on);
  }
}

function locateId(doc: CanvasDocument, types: NodeTypes, id: string): Rect | undefined {
  for (const kind of ["node", "box", "edge"] as const) {
    const object = own(doc[COLLECTION[kind]] as Record<string, CanvasObject>, id);
    if (object) return locate(doc, types, kind, object);
  }
  return undefined;
}

export function titleOf(object: CanvasObject): string {
  if ("title" in object) return object.title;
  return "label" in object ? object.label : object.text;
}

// ---------------------------------------------------------------------------
// Telling an agent what others did
// ---------------------------------------------------------------------------

export interface ChangeGroup {
  /** First and last version covered. */
  from: number;
  to: number;
  change: Change;
}

/** Joins runs of the same small change, such as a drag or typing, into one entry each. */
export function groupChanges(changes: readonly Change[]): ChangeGroup[] {
  const groups: ChangeGroup[] = [];
  for (const change of changes) {
    const last = groups[groups.length - 1];
    if (last && continues(last.change, change)) {
      const after = new Map(change.edits.map((edit) => [targetOf(edit), edit]));
      last.to = change.version;
      last.change = {
        ...change,
        edits: last.change.edits.map((edit) => {
          const { before: _, ...now } = after.get(targetOf(edit)) as Extract<Edit, { op: "set" }>;
          const { before } = edit as Extract<Edit, { op: "set" }>;
          return before === undefined ? now : { ...now, before };
        }),
      };
    } else {
      groups.push({ from: change.version, to: change.version, change });
    }
  }
  return groups;
}

const targetOf = (edit: Edit): string => (edit.op === "set" ? `${edit.id}:${edit.path}` : edit.id);

function continues(a: Change, b: Change): boolean {
  if (a.kind !== "edit" || b.kind !== "edit" || a.reason !== b.reason || !sameActor(a.actor, b.actor)) return false;
  if (a.edits.length !== b.edits.length || a.edits.length === 0) return false;
  if (![...a.edits, ...b.edits].every((edit) => edit.op === "set")) return false;
  const targets = new Set(a.edits.map(targetOf));
  return b.edits.every((edit) => targets.has(targetOf(edit)));
}

/** One entry as lines of text. Positions are described, never given as numbers. */
export function groupLines({ from, to, change }: ChangeGroup): string[] {
  const versions = from === to ? `版本 ${from}` : `版本 ${from}–${to}`;
  const what = {
    edit: "", undo: `，撤销了 ${change.target}`, redo: `，重做了 ${change.target}`, revert: `，退回了 ${change.target}`,
  }[change.kind];
  const reason = change.reason === undefined ? "" : `，理由：${quote(change.reason, 300)}`;
  const lines = [`${versions} ${actorName(change.actor)}（${change.id}）${what}${reason}`];

  const moved = change.edits.filter((edit) => edit.op === "set" && edit.path === "at" && sameBox(edit));
  if (moved.length > 0) {
    for (let i = 0; i < moved.length; i += 20) {
      lines.push(`  移动 ${moved.slice(i, i + 20).map((edit) => edit.id).join("、")}（没有换盒子）`);
    }
  }
  for (const edit of change.edits) {
    if (moved.includes(edit)) continue;
    lines.push(`  ${editLine(edit)}`);
  }
  if (change.skipped && change.skipped.length > 0) {
    lines.push(`  其中 ${change.skipped.length} 项没有改回：${change.skipped.slice(0, 5).map((s) => s.key).join("、")}${change.skipped.length > 5 ? "等" : ""}`);
  }
  return lines;
}

function sameBox(edit: Edit): boolean {
  if (edit.op !== "set") return false;
  return (edit.before as unknown as Placement | undefined)?.box === (edit.after as unknown as Placement | undefined)?.box;
}

function editLine(edit: Edit): string {
  if (edit.op !== "set") {
    const verb = edit.op === "add" ? "新增" : "删除";
    const name = `${verb}${KIND_NAME[edit.kind]} ${edit.id}`;
    switch (edit.kind) {
      case "node": {
        const node = edit.value as CanvasNode;
        return `${name} ${quote(node.title, 80)}，类型 ${node.type}，${node.at.box === null ? "不在盒子里" : `在盒子 ${node.at.box}`}`;
      }
      case "box":
        return `${name} ${quote((edit.value as CanvasBox).title, 80)}`;
      case "edge": {
        const { from, to, label } = edit.value as CanvasEdge;
        return `${name}：${endText(from)} → ${endText(to)}${label === "" ? "" : ` ${quote(label, 80)}`}`;
      }
      case "note": {
        const note = edit.value as CanvasNote;
        return `${name}，在 ${note.on} 上${note.replyTo === undefined ? "" : `，回复 ${note.replyTo}`}：${quote(note.text, 300)}`;
      }
    }
  }
  const subject = edit.kind === "canvas" ? "画布" : edit.id;
  if (edit.path === "at") {
    const { box } = edit.after as unknown as Placement;
    const from = (edit.before as unknown as Placement).box;
    return `${subject} 从${from === null ? "盒子外" : `盒子 ${from}`}移到${box === null ? "盒子外" : `盒子 ${box}`}`;
  }
  if (edit.path === "size") return `${subject} 改了大小`;
  if (edit.path === "from" || edit.path === "to") {
    const [a, b] = [edit.before, edit.after] as unknown as [{ id: string }, { id: string }];
    return `${subject} 的${fieldName(edit.path)}：${endText(a)} → ${endText(b)}`;
  }
  return `${subject} 的${fieldText(edit.path)}：${quoteValue(edit.before)} → ${quoteValue(edit.after)}`;
}

/** Data keys may be written by anyone, so a path that is not plain is quoted. */
const fieldText = (path: string): string => {
  const name = fieldName(path);
  return /^[\p{L}\p{N}_/~.-]{1,120}$/u.test(name) ? name : quote(name, 120);
};

export const endText = (end: { id: string; item?: string }): string =>
  end.item === undefined ? end.id : `${end.id} 里的 ${quote(end.item, 64)}`;
