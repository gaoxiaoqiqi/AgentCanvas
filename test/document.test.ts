import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DocumentError, apply, applyEdits, createDocument, createMemorySource, defineNode, diffDocuments, invertEdits, isValidId,
  openDocument,
} from "../src/core/index.ts";
import type { CanvasDocument } from "../src/core/index.ts";
import { act, agent, bad, card, does, setup, table, user } from "./helpers.ts";

const types = [card, table];

test("第 3 节 标识：短、稳定，删除后不复用", async () => {
  const s = setup();
  await does(s, user, [{ op: "addNode", type: "card" }, { op: "addNode", type: "card", id: "资料_1" }]);
  assert.deepEqual(Object.keys(s.doc().nodes), ["n1", "资料_1"]);
  await does(s, user, [{ op: "removeNode", id: "n1" }, { op: "removeNode", id: "资料_1" }]);
  await does(s, user, [{ op: "addNode", type: "card" }]);
  assert.deepEqual(Object.keys(s.doc().nodes), ["n2"]);
  bad(await act(s, user, [{ op: "addNode", type: "card", id: "资料_1" }]), "id_taken");
  bad(await act(s, user, [{ op: "addNode", type: "card", id: "n1" }]), "id_taken");
  bad(await act(s, user, [{ op: "addBox", title: "x", id: "n2" }]), "id_taken");
});

test("第 3 节 标识：任意文字可用，危险和有歧义的不可用", async () => {
  for (const id of ["a", "_x", "方案", "Ünï-1", "x".repeat(64)]) assert.ok(isValidId(id), id);
  for (const id of ["", "1a", "$a", "a:b", "a/b", "a b", "a\"", "x".repeat(65), "__proto__", "constructor", "toString"]) {
    assert.ok(!isValidId(id), id);
  }
  const s = setup();
  bad(await act(s, user, [{ op: "addNode", type: "card", id: "constructor" }]), "invalid_id");
  // Looking such a name up must not find what every object inherits.
  bad(await act(s, user, [{ op: "removeNode", id: "constructor" }]), "not_found");
});

test("第 9 节 用法一：apply 返回新文档、差异和反向操作，不改传入的文档", () => {
  const before = createDocument({ id: "d" });
  const frozen = structuredClone(before);
  const result = apply(before, { actor: user, ops: [
    { op: "addBox", title: "资料", ref: "$b" }, { op: "addNode", type: "card", box: "$b", data: { text: "一" } },
  ] }, { types });
  assert.ok(result.ok);
  assert.deepEqual(before, frozen);
  assert.equal(result.document.version, 1);
  assert.deepEqual(applyEdits(before, result.change?.edits ?? []).nodes, result.document.nodes);
  const undone = applyEdits(result.document, result.inverse);
  assert.deepEqual([undone.nodes, undone.boxes], [{}, {}]);
  assert.deepEqual(diffDocuments(result.document, undone), invertEdits(result.change?.edits ?? []));
});

test("第 9 节 用法一：文档往后走了却没给改动时，拒绝而不是猜", () => {
  const start = apply(createDocument({ id: "d" }), { actor: user, ops: [{ op: "addNode", type: "card" }] }, { types });
  assert.ok(start.ok);
  const request = { actor: agent, base: 0, ops: [{ op: "addNode" as const, type: "card" }] };
  const without = apply(start.document, request, { types });
  assert.equal(without.ok ? "" : without.errors[0]?.code, "history_unavailable");
  assert.ok(start.change);
  assert.ok(apply(start.document, request, { types }, [start.change]).ok);
});

test("第 9 节 文档是普通 JSON，存取之后不变", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addBox", title: "b", ref: "$b" }, { op: "addNode", type: "table", box: "$b", data: { rows: { r1: { name: "甲" } } }, ref: "$t" },
    { op: "addNode", type: "card", ref: "$c" }, { op: "addEdge", from: { id: "$t", item: "r1" }, to: "$c" }, { op: "addNote", on: "$c", text: "看" },
  ]);
  assert.deepEqual(openDocument(JSON.parse(JSON.stringify(s.doc()))), s.doc());
});

test("第 9 节 不认识的格式版本：拒绝打开，也拒绝写入", async () => {
  const future = { ...createDocument({ id: "d" }), formatVersion: 2 } as unknown as CanvasDocument;
  assert.throws(() => openDocument(future), (e) => e instanceof DocumentError && e.code === "unsupported_version");
  assert.throws(() => createMemorySource({ document: future }), DocumentError);
  const result = apply(future, { actor: user, ops: [{ op: "addNode", type: "card" }] }, { types });
  assert.equal(result.ok ? "" : result.errors[0]?.code, "unsupported_version");
});

