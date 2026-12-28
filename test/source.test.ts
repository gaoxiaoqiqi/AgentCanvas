import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEdits, createCanvas, createDocument, diffDocuments } from "../src/core/index.ts";
import type { Actor, CanvasDocument, CanvasSource, Change, CommitInput, Edit, Operation } from "../src/core/index.ts";
import { agent, bad, card, good, table, user } from "./helpers.ts";

/**
 * A made-up host with a journal of its own. The document is derived from the journal, entries have
 * the host's own ids and shape, and `Change` objects exist only while they are being read.
 */
interface Entry { serial: number; label: string; who: Actor; when: string; payload: string; note?: string; undoes?: string; mode: Change["kind"]; key?: string; names?: Record<string, string>; skipped?: string; final?: true }

function host(options: { keepHash?: boolean; rename?: (id: string) => string; dropRefs?: boolean; lookup?: boolean } = {}) {
  const journal: Entry[] = [];
  const reads = { document: 0, changes: 0 };
  const empty = createDocument({ id: "host" });
  const toChange = (entry: Entry): Change => ({
    id: entry.label, version: entry.serial, kind: entry.mode, actor: entry.who, at: entry.when, edits: JSON.parse(entry.payload) as Edit[],
    ...(entry.note !== undefined && { reason: entry.note }), ...(entry.undoes !== undefined && { target: entry.undoes }),
    ...(entry.key !== undefined && { requestId: entry.key }), ...(entry.names && { refs: entry.names }),
    ...(entry.skipped !== undefined && { skipped: JSON.parse(entry.skipped) as NonNullable<Change["skipped"]> }), ...(entry.final && { undoable: false as const }),
  });
  const current = (): CanvasDocument => {
    let doc = empty;
    for (const entry of journal) doc = { ...applyEdits(doc, JSON.parse(entry.payload) as Edit[]), version: entry.serial };
    return doc;
  };
  const append = (entry: Omit<Entry, "serial" | "label" | "when">) => {
    const full = { ...entry, serial: journal.length + 1, label: `entry/${journal.length + 1}`, when: "2031-05-05T00:00:00.000Z" };
    journal.push(full);
    return full;
  };
  const commits: CommitInput[] = [];
  const hooks: { beforeCommit?: () => void; refuse?: { reason: string; code?: string } } = {};
  const source: CanvasSource = {
    read: {
      document: async () => (reads.document++, current()),
      changes: async ({ after }) => (reads.changes++, { changes: journal.filter((entry) => entry.serial > after).map(toChange), complete: true }),
      ...(options.lookup !== false && {
        request: async (actor: Actor, id: string) => {
          const entry = journal.find((e) => e.key === id && e.who.id === actor.id);
          return entry && toChange(entry);
        },
      }),
    },
    execute: {
      async commit(input) {
        const hook = hooks.beforeCommit;
        delete hooks.beforeCommit;
        hook?.();
        // From here on nothing is awaited: checking and writing are one step.
        if (hooks.refuse) return { ok: false, ...hooks.refuse };
        if (journal.length !== input.expectedVersion) return { ok: false, stale: true };
        commits.push(input);
        const { change } = input;
        let payload = JSON.stringify(change.edits);
        let refs = change.refs;
        for (const edit of change.edits) {
          if (!options.rename || edit.op !== "add") continue;
          payload = payload.replaceAll(`"${edit.id}"`, `"${options.rename(edit.id)}"`);
          refs = refs && (JSON.parse(JSON.stringify(refs).replaceAll(`"${edit.id}"`, `"${options.rename(edit.id)}"`)) as Record<string, string>);
        }
        const entry = append({
          who: change.actor, payload, mode: change.kind,
          ...(change.reason !== undefined && { note: change.reason }), ...(change.target !== undefined && { undoes: change.target }),
          ...(change.requestId !== undefined && { key: change.requestId }), ...(refs && !options.dropRefs && { names: refs }),
          ...(change.skipped && { skipped: JSON.stringify(change.skipped) }),
        });
        return { ok: true, change: toChange(entry) };
      },
    },
  };
  /** The host changes its data on its own, without the library. */
  const edit = (who: Actor, alter: (doc: CanvasDocument) => CanvasDocument) => {
    const doc = current();
    append({ who, payload: JSON.stringify(diffDocuments(doc, alter(doc))), mode: "edit" });
  };
  const canvas = createCanvas({ source, types: [card, table] });
  const retitle = (id: string, title: string) => (doc: CanvasDocument) =>
    ({ ...doc, nodes: { ...doc.nodes, [id]: { ...(doc.nodes[id] as CanvasDocument["nodes"][string]), title } } });
  return { source, canvas, journal, current, edit, commits, reads, hooks, retitle };
}

