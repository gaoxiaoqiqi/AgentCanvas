import { equalJson, isObject, joinPath, own } from "./json.ts";
import type { Json, Schema, SchemaType } from "./types.ts";

export interface SchemaIssue {
  path: string;
  message: string;
  allowed?: string[];
}

const KEYWORDS = new Set([
  "type", "title", "description", "default", "examples", "enum", "const", "properties", "required",
  "additionalProperties", "items", "minItems", "maxItems", "minLength", "maxLength", "pattern",
  "minimum", "maximum", "anyOf", "$ref", "$defs",
]);
const TYPES: SchemaType[] = ["null", "boolean", "integer", "number", "string", "array", "object"];

/** Refuses schemas this validator would only half understand. */
export function assertSchema(schema: unknown, root: Schema = schema as Schema, path = "schema"): void {
  if (!isObject(schema)) throw new TypeError(`${path} 必须是对象`);
  for (const key of Object.keys(schema)) {
    if (!KEYWORDS.has(key)) {
      throw new TypeError(`${path} 用了不支持的关键字 "${key}"；支持：${[...KEYWORDS].join("、")}`);
    }
  }
  const s = schema as Schema;
  for (const type of typesOf(s)) {
    if (!TYPES.includes(type)) throw new TypeError(`${path}.type 不认识 "${String(type)}"`);
  }
  if (s.pattern !== undefined) new RegExp(s.pattern, "u");
  if (s.$ref !== undefined) resolve(s, root);
  for (const group of ["properties", "$defs"] as const) {
    for (const [key, child] of Object.entries(s[group] ?? {})) {
      assertSchema(child, root, `${path}.${group}.${key}`);
    }
  }
  if (s.items !== undefined) assertSchema(s.items, root, `${path}.items`);
  if (typeof s.additionalProperties === "object") {
    assertSchema(s.additionalProperties, root, `${path}.additionalProperties`);
  }
  s.anyOf?.forEach((child, i) => assertSchema(child, root, `${path}.anyOf.${i}`));
}

function typesOf(schema: Schema): SchemaType[] {
  if (schema.type === undefined) return [];
  return Array.isArray(schema.type) ? schema.type : [schema.type];
}

function resolve(schema: Schema, root: Schema): Schema {
  let current = schema;
  for (let hops = 0; current.$ref !== undefined; hops++) {
    const name = /^#\/\$defs\/([^/]+)$/.exec(current.$ref)?.[1];
    const target = name === undefined ? undefined : own(root.$defs ?? {}, name);
    if (!target) throw new TypeError(`找不到 ${current.$ref}；只支持 #/$defs/名称`);
    if (hops > 32) throw new TypeError(`${schema.$ref} 循环引用自己`);
    current = target;
  }
  return current;
}

function typeOf(value: unknown): SchemaType {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value as SchemaType;
}

export function validate(schema: Schema, value: unknown): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  check(schema, value, "", schema, issues, 0);
  return issues;
}

function check(raw: Schema, value: unknown, path: string, root: Schema, out: SchemaIssue[], depth: number): void {
  if (depth > 200) throw new TypeError("schema 的 anyOf 或 $ref 循环引用自己");
  const schema = resolve(raw, root);
  const fail = (message: string, allowed?: string[]) =>
    out.push(allowed ? { path, message, allowed } : { path, message });

  const types = typesOf(schema);
  const actual = typeOf(value);
  const matches = (type: SchemaType) =>
    type === actual || (type === "integer" && actual === "number" && Number.isInteger(value));
  if (types.length > 0 && !types.some(matches)) {
    fail(`应为 ${types.join(" 或 ")}，实际是 ${actual}`, types);
    return;
  }
  if (schema.enum && !schema.enum.some((option) => equalJson(option, value))) {
    const allowed = schema.enum.map((option) => JSON.stringify(option));
    fail(`只能是 ${allowed.join("、")}`, allowed);
  }
  if (schema.const !== undefined && !equalJson(schema.const, value)) {
    fail(`只能是 ${JSON.stringify(schema.const)}`, [JSON.stringify(schema.const)]);
  }
  if (typeof value === "string") {
    if (value.length < (schema.minLength ?? 0)) fail(`至少 ${schema.minLength} 个字符`);
    if (value.length > (schema.maxLength ?? Infinity)) fail(`最多 ${schema.maxLength} 个字符，实际 ${value.length}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) {
      fail(`不符合格式 ${schema.pattern}`);
    }
  }
  if (typeof value === "number") {
    if (value < (schema.minimum ?? -Infinity)) fail(`不能小于 ${schema.minimum}`);
    if (value > (schema.maximum ?? Infinity)) fail(`不能大于 ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0)) fail(`至少 ${schema.minItems} 项`);
    if (value.length > (schema.maxItems ?? Infinity)) fail(`最多 ${schema.maxItems} 项，实际 ${value.length}`);
    if (schema.items) {
      const items = schema.items;
      value.forEach((item, i) => check(items, item, joinPath(path, String(i)), root, out, depth + 1));
    }
  }
  if (isObject(value)) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key) || value[key] === undefined) {
        out.push({ path: joinPath(path, key), message: "缺少这个字段" });
      }
    }
    const known = schema.properties ?? {};
    for (const key of Object.keys(value)) {
      if (value[key] === undefined) continue;
      const child = own(known, key);
      if (child) check(child, value[key], joinPath(path, key), root, out, depth + 1);
      else if (schema.additionalProperties === false) {
        const allowed = Object.keys(known);
        out.push({ path: joinPath(path, key), message: `没有这个字段；可用：${allowed.join("、") || "无"}`, allowed });
      } else if (typeof schema.additionalProperties === "object") {
        check(schema.additionalProperties, value[key], joinPath(path, key), root, out, depth + 1);
      }
    }
  }
  if (schema.anyOf) {
    const attempts = schema.anyOf.map((option) => {
      const issues: SchemaIssue[] = [];
      check(option, value, path, root, issues, depth + 1);
      return issues;
    });
    if (!attempts.some((issues) => issues.length === 0)) {
      // Report the closest option instead of every way of being wrong.
      out.push(...(attempts.sort((a, b) => a.length - b.length)[0] ?? []));
    }
  }
}

/** A small valid value, for types that give no example of their own. */
export function exampleOf(raw: Schema, root: Schema = raw, depth = 0): Json {
  const schema = resolve(raw, root);
  if (schema.examples?.[0] !== undefined) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.[0] !== undefined) return schema.enum[0];
  if (schema.anyOf?.[0]) return exampleOf(schema.anyOf[0], root, depth + 1);
  switch (typesOf(schema)[0] ?? (schema.properties ? "object" : "null")) {
    case "boolean":
      return false;
    case "integer":
    case "number":
      return Math.max(0, schema.minimum ?? 0) <= (schema.maximum ?? Infinity)
        ? Math.max(0, schema.minimum ?? 0)
        : (schema.maximum ?? 0);
    case "string":
      return "文字".padEnd(schema.minLength ?? 0, "字").slice(0, schema.maxLength);
    case "array":
      return schema.items && depth < 6 ? [exampleOf(schema.items, root, depth + 1)] : [];
    case "object": {
      const value: { [key: string]: Json } = {};
      for (const [key, child] of Object.entries(schema.properties ?? {})) {
        if (depth < 6 || schema.required?.includes(key)) value[key] = exampleOf(child, root, depth + 1);
      }
      return value;
    }
    default:
      return null;
  }
}
