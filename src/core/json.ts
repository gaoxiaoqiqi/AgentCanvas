import type { Json, JsonObject } from "./types.ts";

/** Own-property lookup. Ids and data keys come from outside, so `toString` must not be found. */
export function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export class JsonError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(message);
    this.path = path;
  }
}

const MAX_DEPTH = 64;

/** Deep copy that also proves the value is plain JSON. */
export function cloneJson<T>(value: T, path = "", depth = 0): T {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new JsonError(path, "不是有限的数字");
    return value;
  }
  if (depth > MAX_DEPTH) throw new JsonError(path, `嵌套超过 ${MAX_DEPTH} 层`);
  if (Array.isArray(value)) {
    return value.map((item, i) => cloneJson(item, joinPath(path, String(i)), depth + 1)) as T;
  }
  if (isObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (key === "__proto__") throw new JsonError(path, "不能使用键 __proto__");
      if (value[key] === undefined) continue;
      copy[key] = cloneJson(value[key], joinPath(path, key), depth + 1);
    }
    return copy as T;
  }
  throw new JsonError(path, "不是 JSON 数据");
}

export function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => equalJson(item, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a).filter((key) => a[key] !== undefined);
    const others = Object.keys(b).filter((key) => b[key] !== undefined);
    return (
      keys.length === others.length &&
      keys.every((key) => Object.hasOwn(b, key) && equalJson(a[key], b[key]))
    );
  }
  return false;
}

// --- paths -----------------------------------------------------------------

export function joinPath(parent: string, key: string): string {
  const escaped = key.replaceAll("~", "~0").replaceAll("/", "~1");
  return parent === "" ? escaped : `${parent}/${escaped}`;
}

export function splitPath(path: string): string[] {
  return path.split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** True when one path is the other or lies inside it. The empty path is the whole object. */
export function pathsOverlap(a: string, b: string): boolean {
  return a === "" || b === "" || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function getPath(root: unknown, path: string): Json | undefined {
  let value: unknown = root;
  if (path === "") return value as Json;
  for (const key of splitPath(path)) {
    if (!isObject(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value as Json | undefined;
}

/**
 * Copy of `root` with one value replaced, or removed when `value` is undefined.
 * Returns undefined when the parent does not exist.
 */
export function withPath<T extends object>(root: T, path: string, value: Json | undefined): T | undefined {
  const keys = splitPath(path);
  const copy = { ...root } as Record<string, unknown>;
  let parent = copy;
  for (const key of keys.slice(0, -1)) {
    const child = Object.hasOwn(parent, key) ? parent[key] : undefined;
    if (!isObject(child)) return undefined;
    const childCopy = { ...child };
    parent[key] = childCopy;
    parent = childCopy;
  }
  const last = keys[keys.length - 1] as string;
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return copy as T;
}

export interface FieldChange {
  path: string;
  before?: Json;
  after?: Json;
}

/** Differences between two objects, as deep as plain objects go. Arrays are single values. */
export function diffObjects(before: JsonObject, after: JsonObject, path: string, out: FieldChange[]): void {
  for (const key of Object.keys(before)) {
    diffValue(before[key], own(after, key), joinPath(path, key), out);
  }
  for (const key of Object.keys(after)) {
    if (!Object.hasOwn(before, key)) diffValue(undefined, after[key], joinPath(path, key), out);
  }
}

function diffValue(before: Json | undefined, after: Json | undefined, path: string, out: FieldChange[]) {
  if (before === after) return;
  if (isObject(before) && isObject(after)) {
    diffObjects(before as JsonObject, after as JsonObject, path, out);
  } else if (!equalJson(before, after)) {
    out.push(fieldChange(path, before, after));
  }
}

export function fieldChange(path: string, before: Json | undefined, after: Json | undefined): FieldChange {
  const change: FieldChange = { path };
  if (before !== undefined) change.before = before;
  if (after !== undefined) change.after = after;
  return change;
}

/** Text that is the same for equal values whatever their key order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** 53-bit non-cryptographic hash (cyrb53, public domain). Detects mistakes, not attacks. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Whether something is stored at this path, even if it is null. */
export const hasPath = (root: unknown, path: string): boolean => getPath(root, path) !== undefined;
