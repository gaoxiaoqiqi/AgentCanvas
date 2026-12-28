import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, createMemorySource, createCanvas } from "../src/core/index.ts";
import type { Change, Operation, PermissionRequest, SubmitResult } from "../src/core/index.ts";
import { act, agent, agent2, bad, card as cardType, does, good, setup, table, user } from "./helpers.ts";

const card = (id: string, extra: object = {}): Operation => ({ op: "addNode", type: "card", id, ...extra });
const title = (id: string, text: string): Operation => ({ op: "updateNode", id, title: text });
const skips = (result: SubmitResult) => good(result).skipped.map((item) => `${item.code} ${item.key}`);

test("C-11 各撤各的：撤销只撤自己的上一步，不误撤 Agent 刚做的", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0" }), card("b", { title: "0" })]);
  await does(s, user, [title("a", "用户")]);
  await does(s, agent, [title("b", "Agent")]);
  good(await s.canvas.undo({ actor: user }));
  assert.deepEqual([s.doc().nodes["a"]?.title, s.doc().nodes["b"]?.title], ["0", "Agent"]);
  good(await s.canvas.undo({ actor: agent }));
  assert.equal(s.doc().nodes["b"]?.title, "0");
  bad(await s.canvas.undo({ actor: agent }), "nothing_to_undo");
});

test("steps 说出能不能撤销和重做，各人分开算", async () => {
  const s = setup();
  const steps = (actor = user) => s.canvas.steps(actor);
  assert.deepEqual(await steps(), { undo: false, redo: false });
  await does(s, user, [card("a")]);
  await does(s, agent, [card("b")]);
  assert.deepEqual([await steps(), await steps(agent2)], [{ undo: true, redo: false }, { undo: false, redo: false }]);
  await s.canvas.undo({ actor: user });
  assert.deepEqual([await steps(), await steps(agent)], [{ undo: false, redo: true }, { undo: true, redo: false }]);
  await does(s, user, [card("c")]);
  assert.deepEqual(await steps(), { undo: true, redo: false });
});

test("C-11 这一步里后来被 Agent 改过的字段跳过并提示，其余照常撤销", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0", data: { text: "0" } })]);
  await does(s, user, [{ op: "updateNode", id: "a", title: "用户", data: { text: "用户" } }]);
  await does(s, agent, [title("a", "Agent")]);
  const result = await s.canvas.undo({ actor: user });
  assert.deepEqual(skips(result), ["changed_later a:title"]);
  assert.deepEqual(good(result).skipped[0]?.by, agent);
  assert.deepEqual([s.doc().nodes["a"]?.title, s.doc().nodes["a"]?.data], ["Agent", { text: "0" }]);
});

test("C-11 Agent 改了又自己撤回的，不算后来被改过", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0" })]);
  await does(s, user, [title("a", "1")]);
  await does(s, agent, [title("a", "2")]);
  await s.canvas.undo({ actor: agent });
  await s.canvas.redo({ actor: agent });
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), ["changed_later a:title"]);
  await s.canvas.redo({ actor: user });
  await s.canvas.undo({ actor: agent });
  // The skipped step is used up; undoing the redo of it is what comes next.
  await s.canvas.undo({ actor: user });
  assert.equal(s.doc().nodes["a"]?.title, "1");
});

test("C-11 Agent 改走又写回同一个值，仍是 Agent 写的，不撤", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0" })]);
  await does(s, user, [title("a", "1")]);
  await does(s, agent, [title("a", "2")]);
  await does(s, agent, [title("a", "1")]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), ["changed_later a:title"]);
  assert.equal(s.doc().nodes["a"]?.title, "1");
});

test("F-9 撤销与重做：多步、来回、有新操作后不能再重做", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0" })]);
  for (const t of ["1", "2", "3"]) await does(s, user, [title("a", t)]);
  const now = () => s.doc().nodes["a"]?.title;
  const go = async (steps: string) => {
    for (const step of steps) good(await (step === "u" ? s.canvas.undo({ actor: user }) : s.canvas.redo({ actor: user })));
    return now();
  };
  assert.equal(await go("uu"), "1");
  assert.equal(await go("r"), "2");
  assert.equal(await go("u"), "1");
  assert.equal(await go("rr"), "3");
  assert.equal(await go("uuuu"), undefined);
  assert.equal(await go("rrrr"), "3");
  assert.equal(await go("ruu".slice(1)), "1");
  await does(s, user, [title("a", "新")]);
  bad(await s.canvas.redo({ actor: user }), "nothing_to_undo");
  assert.equal(await go("uu"), "0");
  assert.equal(s.source.snapshot().changes.length, s.doc().version); // nothing is ever removed from the history
});

