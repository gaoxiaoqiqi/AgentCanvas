import { cloneJson } from "./json.ts";
import { assertSchema, exampleOf, validate } from "./schema.ts";
import type { CanvasNode, JsonObject, NodeContext, NodeSummary, NodeType, Size } from "./types.ts";

/** Checks a node type once, so that mistakes show up at start and not while someone is working. */
export function defineNode<Data extends object = JsonObject>(definition: NodeType<Data>): NodeType<Data> {
  const { type, title, size } = definition;
  if (typeof type !== "string" || !/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(type)) {
    throw new TypeError(`节点类型名不合法：${JSON.stringify(type)}`);
  }
  const at = `节点类型 "${type}"`;
  if (typeof title !== "string" || title === "") throw new TypeError(`${at} 缺少 title`);
  if (typeof definition.describe !== "function") throw new TypeError(`${at} 缺少 describe`);
  if (typeof definition.summary !== "function") throw new TypeError(`${at} 缺少 summary`);
  for (const key of ["default", "min", "max"] as const) {
    const value = size?.[key];
    if (value === undefined && key !== "default") continue;
    if (!value || !(value.w > 0) || !(value.h > 0)) throw new TypeError(`${at} 的 size.${key} 不合法`);
  }
  try {
    assertSchema(definition.schema);
  } catch (error) {
    throw new TypeError(`${at}：${(error as Error).message}`);
  }
  if (definition.example !== undefined) {
    const issue = validate(definition.schema, definition.example)[0];
    if (issue) throw new TypeError(`${at} 的 example 不符合 schema：${issue.path || "data"} ${issue.message}`);
  }
  return definition;
}

/** Copies, so that a type's own code can never change the document. */
export function contextOf(node: CanvasNode): NodeContext {
  return node.computed ? { computed: cloneJson(node.computed) } : {};
}

/** Estimated pixels at 14px type: full-width characters are square, others about half as wide. */
export function textWidth(text: string): number {
  let width = 0;
  for (const char of text) width += (char.codePointAt(0) as number) > 0x2e7f ? 14 : 7.7;
  return Math.ceil(width);
}

/** Node types by name. Everything a type's own code does wrong is contained here. */
export class NodeTypes {
  readonly #types = new Map<string, NodeType<object>>();
  /** Nodes are never changed in place, so an estimate holds for as long as the object exists. */
  readonly #natural = new WeakMap<CanvasNode, { size: Size; estimated: boolean }>();

  constructor(types: readonly NodeType<object>[]) {
    for (const type of types) {
      defineNode(type);
      if (this.#types.has(type.type)) throw new TypeError(`节点类型 "${type.type}" 注册了两次`);
      this.#types.set(type.type, type);
    }
  }

  get(type: string): NodeType<object> | undefined {
    return this.#types.get(type);
  }

  names(): string[] {
    return [...this.#types.keys()];
  }

  list(): NodeType<object>[] {
    return [...this.#types.values()];
  }

  example(type: NodeType<object>): JsonObject {
    return (type.example ?? exampleOf(type.schema)) as JsonObject;
  }

  describe(node: CanvasNode, budget: number): string {
    const type = this.get(node.type);
    if (!type) return "（这个节点类型没有注册，无法描述）";
    try {
      return String(type.describe(cloneJson(node.data), { ...contextOf(node), budget }));
    } catch (error) {
      return `（描述出错：${messageOf(error)}）`;
    }
  }

  summary(node: CanvasNode): NodeSummary {
    try {
      const summary = this.get(node.type)?.summary(cloneJson(node.data), contextOf(node)) ?? {};
      return { ...summary, lines: (summary.lines ?? []).slice(0, 4) };
    } catch (error) {
      return { lines: [`摘要出错：${messageOf(error)}`] };
    }
  }

  /** The parts edges may attach to, or undefined when the type has none or cannot tell. */
  items(node: CanvasNode): { id: string; label?: string }[] | undefined {
    try {
      return this.get(node.type)?.items?.(cloneJson(node.data), contextOf(node));
    } catch {
      return undefined;
    }
  }

  /** The size the content wants, ignoring a size chosen by hand. */
  natural(node: CanvasNode): { size: Size; estimated: boolean } {
    if (node.measured) return { size: node.measured, estimated: false };
    const known = this.#natural.get(node);
    if (known) return known;
    const result = { size: this.#estimate(node), estimated: true };
    this.#natural.set(node, result);
    return result;
  }

  #estimate(node: CanvasNode): Size {
    const type = this.get(node.type);
    if (!type) return { w: 240, h: 120 };
    let size = type.size.default;
    try {
      const estimate = type.size.estimate?.(cloneJson(node.data), contextOf(node));
      if (estimate && estimate.w > 0 && estimate.h > 0) size = estimate;
    } catch {
      // Keep the default.
    }
    return this.clamp(node.type, size);
  }

  /** Requirement 4.6: chosen by hand, then measured, then estimated. */
  size(node: CanvasNode): { size: Size; estimated: boolean } {
    return node.size ? { size: node.size, estimated: false } : this.natural(node);
  }

  clamp(typeName: string, size: Size): Size {
    const { min, max } = this.get(typeName)?.size ?? {};
    const fit = (value: number, low = 1, high = Infinity) => Math.round(Math.min(Math.max(value, low), high));
    return { w: fit(size.w, min?.w, max?.w), h: fit(size.h, min?.h, max?.h) };
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
