// The kinds of nodes in the examples: what their data looks like, and how agents and the summary read it.
import { defineNode } from "../../src/core/index.ts";
import type { Schema } from "../../src/core/index.ts";

type Rows<T> = Record<string, T & { order: string }>;
export interface Note { text?: string }
export interface Todo { items?: Rows<{ text: string; done?: boolean }> }
export interface Scores { rows?: Rows<{ name: string; time?: number; cost?: number; fun?: number }> }
export interface Task { owner?: string; due?: string; status?: Status; text?: string }
export interface Budget { limit?: number; rows?: Rows<{ name: string; plan: number; spent?: number }> }
export type Status = "todo" | "doing" | "blocked" | "done";

export const STATUS: Record<Status, string> = { todo: "没开始", doing: "进行中", blocked: "卡住了", done: "完成" };
export const inOrder = <T extends { order: string }>(rows: Record<string, T> | undefined): [string, T][] =>
  Object.entries(rows ?? {}).sort(([, a], [, b]) => (a.order < b.order ? -1 : 1));
export const total = (row: { time?: number; cost?: number; fun?: number }): number => (row.time ?? 0) + (row.cost ?? 0) + (row.fun ?? 0);
export const sums = (data: Budget): { plan: number; spent: number } =>
  Object.values(data.rows ?? {}).reduce((sum, row) => ({ plan: sum.plan + row.plan, spent: sum.spent + (row.spent ?? 0) }), { plan: 0, spent: 0 });

const text = { type: "string" } as const;
const score = { type: "integer", minimum: 0, maximum: 5 } as const;
const money = { type: "number", minimum: 0 } as const;
const rows = (properties: Record<string, Schema>, required: string[]): Schema => ({
  type: "object", additionalProperties: { type: "object", required: ["order", ...required], additionalProperties: false, properties: { order: text, ...properties } },
});

