/** Plain JSON. Everything stored in a document or in a change is made of this. */
export type Json = null | boolean | number | string | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };

export type MaybePromise<T> = T | Promise<T>;

/** Who does something. `kind` and `id` together identify an actor; `name` is only for display. */
export interface Actor {
  kind: "user" | "agent";
  id: string;
  name?: string;
}

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

export type ObjectKind = "box" | "node" | "edge" | "note";

export interface Size {
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect extends Point, Size {}

/**
 * Where an object is. One value, always written as a whole, so that a box and the
 * coordinates inside it can never come from two different changes.
 * Inside a box, `x` and `y` are relative to the box; otherwise they are canvas coordinates.
 */
export interface Placement extends Point {
  box: string | null;
  /** "user": a person put it exactly here. Automatic arranging leaves it alone unless told otherwise. */
  by: "user" | "auto";
}

export interface CanvasNode {
  id: string;
  type: string;
  title: string;
  data: JsonObject;
  at: Placement;
  /** Set only when somebody chose a size. */
  size?: Size;
  /** Natural size measured by an open interface. Not content: no version, no history, no conflicts. */
  measured?: Size;
  /**
   * Values worked out by the data source, such as the result of a calculation. Like `measured`,
   * not content: operations cannot write it, and it is in no change, conflict, undo or copy.
   */
  computed?: JsonObject;
  readonly?: boolean;
}

export interface CanvasBox {
  id: string;
  title: string;
  at: Placement;
  size: Size & { by: "user" | "auto" };
  collapsed?: boolean;
  /** Nodes cannot be taken out of this box. */
  confine?: boolean;
  readonly?: boolean;
}

/** One end of an edge: a node, a box, or one item inside a node. */
export interface Endpoint {
  id: string;
  item?: string;
}

export interface CanvasEdge {
  id: string;
  type: string;
  label: string;
  from: Endpoint;
  to: Endpoint;
}

export interface CanvasNote {
  id: string;
  /** The box, node or edge the note is attached to. */
  on: string;
  text: string;
  author: Actor;
  createdAt: string;
  /** The first note of the thread this one answers. */
  replyTo?: string;
  resolved?: { by: Actor; at: string };
}

export interface ObjectByKind {
  box: CanvasBox;
  node: CanvasNode;
  edge: CanvasEdge;
  note: CanvasNote;
}

export type CanvasObject = ObjectByKind[ObjectKind];

export interface CanvasDocument {
  format: "agentcanvas";
  formatVersion: 1;
  id: string;
  title: string;
  version: number;
  readonly?: boolean;
  boxes: Record<string, CanvasBox>;
  nodes: Record<string, CanvasNode>;
  edges: Record<string, CanvasEdge>;
  notes: Record<string, CanvasNote>;
  /** What is needed to never hand out an id twice. */
  ids: { next: Record<ObjectKind, number>; retired: Record<string, true> };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

/**
 * The smallest unit of change. `path` is a field such as `title`, `at` or `data/rows/r1/score`:
 * object keys joined by `/`, with `~` and `/` inside a key written as `~0` and `~1`.
 * Arrays are written as a whole. A missing `before` or `after` means the field did not exist.
 */
export type Edit =
  | { op: "add"; kind: ObjectKind; id: string; value: CanvasObject }
  | { op: "remove"; kind: ObjectKind; id: string; value: CanvasObject }
  | { op: "set"; kind: ObjectKind | "canvas"; id: string; path: string; before?: Json; after?: Json };

export type ChangeKind = "edit" | "undo" | "redo" | "revert";

/** One accepted batch. Changes are never edited or deleted; undoing one adds another. */
export interface Change {
  id: string;
  /** The document version this change produced. */
  version: number;
  kind: ChangeKind;
  actor: Actor;
  /** ISO 8601. */
  at: string;
  reason?: string;
  /** For undo, redo and revert: the change it acts on. */
  target?: string;
  /** `false`: a change nobody can take back. Undo passes over it and revert refuses it. */
  undoable?: false;
  edits: Edit[];
  /** For undo, redo and revert: what was left as it is, and why. */
  skipped?: Skipped[];
  requestId?: string;
  /** Tells a repeated request from a different one that reuses its id. */
  requestHash?: string;
  /** Ids given to `$ref` names in the batch. */
  refs?: Record<string, string>;
}

export type SkipCode =
  | "changed_later" // somebody wrote this field afterwards
  | "in_use" // the object is new, but the other side already uses it
  | "object_gone"
  | "already_exists"
  | "endpoint_gone" // the other end of the edge no longer exists
  | "box_gone"
  | "read_only"
  | "denied" // the host refused this object
  | "kept"; // the caller chose to keep the current value

export interface Skipped {
  code: SkipCode;
  /** Object id, or `id:path` for one field. */
  key: string;
  kind: ObjectKind | "canvas";
  id: string;
  path?: string;
  message: string;
  by?: Actor;
  version?: number;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** Position by meaning. Each anchor is a node or a box; use exactly one. */
export interface Place {
  after?: string;
  before?: string;
  above?: string;
  below?: string;
  /** The nearest free spot. A node may name itself: "somewhere free, close to where you are". */
  near?: string;
}

interface Placing {
  place?: Place;
  /** Top-left corner in canvas coordinates. Agents need `allowCoordinates`. */
  position?: Point;
}

interface Creating {
  /** Optional id of your own. */
  id?: string;
  /** A name such as `$a`, usable instead of an id later in the same batch. */
  ref?: string;
}

/**
 * How `arrange` lays things out: along the edges from left to right (the default) or from top to
 * bottom, in a grid that takes no notice of the edges, or like a mind map, with the object everything
 * starts from in the middle and its branches on both sides.
 */
export type Layout = "right" | "down" | "grid" | "mind";

/** A detached copy of some objects, as produced by `copy`. */
export interface Clip {
  boxes: CanvasBox[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export type Operation =
  | { op: "updateCanvas"; title?: string; readonly?: boolean }
  | ({
      op: "addBox";
      title: string;
      size?: Size;
      collapsed?: boolean;
      confine?: boolean;
      readonly?: boolean;
    } & Creating &
      Placing)
  | {
      op: "updateBox";
      id: string;
      title?: string;
      collapsed?: boolean;
      confine?: boolean;
      readonly?: boolean;
    }
  | ({ op: "moveBox"; id: string } & Placing)
  | { op: "resizeBox"; id: string; size?: Size; fit?: true }
  | { op: "removeBox"; id: string; contents?: "keep" | "delete" }
  | ({
      op: "addNode";
      type: string;
      title?: string;
      data?: JsonObject;
      box?: string | null;
      size?: Size;
      readonly?: boolean;
    } & Creating &
      Placing)
  | {
      op: "updateNode";
      id: string;
      title?: string;
      /** Replaces these top-level keys of the data and leaves the others alone. */
      data?: JsonObject;
      /** Replaces single values deeper inside, keyed by path: `{ "rows/r1/score": 3 }`. */
      set?: JsonObject;
      /** Removes the values at these paths. */
      unset?: string[];
      readonly?: boolean;
    }
  | ({ op: "moveNode"; id: string; box?: string | null } & Placing)
  | { op: "resizeNode"; id: string; size?: Size; fit?: true }
  | { op: "removeNode"; id: string }
  | ({
      op: "addEdge";
      from: string | Endpoint;
      to: string | Endpoint;
      type?: string;
      label?: string;
    } & Creating)
  | {
      op: "updateEdge";
      id: string;
      from?: string | Endpoint;
      to?: string | Endpoint;
      type?: string;
      label?: string;
    }
  | { op: "removeEdge"; id: string }
  | ({ op: "addNote"; text: string; on?: string; replyTo?: string } & Creating)
  | { op: "updateNote"; id: string; text?: string; resolved?: boolean }
  | { op: "removeNote"; id: string }
  | { op: "arrange"; box?: string; all?: boolean; layout?: Layout }
  | ({ op: "duplicate"; ids: string[]; box?: string | null } & Placing)
  | ({ op: "paste"; clip: Clip; box?: string | null } & Placing);

export type OperationName = Operation["op"];

/**
 * An operation as it may arrive from outside. `base` overrides the request's `base` for this
 * operation alone, for an object that was read again more recently.
 */
export type SubmittedOperation = Operation & { base?: number };

export interface EditRequest {
  actor: Actor;
  ops: SubmittedOperation[];
  /**
   * The version the actor has seen. Agents must give it; anything somebody else wrote after it
   * is protected. Without it (users only) the operations simply take effect.
   */
  base?: number;
  reason?: string;
  /** Submitting the same request twice with the same id writes once. */
  requestId?: string;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ErrorCode =
  | "invalid_request"
  | "invalid_operation"
  | "invalid_data"
  | "unknown_type"
  | "not_found"
  | "wrong_kind"
  | "id_taken"
  | "invalid_id"
  | "coordinates_disabled"
  | "not_connectable"
  | "derived_edge"
  | "confined"
  | "read_only"
  | "denied"
  | "conflict"
  | "base_required"
  | "history_unavailable"
  | "request_id_reused"
  | "unsupported_version"
  | "change_not_found"
  | "not_allowed_to_revert"
  | "not_undoable"
  | "nothing_to_undo"
  | "rejected"
  | "busy";

export interface ConflictInfo {
  /** Object id, or `id:path` for one field. Also the key used in `resolve`. */
  key: string;
  why: "field_changed" | "object_changed" | "object_removed" | "anchor_moved" | "in_use" | "unavailable";
  kind: ObjectKind | "canvas";
  id: string;
  path?: string;
  /** The value now. Left out for positions, and when the object is gone. */
  current?: Json;
  /** The value that would have been written. */
  proposed?: Json;
  by?: Actor;
  at?: string;
  version?: number;
  /** For revert: whether `resolve` may choose "revert" here. */
  canOverwrite?: boolean;
}

export interface CanvasError {
  code: ErrorCode;
  message: string;
  /** Index of the operation in the batch. */
  op?: number;
  /** Field inside the operation, such as `data/budget`. */
  field?: string;
  id?: string;
  allowed?: string[];
  candidates?: { id: string; title: string }[];
  conflict?: ConflictInfo;
  /** For `rejected`: the code the data source gave. */
  sourceCode?: string;
}

export interface Notice {
  code: "placement_approximate" | "box_overlap" | "refs_missing";
  message: string;
  op?: number;
  ids: string[];
}

// ---------------------------------------------------------------------------
// Node types, checks, permissions
// ---------------------------------------------------------------------------

/** The supported part of JSON Schema. `defineNode` rejects any other keyword. */
export interface Schema {
  type?: SchemaType | SchemaType[];
  title?: string;
  description?: string;
  default?: Json;
  examples?: Json[];
  enum?: Json[];
  const?: Json;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  anyOf?: Schema[];
  $ref?: string;
  $defs?: Record<string, Schema>;
}

export type SchemaType = "null" | "boolean" | "integer" | "number" | "string" | "array" | "object";

export interface NodeSummary {
  title?: string;
  /** At most four lines are used. */
  lines?: string[];
  status?: string;
}

export interface NodeProblem {
  code?: string;
  message: string;
  severity?: Severity;
  fix?: Operation[];
}

/** What a node type's functions get besides the data. */
export interface NodeContext {
  /** The node's `computed` values, if the data source supplies any. */
  computed?: JsonObject;
}

export interface NodeType<Data extends object = JsonObject> {
  type: string;
  title: string;
  /** What this type is for, shown to agents choosing a type. */
  description?: string;
  schema: Schema;
  /** A valid `data` value shown to agents. Derived from the schema when left out. */
  example?: Data;
  /** Text for agents. `budget` is the number of characters worth writing. */
  describe(data: Data, context: NodeContext & { budget: number }): string;
  summary(data: Data, context: NodeContext): NodeSummary;
  size: {
    default: Size;
    min?: Size;
    max?: Size;
    /** A better guess than `default` for this data. */
    estimate?(data: Data, context: NodeContext): Size;
  };
  /** The parts of the node that edges can attach to. */
  items?(data: Data, context: NodeContext): { id: string; label?: string }[];
  check?(data: Data, context: NodeContext): NodeProblem[];
}

export type Severity = "error" | "warning" | "info";

export interface Problem {
  /** Layout codes are fixed; business checks bring their own. */
  code: string;
  source: "layout" | "data" | "business";
  severity: Severity;
  message: string;
  ids: string[];
  /** The result depends on at least one size nobody has measured. */
  estimated?: boolean;
  /** Operations that can be submitted as they are. */
  fix?: Operation[];
}

export interface BusinessCheck {
  name: string;
  run(document: CanvasDocument): Omit<Problem, "source">[];
}

export type PermissionAction = "create" | "update" | "move" | "resize" | "delete";

/** One question to the host: may this actor do this to this object? */
export interface PermissionRequest {
  actor: Actor;
  action: PermissionAction;
  /** What leads to it: an operation name, or undo, redo or revert. */
  via: OperationName | "undo" | "redo" | "revert";
  kind: ObjectKind | "canvas";
  id: string;
  nodeType?: string;
  edgeType?: string;
  /** The box the object is in now, and the one it would be in afterwards. */
  box?: string | null;
  toBox?: string | null;
  /** For updates: the paths that change. */
  fields?: string[];
  /** The object goes away only because something it hangs on is deleted. */
  cascade?: boolean;
  op?: number;
}

export type Decision = boolean | { allow: boolean; reason?: string };

export interface EdgeType {
  type: string;
  title?: string;
  description?: string;
  /**
   * Edges of this type are worked out by the data source. They are read, arranged and checked like
   * others, but operations cannot touch them, and they are in no change, conflict or undo.
   */
  derived?: boolean;
}

export interface CanvasConfig {
  // Node types differ in their data; the registry only ever passes a type its own data.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  types?: NodeType<any>[];
  /** When given, other edge types are rejected. */
  edgeTypes?: EdgeType[];
  /** Asked for every object an operation touches, on the side that executes. Default: allow. */
  authorize?(request: PermissionRequest): MaybePromise<Decision>;
  canConnect?(edge: { from: Endpoint; to: Endpoint; type: string }, document: CanvasDocument): Decision;
  /** Whether this actor may write coordinates. Default: users only. */
  allowCoordinates?(actor: Actor): boolean;
  /** Whether this actor may revert this change. Default: users any change, agents their own. */
  allowRevert?(actor: Actor, change: Change): Decision;
  checks?: BusinessCheck[];
  /** Supplies ids for new objects. Default: `n1`, `b1`, `e1`, `m1` and so on. */
  createId?(kind: ObjectKind): string;
  now?(): Date;
}
