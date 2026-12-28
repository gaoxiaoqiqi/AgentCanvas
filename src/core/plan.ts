import type { ResolvedConfig } from "./config.ts";
import { decide } from "./config.ts";
import {
  COLLECTION, actorKey, applyEdits, contentOf, diffDocuments, diffObject, edgesOf, getObject, idTaken,
  isValidId, kindOf, nextId, nodesIn, origin, shapeProblem,
} from "./document.ts";
import { JsonError, cloneJson, hasPath, joinPath, own, pathsOverlap, splitPath, withPath } from "./json.ts";
import type { FieldChange } from "./json.ts";
import {
  BOX_PAD, BOX_TOP, EMPTY_BOX, GAP, ROOT_GAP, besideAnchor, boundsOf, firstFree, layOut, nearestFree,
  overlaps, slideDown,
} from "./layout.ts";
import type { Area } from "./layout.ts";
import { textWidth } from "./nodes.ts";
import { operationSchemas } from "./operations.ts";
import { validate } from "./schema.ts";
import { KIND_NAME, actorName, fieldName, quote, quoteValue } from "./text.ts";
import type {
  Actor, CanvasBox, CanvasDocument, CanvasEdge, CanvasError, CanvasNode, CanvasNote, CanvasObject, Change, Clip,
  ConflictInfo, Edit, Endpoint, Json, JsonObject, Layout, Notice, ObjectKind, Operation, OperationName, PermissionRequest,
  Place, Placement, Point, Rect, Size, SubmittedOperation,
} from "./types.ts";

export interface PlanInput {
  document: CanvasDocument;
  actor: Actor;
  ops: readonly SubmittedOperation[];
  base: number | undefined;
  /** Changes after the oldest `base` in the request, whoever made them. */
  since: readonly Change[];
  now: Date;
}

export interface Plan {
  edits: Edit[];
  /** The document afterwards, version included. */
  document: CanvasDocument;
  refs: Record<string, string>;
  warnings: Notice[];
  asks: PermissionRequest[];
  errors: CanvasError[];
}

type OpOf<Name extends OperationName> = Extract<Operation, { op: Name }>;
type AnyObject = CanvasObject;

class Refusal extends Error {
  readonly errors: Omit<CanvasError, "op">[];
  constructor(...errors: Omit<CanvasError, "op">[]) {
    super(errors[0]?.message);
    this.errors = errors;
  }
}

/** Depends on something an earlier, already reported operation should have made. */
class Knockon extends Error {}

interface Pending {
  place: Place | undefined;
  op: number;
}

/** Works a batch out against a private copy of the document. Writes nothing anywhere. */
export function planOperations(input: PlanInput, config: ResolvedConfig): Plan {
  return new Planner(input, config).run();
}

class Planner {
  readonly #input: PlanInput;
  readonly #config: ResolvedConfig;
  readonly #doc: CanvasDocument;
  readonly #errors: CanvasError[] = [];
  readonly #asks: PermissionRequest[] = [];
  readonly #reported = new Set<string>();
  /** What others wrote, by object. */
  readonly #others = new Map<string, { change: Change; edit: Edit }[]>();
  /** Names that operations which failed should have defined. */
  readonly #broken = new Set<string>();
  readonly #created = new Set<string>();
  #refs: Record<string, string> = {};
  #warnings: Notice[] = [];
  /** Objects on the canvas itself that get their place once the size of everything is known. */
  #pending = new Map<string, Pending>();
  /** New boxes whose size follows from what is put in. */
  #elastic = new Set<string>();

  // State of the operation being worked out.
  #op = 0;
  #base: number | undefined;
  #before = new Map<string, { kind: ObjectKind; value: AnyObject | undefined }>();
  #grown = new Set<string>();
  #moved = new Set<string>();
  #cascaded = new Set<string>();

