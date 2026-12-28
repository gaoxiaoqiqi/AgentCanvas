import assert from "node:assert/strict";
import { test } from "node:test";
import { arrangeItems, layOut } from "../src/core/layout.ts";
import type { Operation } from "../src/core/index.ts";
import { act, agent, assertNoOverlap, bad, does, random, rectOf, setup, user } from "./helpers.ts";

const card = (id: string, extra: object = {}): Operation => ({ op: "addNode", type: "card", id, ...extra });

test("A-6 语义摆放：放进盒子、排在谁的前后上下，都不重叠", async () => {
  const s = setup();
  await does(s, agent, [{ op: "addBox", title: "测算", id: "b" }, card("options", { box: "b" }), card("mid", { box: "b", place: { after: "options" } })]);
  await does(s, agent, [card("next", { place: { after: "options" } }), card("under", { place: { below: "options" } })]);
  const doc = s.doc();
  const [options, next, under] = ["options", "next", "under"].map((id) => rectOf(doc, id));
  assert.equal(doc.nodes["next"]?.at.box, "b");
  assert.ok((next?.x ?? 0) >= (options?.x ?? 0) + (options?.w ?? 0));
  assert.ok((under?.y ?? 0) >= (options?.y ?? 0) + (options?.h ?? 0));
  await does(s, agent, [card("left", { place: { before: "b" } }), card("top", { place: { above: "b" } }), card("close", { place: { near: "mid" } })]);
  const [box, left, top] = ["b", "left", "top"].map((id) => rectOf(s.doc(), id));
  assert.ok((left?.x ?? 0) + 200 <= (box?.x ?? 0));
  assert.ok((top?.y ?? 0) + 100 <= (box?.y ?? 0));
  assertNoOverlap(s.doc());
  assert.deepEqual(await s.canvas.check(), (await s.canvas.check()).filter((p) => p.code === "isolated_node"));
});

test("A-6 指定的一侧没有空间时，放在附近并说明", async () => {
  const s = setup();
  await does(s, agent, [{ op: "addBox", title: "b", id: "b" }, card("a", { box: "b" })]);
  const { warnings } = await does(s, agent, [card("x", { place: { before: "a" } })]);
  assert.equal(warnings[0]?.code, "placement_approximate");
  assertNoOverlap(s.doc());
});

test("A-6 参照对象和 box 不一致、写了两个参照、参照自己：都报错", async () => {
  const s = setup();
  await does(s, user, [{ op: "addBox", title: "b", id: "b" }, card("a"), card("c")]);
  bad(await act(s, agent, [card("x", { box: "b", place: { after: "a" } })]), "invalid_operation");
  bad(await act(s, agent, [card("x", { place: { after: "a", below: "c" } })]), "invalid_operation");
  bad(await act(s, agent, [{ op: "moveNode", id: "a", place: { after: "a" } }]), "invalid_operation");
  bad(await act(s, agent, [{ op: "moveNode", id: "a" }]), "invalid_operation");
});

test("A-6 一批里新建几个盒子和很多节点：盒子按内容定大小，互不重叠", async () => {
  const s = setup();
  const ops: Operation[] = [];
  for (const b of ["b1", "b2", "b3"]) {
    ops.push({ op: "addBox", title: b, ref: `$${b}`, ...(b === "b1" ? {} : { place: { after: b === "b2" ? "$b1" : "$b2" } }) });
  }
  for (let i = 0; i < 45; i++) ops.push({ op: "addNode", type: i % 3 ? "card" : "table", box: `$b${(i % 3) + 1}` });
  await does(s, agent, ops);
  assertNoOverlap(s.doc());
  const [a, b, c] = ["b1", "b2", "b3"].map((id) => rectOf(s.doc(), id).x);
  assert.ok((a ?? 0) < (b ?? 0) && (b ?? 0) < (c ?? 0));
  assert.deepEqual((await s.canvas.check()).filter((p) => p.source === "layout"), []);
});

test("A-7 Agent 加内容时，已有的对象都不动", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "a", id: "a", position: { x: 0, y: 0 } }, { op: "addBox", title: "b", id: "b", position: { x: 350, y: 0 } },
    card("mine", { box: "a", position: { x: 30, y: 60 } }), card("loose", { position: { x: 20, y: -200 } }),
  ]);
  for (let i = 0; i < 12; i++) {
    const before = s.doc();
    await does(s, agent, [card(`x${i}`, { box: i % 2 ? "a" : "b", ...(i === 5 ? { place: { after: "mine" } } : {}) })]);
    for (const id of [...Object.keys(before.nodes), "a", "b"]) {
      const [was, is] = [rectOf(before, id), rectOf(s.doc(), id)];
      assert.deepEqual([is.x, is.y], [was.x, was.y], `${id} moved`);
    }
  }
  assertNoOverlap(s.doc());
});

