import assert from "node:assert/strict";
import { test } from "node:test";
import type { Operation } from "../src/core/index.ts";
import { act, agent, agent2, bad, does, setup, user } from "./helpers.ts";

const card = (id: string, extra: object = {}): Operation => ({ op: "addNode", type: "card", id, ...extra });
async function start(...ops: Operation[]) {
  const s = setup();
  await does(s, user, ops);
  return { s, base: s.doc().version };
}

test("A-12 按字段判断：别人改标题不挡住改状态，改同一字段才冲突", async () => {
  const { s, base } = await start(card("a", { title: "旧", data: { status: "todo" } }));
  await does(s, user, [{ op: "updateNode", id: "a", title: "用户改的" }]);
  await does(s, agent, [{ op: "updateNode", id: "a", data: { status: "done" } }], { base });
  const { errors } = bad(await act(s, agent, [{ op: "updateNode", id: "a", title: "想改的" }], { base }), "conflict");
  const { conflict } = errors[0] ?? {};
  assert.deepEqual([conflict?.key, conflict?.current, conflict?.proposed, conflict?.by, conflict?.version],
    ["a:title", "用户改的", "想改的", user, 2]);
  assert.match(errors[0]?.message ?? "", /用户改的/);
  assert.equal(s.doc().nodes["a"]?.title, "用户改的");
});

test("A-12 深处的字段：不同行互不冲突，上级和下级算冲突", async () => {
  const s = setup();
  await does(s, user, [{ op: "addNode", type: "table", id: "t", data: { rows: { r1: { name: "甲" }, r2: { name: "乙" } } } }]);
  const base = s.doc().version;
  await does(s, user, [{ op: "updateNode", id: "t", set: { "rows/r1/score": 1 } }]);
  await does(s, agent, [{ op: "updateNode", id: "t", set: { "rows/r2/score": 2 } }], { base });
  bad(await act(s, agent, [{ op: "updateNode", id: "t", unset: ["rows/r1"] }], { base }), "conflict");
  // Writing what is there already changes nothing and clashes with nothing.
  assert.equal((await does(s, agent, [{ op: "updateNode", id: "t", set: { "rows/r1/score": 1 } }], { base })).change, null);
});

test("A-12 要删除的对象被改过，或会带走别人新加的连线和批注：冲突", async () => {
  for (const change of [
    { op: "updateNode", id: "a", title: "x" }, { op: "moveNode", id: "a", position: { x: 9, y: 9 } },
    { op: "addEdge", from: "a", to: "b" }, { op: "addNote", on: "a", text: "别删" },
  ] satisfies Operation[]) {
    const { s, base } = await start(card("a"), card("b"));
    await does(s, user, [change]);
    bad(await act(s, agent, [{ op: "removeNode", id: "a" }], { base }), "conflict");
    await does(s, agent, [{ op: "removeNode", id: "b" }, { op: "removeNode", id: "a" }], { base: s.doc().version });
  }
});

test("A-12 依赖的对象已被删除或换了盒子：冲突；只在盒子里移动过不算", async () => {
  const { s, base } = await start({ op: "addBox", title: "b", id: "b" }, { op: "addBox", title: "c", id: "c" },
    card("x", { box: "b" }), card("y", { box: "b" }), card("z", { box: "b" }));
  await does(s, user, [{ op: "removeNode", id: "x" }, { op: "moveNode", id: "y", box: "c" }, { op: "moveNode", id: "z", position: { x: 60, y: 90 } }]);
  const removed = bad(await act(s, agent, [card("n", { place: { after: "x" } })], { base }), "conflict").errors[0];
  assert.deepEqual([removed?.conflict?.why, removed?.field], ["object_removed", "place/after"]);
  assert.equal(bad(await act(s, agent, [card("n", { place: { after: "y" } })], { base }), "conflict").errors[0]?.conflict?.why, "anchor_moved");
  bad(await act(s, agent, [{ op: "addEdge", from: "x", to: "y" }], { base }), "conflict");
  bad(await act(s, agent, [{ op: "updateNode", id: "x", title: "t" }], { base }), "conflict");
  await does(s, agent, [card("n", { place: { after: "z" } })], { base });
  await does(s, user, [{ op: "removeBox", id: "c" }]);
  bad(await act(s, agent, [card("m", { box: "c" })], { base }), "conflict");
});