  constructor(input: PlanInput, config: ResolvedConfig) {
    this.#input = input;
    this.#config = config;
    const { document: doc } = input;
    this.#doc = {
      ...doc,
      boxes: { ...doc.boxes },
      nodes: { ...doc.nodes },
      edges: { ...doc.edges },
      notes: { ...doc.notes },
      ids: { next: { ...doc.ids.next }, retired: doc.ids.retired },
    };
    const self = actorKey(input.actor);
    for (const change of input.since) {
      if (actorKey(change.actor) === self) continue;
      for (const edit of change.edits) {
        const list = this.#others.get(edit.id);
        if (list) list.push({ change, edit });
        else this.#others.set(edit.id, [{ change, edit }]);
      }
    }
  }

  run(): Plan {
    const { document, ops } = this.#input;
    if ((this.#input.base ?? 0) > document.version) {
      this.#report({ code: "invalid_request", field: "base", message: `版本 ${this.#input.base} 还不存在，现在是 ${document.version}` });
    }
    ops.forEach((op, i) => this.#attempt(op, i));
    let edits: Edit[] = [];
    let after = document;
    if (this.#errors.length === 0) {
      this.#settleAll();
      edits = diffDocuments(document, this.#doc, this.#config.derivedEdges);
      if (edits.length > 0) after = { ...applyEdits(document, edits), version: document.version + 1 };
    }
    return {
      edits, document: after, refs: this.#refs, warnings: this.#warnings, asks: this.#asks, errors: this.#errors,
    };
  }

  // --- running one operation -------------------------------------------------

  #attempt(op: SubmittedOperation, index: number): void {
    this.#op = index;
    this.#before = new Map();
    this.#grown = new Set();
    this.#moved = new Set();
    this.#cascaded = new Set();
    const saved = {
      canvas: { title: this.#doc.title, readonly: this.#doc.readonly },
      ids: { next: { ...this.#doc.ids.next }, retired: this.#doc.ids.retired },
      refs: { ...this.#refs },
      warnings: [...this.#warnings],
      pending: new Map(this.#pending),
      elastic: new Set(this.#elastic),
    };
    try {
      this.#checkShape(op);
      this.#base = op.base ?? this.#input.base;
      this.#run(op);
      this.#review(op.op, saved.canvas);
    } catch (error) {
      if (error instanceof Refusal) {
        for (const item of error.errors) this.#report({ ...item, op: index });
      } else if (!(error instanceof Knockon)) {
        throw error;
      }
      // Take this operation back, so that the ones after it are judged on their own.
      for (const [id, { kind, value }] of this.#before) {
        const all = this.#doc[COLLECTION[kind]] as Record<string, AnyObject>;
        if (value) all[id] = value;
        else {
          delete all[id];
          this.#created.delete(id);
        }
      }
      this.#doc.title = saved.canvas.title;
      setFlag(this.#doc, "readonly", saved.canvas.readonly);
      this.#doc.ids = saved.ids;
      this.#refs = saved.refs;
      this.#warnings = saved.warnings;
      this.#pending = saved.pending;
      this.#elastic = saved.elastic;
      const raw: unknown = op;
      if (isRecord(raw) && String(raw["op"]).startsWith("add")) {
        for (const name of [raw["ref"], raw["id"]]) {
          if (typeof name === "string" && !kindOf(this.#doc, name)) this.#broken.add(name);
        }
      }
    }
  }

  #report(error: CanvasError): void {
    // The same field can clash in several operations of a batch; saying it once is enough.
    const key = error.conflict ? `conflict ${error.conflict.key} ${error.conflict.why}` : JSON.stringify(error);
    if (this.#reported.has(key)) return;
    this.#reported.add(key);
    this.#errors.push(error);
  }

  #checkShape(op: unknown): void {
    const names = Object.keys(operationSchemas);
    if (!isRecord(op)) throw new Refusal({ code: "invalid_operation", message: "操作必须是对象" });
    const name = op["op"];
    if (typeof name !== "string" || !Object.hasOwn(operationSchemas, name)) {
      const near = typeof name === "string" ? closest(name, names) : [];
      const hint = near.length > 0 ? `；是不是 ${near.join("、")}？` : "";
      throw new Refusal({
        code: "invalid_operation", field: "op", allowed: names, message: `没有操作 ${quoteValue(name as Json)}${hint}`,
      });
    }
    const issues = validate(operationSchemas[name as OperationName], op);
    if (issues.length > 0) {
      throw new Refusal(...issues.map((issue) => ({
        code: "invalid_operation" as const,
        field: issue.path,
        message: `${name} 的 ${issue.path || "内容"}：${issue.message}`,
        ...(issue.allowed && { allowed: issue.allowed }),
      })));
    }
    if (op["position"] !== undefined && !this.#config.allowCoordinates(this.#input.actor)) {
      throw new Refusal({
        code: "coordinates_disabled", field: "position",
        message: "没有开启直接写坐标。请用 place 说明在谁的 after、before、above、below 或 near，或只写 box",
      });
    }
    const { base } = op as { base?: number };
    if (base !== undefined && base > this.#input.document.version) {
      throw new Refusal({ code: "invalid_request", field: "base", message: `版本 ${base} 还不存在，现在是 ${this.#input.document.version}` });
    }
  }

  #run(op: Operation): void {
    if (op.op === "arrange" || op.op === "duplicate" || op.op === "paste" || op.op === "removeBox" || ("position" in op && op.position)) {
      this.#settleAll();
      // Settling belongs to earlier operations, which have been reviewed already.
      this.#before = new Map();
      this.#grown = new Set();
    }
    switch (op.op) {
      case "updateCanvas":
        if (op.title !== undefined) this.#doc.title = op.title;
        if (op.readonly !== undefined) setFlag(this.#doc, "readonly", op.readonly);
        return;
      case "addBox": return this.#addBox(op);
      case "updateBox": return this.#updateBox(op);
      case "moveBox": return this.#moveBox(op);
      case "resizeBox": return this.#resizeBox(op);
      case "removeBox": return this.#removeBox(op);
      case "addNode": return this.#addNode(op);
      case "updateNode": return this.#updateNode(op);
      case "moveNode": return this.#moveNode(op);
      case "resizeNode": return this.#resizeNode(op);
      case "removeNode": return this.#remove("node", this.#find(op.id, "id", "node").id);
      case "addEdge": return this.#addEdge(op);
      case "updateEdge": return this.#updateEdge(op);
      case "removeEdge": {
        const { id } = this.#find(op.id, "id", "edge");
        this.#refuseDerived(this.#get("edge", id) as CanvasEdge);
        return this.#remove("edge", id);
      }
      case "addNote": return this.#addNote(op);
      case "updateNote": return this.#updateNote(op);
      case "removeNote": return this.#remove("note", this.#find(op.id, "id", "note").id);
      case "arrange": return this.#arrange(op);
      case "duplicate": {
        const ids = op.ids.map((id, i) => this.#find(id, `ids/${i}`, "node", "box").id);
        return this.#paste(copyObjects(this.#doc, ids, this.#config.derivedEdges), op, this.#sharedBox(ids));
      }
      case "paste": return this.#paste(this.#checkClip(op.clip), op, undefined);
    }
  }

  // --- reading and writing the draft ------------------------------------------

  #get<K extends ObjectKind>(kind: K, id: string) {
    return getObject(this.#doc, kind, id);
  }

  #put(kind: ObjectKind, object: AnyObject): void {
    const all = this.#doc[COLLECTION[kind]] as Record<string, AnyObject>;
    if (!this.#before.has(object.id)) this.#before.set(object.id, { kind, value: own(all, object.id) });
    all[object.id] = object;
  }

  #create(kind: ObjectKind, op: { id?: string; ref?: string }, make: (id: string) => AnyObject): string {
    let id = op.id;
    if (id !== undefined) {
      if (!isValidId(id)) {
        throw new Refusal({
          code: "invalid_id", field: "id",
          message: `标识 ${quote(id)} 不合法：以文字或下划线开头，只含文字、数字、_ 和 -，最长 64 个字符`,
        });
      }
      if (idTaken(this.#doc, id)) {
        const live = kindOf(this.#doc, id);
        throw new Refusal({
          code: "id_taken", field: "id", id,
          message: live ? `标识 ${id} 已被一个${KIND_NAME[live]}使用` : `标识 ${id} 以前用过，不能再用`,
        });
      }
    } else {
      for (let tries = 0; this.#config.createId && tries < 10; tries++) {
        const own = this.#config.createId(kind);
        if (!isValidId(own)) throw new Error(`createId 返回了不合法的标识 ${quote(own)}`);
        if (!idTaken(this.#doc, own)) {
          id = own;
          break;
        }
      }
      id ??= nextId(this.#doc, kind);
    }
    this.#put(kind, make(id));
    this.#created.add(id);
    // The counter moves on exactly as it does when the edits are applied.
    this.#doc.ids = applyEdits(
      { ...this.#input.document, boxes: {}, nodes: {}, edges: {}, notes: {}, ids: this.#doc.ids },
      [{ op: "add", kind, id, value: this.#get(kind, id) as AnyObject }],
    ).ids;
    if (op.ref !== undefined) {
      if (Object.hasOwn(this.#refs, op.ref)) {
        throw new Refusal({ code: "invalid_operation", field: "ref", message: `${op.ref} 在这一批里用了两次` });
      }
      this.#refs[op.ref] = id;
    }
    return id;
  }

  /** Removes an object and everything that cannot exist without it. */
  #remove(kind: ObjectKind, id: string, cascade = false): void {
    if (cascade) this.#cascaded.add(id);
    const doc = this.#doc;
    if (kind === "node" || kind === "box") {
      for (const edge of edgesOf(doc, id)) {
        if (this.#isDerived(edge.type)) delete doc.edges[edge.id];
        else this.#remove("edge", edge.id, true);
      }
    }
    for (const note of Object.values(doc.notes)) {
      if (note.on === id || note.replyTo === id) this.#remove("note", note.id, true);
    }
    const all = doc[COLLECTION[kind]] as Record<string, AnyObject>;
    if (!this.#before.has(id)) this.#before.set(id, { kind, value: own(all, id) });
    delete all[id];
    doc.ids = { ...doc.ids, retired: { ...doc.ids.retired, [id]: true } };
    this.#pending.delete(id);
    this.#elastic.delete(id);
  }

  #isDerived(edgeType: string): boolean {
    return this.#config.derivedEdges.includes(edgeType);
  }

  /** Resolves an id or `$ref`, or explains why it does not work. */
  #find<K extends ObjectKind>(name: string, field: string, ...kinds: K[]): { kind: K; id: string } {
    if (this.#broken.has(name)) throw new Knockon();
    let id = name;
    if (name.startsWith("$")) {
      const target = own(this.#refs, name);
      if (target === undefined) {
        const allowed = Object.keys(this.#refs);
        throw new Refusal({
          code: "not_found", field, allowed,
          message: `${name} 还没有定义；这一批里已定义：${allowed.join("、") || "无"}`,
        });
      }
      id = target;
    }
    const kind = kindOf(this.#doc, id);
    const wanted = kinds.map((k) => KIND_NAME[k]).join("或");
    if (kind) {
      if ((kinds as ObjectKind[]).includes(kind)) return { kind: kind as K, id };
      throw new Refusal({ code: "wrong_kind", field, id, message: `${id} 是${KIND_NAME[kind]}，这里需要${wanted}` });
    }
    const gone = this.#lastRemoval(id);
    if (gone) {
      throw new Refusal(this.#conflict(gone, { key: id, why: "object_removed", kind: gone.edit.kind, id }, field,
        `${id} 已在版本 ${gone.change.version} 被${actorName(gone.change.actor)}删除`));
    }
    const candidates = this.#candidates(name, kinds);
    const hint = candidates.length > 0 ? `；相近的有 ${candidates.map((c) => `${c.id}（${quote(c.title, 40)}）`).join("、")}` : "";
    throw new Refusal({ code: "not_found", field, id: name, candidates, message: `没有${wanted} ${quote(name, 64)}${hint}` });
  }

  #lastRemoval(id: string) {
    return this.#newer(id).filter(({ edit }) => edit.op === "remove").at(-1);
  }

  /** What others did to this object after the version the actor has seen. */
  #newer(id: string): { change: Change; edit: Edit }[] {
    const base = this.#base;
    if (base === undefined) return [];
    return (this.#others.get(id) ?? []).filter(({ change }) => change.version > base);
  }

  #conflict(
    source: { change: Change }, info: Omit<ConflictInfo, "by" | "at" | "version">, field: string | undefined, message: string,
  ): Omit<CanvasError, "op"> {
    const { actor: by, at, version } = source.change;
    return { code: "conflict", id: info.id, message, conflict: { ...info, by, at, version }, ...(field !== undefined && { field }) };
  }

  #candidates(name: string, kinds: ObjectKind[]): { id: string; title: string }[] {
    const all = kinds.flatMap((kind) =>
      Object.values(this.#doc[COLLECTION[kind]] as Record<string, AnyObject>).map((object) => ({
        id: object.id, title: titleOf(object),
      })));
    const query = name.toLowerCase();
    return all
      .map((item) => {
        const title = item.title.toLowerCase();
        const score = title === query ? 0 : Math.min(
          editDistance(query, item.id.toLowerCase()),
          title !== "" && (title.includes(query) || query.includes(title)) ? 1.5 : Infinity,
        );
        return { item, score };
      })
      .filter(({ score }) => score <= Math.max(1.5, query.length / 3))
      .sort((a, b) => a.score - b.score)
      .slice(0, 3)
      .map(({ item }) => item);
  }

  // --- after an operation: conflicts, read-only, confinement, permission --------

  #review(via: OperationName, canvas: { title: string; readonly: boolean | undefined }): void {
    const { actor } = this.#input;
    const refusals: Omit<CanvasError, "op">[] = [];
    const readonlyAll = canvas.readonly === true;
    const canvasFields: FieldChange[] = [];
    for (const key of ["title", "readonly"] as const) {
      if (canvas[key] !== this.#doc[key]) canvasFields.push({ path: key, before: canvas[key] as Json, after: this.#doc[key] as Json });
    }
    if (canvasFields.length > 0) {
      const locked = readonlyAll && canvasFields.some((field) => field.path !== "readonly");
      if (locked) refusals.push(readOnly("canvas", "整张画布"));
      for (const field of canvasFields) this.#collectFieldConflict("canvas", "canvas", field, refusals);
      this.#asks.push({ actor, action: "update", via, kind: "canvas", id: "canvas", fields: canvasFields.map((f) => f.path), op: this.#op });
    }

    for (const [id, { kind, value: before }] of this.#before) {
      const after = this.#get(kind, id);
      if (!before && !after) continue;
      let fields = before && after ? diffObject(before, after) : [];
      if (this.#grown.has(id)) fields = fields.filter((field) => field.path !== "size");
      if (this.#moved.has(id) && before && after && !fields.some((field) => field.path === "at")) {
        fields.push({ path: "at" });
      }
      if (before && after && fields.length === 0) continue;

      if (readonlyAll) {
        refusals.push(readOnly("canvas", "整张画布"));
        break;
      }
      const lock = this.#lockedBy(kind, before, after, fields);
      if (lock) refusals.push(lock);

      if (before && !this.#created.has(id)) {
        if (!after) {
          const last = this.#newer(id).at(-1);
          if (last) {
            refusals.push(this.#conflict(last, { key: id, why: "object_changed", kind, id }, undefined,
              `要删除的${KIND_NAME[kind]} ${id} 在版本 ${last.change.version} 被${actorName(last.change.actor)}${last.edit.op === "add" ? "新建" : "改过"}`));
          }
        } else {
          for (const field of fields) this.#collectFieldConflict(kind, id, field, refusals);
        }
      }

      const subject = (after ?? before) as AnyObject;
      const ask = (action: PermissionRequest["action"], paths?: string[]) => {
        const request: PermissionRequest = { actor, action, via, kind, id, op: this.#op };
        if (kind === "node") request.nodeType = (subject as CanvasNode).type;
        if (kind === "edge") request.edgeType = (subject as CanvasEdge).type;
        if (kind === "node" || kind === "box") {
          request.box = before ? (before as CanvasNode).at.box : null;
          request.toBox = after ? (after as CanvasNode).at.box : null;
        }
        if (paths) request.fields = paths;
        if (this.#cascaded.has(id)) request.cascade = true;
        this.#asks.push(request);
      };
      if (!before) ask("create");
      else if (!after) ask("delete");
      else {
        const paths = fields.map((field) => field.path);
        if (paths.includes("at")) ask("move");
        if (paths.includes("size")) ask("resize");
        const rest = paths.filter((path) => path !== "at" && path !== "size");
        if (rest.length > 0) ask("update", rest);
      }
    }
    if (refusals.length > 0) throw new Refusal(...refusals);
  }

  #collectFieldConflict(kind: ObjectKind | "canvas", id: string, field: FieldChange, out: Omit<CanvasError, "op">[]): void {
    const clash = this.#newer(id)
      .filter(({ edit }) => edit.op !== "set" || pathsOverlap(edit.path, field.path)).at(-1);
    if (!clash) return;
    const { change, edit } = clash;
    const info: Omit<ConflictInfo, "by" | "at" | "version"> = {
      key: `${id}:${field.path}`, why: "field_changed", kind, id, path: field.path,
    };
    const who = `${id} 的${fieldName(field.path)}在版本 ${change.version} 被${actorName(change.actor)}`;
    if (field.path === "at") {
      out.push(this.#conflict(clash, info, undefined, `${who}移动过`));
      return;
    }
    if (field.before !== undefined) info.current = field.before;
    if (field.after !== undefined) info.proposed = field.after;
    out.push(this.#conflict(clash, info, field.path,
      `${who}${edit.op === "add" ? "随对象一起新建" : "改过"}，现在是 ${quoteValue(field.before)}`));
  }

  #lockedBy(kind: ObjectKind, before: AnyObject | undefined, after: AnyObject | undefined, fields: FieldChange[]) {
    return lockedBy(this.#doc, this.#before, kind, before, after, fields);
  }

  // --- boxes --------------------------------------------------------------------

  #addBox(op: OpOf<"addBox">): void {
    const by = this.#input.actor.kind === "user" ? "user" : "auto";
    const id = this.#create("box", op, (id) => {
      const box: CanvasBox = {
        id, title: op.title,
        at: { box: null, x: 0, y: 0, by: "auto" },
        size: op.size ? { ...roundSize(op.size), by } : { ...EMPTY_BOX, by: "auto" },
      };
      for (const flag of ["collapsed", "confine", "readonly"] as const) setFlag(box, flag, op[flag]);
      return box;
    });
    if (!op.size) this.#elastic.add(id);
    this.#placeOnCanvas("box", id, op);
  }

  #updateBox(op: OpOf<"updateBox">): void {
    const { id } = this.#find(op.id, "id", "box");
    const box = { ...(this.#get("box", id) as CanvasBox) };
    if (op.title !== undefined) box.title = op.title;
    for (const flag of ["collapsed", "confine", "readonly"] as const) {
      if (op[flag] !== undefined) setFlag(box, flag, op[flag]);
    }
    this.#put("box", box);
  }

  #moveBox(op: OpOf<"moveBox">): void {
    const { id } = this.#find(op.id, "id", "box");
    this.#requirePlacing(op);
    this.#placeOnCanvas("box", id, op);
  }

  #resizeBox(op: OpOf<"resizeBox">): void {
    const { id } = this.#find(op.id, "id", "box");
    const box = this.#get("box", id) as CanvasBox;
    this.#requireSize(op);
    const by = op.size && this.#input.actor.kind === "user" ? "user" : "auto";
    this.#put("box", { ...box, size: { ...(op.size ? roundSize(op.size) : this.#contentSize(id)), by } });
    this.#elastic.delete(id);
  }

  #removeBox(op: OpOf<"removeBox">): void {
    const { id } = this.#find(op.id, "id", "box");
    for (const node of nodesIn(this.#doc, id)) {
      if (op.contents === "delete") this.#remove("node", node.id, true);
      else this.#put("node", { ...node, at: { box: null, ...origin(this.#doc, node.at), by: node.at.by } });
    }
    this.#remove("box", id);
  }

  // --- nodes --------------------------------------------------------------------

  #addNode(op: OpOf<"addNode">): void {
    const type = this.#config.types.get(op.type);
    if (!type) throw new Refusal(this.#unknownType(op.type, "type"));
    const data = this.#cleanData(op.data ?? {}, "data");
    this.#checkData(op.type, data, undefined);
    const box = this.#targetBox(op, null, undefined);
    const id = this.#create("node", op, (id) => {
      const node: CanvasNode = {
        id, type: op.type, title: op.title ?? type.title, data, at: { box: null, x: 0, y: 0, by: "auto" },
      };
      if (op.size) node.size = this.#config.types.clamp(op.type, op.size);
      setFlag(node, "readonly", op.readonly);
      return node;
    });
    this.#placeNode(id, box, op);
  }

  #updateNode(op: OpOf<"updateNode">): void {
    const { id } = this.#find(op.id, "id", "node");
    const node = { ...(this.#get("node", id) as CanvasNode) };
    if (op.title !== undefined) node.title = op.title;
    if (op.readonly !== undefined) setFlag(node, "readonly", op.readonly);
    if (op.data || op.set || op.unset) {
      let data: JsonObject = { ...node.data, ...this.#cleanData(op.data ?? {}, "data") };
      const write = (path: string, field: string, value: Json | undefined) => {
        const bad = splitPath(path).includes("__proto__");
        const next = bad ? undefined : withPath(data, path, value);
        if (!next || (value === undefined && !hasPath(data, path))) {
          const parent = splitPath(path).slice(0, -1).reduce(joinPath, "");
          throw new Refusal({
            code: "invalid_data", field, id,
            message: value === undefined ? `没有 ${path}，无法删除` : `${path} 的上一级 ${parent || "data"} 不是对象，无法写入`,
          });
        }
        data = next;
      };
      for (const [path, value] of Object.entries(this.#cleanData(op.set ?? {}, "set"))) write(path, joinPath("set", path), value);
      op.unset?.forEach((path, i) => write(path, `unset/${i}`, undefined));
      this.#checkData(node.type, data, node.data);
      node.data = data;
    }
    this.#put("node", node);
  }

  #moveNode(op: OpOf<"moveNode">): void {
    const { id } = this.#find(op.id, "id", "node");
    if (op.box === undefined) this.#requirePlacing(op);
    const node = this.#get("node", id) as CanvasNode;
    const box = this.#targetBox(op, node.at.box, id);
    if (box !== node.at.box && node.at.box !== null && this.#get("box", node.at.box)?.confine) {
      throw new Refusal({ code: "confined", id, message: `盒子 ${node.at.box} 不允许把节点移出去` });
    }
    // Already there and no wish about where exactly: leave it.
    if (box === node.at.box && !op.place && !op.position) return;
    this.#placeNode(id, box, op);
  }

  #resizeNode(op: OpOf<"resizeNode">): void {
    const { id } = this.#find(op.id, "id", "node");
    this.#requireSize(op);
    const { size: _, ...node } = this.#get("node", id) as CanvasNode;
    this.#put("node", op.size ? { ...node, size: this.#config.types.clamp(node.type, op.size) } : node);
  }

  #unknownType(name: string, field: string): Omit<CanvasError, "op"> {
    const allowed = this.#config.types.names();
    return { code: "unknown_type", field, allowed, message: `没有注册节点类型 ${quote(name, 64)}；可用：${allowed.join("、") || "无"}` };
  }

  #cleanData(value: JsonObject, field: string): JsonObject {
    try {
      return cloneJson(value);
    } catch (error) {
      if (!(error instanceof JsonError)) throw error;
      throw new Refusal({ code: "invalid_data", field: error.path ? `${field}/${error.path}` : field, message: error.message });
    }
  }

  /** Reports what is wrong with the data, except for what was wrong before this operation too. */
  #checkData(typeName: string, data: JsonObject, before: JsonObject | undefined): void {
    const type = this.#config.types.get(typeName);
    if (!type) throw new Refusal(this.#unknownType(typeName, "id"));
    const old = new Set(before ? validate(type.schema, before).map((issue) => `${issue.path} ${issue.message}`) : []);
    const issues = validate(type.schema, data).filter((issue) => !old.has(`${issue.path} ${issue.message}`));
    if (issues.length === 0) return;
    throw new Refusal(...issues.map((issue) => {
      const field = issue.path ? `data/${issue.path}` : "data";
      return { code: "invalid_data" as const, field, message: `${field}：${issue.message}`, ...(issue.allowed && { allowed: issue.allowed }) };
    }));
  }

  // --- edges and notes ------------------------------------------------------------

  #addEdge(op: OpOf<"addEdge">): void {
    const type = op.type ?? this.#defaultEdgeType();
    this.#checkEdgeType(type);
    const from = this.#endpoint(op.from, "from");
    const to = this.#endpoint(op.to, "to");
    this.#checkConnection(from, to, type);
    this.#create("edge", op, (id): CanvasEdge => ({ id, type, label: op.label ?? "", from, to }));
  }

  #updateEdge(op: OpOf<"updateEdge">): void {
    const { id } = this.#find(op.id, "id", "edge");
    const edge = { ...(this.#get("edge", id) as CanvasEdge) };
    this.#refuseDerived(edge);
    if (op.type !== undefined) this.#checkEdgeType((edge.type = op.type));
    if (op.label !== undefined) edge.label = op.label;
    if (op.from !== undefined) edge.from = this.#endpoint(op.from, "from");
    if (op.to !== undefined) edge.to = this.#endpoint(op.to, "to");
    if (op.from !== undefined || op.to !== undefined || op.type !== undefined) {
      this.#checkConnection(edge.from, edge.to, edge.type);
    }
    this.#put("edge", edge);
  }

  #refuseDerived(edge: CanvasEdge): void {
    if (this.#isDerived(edge.type)) {
      throw new Refusal({ code: "derived_edge", field: "id", id: edge.id, message: `连线 ${edge.id} 由系统自动算出，不能直接改` });
    }
  }

  #defaultEdgeType(): string {
    const { edgeTypes } = this.#config;
    if (!edgeTypes) return "default";
    return [...edgeTypes.values()].find((type) => !type.derived)?.type ?? "default";
  }

  #checkEdgeType(type: string): void {
    const { edgeTypes } = this.#config;
    if (!edgeTypes) return;
    const allowed = [...edgeTypes.values()].filter((t) => !t.derived).map((t) => t.type);
    if (allowed.includes(type)) return;
    throw new Refusal({
      code: this.#isDerived(type) ? "derived_edge" : "unknown_type", field: "type", allowed,
      message: `${this.#isDerived(type) ? "这种连线由系统自动算出" : "没有连线类型"} ${quote(type, 64)}；可用：${allowed.join("、") || "无"}`,
    });
  }

  #endpoint(value: string | Endpoint, field: string): Endpoint {
    const end = typeof value === "string" ? { id: value } : value;
    const { kind, id } = this.#find(end.id, field, "node", "box");
    if (end.item === undefined) return { id };
    const items = kind === "node" ? this.#config.types.items(this.#get("node", id) as CanvasNode) : undefined;
    if (!items?.some((item) => item.id === end.item)) {
      const allowed = (items ?? []).map((item) => item.id);
      throw new Refusal({
        code: "not_found", field: `${field}/item`, id, allowed,
        message: `${id} 里没有可连接的项 ${quote(end.item, 64)}；可用：${allowed.map((item) => quote(item, 64)).join("、") || "无"}`,
      });
    }
    return { id, item: end.item };
  }

  #checkConnection(from: Endpoint, to: Endpoint, type: string): void {
    const answer = decide(this.#config.canConnect?.({ from, to, type }, this.#doc) ?? true);
    if (!answer.allow) {
      throw new Refusal({ code: "not_connectable", message: `不能从 ${from.id} 连到 ${to.id}：${answer.reason ?? "使用方不允许"}` });
    }
  }

  #addNote(op: OpOf<"addNote">): void {
    const parent = op.replyTo === undefined ? undefined : this.#find(op.replyTo, "replyTo", "note").id;
    const first = parent === undefined ? undefined : (this.#get("note", parent) as CanvasNote);
    const target = op.on === undefined ? undefined : this.#find(op.on, "on", "node", "box", "edge");
    if (!first && !target) throw new Refusal({ code: "invalid_operation", field: "on", message: "addNote 需要 on 或 replyTo" });
    if (first && target && first.on !== target.id) {
      throw new Refusal({ code: "invalid_operation", field: "on", message: `要回复的留言在 ${first.on} 上，不在 ${target.id} 上` });
    }
    if (target?.kind === "edge") this.#refuseDerived(this.#get("edge", target.id) as CanvasEdge);
    this.#create("note", op, (id): CanvasNote => ({
      id, on: (first?.on ?? target?.id) as string, text: op.text, author: cloneJson(this.#input.actor),
      createdAt: this.#input.now.toISOString(),
      ...(first && { replyTo: first.replyTo ?? first.id }),
    }));
  }

  #updateNote(op: OpOf<"updateNote">): void {
    const { id } = this.#find(op.id, "id", "note");
    const note = { ...(this.#get("note", id) as CanvasNote) };
    if (op.text !== undefined) note.text = op.text;
    if (op.resolved === false) delete note.resolved;
    if (op.resolved === true) note.resolved ??= { by: cloneJson(this.#input.actor), at: this.#input.now.toISOString() };
    this.#put("note", note);
  }

  // --- placing --------------------------------------------------------------------

  #requirePlacing(op: { place?: Place; position?: Point }): void {
    if (!op.place && !op.position) throw new Refusal({ code: "invalid_operation", field: "place", message: "没有说明移到哪里：需要 place、position，节点也可以只写 box" });
  }

  #requireSize(op: { size?: Size; fit?: true }): void {
    if ((op.size === undefined) === (op.fit === undefined)) {
      throw new Refusal({ code: "invalid_operation", field: "size", message: "size 和 fit 要写其中一个" });
    }
  }

  #anchor(place: Place | undefined, self: string | undefined): { side: keyof Place; kind: "node" | "box"; id: string } | undefined {
    if (!place) return undefined;
    const sides = (Object.keys(place) as (keyof Place)[]).filter((side) => place[side] !== undefined);
    const side = sides[0];
    if (!side || sides.length > 1) {
      throw new Refusal({ code: "invalid_operation", field: "place", message: "place 里要写 after、before、above、below、near 其中一个" });
    }
    const field = `place/${side}`;
    const { kind, id } = this.#find(place[side] as string, field, "node", "box");
    if (id === self && side !== "near") throw new Refusal({ code: "invalid_operation", field, message: "不能排在自己旁边；想就近找空位请用 near" });
    const left = this.#newer(id).find(({ edit }) =>
      edit.op === "set" && edit.path === "at" &&
      (edit.before as unknown as Placement).box !== (edit.after as unknown as Placement).box);
    if (left && id !== self) {
      throw new Refusal(this.#conflict(left, { key: `${id}:at`, why: "anchor_moved", kind, id, path: "at" }, field,
        `参照的 ${id} 在版本 ${left.change.version} 被${actorName(left.change.actor)}移到了别的盒子`));
    }
    return { side, kind, id };
  }

  /** The box a node ends up in, from `box`, the anchor and where it is now. */
  #targetBox(op: { box?: string | null; place?: Place; position?: Point }, current: string | null, self: string | undefined): string | null {
    if (op.place && op.position) throw new Refusal({ code: "invalid_operation", field: "position", message: "place 和 position 只能写一个" });
    const named = op.box == null ? op.box : this.#find(op.box, "box", "box").id;
    const anchor = this.#anchor(op.place, self);
    if (!anchor) return named === undefined ? current : named;
    const beside = anchor.kind === "box" ? null : (this.#get("node", anchor.id) as CanvasNode).at.box;
    if (named !== undefined && named !== beside) {
      throw new Refusal({
        code: "invalid_operation", field: "place",
        message: `参照的 ${anchor.id} 在${beside === null ? "盒子外面" : `盒子 ${beside} 里`}，和 box 写的 ${named ?? "null"} 不一致`,
      });
    }
    return beside;
  }

  #placeNode(id: string, box: string | null, op: { place?: Place; position?: Point }): void {
    const node = this.#get("node", id) as CanvasNode;
    if (box === null || op.position) {
      if (box === null) return this.#placeOnCanvas("node", id, op);
      const home = this.#get("box", box) as CanvasBox;
      const size = this.#sizeOf(node);
      let x = (op.position as Point).x - home.at.x;
      let y = (op.position as Point).y - home.at.y;
      if (home.confine) {
        x = Math.max(0, Math.min(x, home.size.w - size.w));
        y = Math.max(0, Math.min(y, home.size.h - size.h));
      }
      this.#pending.delete(id);
      this.#put("node", { ...node, at: { box, x: Math.round(x), y: Math.round(y), by: this.#handPlaced() } });
      return;
    }
    const spot = this.#spotInBox(box, this.#sizeOf(node), this.#anchor(op.place, id), id);
    this.#pending.delete(id);
    this.#put("node", { ...node, at: { box, x: spot.x, y: spot.y, by: "auto" } });
    this.#growBox(box, spot);
  }

  #handPlaced(): "user" | "auto" {
    return this.#input.actor.kind === "user" ? "user" : "auto";
  }

  /** Places a box or a node on the canvas itself: now if coordinates are given, else when all sizes are known. */
  #placeOnCanvas(kind: "box" | "node", id: string, op: { place?: Place; position?: Point }): void {
    if (op.place && op.position) throw new Refusal({ code: "invalid_operation", field: "position", message: "place 和 position 只能写一个" });
    const object = this.#get(kind, id) as CanvasBox | CanvasNode;
    this.#moved.add(id);
    this.#pending.delete(id);
    if (op.position) {
      this.#put(kind, { ...object, at: { box: null, x: Math.round(op.position.x), y: Math.round(op.position.y), by: this.#handPlaced() } });
      return;
    }
    const anchor = this.#anchor(op.place, id);
    this.#pending.set(id, { place: anchor && { [anchor.side]: anchor.id }, op: this.#op });
    // Until it is settled the object keeps its canvas position, which `near` itself relies on.
    this.#put(kind, { ...object, at: { box: null, ...origin(this.#doc, object.at), by: "auto" } });
  }

  #settleAll(): void {
    for (const id of [...this.#pending.keys()]) this.#settle(id);
  }

  #settle(id: string): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    const kind = kindOf(this.#doc, id) as "box" | "node";
    if (kind === "box" && this.#elastic.has(id)) {
      const box = this.#get("box", id) as CanvasBox;
      this.#put("box", { ...box, size: { ...this.#contentSize(id), by: "auto" } });
    }
    const side = pending.place && (Object.keys(pending.place)[0] as keyof Place);
    let anchorId = side && (pending.place as Place)[side];
    if (anchorId !== undefined && !kindOf(this.#doc, anchorId)) anchorId = undefined;
    if (anchorId !== undefined) {
      const inside = own(this.#doc.nodes, anchorId)?.at.box;
      if (inside) anchorId = inside;
      this.#settle(anchorId);
    }
    const here = this.#rootRect(id);
    const taken = this.#rootRects(id);
    const bounds = boundsOf(taken) ?? { x: 0, y: 0, w: 0, h: 0 };
    const area: Area = {
      taken, gap: kind === "box" ? ROOT_GAP : GAP,
      min: { x: -Infinity, y: -Infinity }, right: Math.max(bounds.x + 2000, bounds.x + bounds.w),
    };
    let spot: Rect;
    if (side && anchorId === id) spot = nearestFree(here, area);
    else if (side && anchorId !== undefined) spot = besideAnchor(side, this.#rootRect(anchorId), here, area).rect;
    else spot = firstFree({ w: here.w, h: here.h }, { ...area, min: { x: bounds.x, y: bounds.y } });
    const object = this.#get(kind, id) as CanvasBox | CanvasNode;
    this.#put(kind, { ...object, at: { box: null, x: Math.round(spot.x), y: Math.round(spot.y), by: "auto" } });
  }

  #sizeOf(node: CanvasNode): Size {
    return this.#config.types.size(node).size;
  }

  #rootRect(id: string): Rect {
    const box = this.#get("box", id);
    if (box) return { x: box.at.x, y: box.at.y, w: box.size.w, h: box.size.h };
    const node = this.#get("node", id) as CanvasNode;
    return { ...origin(this.#doc, node.at), ...this.#sizeOf(node) };
  }

  /** Everything that already has its place on the canvas itself. */
  #rootRects(except: string): Rect[] {
    const ids = [
      ...Object.keys(this.#doc.boxes),
      ...Object.values(this.#doc.nodes).filter((node) => node.at.box === null).map((node) => node.id),
    ];
    return ids.filter((id) => id !== except && !this.#pending.has(id)).map((id) => this.#rootRect(id));
  }

  #localRect(node: CanvasNode): Rect {
    return { x: node.at.x, y: node.at.y, ...this.#sizeOf(node) };
  }

  #spotInBox(boxId: string, size: Size, anchor: { side: keyof Place; id: string } | undefined, self: string): Rect {
    const box = this.#get("box", boxId) as CanvasBox;
    const free = this.#pending.has(boxId);
    const taken = nodesIn(this.#doc, boxId).filter((node) => node.id !== self).map((node) => this.#localRect(node));
    const right = free ? Math.max(box.size.w - BOX_PAD, BOX_PAD + 3 * size.w + 2 * GAP) : box.size.w - BOX_PAD;
    const area: Area = { taken, gap: GAP, min: { x: BOX_PAD, y: BOX_TOP }, right };
    const spots: Rect[] = [];
    let exact = true;
    if (anchor?.id === self) {
      spots.push(nearestFree(this.#localRect(this.#get("node", self) as CanvasNode), area));
    } else if (anchor) {
      const beside = besideAnchor(anchor.side, this.#localRect(this.#get("node", anchor.id) as CanvasNode), size, area);
      exact = beside.exact;
      spots.push(beside.rect);
    }
    spots.push(firstFree(size, area));
    if (!anchor) spots.push(firstFree(size, { ...area, right: Infinity }));
    // Prefer a spot for which the box need not grow into something else.
    let choice = free ? 0 : spots.findIndex((spot) => !this.#growthHits(box, spot));
    if (choice < 0) {
      choice = 0;
      this.#warnings.push({ code: "box_overlap", op: this.#op, ids: [boxId], message: `盒子 ${boxId} 放不下新内容，变大后会碰到旁边的对象` });
    }
    if (anchor && (choice > 0 || !exact)) {
      this.#warnings.push({ code: "placement_approximate", op: this.#op, ids: [self, anchor.id], message: `${self} 没能正好放在 ${anchor.id} 的指定一侧，放在了附近的空位` });
    }
    return spots[choice] as Rect;
  }

  #grownSize(box: CanvasBox, spot: Rect): Size {
    return { w: Math.max(box.size.w, spot.x + spot.w + BOX_PAD), h: Math.max(box.size.h, spot.y + spot.h + BOX_PAD) };
  }

  #growthHits(box: CanvasBox, spot: Rect): boolean {
    const old = this.#rootRect(box.id);
    const grown = { ...old, ...this.#grownSize(box, spot) };
    if (grown.w === old.w && grown.h === old.h) return false;
    return this.#rootRects(box.id).some((other) => overlaps(grown, other) && !overlaps(old, other));
  }

  #growBox(boxId: string, spot: Rect): void {
    const box = this.#get("box", boxId) as CanvasBox;
    const size = this.#grownSize(box, spot);
    if (size.w !== box.size.w || size.h !== box.size.h) this.#resizeQuietly(box, { ...size, by: box.size.by });
  }

  /** A size that follows from the contents. It is part of placing them, not a change of its own. */
  #resizeQuietly(box: CanvasBox, size: CanvasBox["size"]): void {
    if (!this.#before.has(box.id)) this.#grown.add(box.id);
    this.#put("box", { ...box, size });
  }

  #contentSize(boxId: string): Size {
    return contentSize(this.#doc, boxId, (node) => this.#sizeOf(node));
  }

  // --- arranging --------------------------------------------------------------------

  #arrange(op: OpOf<"arrange">): void {
    if (this.#doc.readonly) throw new Refusal(readOnly("canvas", "整张画布"));
    const { all = false, layout = "right" } = op;
    if (op.box !== undefined) {
      const { id } = this.#find(op.box, "box", "box");
      const box = this.#get("box", id) as CanvasBox;
      if (box.readonly) throw new Refusal(readOnly(id, `盒子 ${id}`));
      const before = this.#rootRect(id);
      this.#arrangeInside(box, all, layout);
      const hits = this.#rootRects(id).some((other) => overlaps(this.#rootRect(id), other) && !overlaps(before, other));
      if (hits) this.#warnings.push({ code: "box_overlap", op: this.#op, ids: [id], message: `盒子 ${id} 排列后变大，碰到了旁边的对象` });
      return;
    }
    for (const box of Object.values(this.#doc.boxes)) if (!box.readonly) this.#arrangeInside(box, all, layout);

    const roots = [...Object.values(this.#doc.boxes), ...nodesIn(this.#doc, null)];
    const movable = roots.filter((item) => !item.readonly && (all || item.at.by !== "user"));
    if (movable.length === 0) return;
    const rootOf = (id: string) => own(this.#doc.nodes, id)?.at.box ?? id;
    const links = Object.values(this.#doc.edges).map((edge) => [rootOf(edge.from.id), rootOf(edge.to.id)] as const);
    const corner = boundsOf(movable.map((item) => this.#rootRect(item.id))) as Rect;
    const moving = new Set(movable.map((item) => item.id));
    const fixed = roots.filter((item) => !moving.has(item.id)).map((item) => this.#rootRect(item.id));
    this.#spread(layout, movable, links, ROOT_GAP, corner, fixed, (item, point) => {
      const kind = own(this.#doc.boxes, item.id) ? "box" : "node";
      this.#put(kind, { ...item, at: { box: null, ...point, by: "auto" } } as AnyObject);
    });
  }

  #arrangeInside(box: CanvasBox, all: boolean, layout: Layout): void {
    const nodes = nodesIn(this.#doc, box.id);
    const movable = nodes.filter((node) => !node.readonly && (all || node.at.by !== "user"));
    const moving = new Set(movable.map((node) => node.id));
    const fixed = nodes.filter((node) => !moving.has(node.id)).map((node) => this.#localRect(node));
    const links = Object.values(this.#doc.edges).map((edge) => [edge.from.id, edge.to.id] as const);
    this.#spread(layout, movable, links, GAP, { x: BOX_PAD, y: BOX_TOP }, fixed, (node, point) => {
      this.#put("node", { ...node, at: { box: box.id, ...point, by: "auto" } } as AnyObject);
    });
    if (nodes.length === 0) return;
    const needed = this.#contentSize(box.id);
    const size = box.size.by === "auto" && fixed.length === 0
      ? needed
      : { w: Math.max(needed.w, box.size.w), h: Math.max(needed.h, box.size.h) };
    if (size.w !== box.size.w || size.h !== box.size.h) this.#resizeQuietly(box, { ...size, by: box.size.by });
  }

  #spread<T extends CanvasBox | CanvasNode>(
    layout: Layout, items: T[], links: (readonly [string, string])[], gap: number, corner: Point, fixed: Rect[], put: (item: T, point: Point) => void,
  ): void {
    const sized = items.map((item) => {
      const { w, h } = this.#rootRect(item.id);
      return { id: item.id, w, h };
    });
    const spots = layOut(layout, sized, links, gap);
    const area: Area = { taken: [...fixed], gap, min: corner, right: Infinity };
    items.forEach((item, i) => {
      const { x, y } = spots.get(item.id) as Point;
      let rect: Rect = { ...(sized[i] as Size), x: corner.x + x, y: corner.y + y };
      if (fixed.length > 0) {
        rect = slideDown(rect, area);
        (area.taken as Rect[]).push(rect);
      }
      if (rect.x !== item.at.x || rect.y !== item.at.y) put(item, { x: Math.round(rect.x), y: Math.round(rect.y) });
    });
  }

  // --- copying ------------------------------------------------------------------------

  #sharedBox(ids: string[]): string | null | undefined {
    const homes = new Set(ids.map((id) => own(this.#doc.nodes, id)?.at.box ?? null));
    return homes.size === 1 ? [...homes][0] : null;
  }

  #checkClip(clip: Clip): Clip {
    const copy = this.#cleanData(clip as unknown as JsonObject, "clip") as unknown as Clip;
    for (const [kind, objects] of [["box", copy.boxes], ["node", copy.nodes], ["edge", copy.edges]] as const) {
      objects.forEach((object, i) => {
        const field = `clip/${COLLECTION[kind]}/${i}`;
        const problem = typeof object.id === "string" ? shapeProblem(kind, object) : "缺少 id";
        if (problem) throw new Refusal({ code: "invalid_operation", field, message: `${field}：${problem}` });
      });
    }
    return copy;
  }

  #paste(clip: Clip, op: { box?: string | null; place?: Place; position?: Point }, home: string | null | undefined): void {
    if (clip.boxes.length + clip.nodes.length === 0) {
      throw new Refusal({ code: "invalid_operation", field: "clip", message: "没有可以粘贴的对象" });
    }
    const implied = clip.boxes.length > 0 ? null : (home ?? null);
    const box = this.#targetBox(op, implied, undefined);
    if (box !== null && clip.boxes.length > 0) {
      throw new Refusal({ code: "invalid_operation", field: "box", message: "复制的内容里有盒子，不能放进另一个盒子" });
    }
    const loose = clip.nodes.filter((node) => node.at.box === null);
    const sizeOf = (node: CanvasNode) => this.#sizeOf(node);
    const from = boundsOf([
      ...clip.boxes.map((b): Rect => ({ x: b.at.x, y: b.at.y, w: b.size.w, h: b.size.h })),
      ...loose.map((n): Rect => ({ x: n.at.x, y: n.at.y, ...sizeOf(n) })),
    ]);
    if (!from) throw new Refusal({ code: "invalid_operation", field: "clip", message: "clip 里的节点指向了不在其中的盒子" });
    const to = this.#spotForGroup(from, box, op);
    const by = op.position ? this.#handPlaced() : "auto";
    const shift = (at: Placement): Placement =>
      ({ box, x: Math.round(at.x - from.x + to.x), y: Math.round(at.y - from.y + to.y), by });

    const ids = new Map<string, string>();
    for (const source of clip.boxes) {
      ids.set(source.id, this.#create("box", {}, (id) => ({ ...source, id, at: { ...shift(source.at), box: null } })));
    }
    for (const source of clip.nodes) {
      if (!this.#config.types.get(source.type)) throw new Refusal(this.#unknownType(source.type, "clip"));
      this.#checkData(source.type, source.data, undefined);
      const inside = source.at.box === null ? undefined : ids.get(source.at.box);
      if (source.at.box !== null && !inside) throw new Refusal({ code: "invalid_operation", field: "clip", message: `clip 里没有盒子 ${quote(source.at.box, 64)}` });
      const at = inside ? { ...source.at, box: inside } : shift(source.at);
      ids.set(source.id, this.#create("node", {}, (id) => ({ ...contentOf(source), id, at })));
    }
    for (const source of clip.edges) {
      const ends = [source.from, source.to].map((end) => ({ ...end, id: ids.get(end.id) }));
      if (ends.some((end) => end.id === undefined) || this.#isDerived(source.type)) continue;
      const [start, end] = ends as [Endpoint, Endpoint];
      this.#checkEdgeType(source.type);
      this.#checkConnection(start, end, source.type);
      this.#create("edge", {}, (id): CanvasEdge => ({ id, type: source.type, label: source.label, from: start, to: end }));
    }
    if (box !== null) this.#growBox(box, { ...to, w: from.w, h: from.h });
  }

  /** Top-left corner for a group, relative to the box it goes into. */
  #spotForGroup(from: Rect, box: string | null, op: { place?: Place; position?: Point }): Rect {
    const corner = box === null ? { x: 0, y: 0 } : (this.#get("box", box) as CanvasBox).at;
    if (op.position) return { ...from, x: op.position.x - corner.x, y: op.position.y - corner.y };
    const anchor = this.#anchor(op.place, undefined);
    if (box !== null) {
      const taken = nodesIn(this.#doc, box).map((node) => this.#localRect(node));
      const right = (this.#get("box", box) as CanvasBox).size.w - BOX_PAD;
      const area: Area = { taken, gap: GAP, min: { x: BOX_PAD, y: BOX_TOP }, right };
      return anchor
        ? besideAnchor(anchor.side, this.#localRect(this.#get("node", anchor.id) as CanvasNode), from, area).rect
        : firstFree({ w: from.w, h: from.h }, area);
    }
    const area: Area = { taken: this.#rootRects(""), gap: ROOT_GAP, min: { x: -Infinity, y: -Infinity }, right: Infinity };
    return anchor ? besideAnchor(anchor.side, this.#rootRect(anchor.id), from, area).rect : nearestFree(from, area);
  }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Copies objects, the contents of copied boxes, and the edges between them. */
export function copyObjects(doc: CanvasDocument, ids: readonly string[], derivedEdges: readonly string[] = []): Clip {
  const boxes = new Set(ids.filter((id) => own(doc.boxes, id)));
  const nodes = Object.values(doc.nodes).filter((node) => ids.includes(node.id) || boxes.has(node.at.box ?? ""));
  const inside = new Set([...boxes, ...nodes.map((node) => node.id)]);
  return cloneJson({
    boxes: [...boxes].map((id) => doc.boxes[id] as CanvasBox),
    nodes: nodes.map((node) =>
      contentOf(boxes.has(node.at.box ?? "") ? node : { ...node, at: { box: null, ...origin(doc, node.at), by: node.at.by } })),
    edges: Object.values(doc.edges).filter((edge) =>
      inside.has(edge.from.id) && inside.has(edge.to.id) && !derivedEdges.includes(edge.type)),
  });
}

/** The smallest size that holds a box's title and nodes. */
export function contentSize(doc: CanvasDocument, boxId: string, sizeOf: (node: CanvasNode) => Size): Size {
  const titleWidth = Math.min(1000, textWidth((doc.boxes[boxId] as CanvasBox).title) + 2 * BOX_PAD);
  const rects = nodesIn(doc, boxId).map((node) => ({ x: node.at.x, y: node.at.y, ...sizeOf(node) }));
  const bounds = boundsOf(rects);
  if (!bounds) return { w: Math.max(EMPTY_BOX.w, titleWidth), h: EMPTY_BOX.h };
  return {
    w: Math.max(titleWidth, Math.round(bounds.x + bounds.w + BOX_PAD)),
    h: Math.max(BOX_TOP + BOX_PAD, Math.round(bounds.y + bounds.h + BOX_PAD)),
  };
}

export const readOnly = (id: string, what: string): Omit<CanvasError, "op"> =>
  ({ code: "read_only", id, message: `${what}是只读的` });

/** Which read-only object stands in the way of a change, judged by the state before it. */
export function lockedBy(
  doc: CanvasDocument,
  before: ReadonlyMap<string, { kind: ObjectKind; value: AnyObject | undefined }>,
  kind: ObjectKind, old: AnyObject | undefined, now: AnyObject | undefined, fields: readonly { path: string }[],
): Omit<CanvasError, "op"> | undefined {
  const isLocked = (id: string | null): boolean => {
    if (id === null) return false;
    const previous = before.get(id);
    const box = previous ? previous.value : own(doc.boxes, id);
    return (box as CanvasBox | undefined)?.readonly === true;
  };
  if (kind === "node" || kind === "box") {
    const self = old as CanvasNode | CanvasBox | undefined;
    if (self?.readonly && (!now || fields.some((field) => field.path !== "readonly"))) {
      return readOnly(self.id, `${KIND_NAME[kind]} ${self.id} `);
    }
  }
  const homes = (object: AnyObject | undefined): (string | null)[] => {
    if (!object) return [];
    if (kind === "node") return [(object as CanvasNode).at.box];
    if (kind !== "edge") return [];
    // An edge belongs to a box when both its ends do.
    const [a, b] = [(object as CanvasEdge).from.id, (object as CanvasEdge).to.id].map((id) => {
      const node = (before.get(id)?.value ?? own(doc.nodes, id)) as CanvasNode | undefined;
      return node?.at?.box ?? null;
    });
    return a === b ? [a ?? null] : [];
  };
  const box = [...homes(old), ...homes(now)].find(isLocked);
  return box ? readOnly(box, `盒子 ${box} `) : undefined;
}

function setFlag<K extends string>(target: { [key in K]?: boolean }, key: K, value: boolean | undefined): void {
  if (value) target[key] = true;
  else delete target[key];
}

function titleOf(object: AnyObject): string {
  if ("title" in object) return object.title;
  if ("label" in object) return object.label;
  return object.text;
}

const roundSize = (size: Size): Size => ({ w: Math.round(size.w), h: Math.round(size.h) });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function closest(name: string, options: string[]): string[] {
  const query = name.toLowerCase().replaceAll(/[^a-z]/g, "");
  return options
    .map((option) => ({ option, score: editDistance(query, option.toLowerCase()) }))
    .filter(({ option, score }) => score <= Math.max(2, option.length / 3))
    .sort((a, b) => a.score - b.score)
    .slice(0, 3)
    .map(({ option }) => option);
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 12) return Infinity;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        (row[j] as number) + 1,
        (next[j - 1] as number) + 1,
        (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length] as number;
}