test("F-9 撤销顺序来自历史：存盘重开之后仍然能撤销", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0" })]);
  await does(s, user, [title("a", "1")]);
  const saved = JSON.parse(JSON.stringify(s.source.snapshot())) as ReturnType<typeof s.source.snapshot>;
  const source = createMemorySource(saved);
  const canvas = createCanvas({ source, types: [cardType] });
  good(await canvas.undo({ actor: user }));
  assert.equal(source.snapshot().document.nodes["a"]?.title, "0");
});

test("C-15 撤销新建：对方连了线、填了内容、留了言、放了东西就保留；只是移动过不算", async () => {
  const uses: [string, Operation[]][] = [
    ["连线", [{ op: "addEdge", from: "a", to: "other" }]],
    ["内容", [{ op: "updateNode", id: "a", data: { text: "Agent 写的" } }]],
    ["留言", [{ op: "addNote", on: "a", text: "Agent 的话" }]],
  ];
  for (const [name, ops] of uses) {
    const s = setup();
    await does(s, user, [card("other")]);
    await does(s, user, [{ op: "addBox", title: "b", id: "b" }, card("a", { box: "b" }), card("plain")]);
    await does(s, agent, ops);
    const result = await s.canvas.undo({ actor: user });
    assert.deepEqual(skips(result).sort(), ["in_use a", "in_use b"], name); // the box holds what is kept
    assert.ok(s.doc().nodes["a"]?.at.box === "b" && !s.doc().nodes["plain"], name);
    await does(s, user, [{ op: "removeNode", id: "a" }]); // still easy to delete outright
  }
  const s = setup({ allowCoordinates: () => true });
  await does(s, user, [{ op: "addBox", title: "b", id: "b" }, card("a")]);
  await does(s, agent, [{ op: "moveNode", id: "a", position: { x: 5, y: 5 } }, { op: "resizeNode", id: "a", size: { w: 300, h: 300 } }]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), []);
  assert.deepEqual([s.doc().nodes, s.doc().boxes], [{}, {}]);

  await does(s, user, [{ op: "addBox", title: "b", id: "c" }]);
  await does(s, agent, [card("mine", { box: "c" })]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), ["in_use c"]);
});

test("C-15 对方在自己的连线或批注上做的事，也算用上", async () => {
  const s = setup();
  await does(s, user, [card("x"), card("y")]);
  await does(s, user, [{ op: "addEdge", from: "x", to: "y", id: "e" }]);
  await does(s, agent, [{ op: "updateEdge", id: "e", label: "Agent 的说明" }]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), ["in_use e"]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })).sort(), ["in_use x", "in_use y"]);
  assert.equal(s.doc().edges["e"]?.label, "Agent 的说明");
  await does(s, user, [{ op: "addNote", on: "x", text: "问", id: "q" }]);
  await does(s, agent, [{ op: "addNote", replyTo: "q", text: "答" }]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), ["in_use q"]);
});

test("C-15 用户把 Agent 早先的连线改接到新节点上，撤销时连线回到原处，不丢", async () => {
  const s = setup();
  await does(s, agent, [card("a"), card("b"), { op: "addEdge", from: "a", to: "b", id: "e" }]);
  await does(s, user, [card("new"), { op: "updateEdge", id: "e", to: "new" }]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), []);
  assert.deepEqual([s.doc().edges["e"]?.to, s.doc().nodes["new"]], [{ id: "b" }, undefined]);
});

