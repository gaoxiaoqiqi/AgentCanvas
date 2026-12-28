import { cloneJson, diffObjects, equalJson, fieldChange, getPath, isObject, own, withPath } from "./json.ts";
import type { FieldChange } from "./json.ts";
import type {
  Actor, CanvasDocument, CanvasEdge, CanvasNode, CanvasObject, Edit, Json, JsonObject, ObjectByKind,
  ObjectKind, Point,
} from "./types.ts";

export const KINDS: readonly ObjectKind[] = ["box", "node", "edge", "note"];
export const COLLECTION = { box: "boxes", node: "nodes", edge: "edges", note: "notes" } as const;
export const PREFIX: Record<ObjectKind, string> = { box: "b", node: "n", edge: "e", note: "m" };
const ID_PATTERN = /^[\p{L}_][\p{L}\p{N}_-]{0,63}$/u;

/** Letters of any script. Names every object already has, such as `constructor`, are refused. */
export const isValidId = (id: string): boolean => ID_PATTERN.test(id) && !(id in Object.prototype);

export function createDocument(options: { id: string; title?: string }): CanvasDocument {
  return {
    format: "agentcanvas",
    formatVersion: 1,
    id: options.id,
    title: options.title ?? "",
    version: 0,
    boxes: {},
    nodes: {},
    edges: {},
    notes: {},
    ids: { next: { box: 1, node: 1, edge: 1, note: 1 }, retired: {} },
  };
}

export class DocumentError extends Error {
  readonly code: "unsupported_version" | "invalid_document";
  constructor(code: "unsupported_version" | "invalid_document", message: string) {
    super(message);
    this.name = "DocumentError";
    this.code = code;
  }
}

/** Reads a stored document. Rejects unknown versions and anything whose references do not hold. */
export function openDocument(json: unknown): CanvasDocument {
  assertVersion(json);
  const doc = cloneJson(json) as CanvasDocument;
  const bad = (message: string): never => {
    throw new DocumentError("invalid_document", message);
  };
  if (typeof doc.id !== "string" || typeof doc.title !== "string") bad("缺少 id 或 title");
  if (!Number.isInteger(doc.version) || doc.version < 0) bad("version 不合法");
  if (!isObject(doc.ids?.next) || !isObject(doc.ids.retired)) bad("缺少 ids");
  const seen = new Set<string>();
  for (const kind of KINDS) {
    if (!Number.isInteger(doc.ids.next[kind])) bad(`ids.next.${kind} 不合法`);
    const records: unknown = doc[COLLECTION[kind]];
    if (!isObject(records)) bad(`缺少 ${COLLECTION[kind]}`);
    for (const [id, value] of Object.entries(records as Record<string, unknown>)) {
      if (!isObject(value) || value["id"] !== id || !isValidId(id)) bad(`${kind} "${id}" 的标识不合法`);
      if (seen.has(id)) bad(`标识 "${id}" 出现了两次`);
      seen.add(id);
      const problem = shapeProblem(kind, value as unknown as CanvasObject);
      if (problem) bad(`${kind} "${id}"：${problem}`);
    }
  }
  const dangling = findDangling(doc);
  if (dangling) bad(dangling);
  return doc;
}

export function assertVersion(json: unknown): asserts json is CanvasDocument {
  if (!isObject(json) || json["format"] !== "agentcanvas") {
    throw new DocumentError("invalid_document", "不是 AgentCanvas 文档");
  }
  if (json["formatVersion"] !== 1) {
    throw new DocumentError(
      "unsupported_version",
      `不认识文档格式版本 ${JSON.stringify(json["formatVersion"])}，这个版本的库只支持 1`,
    );
  }
}

export function shapeProblem(kind: ObjectKind, value: CanvasObject): string | undefined {
  const object = value as unknown as Record<string, unknown>;
  const text = (key: string) => typeof object[key] === "string";
  const numbers = (key: string, ...fields: string[]) => {
    const part = object[key];
    return isObject(part) && fields.every((field) => typeof part[field] === "number");
  };
  const placed = () => {
    const at = object["at"];
    return numbers("at", "x", "y") && isObject(at) && (at["box"] === null || typeof at["box"] === "string");
  };
  switch (kind) {
    case "box":
      return text("title") && placed() && numbers("size", "w", "h") ? undefined : "字段不完整";
    case "node":
      return text("type") && text("title") && isObject(object["data"]) && placed() ? undefined : "字段不完整";
    case "edge": {
      const ends = [object["from"], object["to"]];
      const good = ends.every((end) => isObject(end) && typeof end["id"] === "string");
      return text("type") && text("label") && good ? undefined : "字段不完整";
    }
    case "note":
      return text("on") && text("text") && isObject(object["author"]) ? undefined : "字段不完整";
  }
}