test("A-7 盒子四周都被占住时，不推开别人，照常放下并给出警告", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "a", id: "a", position: { x: 0, y: 0 }, size: { w: 260, h: 180 } }, card("in", { box: "a", position: { x: 24, y: 56 } }),
    card("right", { position: { x: 270, y: 0 } }), card("down", { position: { x: 0, y: 190 } }),
  ]);
  const { warnings, problems } = await does(s, agent, [card("x", { box: "a" })]);
  assert.deepEqual(warnings.map((warning) => warning.code), ["box_overlap"]);
  assert.ok(problems.some((problem) => problem.code === "node_overlap"));
  assert.deepEqual([rectOf(s.doc(), "right").x, rectOf(s.doc(), "down").y], [270, 190]);
});

test("A-7/F-12 自动排列默认不动用户摆好的和只读的，all 才整体重排", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "b", id: "b" }, card("mine", { box: "b", position: { x: 400, y: 400 } }),
    card("a", { box: "b" }), card("c", { box: "b" }), { op: "addEdge", from: "a", to: "c" }, card("held", { box: "b", readonly: true }),
  ]);
  const local = (id: string) => s.doc().nodes[id]?.at;
  const [mine, held] = [local("mine"), local("held")];
  await does(s, agent, [{ op: "arrange" }]);
  assert.deepEqual([local("mine"), local("held")], [mine, held]);
  assertNoOverlap(s.doc());
  await does(s, agent, [{ op: "arrange", all: true }]);
  assert.notDeepEqual(local("mine"), mine);
  assert.deepEqual(local("held"), held);
  assertNoOverlap(s.doc());
});

test("4.6 尺寸顺序：人拖的、量到的、估算的；写回量到的大小不算改动", async () => {
  const s = setup();
  await does(s, user, [card("a"), card("b", { place: { after: "a" } })]);
  const before = s.source.snapshot();
  await s.canvas.measure({ a: { w: 500, h: 90 }, gone: { w: 1, h: 1 }, b: { w: Number.NaN, h: 5 } });
  const after = s.source.snapshot();
  assert.equal(after.document.version, before.document.version);
  assert.deepEqual(after.changes, before.changes);
  assert.deepEqual(after.document.nodes["a"]?.measured, { w: 500, h: 90 });
  assert.equal(after.document.nodes["b"]?.measured, undefined);
  // Bigger than estimated: only reported, with a way to fix it; nothing moves by itself.
  assert.deepEqual(after.document.nodes["b"]?.at, before.document.nodes["b"]?.at);
  const problem = (await s.canvas.check()).find((p) => p.code === "node_overlap");
  assert.ok(problem?.fix && problem.estimated);
  // Does not conflict, and is not undone.
  await does(s, agent, [{ op: "removeNode", id: "a" }], { base: before.document.version });
  await s.canvas.undo({ actor: agent });
  assert.ok(s.doc().nodes["a"]);
  await does(s, user, [{ op: "resizeNode", id: "a", size: { w: 90, h: 90 } }]);
  await s.canvas.measure({ a: { w: 500, h: 90 } });
  const own = (await s.canvas.check()).find((p) => p.code === "text_overflow");
  assert.deepEqual([own?.ids, own?.estimated, own?.fix], [["a"], undefined, [{ op: "resizeNode", id: "a", fit: true }]]);
});

test("F-12 自动排列：按流程方向分层，没有连线的排成网格，不重叠", async () => {
  const s = setup();
  await does(s, agent, [
    { op: "addBox", title: "三", id: "z" }, { op: "addBox", title: "一", id: "x" }, { op: "addBox", title: "二", id: "y" },
    ...["a", "b", "c", "d"].map((id) => card(id, { box: "x" })), ...["e", "f"].map((id) => card(id, { box: "y" })), card("g", { box: "z" }),
    ...Array.from({ length: 7 }, (_, i) => card(`free${i}`, { box: "x" })),
    { op: "addEdge", from: "a", to: "b" }, { op: "addEdge", from: "a", to: "c" }, { op: "addEdge", from: "c", to: "d" },
    { op: "addEdge", from: "d", to: "e" }, { op: "addEdge", from: "f", to: "g" },
  ]);
  await does(s, agent, [{ op: "arrange", all: true }]);
  const x = (id: string) => rectOf(s.doc(), id).x;
  assert.ok(x("a") < x("b") && x("a") < x("c") && x("c") < x("d"));
  assert.ok(x("x") < x("y") && x("y") < x("z"));
  assertNoOverlap(s.doc());
  assert.deepEqual((await s.canvas.check()).filter((p) => p.code === "outside_box" || p.code.endsWith("overlap")), []);
  // The same input again: nothing left to do.
  assert.equal((await does(s, agent, [{ op: "arrange", all: true }])).change, null);
});