test("C-16 恢复被删的对象：连同连线和批注；另一端已不在的不恢复并提示", async () => {
  const s = setup();
  await does(s, agent, [card("a"), card("b"), card("c"), { op: "addEdge", from: "a", to: "b", id: "ab" }, { op: "addEdge", from: "a", to: "c", id: "ac" }]);
  await does(s, user, [{ op: "addNote", on: "ab", text: "话", id: "m" }]);
  const before = s.doc();
  await does(s, user, [{ op: "removeNode", id: "a" }]);
  assert.deepEqual([Object.keys(s.doc().edges), Object.keys(s.doc().notes)], [[], []]);
  await does(s, agent, [{ op: "removeNode", id: "c" }]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), ["endpoint_gone ac"]);
  assert.deepEqual([s.doc().nodes["a"], s.doc().edges["ab"], s.doc().notes["m"]], [before.nodes["a"], before.edges["ab"], before.notes["m"]]);
  assert.equal(s.doc().edges["ac"], undefined);
});

test("C-16 原来的盒子已不在：对象放回画布上原来的位置", async () => {
  const s = setup();
  await does(s, user, [{ op: "addBox", title: "b", id: "b", position: { x: 500, y: 500 } }, card("a", { box: "b", position: { x: 540, y: 580 } })]);
  await does(s, user, [{ op: "removeNode", id: "a" }]);
  await does(s, agent, [{ op: "removeBox", id: "b" }]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), ["box_gone a:at"]);
  assert.deepEqual(s.doc().nodes["a"]?.at, { box: null, x: 540, y: 580, by: "user" });
});

test("C-12 退回 Agent 的某一批或其中几项；退回也是一次改动，可以撤销", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0", data: { text: "0" } }), card("b", { title: "0" })]);
  const { change } = await does(s, agent, [{ op: "updateNode", id: "a", title: "A", data: { text: "A" } }, title("b", "A"), card("c")]);
  const id = change?.id ?? "";
  const partly = good(await s.canvas.revert({ actor: user, change: id, items: ["a:title", "c"], reason: "标题不对" }));
  assert.deepEqual([partly.change?.kind, partly.change?.target, partly.change?.reason], ["revert", id, "标题不对"]);
  const state = () => [s.doc().nodes["a"]?.title, s.doc().nodes["a"]?.data["text"], s.doc().nodes["b"]?.title, !!s.doc().nodes["c"]];
  assert.deepEqual(state(), ["0", "A", "A", false]);
  assert.equal(s.source.snapshot().changes.length, 3);
  good(await s.canvas.undo({ actor: user }));
  assert.deepEqual(state(), ["A", "A", "A", true]);
  good(await s.canvas.revert({ actor: user, change: id }));
  assert.deepEqual(state(), ["0", "0", "0", false]);
  bad(await s.canvas.revert({ actor: user, change: id, items: ["zzz"] }), "invalid_request");
  bad(await s.canvas.revert({ actor: user, change: "c999" }), "change_not_found");
});

test("C-12 只选被删的节点退回时，它的连线一起回来", async () => {
  const s = setup();
  await does(s, user, [card("a"), card("b"), card("z"), { op: "addEdge", from: "a", to: "b", id: "e" }]);
  const { change } = await does(s, agent, [{ op: "removeNode", id: "a" }, { op: "removeNode", id: "z" }]);
  good(await s.canvas.revert({ actor: user, change: change?.id ?? "", items: ["a"] }));
  assert.ok(s.doc().edges["e"] && !s.doc().nodes["z"]);
});

test("C-13 退回时后来又改过的：列出冲突让用户选，不强行覆盖", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0", data: { text: "0" } })]);
  const { change } = await does(s, agent, [{ op: "updateNode", id: "a", title: "A", data: { text: "A" } }, card("new")]);
  await does(s, user, [title("a", "用户"), { op: "addEdge", from: "new", to: "a", id: "e" }]);
  const request = { actor: user, change: change?.id ?? "" };
  const before = s.doc();
  const { errors } = bad(await s.canvas.revert(request), "conflict", "conflict");
  assert.deepEqual(errors.map(({ conflict }) => [conflict?.key, conflict?.why, conflict?.canOverwrite]),
    [["a:title", "field_changed", true], ["new", "in_use", true]]);
  assert.deepEqual([errors[0]?.conflict?.current, errors[0]?.conflict?.proposed], ["用户", "0"]);
  assert.equal(s.doc(), before);
  const kept = await s.canvas.revert({ ...request, resolve: { "a:title": "keep", new: "keep" } });
  assert.deepEqual(skips(kept), ["kept a:title", "kept new"]);
  assert.deepEqual([s.doc().nodes["a"]?.title, s.doc().nodes["a"]?.data], ["用户", { text: "0" }]);
  good(await s.canvas.undo({ actor: user }));
  good(await s.canvas.revert({ ...request, resolve: { "a:title": "revert", new: "revert" } }));
  assert.deepEqual([s.doc().nodes["a"]?.title, s.doc().nodes["new"], s.doc().edges["e"]], ["0", undefined, undefined]);
});

