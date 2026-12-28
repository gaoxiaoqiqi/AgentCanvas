// Measures the sizes named in the requirements: 500 nodes, 750 edges, batches of 200 operations,
// and a history of 5,000 changes. Run: npm run bench
import { cpus, totalmem } from "node:os";
import { createCanvas, createDocument, createMemorySource, defineNode } from "../src/core/index.ts";
import type { Actor, CanvasSource, Change, Operation } from "../src/core/index.ts";

const user: Actor = { kind: "user", id: "u" };
const agent: Actor = { kind: "agent", id: "a" };
const type = defineNode<{ text?: string; rows?: string[] }>({
  type: "card", title: "卡片", size: { default: { w: 220, h: 120 }, estimate: (data) => ({ w: 220, h: 60 + 20 * (data.rows?.length ?? 0) }) },
  schema: { type: "object", properties: { text: { type: "string" }, rows: { type: "array", items: { type: "string" } } }, additionalProperties: false },
  describe: (data) => [data.text ?? "", ...(data.rows ?? [])].join("\n"), summary: (data) => ({ lines: data.rows ?? [] }),
});

const rows: { what: string; p50: number; max: number; runs: number }[] = [];
async function measure(what: string, runs: number, work: () => unknown, prepare?: () => unknown): Promise<void> {
  const times: number[] = [];
  for (let i = 0; i < runs + 2; i++) {
    await prepare?.();
    const start = performance.now();
    await work();
    if (i >= 2) times.push(performance.now() - start); // the first two warm up
  }
  times.sort((a, b) => a - b);
  rows.push({ what, p50: times[Math.floor(times.length / 2)] as number, max: times.at(-1) as number, runs });
}

async function build(): Promise<ReturnType<typeof createMemorySource>> {
  const source = createMemorySource({ document: createDocument({ id: "bench" }) });
  const canvas = createCanvas({ source, types: [type] });
  const ops: Operation[] = Array.from({ length: 20 }, (_, b) => ({ op: "addBox", id: `box${b}`, title: `分区 ${b}` }));
  for (let i = 0; i < 500; i++) {
    ops.push({ op: "addNode", type: "card", id: `k${i}`, box: `box${Math.floor(i / 25)}`, title: `卡片 ${i}`, data: { text: `第 ${i} 条`, rows: ["一", "二", "三"] } });
  }
  for (let i = 0; i < 750; i++) ops.push({ op: "addEdge", from: `k${i % 500}`, to: `k${(i * 7 + 3) % 500}` });
  const result = await canvas.submit({ actor: user, ops });
  if (!result.ok) throw new Error(result.errors[0]?.message);
  return source;
}

const start = (await build()).snapshot();
let source = createMemorySource(start);
let canvas = createCanvas({ source, types: [type] });
const reset = () => {
  source = createMemorySource(start);
  canvas = createCanvas({ source, types: [type], authorize: () => true });
};
const must = (result: { ok: boolean }) => {
  if (!result.ok) throw new Error(JSON.stringify(result));
};

await measure("读取：总览（上限 6,000 字）", 20, () => canvas.read({ kind: "overview" }));
await measure("读取：一个盒子（25 个节点）", 20, () => canvas.read({ kind: "box", id: "box3" }));
await measure("读取：一个节点", 20, () => canvas.read({ kind: "node", id: "k10" }));
await measure("检查：整张画布", 20, () => canvas.check());

const updates: Operation[] = Array.from({ length: 200 }, (_, i) => ({ op: "updateNode", id: `k${i}`, data: { text: `改 ${i}` } }));
const mixed: Operation[] = Array.from({ length: 200 }, (_, i): Operation =>
  i % 4 === 0 ? { op: "addNode", type: "card", ref: `$n${i}`, box: `box${i % 20}`, data: { text: "新" } }
  : i % 4 === 1 ? { op: "addEdge", from: `$n${i - 1}`, to: `k${i}` }
  : i % 4 === 2 ? { op: "moveNode", id: `k${i}`, place: { near: `k${i}` } }
  : { op: "updateNode", id: `k${i}`, title: "新标题" });
await measure("写入：200 个修改数据的操作", 15, async () => must(await canvas.submit({ actor: agent, base: 1, ops: updates })), reset);
await measure("写入：200 个混合操作（新建、连线、移动、修改）", 15, async () => must(await canvas.submit({ actor: agent, base: 1, ops: mixed })), reset);
await measure("写入：用户拖动一个节点", 50, async () => must(await canvas.submit({ actor: user, ops: [{ op: "moveNode", id: "k7", position: { x: Math.random() * 1000, y: 0 } }] })));
await measure("自动排列：整张画布", 10, async () => must(await canvas.submit({ actor: user, ops: [{ op: "arrange", all: true }] })), reset);

// A long history: 5,000 changes by both sides on the same canvas.
reset();
for (let i = 0; i < 5000; i++) {
  const actor = i % 2 ? user : agent;
  must(await canvas.submit({ actor, ops: [{ op: "updateNode", id: `k${i % 500}`, title: `第 ${i} 次` }], ...(actor === agent && { base: source.snapshot().document.version }) }, { check: false }));
}
const long = source.snapshot();
const reopen = () => {
  source = createMemorySource(long);
  canvas = createCanvas({ source, types: [type] });
};
await measure("5,000 条历史：撤销最近一步", 20, async () => must(await canvas.undo({ actor: user })), reopen);
await measure("5,000 条历史：连续撤销 200 步", 3, async () => {
  for (let i = 0; i < 200; i++) must(await canvas.undo({ actor: user }));
}, reopen);
// The worst case: the actor's only step is the oldest, so that the whole history is searched.
const lone: Actor = { kind: "user", id: "lone" };
const old: { document: typeof long.document; changes: Change[] } = {
  document: long.document, changes: long.changes.map((change, i) => (i === 1 ? { ...change, actor: lone } : change)),
};
await measure("5,000 条历史：唯一一步在最早处，撤销它", 10, async () => must(await canvas.undo({ actor: lone })), () => {
  source = createMemorySource(old);
  canvas = createCanvas({ source, types: [type] });
});
reopen();
await measure("5,000 条历史：读最近 50 条变化", 20, () => canvas.read({ kind: "changes", since: 4951 }, { actor: agent }));
await measure("5,000 条历史：从头读变化（第一页）", 10, () => canvas.read({ kind: "changes", since: 0 }, { actor: agent }));
const without: CanvasSource = { read: { document: () => source.read.document(), changes: (query) => source.read.changes(query) }, execute: source.execute };
const slow = createCanvas({ source: without, types: [type] });
await measure("5,000 条历史：不实现 request 时，带 requestId 的写入", 10, async () => must(await slow.submit({ actor: user, requestId: String(Math.random()), ops: [{ op: "updateNode", id: "k1", title: String(Math.random()) }] })));

const memory = `${(totalmem() / 2 ** 30).toFixed(1)} GB`;
console.log(`${cpus()[0]?.model.trim()}，${memory} 内存，Node ${process.version}，${process.platform}\n`);
console.log("| 项目 | 中位数 | 最慢 | 次数 |\n| --- | --- | --- | --- |");
for (const row of rows) console.log(`| ${row.what} | ${row.p50.toFixed(1)} ms | ${row.max.toFixed(1)} ms | ${row.runs} |`);
