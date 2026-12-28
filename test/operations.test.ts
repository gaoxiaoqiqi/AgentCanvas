import assert from "node:assert/strict";
import { test } from "node:test";
import { operationSchemas } from "../src/core/index.ts";
import type { Operation, PermissionRequest } from "../src/core/index.ts";
import { act, agent, bad, does, rectOf, setup, user } from "./helpers.ts";

test("A-8 批量原子：有一条不对就全部不生效，并一次列出全部问题", async () => {
  const s = setup();
  await does(s, user, [{ op: "addNode", type: "card", title: "预算" }]);
  const before = s.doc();
  const { errors } = bad(await act(s, agent, [
    { op: "addNode", type: "card" },
    { op: "addNode", type: "cards" },
    { op: "updateNode", id: "n1", data: { status: "finished", txt: "x" } },
    { op: "addNode", type: "nope", ref: "$x" },
    { op: "addEdge", from: "$x", to: "n1" }, // follows from the one before: not reported again
    { op: "removeNode", id: "n9" },
  ]), "unknown_type", "invalid_data", "invalid_data", "unknown_type", "not_found");
  assert.deepEqual(errors.map((error) => error.op), [1, 2, 2, 3, 5]);
  assert.equal(s.doc(), before);
});

test("A-8 同一批里可以引用刚创建的对象", async () => {
  const s = setup();
  const { refs } = await does(s, agent, [
    { op: "addBox", title: "测算", ref: "$box" },
    { op: "addNode", type: "card", box: "$box", ref: "$a" },
    { op: "addNode", type: "card", place: { after: "$a" }, ref: "$b" },
    { op: "addEdge", from: "$a", to: "$b", ref: "$e" },
    { op: "addNote", on: "$e", text: "为什么" },
  ]);
  assert.deepEqual(refs, { $box: "b1", $a: "n1", $b: "n2", $e: "e1" });
  assert.deepEqual(s.doc().edges["e1"]?.from, { id: "n1" });
  assert.equal(s.doc().nodes["n2"]?.at.box, "b1");
  bad(await act(s, agent, [{ op: "removeNode", id: "$later" }, { op: "addNode", type: "card", ref: "$later" }]), "not_found");
  bad(await act(s, agent, [{ op: "addNode", type: "card", ref: "$r" }, { op: "addNode", type: "card", ref: "$r" }]), "invalid_operation");
});