const add = (id: string, extra: object = {}): Operation => ({ op: "addNode", type: "card", id, ...extra });

test("第 9 节 用法二：接入自带历史的应用，冲突、撤销、退回、变化列表都来自它的历史", async () => {
  const h = host();
  good(await h.canvas.submit({ actor: user, ops: [add("a", { title: "0" }), add("b")] }));
  good(await h.canvas.submit({ actor: agent, base: 1, ops: [{ op: "updateNode", id: "a", title: "A" }], reason: "更清楚" }));
  h.edit(user, h.retitle("b", "宿主自己改的"));
  // What the host did on its own takes part in conflicts and in what the agent is told.
  bad(await h.canvas.submit({ actor: agent, base: 2, ops: [{ op: "updateNode", id: "b", title: "x" }] }), "conflict");
  assert.match((await h.canvas.read({ kind: "changes", since: 2 }, { actor: agent })).text, /宿主自己改的/);
  good(await h.canvas.revert({ actor: user, change: "entry/2", reason: "不要" }));
  assert.equal(h.current().nodes["a"]?.title, "0");
  good(await h.canvas.undo({ actor: user })); // the revert
  good(await h.canvas.undo({ actor: user })); // the host's own edit
  assert.deepEqual([h.current().nodes["a"]?.title, h.current().nodes["b"]?.title], ["A", "卡片"]);
  assert.deepEqual(h.journal.map((entry) => entry.mode), ["edit", "edit", "edit", "revert", "undo", "undo"]);
});

test("第 9 节 用法二：库没有另存历史或文档——宿主的日志变了，库看到的就跟着变", async () => {
  const h = host();
  good(await h.canvas.submit({ actor: user, ops: [add("a", { title: "0" })] }));
  good(await h.canvas.submit({ actor: user, ops: [{ op: "updateNode", id: "a", title: "1" }] }));
  // Cut the journal behind the library's back. Anything it had kept would now show up.
  h.journal.length = 1;
  assert.equal((await h.canvas.document()).nodes["a"]?.title, "0");
  assert.equal((await h.canvas.changes()).changes.length, 1);
  assert.equal(good(await h.canvas.undo({ actor: user })).change?.target, "entry/1");
  h.journal.length = 0;
  bad(await h.canvas.undo({ actor: user }), "nothing_to_undo");
  assert.deepEqual((await h.canvas.document()).nodes, {});
  // Every call asks the host again.
  const before = h.reads.document;
  await h.canvas.read({ kind: "overview" });
  await h.canvas.read({ kind: "overview" });
  assert.equal(h.reads.document, before + 2);
});

test("第 9 节 用法二：宿主改写了改动（标识、时间、对象名），refs、变化列表和下一次撤销仍然正确", async () => {
  const h = host({ rename: (id) => `宿主_${id}` });
  const made = good(await h.canvas.submit({ actor: agent, base: 0, requestId: "r", ops: [
    { op: "addNode", type: "card", ref: "$a", title: "甲" }, { op: "addNode", type: "card", ref: "$b" }, { op: "addEdge", from: "$a", to: "$b" },
  ] }));
  assert.deepEqual(made.refs, { $a: "宿主_n1", $b: "宿主_n2" });
  assert.deepEqual([made.change?.id, made.change?.at], ["entry/1", "2031-05-05T00:00:00.000Z"]);
  assert.match((await h.canvas.read({ kind: "changes", since: 0 }, { actor: user })).text, /entry\/1[^]*新增节点 宿主_n1 "甲"/);
  // The host does not keep requestHash; the request is still recognized.
  assert.equal(made.change?.requestHash, undefined);
  const again = good(await h.canvas.submit({ actor: agent, base: 0, requestId: "r", ops: [{ op: "addNode", type: "card", ref: "$a" }] }));
  assert.deepEqual([again.replayed, again.refs, h.journal.length], [true, made.refs, 1]);
  assert.equal(good(await h.canvas.undo({ actor: agent })).change?.target, "entry/1");
  assert.deepEqual([h.current().nodes, h.current().edges], [{}, {}]);
});