const note = defineNode<Note>({
  type: "note", title: "便签", description: "一段文字",
  schema: { type: "object", properties: { text }, additionalProperties: false },
  describe: (data) => data.text ?? "", summary: (data) => ({ lines: (data.text ?? "").split("\n") }),
  size: { default: { w: 260, h: 160 }, min: { w: 180, h: 110 } },
});
const todo = defineNode<Todo>({
  type: "todo", title: "清单", description: "可以勾选的事项",
  schema: { type: "object", additionalProperties: false, properties: { items: rows({ text, done: { type: "boolean" } }, ["text"]) } },
  example: { items: { i1: { order: "a", text: "订票" } } },
  describe: (data) => inOrder(data.items).map(([id, item]) => `${item.done ? "[x]" : "[ ]"} ${id} ${item.text}`).join("\n"),
  summary: (data) => {
    const items = inOrder(data.items);
    return { lines: items.map(([, item]) => `${item.done ? "✓" : "○"} ${item.text}`), status: `完成 ${items.filter(([, i]) => i.done).length}/${items.length}` };
  },
  items: (data) => inOrder(data.items).map(([id, item]) => ({ id, label: item.text })),
  size: { default: { w: 260, h: 200 }, min: { w: 200, h: 120 }, estimate: (data) => ({ w: 260, h: 90 + Object.keys(data.items ?? {}).length * 28 }) },
});
const task = defineNode<Task>({
  type: "task", title: "任务", description: "一件要有人做的事：谁、什么时候、做到哪了",
  schema: { type: "object", additionalProperties: false, properties: { owner: text, due: text, text, status: { enum: ["todo", "doing", "blocked", "done"] } } },
  describe: (data) => `${STATUS[data.status ?? "todo"]}，负责人 ${data.owner || "未定"}，截止 ${data.due || "未定"}${data.text ? `\n${data.text}` : ""}`,
  summary: (data) => ({ lines: [`${data.owner || "没人负责"}　${data.due ?? ""}`, data.text ?? ""], status: STATUS[data.status ?? "todo"] }),
  check: (data) => (data.owner ? [] : [{ code: "no_owner", message: "还没有负责人" }]),
  size: { default: { w: 260, h: 150 }, min: { w: 220, h: 130 } },
});
const scores = defineNode<Scores>({
  type: "scores", title: "打分表", description: "给几个方案按时间、花费、有趣各打 0 到 5 分",
  schema: { type: "object", additionalProperties: false, properties: { rows: rows({ name: text, time: score, cost: score, fun: score }, ["name"]) } },
  example: { rows: { r1: { order: "a", name: "方案一", time: 3, cost: 4, fun: 5 }, r2: { order: "b", name: "方案二", time: 4, cost: 2, fun: 3 } } },
  describe: (data) => inOrder(data.rows).map(([id, r]) => `${id} ${r.name}：时间 ${r.time ?? "—"}，花费 ${r.cost ?? "—"}，有趣 ${r.fun ?? "—"}，合计 ${total(r)}`).join("\n"),
  summary: (data) => ({ lines: inOrder(data.rows).map(([, r]) => `${r.name}　${total(r)} 分`) }),
  items: (data) => inOrder(data.rows).map(([id, row]) => ({ id, label: row.name })),
  size: { default: { w: 380, h: 220 }, min: { w: 340, h: 140 }, estimate: (data) => ({ w: 380, h: 100 + Object.keys(data.rows ?? {}).length * 32 }) },
});
const budget = defineNode<Budget>({
  type: "budget", title: "预算表", description: "每一项计划花多少、已经花了多少",
  schema: { type: "object", additionalProperties: false, properties: { limit: money, rows: rows({ name: text, plan: money, spent: money }, ["name", "plan"]) } },
  example: { limit: 1000, rows: { r1: { order: "a", name: "场地", plan: 600, spent: 0 }, r2: { order: "b", name: "印刷", plan: 300, spent: 0 } } },
  describe: (data) => [`上限 ${data.limit ?? "未定"}`, ...inOrder(data.rows).map(([id, r]) => `${id} ${r.name}：计划 ${r.plan}，已花 ${r.spent ?? 0}`)].join("\n"),
  summary: (data) => ({ lines: inOrder(data.rows).map(([, r]) => `${r.name}　${r.spent ?? 0} / ${r.plan}`), status: `计划 ${sums(data).plan}，上限 ${data.limit ?? "未定"}` }),
  check: (data) => (data.limit !== undefined && sums(data).plan > data.limit ? [{ code: "over_budget", message: `计划比上限多 ${sums(data).plan - data.limit}` }] : []),
  items: (data) => inOrder(data.rows).map(([id, row]) => ({ id, label: row.name })),
  size: { default: { w: 360, h: 260 }, min: { w: 330, h: 170 }, estimate: (data) => ({ w: 360, h: 150 + Object.keys(data.rows ?? {}).length * 31 }) },
});
/** These three are drawn; see views.tsx. Chart and progress show what `follow` in main.tsx works out. */
const gate = defineNode<object>({
  type: "gate", title: "判断", description: "一个是或否的问题，标题就是问题",
  schema: { type: "object", properties: {}, additionalProperties: false },
  describe: () => "", summary: () => ({}),
  size: { default: { w: 200, h: 120 }, min: { w: 120, h: 80 } },
});
const chart = defineNode<object>({
  type: "chart", title: "花费图", description: "把预算表连过来，就画出它的计划和实际花费",
  schema: { type: "object", properties: {}, additionalProperties: false },
  describe: (_, { computed }) => (computed ? JSON.stringify(computed) : "没有连着预算表"), summary: () => ({}),
  size: { default: { w: 320, h: 240 }, min: { w: 220, h: 160 } },
});
const progress = defineNode<object>({
  type: "progress", title: "进度", description: "数出画布上的任务和清单各完成了多少",
  schema: { type: "object", properties: {}, additionalProperties: false },
  describe: (_, { computed }) => JSON.stringify(computed ?? {}), summary: () => ({}),
  size: { default: { w: 320, h: 150 }, min: { w: 240, h: 130 } },
});
export const types = [note, todo, task, scores, budget, gate, chart, progress];
