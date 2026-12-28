// The kinds of nodes in the examples: what their data looks like, and how agents and the summary read it.
import { defineNode } from "../../src/core/index.ts";
import type { JsonObject, Schema } from "../../src/core/index.ts";
import { outline, placeTopics, topicTree } from "./mind.ts";
import type { Topic, TopicRow } from "./mind.ts";

type Rows<T> = Record<string, T & { order: string }>;
export interface Note { text?: string; color?: Color }
export interface Todo { items?: Rows<{ text: string; done?: boolean }> }
export interface Scores { rows?: Rows<{ name: string; time?: number; cost?: number; fun?: number }> }
export interface Task { owner?: string; due?: string; status?: Status; text?: string }
export interface Budget { limit?: number; rows?: Rows<{ name: string; plan: number; spent?: number }> }
export interface Gate { answer?: "yes" | "no" }
/** `src`: an https address, or the picture itself as a data URL. `ratio`: height by width. */
export interface Image { src?: string; caption?: string; ratio?: number }
export interface Link { url: string; text?: string }
export interface Person { role?: string; color?: Color }
/** `votes`: who has chosen which option. */
export interface Vote { options: Rows<{ text: string }>; votes: Record<string, string> }
export interface Metric { value: number; goal?: number; unit?: string }
export interface Table { columns: Rows<{ name: string }>; rows: Rows<{ cells: Record<string, string> }> }
/** `content`: the file itself as a data URL, if it is small enough. */
export interface StoredFile { name?: string; size?: number; kind?: string; content?: string }
export interface Place { name: string; lat: number; lon: number }
export interface Places { places: Rows<Place> }
/** `topics` belong to "own"; the trees of the others are worked out from the canvas. */
export interface MindMap { show?: "own" | "canvas" | "files"; topics: Rows<TopicRow> }
export type Color = "yellow" | "orange" | "pink" | "purple" | "blue" | "green";
export type Status = "todo" | "doing" | "blocked" | "done";

export const STATUS: Record<Status, string> = { todo: "没开始", doing: "进行中", blocked: "卡住了", done: "完成" };
/** Written out, because the canvas paints with them too. */
export const STATUS_COLOR: Record<Status, string | undefined> = { todo: undefined, doing: "#2f6feb", blocked: "#d0613a", done: "#3f9d63" };
export const COLORS: Record<Color, { name: string; value: string }> = {
  yellow: { name: "黄", value: "#e8b33a" }, orange: { name: "橙", value: "#e07b39" }, pink: { name: "粉", value: "#d65a8c" },
  purple: { name: "紫", value: "#8a63d2" }, blue: { name: "蓝", value: "#2f6feb" }, green: { name: "绿", value: "#3f9d63" },
};
export const inOrder = <T extends { order: string }>(rows: Record<string, T> | undefined): [string, T][] =>
  Object.entries(rows ?? {}).sort(([, a], [, b]) => (a.order < b.order ? -1 : 1));
export const total = (row: { time?: number; cost?: number; fun?: number }): number => (row.time ?? 0) + (row.cost ?? 0) + (row.fun ?? 0);
export const sums = (data: Budget): { plan: number; spent: number } =>
  Object.values(data.rows ?? {}).reduce((sum, row) => ({ plan: sum.plan + row.plan, spent: sum.spent + (row.spent ?? 0) }), { plan: 0, spent: 0 });

/** The address if it is one that a browser may open. */
export function webAddress(url: string | undefined): URL | undefined {
  const address = URL.canParse(url ?? "") ? new URL(url as string) : undefined;
  return address && ["https:", "http:"].includes(address.protocol) ? address : undefined;
}
export const fileSize = (bytes: number): string =>
  (bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);
/** What is written in a small text file, or undefined for any other. */
export function textOf({ content = "" }: StoredFile): string | undefined {
  const [, encoded] = /^data:(?:text\/|application\/(?:json|xml|yaml))[^,]*;base64,(.*)$/s.exec(content) ?? [];
  if (encoded === undefined) return undefined;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)));
  } catch {
    return undefined;
  }
}
export const tally = ({ options, votes }: Vote): [id: string, text: string, count: number][] =>
  inOrder(options).map(([id, option]) => [id, option.text, Object.values(votes).filter((vote) => vote === id).length]);