test("C-14 用户退回了什么、什么理由，Agent 下次读取变化时能看到", async () => {
  const s = setup();
  const { change, base } = await does(s, agent, [card("a", { title: "方案甲" })]);
  good(await s.canvas.revert({ actor: user, change: change?.id ?? "", reason: "不要方案甲" }));
  const { text } = await s.canvas.read({ kind: "changes", since: base }, { actor: agent });
  assert.match(text, /退回了 c1，理由："不要方案甲"/);
  assert.match(text, /删除节点 a/);
});

test("A-17 Agent 只能退回自己的，也不能借此覆盖用户后来的内容", async () => {
  const s = setup();
  const mine = await does(s, user, [card("a", { title: "0" })]);
  bad(await s.canvas.revert({ actor: agent, change: mine.change?.id ?? "" }), "not_allowed_to_revert");
  const { change } = await does(s, agent, [title("a", "A"), card("b")]);
  bad(await s.canvas.revert({ actor: agent2, change: change?.id ?? "" }), "not_allowed_to_revert");
  await does(s, user, [title("a", "用户")]);
  const request = { actor: agent, change: change?.id ?? "", resolve: { "a:title": "revert" as const } };
  assert.equal(bad(await s.canvas.revert(request), "conflict").errors[0]?.conflict?.canOverwrite, false);
  good(await s.canvas.revert({ ...request, resolve: { "a:title": "keep" } }));
  assert.deepEqual([s.doc().nodes["a"]?.title, s.doc().nodes["b"]], ["用户", undefined]);

  const open = setup({ allowRevert: () => true });
  const users = await does(open, user, [card("a")]);
  good(await open.canvas.revert({ actor: agent, change: users.change?.id ?? "" }));
});

test("不能撤销的改动：撤销跳过它、撤回更早的一步，退回它时说明原因", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0" })]);
  await does(s, user, [title("a", "1")]);
  const { version } = s.doc();
  const confirm: Change = {
    id: "confirm-1", version: version + 1, kind: "edit", actor: user, at: "2030-01-01T00:00:00.000Z", undoable: false,
    edits: [{ op: "set", kind: "node", id: "a", path: "data/status", after: "done" }],
  };
  assert.deepEqual(await s.source.execute.commit({ change: confirm, expectedVersion: version, document: s.doc() }), { ok: true });
  good(await s.canvas.undo({ actor: user }));
  assert.deepEqual([s.doc().nodes["a"]?.title, s.doc().nodes["a"]?.data], ["0", { status: "done" }]);
  bad(await s.canvas.revert({ actor: user, change: "confirm-1" }), "not_undoable");
  // It still counts when conflicts are judged.
  bad(await act(s, agent, [{ op: "updateNode", id: "a", data: { status: "todo" } }], { base: version }), "conflict");
});

test("撤销不会被锁住的对象卡死：改甲、改乙、锁乙，撤销两次后甲被撤回", async () => {
  let locked = "";
  const authorize = ({ id }: PermissionRequest) => (id === locked ? { allow: false, reason: "乙已锁定" } : true);
  const s = setup({ authorize });
  await does(s, user, [card("甲", { title: "0" }), card("乙", { title: "0" })]);
  await does(s, user, [title("甲", "1")]);
  await does(s, user, [title("乙", "1")]);
  locked = "乙";
  const first = await s.canvas.undo({ actor: user });
  assert.deepEqual(skips(first), ["denied 乙:title"]);
  assert.match(good(first).skipped[0]?.message ?? "", /乙已锁定/);
  assert.deepEqual(good(first).change?.edits, []);
  good(await s.canvas.undo({ actor: user }));
  assert.deepEqual([s.doc().nodes["甲"]?.title, s.doc().nodes["乙"]?.title], ["0", "1"]);
  // Reverting names one change, so there a refusal is an error.
  bad(await s.canvas.revert({ actor: user, change: "c3" }), "denied");
});