/** The first reference that points nowhere, as text. */
export function findDangling(doc: CanvasDocument): string | undefined {
  for (const node of Object.values(doc.nodes)) {
    if (node.at.box !== null && !own(doc.boxes, node.at.box)) return `节点 ${node.id} 所在的盒子 ${node.at.box} 不存在`;
  }
  for (const edge of Object.values(doc.edges)) {
    for (const end of [edge.from, edge.to]) {
      if (!canHoldEdge(doc, end.id)) return `连线 ${edge.id} 的端点 ${end.id} 不存在`;
    }
  }
  for (const note of Object.values(doc.notes)) {
    if (!canHoldNote(doc, note.on)) return `批注 ${note.id} 所在的对象 ${note.on} 不存在`;
    if (note.replyTo !== undefined && !own(doc.notes, note.replyTo)) return `批注 ${note.id} 回复的 ${note.replyTo} 不存在`;
  }
  return undefined;
}

export const canHoldEdge = (doc: CanvasDocument, id: string): boolean =>
  own(doc.nodes, id) !== undefined || own(doc.boxes, id) !== undefined;
export const canHoldNote = (doc: CanvasDocument, id: string): boolean =>
  canHoldEdge(doc, id) || own(doc.edges, id) !== undefined;

export function kindOf(doc: CanvasDocument, id: string): ObjectKind | undefined {
  return KINDS.find((kind) => own<CanvasObject>(doc[COLLECTION[kind]], id) !== undefined);
}

export function getObject<K extends ObjectKind>(doc: CanvasDocument, kind: K, id: string): ObjectByKind[K] | undefined {
  return own(doc[COLLECTION[kind]] as Record<string, CanvasObject>, id) as ObjectByKind[K] | undefined;
}

export function nodesIn(doc: CanvasDocument, box: string | null): CanvasNode[] {
  const found: CanvasNode[] = [];
  for (const id in doc.nodes) {
    const node = doc.nodes[id] as CanvasNode;
    if (node.at.box === box) found.push(node);
  }
  return found;
}

export function edgesOf(doc: CanvasDocument, id: string): CanvasEdge[] {
  return Object.values(doc.edges).filter((edge) => edge.from.id === id || edge.to.id === id);
}

/** Canvas coordinates of an object's top-left corner. */
export function origin(doc: CanvasDocument, at: { box: string | null } & Point): Point {
  const box = at.box === null ? undefined : own(doc.boxes, at.box);
  return box ? { x: box.at.x + at.x, y: box.at.y + at.y } : { x: at.x, y: at.y };
}

export const actorKey = (actor: Actor): string => `${actor.kind}:${actor.id}`;
export const sameActor = (a: Actor, b: Actor): boolean => a.kind === b.kind && a.id === b.id;

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

const NOT_CONTENT = new Set(["measured", "computed"]);

/** The object without what the interface measured or the data source worked out. */
export function contentOf<T extends CanvasObject>(object: T): T {
  if (!("measured" in object) && !("computed" in object)) return object;
  const { measured: _m, computed: _c, ...content } = object as CanvasNode;
  return content as unknown as T;
}

/** Fields read and written as one value. Only `data` is compared key by key. */
export function diffObject(before: CanvasObject, after: CanvasObject): FieldChange[] {
  const a = before as unknown as JsonObject;
  const b = after as unknown as JsonObject;
  const changes: FieldChange[] = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (NOT_CONTENT.has(key) || a[key] === b[key]) continue;
    if (key === "data") diffObjects(a[key] as JsonObject, b[key] as JsonObject, key, changes);
    else if (!equalJson(a[key], b[key])) changes.push(fieldChange(key, a[key], b[key]));
  }
  return changes;
}

/**
 * Everything that differs between two documents, except version, ids, measured sizes and computed
 * values. Edges of the given derived types are left out as well.
 */
export function diffDocuments(
  before: CanvasDocument,
  after: CanvasDocument,
  derivedEdgeTypes: readonly string[] = [],
): Edit[] {
  const skip = (kind: ObjectKind, value: CanvasObject) =>
    kind === "edge" && derivedEdgeTypes.includes((value as CanvasEdge).type);
  const added: Edit[] = [];
  const set: Edit[] = [];
  const removed: Edit[] = [];
  for (const key of ["title", "readonly"] as const) {
    if (before[key] !== after[key]) {
      set.push({ op: "set", kind: "canvas", id: "canvas", ...fieldChange(key, before[key], after[key]) });
    }
  }
  for (const kind of KINDS) {
    const old = before[COLLECTION[kind]] as Record<string, CanvasObject>;
    const now = after[COLLECTION[kind]] as Record<string, CanvasObject>;
    if (old === now) continue;
    for (const [id, value] of Object.entries(now)) {
      if (skip(kind, value)) continue;
      const previous = own(old, id);
      if (!previous) added.push({ op: "add", kind, id, value: contentOf(value) });
      else if (previous !== value) {
        for (const change of diffObject(previous, value)) set.push({ op: "set", kind, id, ...change });
      }
    }
    for (const [id, value] of Object.entries(old)) {
      if (!own(now, id) && !skip(kind, value)) removed.unshift({ op: "remove", kind, id, value: contentOf(value) });
    }
  }
  return [...added, ...set, ...removed];
}

