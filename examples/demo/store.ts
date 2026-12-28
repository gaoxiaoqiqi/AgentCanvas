// Where the examples live: in memory, saved in the browser. Also stands in for a data source that works values out.
import { createCanvas, createMemorySource, openDocument } from "../../src/core/index.ts";
import type { Canvas, CanvasDocument, JsonObject, MemorySource, Operation } from "../../src/core/index.ts";
import * as festival from "./festival.ts";
import * as weekend from "./weekend.ts";
import { inOrder, types } from "./types.ts";
import type { Budget, Task, Todo } from "./types.ts";

export interface Idea { say: string; ops(document: CanvasDocument): Operation[] }
export interface Sample {
  key: string;
  title: string;
  start(): CanvasDocument;
  /** What the pretended assistant does, one after the other. */
  ideas: Idea[];
}

const rowKey = (document: CanvasDocument) => `x${document.version}`;
export const samples: Sample[] = [
  {
    key: "agentcanvas-festival", title: "社区图书节（复杂）", start: festival.start,
    ideas: [
      { say: "补了一条风险，并连到雨天方案", ops: () => [
        { op: "addNode", type: "note", ref: "$n", box: "risks", title: "助手：电源", data: { text: "雨天搬进室内后，音响要另找插座" } }, { op: "addEdge", from: "$n", to: "indoor", type: "hint" },
      ] },
      { say: "给“手作书签”找了负责人", ops: () => [{ op: "updateNode", id: "craft", data: { owner: "小周", status: "doing" } }] },
      { say: "在预算表里加了一项“遮阳棚”", ops: (document) => [{ op: "updateNode", id: "costs", set: { [`rows/${rowKey(document)}`]: { order: `g${rowKey(document)}`, name: "遮阳棚", plan: 450, spent: 0 } } }] },
      { say: "整理了位置，没有动你手动摆过的", ops: () => [{ op: "arrange" }] },
    ],
  },
  {
    key: "agentcanvas-example", title: "周末去哪儿（简单）", start: weekend.start,
    ideas: [
      { say: "补充了一条天气提醒", ops: () => [{ op: "addNode", type: "note", title: "助手：天气", data: { text: "周六午后可能有雷阵雨，建议上午出发" }, place: { below: "options" } }] },
      { say: "给打分表加了一个去处", ops: (document) => [{ op: "updateNode", id: "options", set: { [`rows/${rowKey(document)}`]: { order: `d${rowKey(document)}`, name: "植物园", time: 4, cost: 4, fun: 3 } } }] },
      { say: "整理了位置，没有动你手动摆过的", ops: () => [{ op: "arrange" }] },
    ],
  },
];

export interface Opened { source: MemorySource; canvas: Canvas; restart(): void }
const opened = new Map<string, Opened>();

/** The canvas of a sample, as it was left last time. */
export function open(sample: Sample): Opened {
  const known = opened.get(sample.key);
  if (known) return known;
  const source = createMemorySource({ document: saved(sample) });
  const canvas = createCanvas({
    source, types,
    canConnect: ({ to }, document) => {
      const type = document.nodes[to.id]?.type;
      return type === "progress" ? { allow: false, reason: "“进度”自己数整张画布，不用连线" } : true;
    },
  });
  let saving: ReturnType<typeof setTimeout> | undefined;
  const stop = source.subscribe(() => {
    follow(source);
    clearTimeout(saving);
    saving = setTimeout(() => localStorage.setItem(sample.key, JSON.stringify(source.snapshot().document)), 300);
  });
  follow(source);
  const result: Opened = {
    source, canvas,
    restart() {
      stop(); // or a field left at the last moment would bring the old canvas back
      clearTimeout(saving);
      localStorage.removeItem(sample.key);
      opened.delete(sample.key);
    },
  };
  opened.set(sample.key, result);
  return result;
}

function saved(sample: Sample): CanvasDocument {
  try {
    const text = localStorage.getItem(sample.key);
    if (text) return openDocument(JSON.parse(text));
  } catch (error) {
    console.warn("存下来的画布打不开，重新开始", error);
  }
  return sample.start();
}

/** Works out what charts and progress nodes show. Values that are the same already are not written again. */
function follow(source: MemorySource): void {
  const { nodes, edges } = source.snapshot().document;
  const values: Record<string, JsonObject | null> = {};
  for (const node of Object.values(nodes)) {
    if (node.type !== "chart" && node.type !== "progress") continue;
    const next = node.type === "progress" ? progress(nodes) : spending(Object.values(edges).filter((edge) => edge.to.id === node.id).map((edge) => nodes[edge.from.id]));
    if (JSON.stringify(next) !== JSON.stringify(node.computed ?? null)) values[node.id] = next;
  }
  if (Object.keys(values).length > 0) source.setComputed(values);
}

function spending(from: (CanvasDocument["nodes"][string] | undefined)[]): JsonObject | null {
  const rows = from.flatMap((node) => (node?.type === "budget" ? inOrder((node.data as Budget).rows) : []))
    .map(([, { name, plan, spent = 0 }]) => ({ name, plan, spent }));
  return rows.length > 0 ? { rows } : null;
}

function progress(nodes: CanvasDocument["nodes"]): JsonObject {
  const count = { done: 0, doing: 0, blocked: 0, todo: 0, items: 0, ticked: 0 };
  for (const { type, data } of Object.values(nodes)) {
    if (type === "task") count[(data as Task).status ?? "todo"]++;
    const items = type === "todo" ? Object.values((data as Todo).items ?? {}) : [];
    count.items += items.length;
    count.ticked += items.filter((item) => item.done).length;
  }
  return count;
}