test("A-9 试运行：报告变化和问题，不保存", async () => {
  const s = setup();
  await does(s, user, [{ op: "addNode", type: "table" }]);
  const before = s.doc();
  const result = await does(s, agent, [{ op: "updateNode", id: "n1", data: { rows: { r1: { name: "甲" } } } }], { dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal(result.change?.edits.length, 1);
  assert.ok(result.problems.some((problem) => problem.code === "missing_score"));
  assert.equal(s.doc(), before);
  assert.equal(s.source.snapshot().changes.length, 1);
  assert.equal(result.version, 1);
});

test("A-10 写入按类型的格式检查，深处的字段也指得出来", async () => {
  const s = setup();
  await does(s, agent, [{ op: "addNode", type: "table", data: { rows: { r1: { name: "甲" } } } }]);
  const { errors } = bad(await act(s, agent, [{ op: "updateNode", id: "n1", set: { "rows/r1/score": 11 } }]), "invalid_data");
  assert.equal(errors[0]?.field, "data/rows/r1/score");
  await does(s, agent, [{ op: "updateNode", id: "n1", set: { "rows/r1/score": 7, "rows/r2": { name: "乙" } } }]);
  assert.deepEqual(s.doc().nodes["n1"]?.data, { rows: { r1: { name: "甲", score: 7 }, r2: { name: "乙" } } });
  await does(s, agent, [{ op: "updateNode", id: "n1", unset: ["rows/r1/score"] }]);
  bad(await act(s, agent, [{ op: "updateNode", id: "n1", unset: ["rows/r1/score"] }]), "invalid_data");
  bad(await act(s, agent, [{ op: "updateNode", id: "n1", set: { "rows/none/score": 1 } }]), "invalid_data");
  bad(await act(s, agent, [{ op: "updateNode", id: "n1", set: { "__proto__/x": 1 } }]), "invalid_data");
  assert.equal(({} as Record<string, unknown>)["x"], undefined);
});

test("A-11 错误指出操作、字段和允许的值，写错的标识给出候选", async () => {
  const s = setup();
  await does(s, user, [{ op: "addNode", type: "card", id: "options", title: "方案打分" }, { op: "addBox", title: "资料", id: "docs" }]);
  const typo = bad(await act(s, agent, [{ op: "updateNode", id: "option", title: "x" }]), "not_found").errors[0];
  assert.deepEqual(typo?.candidates, [{ id: "options", title: "方案打分" }]);
  assert.match(typo?.message ?? "", /options/);
  const byTitle = bad(await act(s, agent, [{ op: "updateNode", id: "方案打分", title: "x" }]), "not_found").errors[0];
  assert.equal(byTitle?.candidates?.[0]?.id, "options");
  const kind = bad(await act(s, agent, [{ op: "updateNode", id: "docs", title: "x" }]), "wrong_kind").errors[0];
  assert.match(kind?.message ?? "", /盒子/);
  const name = bad(await act(s, agent, [{ op: "add_node", type: "card" } as never]), "invalid_operation").errors[0];
  assert.match(name?.message ?? "", /addNode/);
  const field = bad(await act(s, agent, [{ op: "updateNode", id: "options", name: "x" } as never]), "invalid_operation").errors[0];
  assert.equal(field?.field, "name");
  assert.ok(field?.allowed?.includes("title"));
  const value = bad(await act(s, agent, [{ op: "updateNode", id: "options", data: { status: "x" } }]), "invalid_data").errors[0];
  assert.deepEqual([value?.op, value?.field, value?.allowed], [0, "data/status", ["\"todo\"", "\"done\""]]);
});

test("A-13 可重试：同一个 requestId 不会写两遍", async () => {
  const s = setup();
  const ops: Operation[] = [{ op: "addNode", type: "card", ref: "$a" }];
  const [first, second] = await Promise.all([1, 2].map(() => does(s, agent, ops, { base: 0, requestId: "r1" })));
  assert.deepEqual([first?.replayed, second?.replayed].sort(), [false, true]);
  assert.deepEqual(second?.refs, { $a: "n1" });
  assert.equal(Object.keys(s.doc().nodes).length, 1);
  bad(await act(s, agent, [{ op: "addNode", type: "table" }], { requestId: "r1" }), "request_id_reused");
  // Another actor's ids are its own.
  await does(s, user, ops, { requestId: "r1" });
  assert.equal(Object.keys(s.doc().nodes).length, 2);
  await s.canvas.undo({ actor: user, requestId: "z" });
  const again = await s.canvas.undo({ actor: user, requestId: "z" });
  assert.ok(again.ok && again.replayed);
});

test("4.5 权限：执行前逐个询问，拒绝时整批不生效并说明原因", async () => {
  const asked: PermissionRequest[] = [];
  const s = setup({
    authorize(request) {
      asked.push(request);
      if (request.actor.kind === "agent" && request.kind === "edge" && request.action === "delete") return { allow: false, reason: "连线由人维护" };
      if (request.actor.kind === "agent" && request.toBox === "locked") return Promise.resolve(false);
      return true;
    },
  });
  await does(s, user, [
    { op: "addBox", title: "x", id: "locked" }, { op: "addNode", type: "card", id: "a" }, { op: "addNode", type: "card", id: "b" },
    { op: "addEdge", from: "a", to: "b" },
  ]);
  asked.length = 0;
  // Deleting a node takes its edge along, and that is asked too.
  const { errors } = bad(await act(s, agent, [{ op: "removeNode", id: "a" }, { op: "moveNode", id: "b", box: "locked" }]), "denied", "denied");
  assert.match(errors[0]?.message ?? "", /连线由人维护/);
  assert.deepEqual(errors.map((error) => [error.op, error.id]), [[0, "e1"], [1, "b"]]);
  assert.ok(s.doc().nodes["a"]);
  const edge = asked.find((request) => request.id === "e1");
  assert.deepEqual([edge?.cascade, edge?.via, edge?.edgeType], [true, "removeNode", "default"]);
  const move = asked.find((request) => request.id === "b");
  assert.deepEqual([move?.action, move?.nodeType, move?.box, move?.toBox], ["move", "card", null, "locked"]);
});

test("4.5 权限：拒绝也适用于退回、自动排列和粘贴", async () => {
  let closed = false;
  const s = setup({ authorize: ({ via }) => !(closed && ["revert", "arrange", "duplicate"].includes(via)) });
  const { change } = await does(s, agent, [{ op: "addNode", type: "card" }, { op: "addNode", type: "card", position: undefined } as never]);
  await does(s, user, [{ op: "moveNode", id: "n1", position: { x: 900, y: 900 } }, { op: "moveNode", id: "n1", place: { near: "n1" } }]);
  closed = true;
  bad(await s.canvas.revert({ actor: user, change: change?.id ?? "" }), "denied", "denied");
  bad(await act(s, agent, [{ op: "duplicate", ids: ["n1"] }]), "denied");
  bad(await act(s, agent, [{ op: "arrange", all: true }]), "denied", "denied");
  assert.equal(Object.keys(s.doc().nodes).length, 2);
});

test("A-5/A-6 Agent 默认不能写坐标，开启后可以", async () => {
  const op: Operation = { op: "addNode", type: "card", position: { x: 5, y: 5 } };
  bad(await act(setup(), agent, [op]), "coordinates_disabled");
  await does(setup({ allowCoordinates: () => true }), agent, [op]);
  await does(setup(), user, [op]);
});

test("F-4 删除节点时一并处理相关连线和批注", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addNode", type: "card" }, { op: "addNode", type: "card" }, { op: "addNode", type: "card" },
    { op: "addEdge", from: "n1", to: "n2" }, { op: "addEdge", from: "n2", to: "n3" },
    { op: "addNote", on: "e1", text: "线上的批注" }, { op: "addNote", on: "n1", text: "节点上的批注" }, { op: "addNote", on: "n3", text: "别处" },
  ]);
  await does(s, user, [{ op: "removeNode", id: "n1" }]);
  assert.deepEqual([Object.keys(s.doc().edges), Object.keys(s.doc().notes)], [["e2"], ["m3"]]);
});