test("撤销时被拒绝的对象带着它依赖的东西一起保留", async () => {
  let locked: string[] = [];
  const s = setup({ authorize: ({ id, action }) => !(action !== "create" && locked.includes(id)) });
  await does(s, user, [{ op: "addBox", title: "b", id: "b" }, card("a", { box: "b" }), card("c", { box: "b" }), { op: "addEdge", from: "a", to: "c", id: "e" }]);
  locked = ["e"];
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })).sort(), ["denied a", "denied c", "denied e", "in_use b"].sort());
  assert.ok(s.doc().edges["e"] && s.doc().boxes["b"]);
});

test("F-13 撤销跳过现在只读的对象；撤销“设为只读”本身照常", async () => {
  const s = setup();
  await does(s, user, [card("a", { title: "0" }), card("b", { title: "0" })]);
  await does(s, user, [title("a", "1"), title("b", "1")]);
  await does(s, agent, [{ op: "updateNode", id: "a", readonly: true }]);
  assert.deepEqual(skips(await s.canvas.undo({ actor: user })), ["read_only a:title"]);
  assert.equal(s.doc().nodes["b"]?.title, "0");
  good(await s.canvas.undo({ actor: agent }));
  assert.equal(s.doc().nodes["a"]?.readonly, undefined);
});

test("撤销放入节点时盒子变回原来大小，但不把别人放进来的节点留在外面", async () => {
  const s = setup();
  await does(s, user, [{ op: "addBox", title: "b", id: "b", position: { x: 0, y: 0 }, size: { w: 260, h: 180 } }]);
  await does(s, agent, [card("a", { box: "b" }), card("a2", { box: "b" })]);
  const grown = s.doc().boxes["b"]?.size;
  await does(s, user, [card("u", { position: { x: 30, y: (grown?.h ?? 0) - 110 }, box: "b" })]);
  good(await s.canvas.undo({ actor: agent }));
  assert.deepEqual(s.doc().boxes["b"]?.size, grown);
  good(await s.canvas.undo({ actor: user }));
  await does(s, agent, [card("z", { box: "b" })]);
  good(await s.canvas.undo({ actor: agent }));
  assert.deepEqual(Object.keys(s.doc().nodes), []);
});

test("系统算出的连线：操作不能碰，不进差异、冲突、撤销和“用上”判断", async () => {
  const types = [cardType, table];
  const config = { types, edgeTypes: [{ type: "flow" }, { type: "auto", derived: true }] };
  const made = apply(setup().doc(), { actor: user, ops: [card("a")] }, config);
  assert.ok(made.ok && made.change);
  const document = {
    ...made.document,
    nodes: { ...made.document.nodes, sys: { ...(made.document.nodes["a"] as object), id: "sys", at: { box: null, x: 600, y: 0, by: "auto" } } as never },
    edges: { d1: { id: "d1", type: "auto", label: "", from: { id: "a" }, to: { id: "sys" } } },
  };
  const source = createMemorySource({ document, changes: [made.change] });
  const canvas = createCanvas({ source, ...config });
  const send = (actor: typeof user, ops: Operation[]) => canvas.submit({ actor, ops, ...(actor.kind === "agent" && { base: source.snapshot().document.version }) });
  bad(await send(user, [{ op: "removeEdge", id: "d1" }]), "derived_edge");
  bad(await send(user, [{ op: "updateEdge", id: "d1", label: "x" }]), "derived_edge");
  bad(await send(agent, [{ op: "addNote", on: "d1", text: "x" }]), "derived_edge");
  assert.match((await canvas.read({ kind: "node", id: "a" })).text, /d1 a → sys.*系统算出/);
  assert.equal((await canvas.copy(["a", "sys"])).edges.length, 0);
  // It does not keep the new node alive, and goes with it without an edit of its own.
  const undone = good(await canvas.undo({ actor: user }));
  assert.deepEqual([undone.skipped, undone.change?.edits.map((edit) => `${edit.op} ${edit.id}`)], [[], ["remove a"]]);
  assert.deepEqual(source.snapshot().document.edges, {});
});