export function invertEdits(edits: readonly Edit[]): Edit[] {
  return [...edits].reverse().map((edit): Edit => {
    if (edit.op === "add") return { ...edit, op: "remove" };
    if (edit.op === "remove") return { ...edit, op: "add" };
    const { before, after, ...rest } = edit;
    return { ...rest, ...fieldChange(edit.path, after, before) };
  });
}

/**
 * Applies edits and returns a new document; the given one is untouched. Does not change the
 * version. Throws when an edit does not fit, which means it was made for another document.
 */
export function applyEdits(document: CanvasDocument, edits: readonly Edit[]): CanvasDocument {
  if (edits.length === 0) return document;
  const doc: CanvasDocument = { ...document };
  const copied = new Set<string>();
  const records = (kind: ObjectKind): Record<string, CanvasObject> => {
    const name = COLLECTION[kind];
    if (!copied.has(name)) {
      copied.add(name);
      (doc as unknown as Record<string, unknown>)[name] = { ...doc[name] };
    }
    return doc[name] as Record<string, CanvasObject>;
  };
  const next = { ...doc.ids.next };
  let retired = doc.ids.retired;
  for (const edit of edits) {
    if (edit.op === "set" && edit.kind === "canvas") {
      if (edit.path !== "title" && edit.path !== "readonly") throw new Error(`画布没有字段 ${edit.path}`);
      Object.assign(doc, { [edit.path]: edit.after });
      if (edit.after === undefined) delete doc[edit.path as "readonly"];
      continue;
    }
    const kind = edit.kind as ObjectKind;
    const all = records(kind);
    const current = own(all, edit.id);
    if (edit.op === "add") {
      if (kindOf(doc, edit.id)) throw new Error(`标识 ${edit.id} 已存在`);
      all[edit.id] = edit.value;
      const serial = serialOf(kind, edit.id);
      if (serial !== undefined && serial >= next[kind]) next[kind] = serial + 1;
      if (Object.hasOwn(retired, edit.id)) {
        const { [edit.id]: _, ...rest } = retired;
        retired = rest;
      }
    } else if (!current) {
      throw new Error(`${kind} ${edit.id} 不存在`);
    } else if (edit.op === "remove") {
      delete all[edit.id];
      if (kind === "node" || kind === "box") {
        // Ordinary edges are removed by edits of their own; what is left is derived.
        for (const edge of edgesOf(doc, edit.id)) delete records("edge")[edge.id];
      }
      // Generated ids are covered by the counter.
      if (serialOf(kind, edit.id) === undefined) retired = { ...retired, [edit.id]: true };
    } else {
      const updated = withPath(current, edit.path, edit.after);
      if (!updated) throw new Error(`${edit.id} 没有 ${edit.path} 的上一级`);
      all[edit.id] = updated;
    }
  }
  doc.ids = { next, retired };
  return doc;
}

/** The number in an id of the generated form, such as 12 in `n12`. */
function serialOf(kind: ObjectKind, id: string): number | undefined {
  const match = /^([a-z])([1-9]\d{0,8})$/.exec(id);
  return match && match[1] === PREFIX[kind] ? Number(match[2]) : undefined;
}

/** Whether an id is, or ever was, in use. */
export function idTaken(doc: CanvasDocument, id: string): boolean {
  if (kindOf(doc, id) || Object.hasOwn(doc.ids.retired, id)) return true;
  return KINDS.some((kind) => (serialOf(kind, id) ?? Infinity) < doc.ids.next[kind]);
}

export function nextId(doc: CanvasDocument, kind: ObjectKind): string {
  let serial = doc.ids.next[kind];
  while (idTaken(doc, `${PREFIX[kind]}${serial}`)) serial++;
  return `${PREFIX[kind]}${serial}`;
}

/** Records measured sizes. Not a change of content, so the version stays the same. */
export function withMeasured(doc: CanvasDocument, sizes: Record<string, { w: number; h: number }>): CanvasDocument {
  const nodes = { ...doc.nodes };
  let changed = false;
  for (const [id, { w, h }] of Object.entries(sizes)) {
    const node = own(nodes, id);
    if (!node || !(w > 0 && w < 1e6) || !(h > 0 && h < 1e6)) continue;
    if (node.measured?.w === w && node.measured.h === h) continue;
    nodes[id] = { ...node, measured: { w, h } };
    changed = true;
  }
  return changed ? { ...doc, nodes } : doc;
}

/** Replaces the computed values of some nodes; null clears them. The version stays the same. */
export function withComputed(doc: CanvasDocument, values: Record<string, JsonObject | null>): CanvasDocument {
  const nodes = { ...doc.nodes };
  for (const [id, value] of Object.entries(values)) {
    const node = own(nodes, id);
    if (!node) continue;
    const { computed: _, ...rest } = node;
    nodes[id] = value === null ? rest : { ...rest, computed: cloneJson(value) };
  }
  return { ...doc, nodes };
}

export function currentValue(doc: CanvasDocument, kind: ObjectKind | "canvas", id: string, path: string): Json | undefined {
  if (kind === "canvas") return (path === "title" ? doc.title : doc.readonly) as Json | undefined;
  const object = getObject(doc, kind, id);
  return object ? getPath(object, path) : undefined;
}