test("F-4 新建：放到指定位置或盒子", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "b", id: "b", position: { x: 100, y: 100 } },
    { op: "addNode", type: "card", id: "p", position: { x: 700, y: 50 } },
    { op: "addNode", type: "card", id: "q", box: "b", position: { x: 150, y: 180 } },
    { op: "addNode", type: "card", id: "r", box: "b" },
  ]);
  assert.deepEqual(s.doc().nodes["p"]?.at, { box: null, x: 700, y: 50, by: "user" });
  assert.deepEqual(s.doc().nodes["q"]?.at, { box: "b", x: 50, y: 80, by: "user" });
  assert.equal(s.doc().nodes["r"]?.at.by, "auto");
});

test("F-5 拖动和改大小可以多选，一次提交是一步", async () => {
  const s = setup();
  await does(s, user, [{ op: "addNode", type: "card" }, { op: "addBox", title: "b" }]);
  await does(s, user, [
    { op: "moveNode", id: "n1", position: { x: 900, y: 10 } }, { op: "moveBox", id: "b1", position: { x: 10, y: 900 } },
    { op: "resizeNode", id: "n1", size: { w: 10, h: 300 } }, { op: "resizeBox", id: "b1", size: { w: 500, h: 400 } },
  ]);
  assert.deepEqual(rectOf(s.doc(), "n1"), { x: 900, y: 10, w: 80, h: 300 }); // no narrower than the type allows
  assert.deepEqual(rectOf(s.doc(), "b1"), { x: 10, y: 900, w: 500, h: 400 });
  await s.canvas.undo({ actor: user });
  assert.notEqual(rectOf(s.doc(), "n1").x, 900);
  assert.equal(s.doc().nodes["n1"]?.size, undefined);
  bad(await act(s, user, [{ op: "resizeNode", id: "n1" }]), "invalid_operation");
});

test("F-6 盒子：改名、收起、带着节点移动、限制拖出、删除时保留或删掉内容", async () => {
  const s = setup();
  await does(s, user, [{ op: "addBox", title: "b", id: "b" }, { op: "addNode", type: "card", id: "n", box: "b" }]);
  const before = rectOf(s.doc(), "n");
  const box = rectOf(s.doc(), "b");
  const { change } = await does(s, user, [{ op: "moveBox", id: "b", position: { x: box.x + 300, y: box.y - 40 } }, { op: "updateBox", id: "b", title: "新名", collapsed: true, confine: true }]);
  assert.deepEqual(rectOf(s.doc(), "n"), { ...before, x: before.x + 300, y: before.y - 40 });
  assert.ok(change?.edits.every((edit) => edit.id === "b"));
  bad(await act(s, user, [{ op: "moveNode", id: "n", box: null, position: { x: 0, y: 0 } }]), "confined");
  await does(s, user, [{ op: "moveNode", id: "n", position: { x: -5000, y: 5000 } }]);
  assert.ok((s.doc().nodes["n"]?.at.x ?? -1) >= 0); // dragged out of a confining box: stops at its edge
  const inside = rectOf(s.doc(), "n");
  await does(s, user, [{ op: "removeBox", id: "b" }]);
  assert.deepEqual([rectOf(s.doc(), "n"), s.doc().nodes["n"]?.at.box], [inside, null]);
  await does(s, user, [{ op: "addBox", title: "c", id: "c" }, { op: "moveNode", id: "n", box: "c" }]);
  await does(s, user, [{ op: "removeBox", id: "c", contents: "delete" }]);
  assert.deepEqual(s.doc().nodes, {});
});