test("A-12 自己的改动不算冲突，另一个 Agent 的算", async () => {
  const { s, base } = await start(card("a"));
  await does(s, agent, [{ op: "updateNode", id: "a", title: "1" }], { base });
  await does(s, agent, [{ op: "updateNode", id: "a", title: "2" }], { base });
  bad(await act(s, agent2, [{ op: "updateNode", id: "a", title: "3" }], { base }), "conflict");
});

test("A-12 别处的改动不影响写入，只在结果里告知", async () => {
  const { s, base } = await start(card("a"), card("b"));
  await does(s, user, [{ op: "updateNode", id: "b", title: "别处" }], { reason: "口径变了" });
  const result = await does(s, agent, [{ op: "updateNode", id: "a", title: "我的" }], { base });
  assert.match(result.news?.text ?? "", /b 的标题[^]*别处/);
  assert.match(result.news?.text ?? "", /口径变了/);
  assert.equal(result.base, result.version);
});

test("A-12 盒子为装下内容而变大，不和用户改盒子大小冲突", async () => {
  const { s, base } = await start({ op: "addBox", title: "b", id: "b" });
  await does(s, user, [{ op: "resizeBox", id: "b", size: { w: 210, h: 150 } }]);
  await does(s, agent, [card("a", { box: "b" })], { base });
  assert.ok((s.doc().boxes["b"]?.size.w ?? 0) > 210);
});

test("A-12 位置冲突只说移动过，不给 Agent 坐标", async () => {
  const { s, base } = await start(card("a"), card("b"));
  await does(s, user, [{ op: "moveNode", id: "a", position: { x: 54321, y: 7 } }]);
  const failed = bad(await act(s, agent, [{ op: "moveNode", id: "a", place: { below: "b" } }], { base }), "conflict");
  assert.ok(!JSON.stringify(failed).includes("54321"));
});

test("A-12 单条操作可以用更新的 base，其余仍受保护", async () => {
  const { s, base } = await start(card("a"), card("b"));
  await does(s, user, [{ op: "updateNode", id: "a", title: "x" }, { op: "updateNode", id: "b", title: "y" }]);
  const { version } = s.doc();
  await does(s, agent, [{ op: "updateNode", id: "a", title: "读过了", base: version } as Operation], { base });
  bad(await act(s, agent, [{ op: "updateNode", id: "a", title: "z", base: 99 } as Operation], { base }), "invalid_request");
  bad(await act(s, agent, [{ op: "updateNode", id: "b", title: "没读过" }], { base }), "conflict");
});

test("C-10 用户的操作直接生效；Agent 必须带 base，不会静默覆盖", async () => {
  const { s, base } = await start(card("a"));
  await does(s, agent, [{ op: "updateNode", id: "a", title: "Agent" }], { base });
  await does(s, user, [{ op: "updateNode", id: "a", title: "用户" }]);
  assert.equal(s.doc().nodes["a"]?.title, "用户");
  const { errors } = bad(await s.canvas.submit({ actor: agent, ops: [{ op: "updateNode", id: "a", title: "x" }] }), "base_required");
  assert.equal(errors[0]?.field, "base");
  bad(await act(s, agent, [{ op: "updateNode", id: "a", title: "x" }], { base: 50 }), "invalid_request");
});

test("A-4 没列出的改动不算 Agent 已经知道：base 只推进到完整列出的那条", async () => {
  const s = setup();
  await does(s, user, Array.from({ length: 30 }, (_, i) => card(`k${i}`)));
  const base = s.doc().version;
  for (let i = 0; i < 30; i++) await does(s, user, [{ op: "updateNode", id: `k${i}`, title: `改过的标题 ${"长".repeat(20)} ${i}` }]);
  const first = await does(s, agent, [card("own")], { base, newsBudget: 500 });
  assert.ok(first.news?.truncated && first.base > base && first.base < first.version);
  assert.match(first.news.text, /还有 \d+ 条改动/);
  // The last one listed is known, the next is not.
  await does(s, agent, [{ op: "updateNode", id: `k${first.base - base - 1}`, title: "知道" }], { base: first.base, newsBudget: 500 });
  bad(await act(s, agent, [{ op: "updateNode", id: `k${first.base - base}`, title: "不知道" }], { base: first.base }), "conflict");
});