test("第 9 节 用法二：宿主换了对象标识却没给 refs 时，不猜，给出警告", async () => {
  const h = host({ rename: (id) => `宿主_${id}`, dropRefs: true });
  const made = good(await h.canvas.submit({ actor: user, ops: [{ op: "addNode", type: "card", ref: "$a" }] }));
  assert.deepEqual([made.refs, made.warnings.map((warning) => warning.code)], [{}, ["refs_missing"]]);
});

test("第 9 节 用法二：写入前别人抢先时重新计算；冲突照样查得出来", async () => {
  const h = host();
  good(await h.canvas.submit({ actor: user, ops: [add("a"), add("b")] }));
  h.hooks.beforeCommit = () => h.edit(user, h.retitle("b", "抢先"));
  good(await h.canvas.submit({ actor: agent, base: 1, ops: [{ op: "updateNode", id: "a", title: "A" }] }));
  assert.deepEqual([h.current().nodes["a"]?.title, h.current().nodes["b"]?.title, h.current().version], ["A", "抢先", 3]);
  h.hooks.beforeCommit = () => h.edit(user, h.retitle("a", "又抢先"));
  bad(await h.canvas.submit({ actor: agent, base: 3, ops: [{ op: "updateNode", id: "a", title: "B" }] }), "conflict");
  assert.equal(h.current().nodes["a"]?.title, "又抢先");
});

test("第 9 节 用法二：一直抢不到时停下来报告，不无限重试", async () => {
  const h = host();
  const { commit } = h.source.execute;
  let tries = 0;
  h.source.execute.commit = (input) => (tries++, h.edit(user, (doc) => ({ ...doc, title: `t${tries}` })), commit(input));
  bad(await h.canvas.submit({ actor: user, ops: [add("a")] }), "busy");
  assert.equal(tries, 8);
});

test("第 9 节 用法二：宿主在写入时拒绝，原因和代码原样带回，撤销时也不自动跳过", async () => {
  const h = host();
  good(await h.canvas.submit({ actor: user, ops: [add("a")] }));
  h.hooks.refuse = { reason: "本期已结账", code: "period_closed" };
  for (const result of [await h.canvas.submit({ actor: user, ops: [add("b")] }), await h.canvas.undo({ actor: user })]) {
    const error = bad(result, "rejected").errors[0];
    assert.deepEqual([error?.message, error?.sourceCode], ["本期已结账", "period_closed"]);
  }
  assert.equal(h.journal.length, 1);
});

test("第 9 节 用法二：宿主能拿到原来的操作；没有 request 接口时也能去重", async () => {
  const h = host({ lookup: false });
  const ops = [add("a")];
  good(await h.canvas.submit({ actor: user, ops, requestId: "same" }));
  assert.equal(h.commits[0]?.ops, ops);
  assert.equal(h.commits[0]?.document.version, 1);
  assert.equal(good(await h.canvas.submit({ actor: user, ops, requestId: "same" })).replayed, true);
  assert.equal(h.journal.length, 1);
});

test("第 9 节 历史已被清理时，说明无法判断冲突，不猜", async () => {
  const h = host();
  for (const id of ["a", "b", "c"]) good(await h.canvas.submit({ actor: user, ops: [add(id)] }));
  const { changes } = h.source.read;
  h.source.read.changes = async (query) => {
    const all = await changes(query);
    return { changes: all.changes.filter((change) => change.version > 2), complete: query.after >= 2 };
  };
  bad(await h.canvas.submit({ actor: agent, base: 1, ops: [{ op: "updateNode", id: "a", title: "x" }] }), "history_unavailable");
  good(await h.canvas.submit({ actor: agent, base: 2, ops: [{ op: "updateNode", id: "a", title: "x" }] }));
});