test("F-7 连线：连到节点、盒子和节点里的某一项，改接，由使用方判断能否连接", async () => {
  const s = setup({
    canConnect: ({ from, to }) => (from.id === to.id ? { allow: false, reason: "不能连自己" } : true),
    edgeTypes: [{ type: "flow" }, { type: "auto", derived: true }],
  });
  await does(s, user, [
    { op: "addNode", type: "table", data: { rows: { r1: { name: "甲" } } } }, { op: "addNode", type: "card" }, { op: "addBox", title: "b" },
    { op: "addEdge", from: { id: "n1", item: "r1" }, to: "b1", label: "依据" },
  ]);
  assert.equal(s.doc().edges["e1"]?.type, "flow");
  await does(s, user, [{ op: "updateEdge", id: "e1", to: "n2" }]);
  assert.deepEqual(s.doc().edges["e1"]?.to, { id: "n2" });
  assert.match(bad(await act(s, user, [{ op: "updateEdge", id: "e1", to: "n1" }]), "not_connectable").errors[0]?.message ?? "", /不能连自己/);
  assert.deepEqual(bad(await act(s, user, [{ op: "addEdge", from: { id: "n1", item: "r9" }, to: "n2" }]), "not_found").errors[0]?.allowed, ["r1"]);
  assert.deepEqual(bad(await act(s, user, [{ op: "addEdge", from: "n1", to: "n2", type: "x" }]), "unknown_type").errors[0]?.allowed, ["flow"]);
  bad(await act(s, user, [{ op: "addEdge", from: "n1", to: "n2", type: "auto" }]), "derived_edge");
  await does(s, user, [{ op: "removeEdge", id: "e1" }]);
  assert.deepEqual(s.doc().edges, {});
});

test("F-10 复制粘贴：保留内部连线，换新标识，不压在原来的上面", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "组", id: "g" }, { op: "addNode", type: "card", id: "a", box: "g", data: { text: "内容" } },
    { op: "addNode", type: "card", id: "b", box: "g" }, { op: "addNode", type: "card", id: "c" },
    { op: "addEdge", from: "a", to: "b", label: "内" }, { op: "addEdge", from: "b", to: "c", label: "外" }, { op: "addNote", on: "a", text: "不复制" },
  ]);
  const clip = await s.canvas.copy(["g"]);
  assert.deepEqual([clip.nodes.length, clip.edges.map((edge) => edge.label)], [2, ["内"]]);
  await does(s, user, [{ op: "removeNode", id: "a" }]); // the clipboard does not depend on the original
  const { change } = await does(s, user, [{ op: "paste", clip }]);
  const added = change?.edits.filter((edit) => edit.op === "add") ?? [];
  assert.deepEqual(added.map((edit) => edit.kind), ["box", "node", "node", "edge"]);
  const doc = s.doc();
  const copy = Object.values(doc.nodes).find((node) => node.data["text"] === "内容");
  assert.ok(copy && copy.at.box !== "g");
  const edge = Object.values(doc.edges).find((e) => e.label === "内");
  assert.equal(edge?.from.id, copy.id);
  assert.equal(doc.nodes[edge.to.id]?.at.box, copy.at.box);
  // An agent copies without naming a position.
  await does(s, agent, [{ op: "duplicate", ids: ["b", "c"] }]);
  await does(s, user, [{ op: "duplicate", ids: ["b"] }]);
  const { assertNoOverlap } = await import("./helpers.ts");
  assertNoOverlap(s.doc());
  bad(await act(s, user, [{ op: "paste", clip: { boxes: [], nodes: [], edges: [] } }]), "invalid_operation");
  bad(await act(s, user, [{ op: "paste", clip: { boxes: [], nodes: [{ id: "x" }], edges: [] } as never }]), "invalid_operation");
});