test("F-12 自动排列：有环能结束，同样输入结果相同，任意图都不重叠", () => {
  const ring = Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, w: 100, h: 50 }));
  const links = ring.map((item, i) => [item.id, `n${(i + 1) % 5}`] as const);
  const spots = arrangeItems(ring, [...links, ["n0", "n0"]], 20);
  assert.equal(new Set([...spots.values()].map((p) => p.x)).size, 5);

  for (let seed = 1; seed <= 60; seed++) {
    const r = random(seed);
    const items = Array.from({ length: 1 + r.int(40) }, (_, i) => ({ id: `n${i}`, w: 40 + r.int(300), h: 30 + r.int(200) }));
    const edges = Array.from({ length: r.int(70) }, () => [r.pick(items).id, r.pick(items).id] as const);
    const first = arrangeItems(items, edges, 20);
    assert.deepEqual(arrangeItems(items, edges, 20), first, `seed ${seed}`);
    const rects = items.map((item) => ({ ...item, ...(first.get(item.id) as { x: number; y: number }) }));
    rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => {
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      assert.ok(apart, `seed ${seed}: ${a.id} overlaps ${b.id}`);
    }));
  }
});

test("F-12 四种排法：向右、向下和思维导图跟着连线走，网格不看连线；都不重叠，再排一次不变", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "一", id: "x" }, { op: "addBox", title: "二", id: "y" },
    ...["a", "b", "c", "d"].map((id) => card(id, { box: "x", size: { w: 100 + 40 * id.length, h: 60 } })), card("e", { box: "y" }),
    { op: "addEdge", from: "a", to: "b" }, { op: "addEdge", from: "b", to: "c" }, { op: "addEdge", from: "c", to: "d" }, { op: "addEdge", from: "d", to: "e" },
  ]);
  const at = (id: string) => rectOf(s.doc(), id);
  const seen: string[] = [];
  for (const layout of ["down", "grid", "mind", "right"] as const) {
    await does(s, agent, [{ op: "arrange", all: true, layout }]);
    assertNoOverlap(s.doc());
    if (layout === "down") {
      assert.ok(at("a").y < at("b").y && at("b").y < at("c").y && at("c").y < at("d").y);
      assert.ok(at("x").y + at("x").h < at("y").y, "boxes too");
    } else if (layout === "right") {
      assert.ok(at("a").x < at("b").x && at("b").x < at("c").x && at("x").x + at("x").w < at("y").x);
    } else if (layout === "grid") {
      assert.equal(new Set(["a", "b", "c", "d"].map((id) => at(id).y)).size, 2, "two rows");
    }
    assert.equal((await does(s, agent, [{ op: "arrange", all: true, layout }])).change, null);
    seen.push(JSON.stringify(s.doc().nodes));
  }
  assert.equal(new Set(seen).size, 4);
  await does(s, agent, [{ op: "arrange", all: true }]);
  assert.equal(JSON.stringify(s.doc().nodes), seen[3], "to the right by default");
  bad(await act(s, agent, [{ op: "arrange", layout: "round" } as unknown as Operation]), "invalid_operation");
});

test("F-12 思维导图排法：源头在中间，分支分在两边；有环、多组、任意图都不重叠", () => {
  const box = (id: string, w = 100, h = 50) => ({ id, w, h });
  const spots = layOut("mind", ["a", "b", "root", "c", "d", "b1", "alone"].map((id) => box(id)), [["root", "a"], ["root", "b"], ["root", "c"], ["root", "d"], ["b", "b1"], ["b1", "root"]], 20);
  const x = (id: string) => spots.get(id)?.x as number;
  assert.deepEqual([x("a") > x("root"), x("b") > x("root"), x("c") < x("root"), x("d") < x("root")], [true, true, true, true]);
  assert.equal(new Set(["a", "b", "c", "d"].map(x)).size, 2, "one column on each side");
  for (let seed = 1; seed <= 80; seed++) {
    const r = random(seed);
    const items = Array.from({ length: 1 + r.int(40) }, (_, i) => box(`n${i}`, 40 + r.int(300), 30 + r.int(200)));
    const edges = Array.from({ length: r.int(50) }, () => [r.pick(items).id, r.pick(items).id] as const);
    const first = layOut("mind", items, edges, 20);
    assert.deepEqual(layOut("mind", items, edges, 20), first, `seed ${seed}`);
    assert.equal(first.size, items.length);
    const rects = items.map((item) => ({ ...item, ...(first.get(item.id) as { x: number; y: number }) }));
    rects.forEach((p, i) => rects.slice(i + 1).forEach((q) => {
      assert.ok(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y, `seed ${seed}: ${p.id} overlaps ${q.id}`);
    }));
  }
  const chain = Array.from({ length: 20000 }, (_, i) => box(`n${i}`, 10, 10));
  assert.equal(layOut("mind", chain, chain.slice(1).map((item, i) => [`n${i}`, item.id] as const), 5).size, 20000);
});

test("F-12 很长的链不会撑爆调用栈", () => {
  const items = Array.from({ length: 20000 }, (_, i) => ({ id: `n${i}`, w: 10, h: 10 }));
  assert.equal(arrangeItems(items, items.slice(1).map((item, i) => [`n${i}`, item.id] as const), 5).size, 20000);
});