const text = { type: "string" } as const;
const color = { enum: Object.keys(COLORS) } satisfies Schema;
const score = { type: "integer", minimum: 0, maximum: 5 } as const;
const money = { type: "number", minimum: 0 } as const;
const rows = (properties: Record<string, Schema>, required: string[]): Schema => ({
  type: "object", additionalProperties: { type: "object", required: ["order", ...required], additionalProperties: false, properties: { order: text, ...properties } },
});

const note = defineNode<Note>({
  type: "note", title: "便签", description: "一段文字",
  schema: { type: "object", properties: { text, color }, additionalProperties: false },
  describe: (data) => data.text ?? "", summary: (data) => ({ lines: (data.text ?? "").split("\n") }),
  size: { default: { w: 220, h: 130 }, min: { w: 180, h: 110 } },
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
  size: { default: { w: 380, h: 220 }, min: { w: 340, h: 140 }, estimate: (data) => ({ w: 380, h: 130 + Object.keys(data.rows ?? {}).length * 32 }) },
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
/** Gate, chart, progress and timeline are drawn. What charts and the like show is worked out in follow.ts. */
const gate = defineNode<Gate>({
  type: "gate", title: "判断", description: "一个是或否的问题，标题就是问题",
  schema: { type: "object", properties: { answer: { enum: ["yes", "no"] } }, additionalProperties: false },
  describe: (data) => (data.answer ? `答案：${data.answer === "yes" ? "是" : "否"}` : "还没有答案"), summary: () => ({}),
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
const timeline = defineNode<object>({
  type: "timeline", title: "时间线", description: "把任务或装着任务的盒子连过来，就按截止日期排成一条线",
  schema: { type: "object", properties: {}, additionalProperties: false },
  describe: (_, { computed }) => ((computed?.["tasks"] ?? []) as { title: string; due: string; status: Status }[]).map((t) => `${t.due || "日期未定"} ${t.title}，${STATUS[t.status]}`).join("\n") || "没有连着任务",
  summary: () => ({}),
  size: { default: { w: 640, h: 220 }, min: { w: 320, h: 180 } },
});
const image = defineNode<Image>({
  type: "image", title: "图片", description: "一张图片和它的说明",
  schema: { type: "object", additionalProperties: false, properties: { src: { type: "string", maxLength: 700_000, description: "https 地址，或 data:image 开头的图片内容" }, caption: text, ratio: { type: "number", minimum: 0.05, maximum: 20 } } },
  example: { src: "https://example.com/photo.jpg", caption: "从阳台看出去" },
  describe: ({ src, caption }) => `${!src ? "还没有选图片" : src.startsWith("data:") ? "图片存在画布里" : src}${caption ? `\n说明：${caption}` : ""}`,
  summary: ({ src, caption }) => ({ lines: [caption || (src ? "图片" : "还没有选图片")] }),
  check: ({ src }) => (src && !isPicture(src) ? [{ code: "bad_picture", message: "图片地址要以 https:// 或 data:image/ 开头" }] : []),
  size: { default: { w: 280, h: 240 }, min: { w: 160, h: 120 }, estimate: ({ ratio }) => ({ w: 280, h: 82 + 254 * (ratio ?? 0.6) }) },
});
const link = defineNode<Link>({
  type: "link", title: "链接", description: "一个网址和一句说明",
  schema: { type: "object", required: ["url"], additionalProperties: false, properties: { url: text, text } },
  example: { url: "https://www.openstreetmap.org/", text: "开放的地图" },
  describe: (data) => `${data.url}${data.text ? `\n${data.text}` : ""}`,
  summary: (data) => ({ lines: [webAddress(data.url)?.host ?? "网址不对", data.text ?? ""] }),
  check: (data) => (webAddress(data.url) ? [] : [{ code: "bad_address", message: "网址要以 http:// 或 https:// 开头" }]),
  size: { default: { w: 260, h: 140 }, min: { w: 200, h: 120 } },
});
const person = defineNode<Person>({
  type: "person", title: "人员", description: "一个人。标题写名字，会自动列出负责人是这个名字的任务",
  schema: { type: "object", additionalProperties: false, properties: { role: text, color } },
  describe: (data, { computed }) => [data.role ?? "", ...tasksOf(computed).map((t) => `负责：${t.title}，${STATUS[t.status]}`)].filter(Boolean).join("\n"),
  summary: (data, { computed }) => ({ status: data.role ?? "", lines: tasksOf(computed).map((t) => `${t.title}　${STATUS[t.status]}`) }),
  size: { default: { w: 240, h: 170 }, min: { w: 200, h: 110 }, estimate: (_, { computed }) => ({ w: 240, h: 106 + 24 * Math.max(1, tasksOf(computed).length) }) },
});
const vote = defineNode<Vote>({
  type: "vote", title: "投票", description: "几个选项，每个参与者选一个。votes 的键是参与者 id，值是选项 id",
  schema: { type: "object", required: ["options", "votes"], additionalProperties: false, properties: { options: rows({ text }, ["text"]), votes: { type: "object", additionalProperties: text } } },
  example: { options: { a: { order: "a", text: "周六" }, b: { order: "b", text: "周日" } }, votes: {} },
  describe: (data) => tally(data).map(([id, label, n]) => `${id} ${label}：${n} 票`).join("\n"),
  summary: (data) => ({ lines: tally(data).map(([, label, n]) => `${label}　${n} 票`), status: `${Object.keys(data.votes).length} 人投了` }),
  items: (data) => inOrder(data.options).map(([id, option]) => ({ id, label: option.text })),
  size: { default: { w: 280, h: 200 }, min: { w: 220, h: 120 }, estimate: (data) => ({ w: 280, h: 88 + 36 * Object.keys(data.options).length }) },
});
const metric = defineNode<Metric>({
  type: "metric", title: "关键数字", description: "一个要盯着的数，可以有目标和单位",
  schema: { type: "object", required: ["value"], additionalProperties: false, properties: { value: { type: "number" }, goal: { type: "number" }, unit: text } },
  example: { value: 0, goal: 10, unit: "个" },
  describe: ({ value, goal, unit = "" }) => `${value} ${unit}${goal === undefined ? "" : `，目标 ${goal} ${unit}`}`,
  summary: ({ value, goal, unit = "" }) => ({ lines: [`${value} ${unit}`, goal === undefined ? "" : `目标 ${goal}`] }),
  size: { default: { w: 240, h: 150 }, min: { w: 200, h: 130 } },
});
const table = defineNode<Table>({
  type: "table", title: "表格", description: "行和列都由你定的表格，单元格里是文字",
  schema: { type: "object", required: ["columns", "rows"], additionalProperties: false, properties: { columns: rows({ name: text }, ["name"]), rows: rows({ cells: { type: "object", additionalProperties: text } }, ["cells"]) } },
  example: { columns: { a: { order: "a", name: "名称" }, b: { order: "b", name: "说明" } }, rows: { r1: { order: "a", cells: { a: "第一项", b: "" } }, r2: { order: "b", cells: {} } } },
  describe: (data) => {
    const columns = inOrder(data.columns);
    return [`列：${columns.map(([id, { name }]) => `${id} ${name}`).join("，")}`, ...inOrder(data.rows).map(([id, { cells }]) => `${id}：${columns.map(([key]) => cells[key] || "—").join(" | ")}`)].join("\n");
  },
  summary: (data) => {
    const columns = inOrder(data.columns);
    return { lines: inOrder(data.rows).map(([, { cells }]) => columns.map(([key]) => cells[key] || "—").join("　")), status: `${Object.keys(data.rows).length} 行 ${columns.length} 列` };
  },
  items: (data) => inOrder(data.rows).map(([id, { cells }]) => ({ id, label: cells[inOrder(data.columns)[0]?.[0] ?? ""] ?? "" })),
  size: { default: { w: 360, h: 180 }, min: { w: 240, h: 120 }, estimate: (data) => ({ w: Math.min(900, 45 + 98 * Object.keys(data.columns).length), h: 118 + 32 * Object.keys(data.rows).length }) },
});
const file = defineNode<StoredFile>({
  type: "file", title: "文件", description: "一个文件。小文件的内容存在画布里，大文件只记名字和大小",
  schema: { type: "object", additionalProperties: false, properties: { name: text, size: { type: "integer", minimum: 0 }, kind: text, content: { type: "string", maxLength: 400_000, description: "data: 开头的文件内容" } } },
  example: { name: "报名表.csv", size: 2048, kind: "text/csv" },
  describe: (data, { budget }) => {
    if (!data.name) return "还没有选文件";
    const inside = textOf(data);
    return `${data.name}，${fileSize(data.size ?? 0)}${data.content ? "" : "，内容不在画布里"}${inside === undefined ? "" : `\n内容：\n${inside.slice(0, Math.max(0, budget - 80))}`}`;
  },
  summary: (data) => ({ status: data.name ? fileSize(data.size ?? 0) : "还没有选文件", lines: (textOf(data) ?? "").split("\n").slice(0, 3) }),
  size: { default: { w: 260, h: 120 }, min: { w: 200, h: 96 }, estimate: (data) => ({ w: 260, h: textOf(data) === undefined ? 118 : 220 }) },
});
const map = defineNode<Places>({
  type: "map", title: "地图", description: "几个地点，按经纬度标出来",
  schema: { type: "object", required: ["places"], additionalProperties: false, properties: { places: rows({ name: text, lat: { type: "number", minimum: -85, maximum: 85 }, lon: { type: "number", minimum: -180, maximum: 180 } }, ["name", "lat", "lon"]) } },
  example: { places: { p1: { order: "a", name: "景山公园", lat: 39.925, lon: 116.396 }, p2: { order: "b", name: "什刹海", lat: 39.94, lon: 116.385 } } },
  describe: (data) => inOrder(data.places).map(([id, p]) => `${id} ${p.name}：纬度 ${p.lat}，经度 ${p.lon}`).join("\n"),
  summary: (data) => ({ lines: inOrder(data.places).map(([, { name }]) => `📍 ${name}`) }),
  items: (data) => inOrder(data.places).map(([id, { name }]) => ({ id, label: name })),
  size: { default: { w: 540, h: 240 }, min: { w: 420, h: 200 }, estimate: (data) => ({ w: 540, h: Math.max(240, 60 + 32 * Object.keys(data.places).length) }) },
});
const mindmap = defineNode<MindMap>({
  type: "mindmap", title: "思维导图", description: "show 为 own 时画 topics（parent 是上一级的 id，没有就直接挂在中心）；为 canvas 时画整张画布的盒子和节点，为 files 时只画图片、文件和链接",
  schema: { type: "object", required: ["topics"], additionalProperties: false, properties: { show: { enum: ["own", "canvas", "files"] }, topics: rows({ text, parent: text }, ["text"]) } },
  example: { topics: { t1: { order: "a", text: "第一个分支" }, t2: { order: "b", text: "第二个分支" }, t3: { order: "a", text: "细节", parent: "t1" } } },
  describe: (data, { computed, budget }) => outline(treeOf("", data, computed).children, budget),
  summary: (data, { computed }) => ({ lines: treeOf("", data, computed).children.map(({ text: line, children }) => `• ${line}${children.length > 0 ? `（${children.length}）` : ""}`) }),
  items: (data) => ((data.show ?? "own") === "own" ? inOrder(data.topics).map(([id, topic]) => ({ id, label: topic.text })) : []),
  size: {
    default: { w: 340, h: 240 }, min: { w: 300, h: 180 },
    estimate: ({ show = "own", topics }) => {
      if (show !== "own") return { w: 340, h: 240 };
      const { w, h } = placeTopics(topicTree("思维导图", topics), () => false);
      return { w: Math.max(420, Math.min(720, w + 26)), h: Math.max(180, Math.min(500, h + 84)) };
    },
  },
});

export const isPicture = (src: string): boolean => /^(https:\/\/|data:image\/)/i.test(src);
export const tasksOf = (computed: JsonObject | undefined): { id: string; title: string; status: Status }[] => (computed?.["tasks"] ?? []) as never;
/** What a mind map shows: its own topics, or the tree worked out for it. */
export const treeOf = (title: string, { show = "own", topics }: MindMap, computed: JsonObject | undefined): Topic =>
  (show === "own" ? topicTree(title, topics) : { id: "", text: title, children: (computed?.["tree"] ?? []) as unknown as Topic[] });

export const types = [note, todo, task, image, file, link, table, map, mindmap, person, timeline, vote, scores, gate, budget, metric, chart, progress];
/** For the toolbar: what is needed most has a button of its own. */
export const COMMON = ["note", "task", "todo", "image", "file"];
export const GROUPS = [
  { title: "资料", types: ["note", "image", "file", "link", "table", "map", "mindmap"] },
  { title: "计划", types: ["task", "todo", "person", "timeline"] },
  { title: "决定", types: ["vote", "scores", "gate"] },
  { title: "数字", types: ["budget", "metric", "chart", "progress"] },
];