test("F-13 只读：画布、盒子、节点分别可设，对双方都有效", async () => {
  for (const actor of [user, agent]) {
    const s = setup();
    await does(s, user, [
      { op: "addBox", title: "b", id: "b" }, { op: "addNode", type: "card", id: "in", box: "b" },
      { op: "addNode", type: "card", id: "x" }, { op: "addNode", type: "card", id: "y" },
    ]);
    await does(s, user, [{ op: "updateNode", id: "x", readonly: true }, { op: "updateBox", id: "b", readonly: true }]);
    bad(await act(s, actor, [{ op: "updateNode", id: "x", title: "t" }]), "read_only");
    bad(await act(s, actor, [{ op: "removeNode", id: "x" }]), "read_only");
    bad(await act(s, actor, [{ op: "updateNode", id: "in", title: "t" }]), "read_only");
    bad(await act(s, actor, [{ op: "moveNode", id: "y", box: "b" }]), "read_only");
    bad(await act(s, actor, [{ op: "addNode", type: "card", box: "b" }]), "read_only");
    bad(await act(s, actor, [{ op: "removeBox", id: "b" }]), "read_only");
    await does(s, actor, [{ op: "addEdge", from: "x", to: "y" }, { op: "addNote", on: "x", text: "可以留言" }]);
    await does(s, actor, [{ op: "updateCanvas", readonly: true }]);
    bad(await act(s, actor, [{ op: "addNote", on: "y", text: "x" }]), "read_only");
    bad(await act(s, actor, [{ op: "arrange" }]), "read_only");
    bad(await act(s, actor, [{ op: "updateCanvas", title: "t" }]), "read_only");
    await does(s, actor, [{ op: "updateCanvas", readonly: false }, { op: "updateNode", id: "x", readonly: false }]);
    await does(s, actor, [{ op: "updateNode", id: "x", title: "t" }]);
  }
});

test("C-6 批注：双方留言、回复、标记处理", async () => {
  const s = setup();
  await does(s, user, [{ op: "addNode", type: "card" }, { op: "addNote", on: "n1", text: "数字对吗", ref: "$q" }]);
  await does(s, agent, [{ op: "addNote", replyTo: "m1", text: "已核对" }, { op: "updateNote", id: "m1", resolved: true }]);
  await does(s, user, [{ op: "addNote", replyTo: "m2", text: "谢谢" }]);
  const { m1, m2, m3 } = s.doc().notes;
  assert.deepEqual([m1?.author.kind, m1?.resolved?.by.id, m2?.on, m2?.replyTo, m3?.replyTo], ["user", "a1", "n1", "m1", "m1"]);
  assert.match((await s.canvas.read({ kind: "node", id: "n1" })).text, /数字对吗[^]*已核对[^]*谢谢/);
  bad(await act(s, agent, [{ op: "addNote", text: "没有对象" }]), "invalid_operation");
});

test("第 1 节 对等：每种操作用户和 Agent 都能做", async () => {
  const covered = new Set<string>();
  for (const actor of [user, agent]) {
    const s = setup();
    const steps: Operation[][] = [
      [{ op: "updateCanvas", title: "新" }, { op: "addBox", title: "b", id: "b" }, { op: "addNode", type: "card", id: "a", box: "b" }, { op: "addNode", type: "card", id: "c" }],
      [{ op: "updateBox", id: "b", title: "B" }, { op: "moveBox", id: "b", place: { after: "c" } }, { op: "resizeBox", id: "b", fit: true }],
      [{ op: "updateNode", id: "a", title: "A" }, { op: "moveNode", id: "c", place: { below: "a" } }, { op: "resizeNode", id: "a", size: { w: 220, h: 120 } }],
      [{ op: "addEdge", from: "a", to: "c", id: "e" }, { op: "updateEdge", id: "e", label: "L" }, { op: "addNote", on: "e", text: "t", id: "m" }, { op: "updateNote", id: "m", resolved: true }],
      [{ op: "duplicate", ids: ["a"] }, { op: "paste", clip: await clipOf() }, { op: "arrange", all: true }],
      [{ op: "removeNote", id: "m" }, { op: "removeEdge", id: "e" }, { op: "removeNode", id: "a" }, { op: "removeBox", id: "b" }],
    ];
    for (const ops of steps) {
      await does(s, actor, ops);
      ops.forEach((op) => covered.add(op.op));
    }
  }
  assert.deepEqual([...covered].sort(), Object.keys(operationSchemas).sort());
});

async function clipOf() {
  const s = setup();
  await does(s, user, [{ op: "addNode", type: "card" }]);
  return s.canvas.copy(["n1"]);
}
