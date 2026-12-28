import assert from "node:assert/strict";
import { test } from "node:test";
import { collectFixes } from "../src/core/index.ts";
import type { Operation, Problem } from "../src/core/index.ts";
import { agent, does, setup, table, user } from "./helpers.ts";

const at = (id: string, x: number, y: number, extra: object = {}): Operation => ({ op: "addNode", type: "card", id, position: { x, y }, ...extra });
const codes = (problems: Problem[]) => problems.map((problem) => `${problem.code} ${problem.ids.join(" ")}`).sort();

test("A-14 每类排版问题都能算出来，用到估算尺寸时标明", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "b", id: "b", position: { x: 0, y: 0 }, size: { w: 400, h: 300 } },
    { op: "addBox", title: "c", id: "c", position: { x: 380, y: 0 }, size: { w: 300, h: 300 } },
    { op: "addBox", title: "一个很长很长很长很长的标题", id: "d", position: { x: 0, y: 2000 }, size: { w: 100, h: 100 } },
    at("out", 300, 100, { box: "b" }), at("on", 100, 250), at("x1", 1000, 0), at("x2", 1100, 50),
    at("p", 1000, 600), at("q", 1400, 600), at("r", 1800, 600), at("small", 1000, 900, { size: { w: 90, h: 50 } }),
    { op: "addEdge", from: "p", to: "r" }, { op: "addEdge", from: "x1", to: "x2" },
  ]);
  const problems = await s.canvas.check();
  assert.deepEqual(codes(problems), [
    "box_overlap b c", "edge_crosses_node e1 q", "isolated_node on", "isolated_node q", "isolated_node small",
    "node_overlap on b", "node_overlap x1 x2", "outside_box out b", "text_overflow d", "text_overflow small",
  ]);
  const find = (code: string) => problems.find((problem) => problem.code === code);
  assert.equal(find("node_overlap")?.estimated, true);
  assert.equal(find("box_overlap")?.estimated, undefined);
});

test("A-14 附带的修法可以由 Agent 直接提交，提交后问题消失", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "b", id: "b", position: { x: 0, y: 0 }, size: { w: 300, h: 200 } },
    { op: "addBox", title: "c", id: "c", position: { x: 250, y: 50 }, size: { w: 300, h: 200 } },
    at("a1", 60, 80, { box: "b" }), at("a2", 90, 100, { box: "b" }), at("big", 900, 0), at("big2", 950, 10), at("big3", 980, 20),
    at("tiny", 2000, 0, { size: { w: 90, h: 50 } }), { op: "addBox", title: "长".repeat(30), id: "t", position: { x: 0, y: 1500 }, size: { w: 80, h: 80 } },
  ]);
  for (let round = 0; round < 3; round++) {
    const fixes = collectFixes(await s.canvas.check());
    if (fixes.length > 0) await does(s, agent, fixes);
  }
  assert.deepEqual((await s.canvas.check()).filter((problem) => problem.fix), []);
});

test("A-14 修法优先移动不是用户摆的那个，不动只读的", async () => {
  const s = setup();
  await does(s, agent, [{ op: "addNode", type: "card", id: "auto" }]);
  await does(s, user, [at("hand", 20, 20)]);
  const fixOf = async () => (await s.canvas.check()).find((p) => p.code === "node_overlap")?.fix;
  assert.deepEqual(await fixOf(), [{ op: "moveNode", id: "auto", place: { near: "auto" } }]);
  await does(s, user, [{ op: "updateNode", id: "auto", readonly: true }]);
  assert.deepEqual(await fixOf(), [{ op: "moveNode", id: "hand", place: { near: "hand" } }]);
  await does(s, user, [{ op: "updateNode", id: "hand", readonly: true }]);
  assert.equal(await fixOf(), undefined);
});

test("A-16 业务检查与排版问题一起返回；检查自己出错也不影响其他", async () => {
  const s = setup({
    types: [table],
    checks: [
      { name: "预算", run: (doc) => (Object.keys(doc.nodes).length < 2 ? [{ code: "too_few", severity: "info", message: "太少", ids: [] }] : []) },
      { name: "坏的", run: () => { throw new Error("x"); } },
    ],
  });
  await does(s, user, [{ op: "addNode", type: "table", data: { rows: { r1: { name: "甲" } } } }]);
  assert.deepEqual(codes(await s.canvas.check()), ["check_failed ", "missing_score n1", "too_few "]);
  assert.ok((await s.canvas.check()).every((problem) => problem.source === "business"));
});

test("A-14 连线指向的那一项被删掉后会报告", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addNode", type: "table", data: { rows: { r1: { name: "甲", score: 1 } } } }, { op: "addNode", type: "card" },
    { op: "addEdge", from: { id: "n1", item: "r1" }, to: "n2" }, { op: "updateNode", id: "n1", unset: ["rows/r1"] },
  ]);
  assert.deepEqual(codes(await s.canvas.check()), ["edge_item_missing e1 n1"]);
});
