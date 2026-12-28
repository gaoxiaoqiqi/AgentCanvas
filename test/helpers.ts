import assert from "node:assert/strict";
import { createCanvas, createDocument, createMemorySource, defineNode } from "../src/core/index.ts";
import type {
  Actor, CanvasConfig, CanvasDocument, Canvas, Operation, Rect, SubmitOptions, SubmitResult,
} from "../src/core/index.ts";

export const user: Actor = { kind: "user", id: "u1", name: "小林" };
export const agent: Actor = { kind: "agent", id: "a1", name: "助手" };
export const agent2: Actor = { kind: "agent", id: "a2" };

export const card = defineNode<{ text?: string; status?: string }>({
  type: "card",
  title: "卡片",
  description: "一段文字",
  schema: {
    type: "object",
    properties: { text: { type: "string" }, status: { enum: ["todo", "done"] }, tags: { type: "array", items: { type: "string" } } },
    additionalProperties: false,
  },
  describe: (data) => data.text ?? "",
  summary: (data) => (data.status === undefined ? {} : { status: data.status }),
  size: { default: { w: 200, h: 100 }, min: { w: 80, h: 40 } },
});

type Row = { name: string; score?: number };
export const table = defineNode<{ rows?: Record<string, Row>; note?: string }>({
  type: "table",
  title: "打分表",
  schema: {
    type: "object",
    properties: {
      note: { type: "string" },
      rows: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: { name: { type: "string" }, score: { type: "number", minimum: 0, maximum: 10 } },
          required: ["name"], additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  example: { rows: { r1: { name: "甲", score: 3 } } },
  describe: (data) => Object.values(data.rows ?? {}).map((row) => `${row.name} ${row.score ?? "未打分"}`).join("\n"),
  summary: (data) => ({ lines: [`${Object.keys(data.rows ?? {}).length} 行`] }),
  size: { default: { w: 300, h: 160 } },
  items: (data) => Object.entries(data.rows ?? {}).map(([id, row]) => ({ id, label: row.name })),
  check: (data) => Object.entries(data.rows ?? {}).filter(([, row]) => row.score === undefined)
    .map(([id, row]) => ({ code: "missing_score", message: `${row.name}（${id}）没有打分` })),
});

export interface Setup {
  canvas: Canvas;
  source: ReturnType<typeof createMemorySource>;
  doc(): CanvasDocument;
}

export function setup(config: CanvasConfig = {}, document?: CanvasDocument): Setup {
  let tick = 0;
  const source = createMemorySource({ document: document ?? createDocument({ id: "test", title: "测试" }) });
  const canvas = createCanvas({
    source, types: [card, table], now: () => new Date(Date.UTC(2030, 0, 1) + tick++ * 1000), ...config,
  });
  return { canvas, source, doc: () => source.snapshot().document };
}

type Ok = Extract<SubmitResult, { ok: true }>;
type Failed = Extract<SubmitResult, { ok: false }>;

export function good(result: SubmitResult): Ok {
  if (!result.ok) assert.fail(JSON.stringify(result.errors, null, 1));
  return result;
}

export function bad(result: SubmitResult, ...codes: string[]): Failed {
  assert.equal(result.ok, false, "expected a refusal");
  const failed = result as Failed;
  assert.deepEqual(failed.errors.map((error) => error.code), codes, JSON.stringify(failed.errors, null, 1));
  return failed;
}

/** Submits against the current version unless `base` is given. */
export async function act(s: Setup, actor: Actor, ops: Operation[], extra: { base?: number; reason?: string; requestId?: string } & SubmitOptions = {}) {
  const { base, reason, requestId, ...options } = extra;
  return s.canvas.submit({
    actor, ops, ...(actor.kind === "agent" && { base: base ?? s.doc().version }), ...(base !== undefined && { base }),
    ...(reason !== undefined && { reason }), ...(requestId !== undefined && { requestId }),
  }, options);
}

export const does = async (...args: Parameters<typeof act>) => good(await act(...args));

export function rectOf(doc: CanvasDocument, id: string): Rect {
  const box = doc.boxes[id];
  if (box) return { x: box.at.x, y: box.at.y, w: box.size.w, h: box.size.h };
  const node = doc.nodes[id];
  assert.ok(node, `no ${id}`);
  const home = node.at.box === null ? { x: 0, y: 0 } : (doc.boxes[node.at.box] as { at: { x: number; y: number } }).at;
  const size = node.size ?? node.measured ?? (node.type === "table" ? { w: 300, h: 160 } : { w: 200, h: 100 });
  return { x: home.x + node.at.x, y: home.y + node.at.y, ...size };
}

export const hit = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Every pair of cards, and of things lying on the canvas itself, is apart. */
export function assertNoOverlap(doc: CanvasDocument): void {
  const check = (ids: string[]) => ids.forEach((a, i) => ids.slice(i + 1).forEach((b) => {
    assert.ok(!hit(rectOf(doc, a), rectOf(doc, b)), `${a} overlaps ${b}`);
  }));
  check(Object.keys(doc.nodes));
  check([...Object.keys(doc.boxes), ...Object.values(doc.nodes).filter((n) => n.at.box === null).map((n) => n.id)]);
}

/** mulberry32: small, seeded, good enough to vary tests. */
export function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number) => Math.floor(next() * max);
  return { next, int, pick: <T>(items: readonly T[]): T => items[int(items.length)] as T };
}
