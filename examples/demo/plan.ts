// What is on the canvas: three kinds of cards and a small plan made of them.
import { apply, createDocument, defineNode } from "../../src/core/index.ts";
import type { CanvasDocument } from "../../src/core/index.ts";

export interface Note { text?: string }
export interface Todo { items?: Record<string, { order: string; text: string; done?: boolean }> }
export interface Scores { rows?: Record<string, { order: string; name: string; time?: number; cost?: number; fun?: number }> }

const inOrder = <T extends { order: string }>(rows: Record<string, T> | undefined): [string, T][] =>
  Object.entries(rows ?? {}).sort(([, a], [, b]) => (a.order < b.order ? -1 : 1));
export const total = (row: { time?: number; cost?: number; fun?: number }): number => (row.time ?? 0) + (row.cost ?? 0) + (row.fun ?? 0);
export { inOrder };

const score = { type: "integer", minimum: 0, maximum: 5 } as const;
export const note = defineNode<Note>({
  type: "note", title: "便签", description: "一段文字",
  schema: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false },
  describe: (data) => data.text ?? "", summary: (data) => ({ lines: (data.text ?? "").split("\n") }),
  size: { default: { w: 260, h: 160 }, min: { w: 180, h: 110 } },
});
export const todo = defineNode<Todo>({
  type: "todo", title: "清单", description: "可以勾选的事项",
  schema: {
    type: "object", additionalProperties: false,
    properties: { items: { type: "object", additionalProperties: {
      type: "object", required: ["order", "text"], additionalProperties: false,
      properties: { order: { type: "string" }, text: { type: "string" }, done: { type: "boolean" } },
    } } },
  },
  example: { items: { i1: { order: "a", text: "订票" } } },
  describe: (data) => inOrder(data.items).map(([id, item]) => `${item.done ? "[x]" : "[ ]"} ${id} ${item.text}`).join("\n"),
  summary: (data) => {
    const items = inOrder(data.items);
    return { lines: items.map(([, item]) => `${item.done ? "✓" : "○"} ${item.text}`), status: `完成 ${items.filter(([, i]) => i.done).length}/${items.length}` };
  },
  items: (data) => inOrder(data.items).map(([id, item]) => ({ id, label: item.text })),
  size: { default: { w: 260, h: 200 }, min: { w: 200, h: 120 }, estimate: (data) => ({ w: 260, h: 90 + Object.keys(data.items ?? {}).length * 28 }) },
});
export const scores = defineNode<Scores>({
  type: "scores", title: "打分表", description: "给几个方案按时间、花费、有趣各打 0 到 5 分",
  schema: {
    type: "object", additionalProperties: false,
    properties: { rows: { type: "object", additionalProperties: {
      type: "object", required: ["order", "name"], additionalProperties: false,
      properties: { order: { type: "string" }, name: { type: "string" }, time: score, cost: score, fun: score },
    } } },
  },
  example: { rows: { r1: { order: "a", name: "方案一", time: 3, cost: 4, fun: 5 } } },
  describe: (data) => inOrder(data.rows).map(([id, r]) => `${id} ${r.name}：时间 ${r.time ?? "—"}，花费 ${r.cost ?? "—"}，有趣 ${r.fun ?? "—"}，合计 ${total(r)}`).join("\n"),
  summary: (data) => ({ lines: inOrder(data.rows).map(([, r]) => `${r.name}　${total(r)} 分`) }),
  items: (data) => inOrder(data.rows).map(([id, row]) => ({ id, label: row.name })),
  size: { default: { w: 380, h: 220 }, min: { w: 340, h: 140 }, estimate: (data) => ({ w: 380, h: 100 + Object.keys(data.rows ?? {}).length * 32 }) },
});
/** A question with a yes and a no. It has a shape of its own; see `drawGate` in main.tsx. */
export const gate = defineNode<{ text?: string }>({
  type: "gate", title: "判断", description: "一个是或否的问题，标题就是问题",
  schema: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false },
  describe: () => "", summary: () => ({}),
  size: { default: { w: 200, h: 120 }, min: { w: 120, h: 80 } },
});
export const types = [note, todo, scores, gate];

export function start(): CanvasDocument {
  const result = apply(createDocument({ id: "demo", title: "周末去哪儿" }), {
    actor: { kind: "user", id: "me" },
    ops: [
      { op: "addBox", id: "facts", title: "已知条件" },
      { op: "addNode", type: "note", id: "who", box: "facts", title: "谁去", data: { text: "四个人，其中一个孩子" } },
      { op: "addNode", type: "note", id: "budget", place: { after: "who" }, title: "预算", data: { text: "每人不超过 300 元\n不住宿" } },
      { op: "addNode", type: "note", id: "wishes", place: { below: "who" }, title: "想要什么", data: { text: "少走路，有吃的，下雨也能去" } },
      { op: "addBox", id: "compare", title: "比较", place: { after: "facts" } },
      { op: "addNode", type: "scores", id: "options", box: "compare", title: "三个去处", data: { rows: {
        lake: { order: "a", name: "湖边野餐", time: 4, cost: 5, fun: 3 }, museum: { order: "b", name: "科技馆", time: 3, cost: 4, fun: 4 }, hill: { order: "c", name: "爬山", time: 2, cost: 5, fun: 3 },
      } } },
      { op: "addNode", type: "note", id: "weather", place: { below: "options" }, title: "天气", data: { text: "周六有雨，周日转晴" } },
      { op: "addBox", id: "result", title: "决定", place: { after: "compare" } },
      { op: "addNode", type: "note", id: "decision", box: "result", title: "结论", data: { text: "周六去科技馆" } },
      { op: "addNode", type: "gate", id: "rain", place: { below: "weather" }, title: "会下雨吗？" },
      { op: "addNode", type: "todo", id: "prepare", place: { below: "decision" }, title: "出发前", data: { items: {
        t1: { order: "a", text: "买门票", done: true }, t2: { order: "b", text: "查地铁末班车" }, t3: { order: "c", text: "带雨伞" },
      } } },
      { op: "addEdge", from: "budget", to: "options", label: "限制花费" },
      { op: "addEdge", from: "wishes", to: "options" },
      { op: "addEdge", from: "options", to: "decision", label: "选最高分" },
      { op: "addEdge", from: "weather", to: "rain", type: "hint" },
      { op: "addEdge", from: "rain", to: "decision", label: "会" },
      { op: "addEdge", from: "decision", to: "prepare" },
    ],
  }, { types });
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.document;
}