test("第 9 节 openDocument 拒绝引用不完整的文档", async () => {
  const s = setup();
  await does(s, user, [
    { op: "addNode", type: "card", ref: "$a" }, { op: "addNode", type: "card", ref: "$b" }, { op: "addEdge", from: "$a", to: "$b" },
  ]);
  const broken = structuredClone(s.doc());
  delete broken.nodes["n2"];
  assert.throws(() => openDocument(broken), /n2/);
  assert.throws(() => openDocument({ ...s.doc(), nodes: { n1: { id: "n1" } } }), DocumentError);
  assert.throws(() => openDocument([]), DocumentError);
});

test("第 8 节 defineNode：写错时马上报错", () => {
  const base = { type: "x", title: "X", schema: {}, describe: () => "", summary: () => ({}), size: { default: { w: 1, h: 1 } } };
  assert.ok(defineNode(base));
  assert.throws(() => defineNode({ ...base, type: "a b" }), /类型名/);
  assert.throws(() => defineNode({ ...base, schema: { oneOf: [] } as never }), /oneOf/);
  assert.throws(() => defineNode({ ...base, schema: { $ref: "#/$defs/none" } }), /none/);
  assert.throws(() => defineNode({ ...base, schema: { required: ["a"] }, example: {} }), /example/);
  assert.throws(() => defineNode({ ...base, size: { default: { w: 0, h: 1 } } }), /size/);
  assert.throws(() => setup({ types: [card, card] }), /两次/);
});

test("第 8 节 一个节点类型的代码出错，只影响它自己", async () => {
  const boom = () => { throw new Error("坏了"); };
  const faulty = defineNode({
    type: "faulty", title: "坏", schema: { type: "object" }, describe: boom, summary: boom, check: boom, items: boom,
    size: { default: { w: 100, h: 100 }, estimate: boom },
  });
  const s = setup({ types: [card, faulty] });
  await does(s, user, [{ op: "addNode", type: "faulty" }, { op: "addNode", type: "card", data: { text: "好的" } }]);
  const { text } = await s.canvas.read({ kind: "overview" });
  assert.match(text, /描述出错：坏了/);
  assert.match(text, /好的/);
  assert.ok((await s.canvas.check()).some((p) => p.code === "check_failed" && p.ids[0] === "n1"));
});

test("第 8 节 类型的代码改不动文档里的数据", async () => {
  const greedy = defineNode<{ list?: string[] }>({
    type: "greedy", title: "g", schema: { type: "object" }, summary: () => ({}), size: { default: { w: 100, h: 100 } },
    describe(data) { data.list?.push("偷改"); return ""; },
  });
  const s = setup({ types: [greedy] });
  await does(s, user, [{ op: "addNode", type: "greedy", data: { list: ["a"] } }]);
  await s.canvas.read({ kind: "overview" });
  assert.deepEqual(s.doc().nodes["n1"]?.data, { list: ["a"] });
});

test("第 8 节 computed：传给类型的每个函数，不能被操作写，不进差异、版本和复制", async () => {
  const seen = new Set<string>();
  const note = (name: string, computed: unknown) => { if (computed) seen.add(name); };
  const calc = defineNode({
    type: "calc", title: "结果", schema: { type: "object", additionalProperties: false },
    describe: (_, { computed }) => { note("describe", computed); return `合计 ${String(computed?.["sum"] ?? "未算出")}`; },
    summary: (_, { computed }) => { note("summary", computed); return {}; },
    check: (_, { computed }) => { note("check", computed); return []; },
    items: (_, { computed }) => { note("items", computed); return []; },
    size: { default: { w: 100, h: 50 }, estimate: (_, { computed }) => { note("estimate", computed); return { w: 100, h: computed ? 90 : 50 }; } },
  });
  const s = setup({ types: [calc] });
  await does(s, user, [{ op: "addNode", type: "calc" }]);
  const { version } = s.doc();
  s.source.setComputed({ n1: { sum: 42 } });
  assert.equal(s.doc().version, version);
  assert.match((await s.canvas.read({ kind: "node", id: "n1" })).text, /合计 42/);
  await s.canvas.check();
  await does(s, user, [{ op: "addNode", type: "calc", box: null }]);
  assert.deepEqual([...seen].sort(), ["check", "describe", "estimate", "items", "summary"]);
  bad(await act(s, user, [{ op: "updateNode", id: "n1", computed: { sum: 1 } } as never]), "invalid_operation");
  bad(await act(s, user, [{ op: "updateNode", id: "n1", data: { computed: 1 } }]), "invalid_data");
  assert.ok(!("computed" in ((await s.canvas.copy(["n1"])).nodes[0] ?? {})));
  const removed = await does(s, user, [{ op: "removeNode", id: "n1" }]);
  assert.ok(!JSON.stringify(removed.change).includes("42"));
  // Somebody else's result changing is no reason for a conflict.
  await does(s, user, [{ op: "updateNode", id: "n2", title: "t" }]);
  const base = s.doc().version;
  s.source.setComputed({ n2: { sum: 1 } });
  await does(s, agent, [{ op: "removeNode", id: "n2" }], { base });
});
