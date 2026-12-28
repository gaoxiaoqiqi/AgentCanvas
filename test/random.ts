import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEdits, openDocument } from "../src/core/index.ts";
import type { Actor, CanvasDocument, Change, Json, Operation, SubmitResult } from "../src/core/index.ts";
import { agent, random, setup, user } from "./helpers.ts";

// Users and agents edit, undo, redo and revert in random turns. After every step an independent
// record of who wrote what is compared with the document. To repeat one run:
//   CANVAS_SEED=123 node --test test/random-1.test.ts
// The seeds are split over two files, which run side by side.
const STEPS = 70;

type Leaves = Map<string, Json>;
interface Written { by: Actor["kind"]; version: number; value: Json }

/** Every value of a document under `id:path`; the object itself under `id`. */
function leavesOf(doc: CanvasDocument): Leaves {
  const leaves: Leaves = new Map();
  for (const group of [doc.boxes, doc.nodes, doc.edges, doc.notes]) {
    for (const object of Object.values(group)) for (const [key, value] of leavesOfObject(object)) leaves.set(key, value);
  }
  return leaves;
}

function leavesOfObject(object: { id: string }): Leaves {
  const leaves: Leaves = new Map([[object.id, true]]);
  const walk = (value: Json, path: string) => {
    const nested = path.split("/")[0] === "data" && typeof value === "object" && value !== null && !Array.isArray(value);
    if (nested && Object.keys(value).length > 0) for (const [key, child] of Object.entries(value)) walk(child, `${path}/${key}`);
    else if (!nested) leaves.set(`${object.id}:${path}`, value);
  };
  for (const [key, value] of Object.entries(object)) if (key !== "id" && key !== "measured") walk(value as Json, key);
  return leaves;
}

/** Who wrote each value, worked out only from what the document looked like before and after. */
class Ledger {
  readonly #entries = new Map<string, Written[]>();

  record(change: Change, before: Leaves, after: Leaves): void {
    const by = change.actor.kind;
    for (const [key, value] of after) {
      if (before.has(key) && JSON.stringify(before.get(key)) === JSON.stringify(value)) continue;
      const past = this.#entries.get(key) ?? [];
      if (change.kind !== "edit") {
        // An old value came back: it is again its writer's, not of the one who restored it.
        const old = past.findLast((entry) => JSON.stringify(entry.value) === JSON.stringify(value));
        if (old) {
          this.#entries.set(key, [...past, old]);
          continue;
        }
      }
      this.#entries.set(key, [...past, { by, version: change.version, value }]);
    }
  }

  last(key: string): Written {
    return this.#entries.get(key)?.at(-1) as Written;
  }
}

export function testSeeds(first: number, count: number): void {
  const chosen = process.env["CANVAS_SEED"];
  const seeds = chosen ? [Number(chosen)] : Array.from({ length: count }, (_, i) => first + i);
  test(`随机交替修改：任意一方撤销、重做或退回后，另一方写入的内容和连线都还在（C-11、C-15、C-16），种子 ${seeds[0]} 起`, { timeout: 120_000 }, () => run(seeds));
}

async function run(seeds: number[]): Promise<void> {
  const totals: Record<string, number> = {};
  for (const seed of seeds) {
    try {
      await play(seed, totals);
    } catch (error) {
      throw new Error(`seed ${seed}（重现：CANVAS_SEED=${seed}）：${(error as Error).stack}`);
    }
  }
  // The run is only worth something if every kind of step really happened, and often enough.
  if (seeds.length > 1) {
    for (const kind of ["edit", "undo", "redo", "revert", "skipped", "conflict"]) {
      assert.ok((totals[kind] ?? 0) > 150, `too few "${kind}": ${JSON.stringify(totals)}`);
    }
  }
}

async function play(seed: number, totals: Record<string, number>): Promise<void> {
  const r = random(seed);
  const s = setup();
  const ledger = new Ledger();
  const count = (kind: string) => (totals[kind] = (totals[kind] ?? 0) + 1);

  const settle = (result: SubmitResult, before: CanvasDocument, protect: boolean): Change | undefined => {
    const after = s.doc();
    if (!result.ok) {
      assert.equal(after, before, "a refused request changed the document");
      if (result.errors.some((error) => error.code === "conflict")) count("conflict");
      return undefined;
    }
    const { change } = result;
    if (!change) return undefined;
    count(change.kind);
    if (result.skipped.length > 0) count("skipped");
    assert.equal(after.version, before.version + 1);
    openDocument(after); // every reference still holds
    assert.deepEqual(leavesOf(applyEdits(before, change.edits)), leavesOf(after));
    const [old, now] = [leavesOf(before), leavesOf(after)];
    if (protect) {
      const target = s.source.snapshot().changes.find((c) => c.id === change.target) as Change;
      for (const [key, value] of old) {
        const written = ledger.last(key);
        if (written.by === change.actor.kind) continue;
        // Taking back an undo or a revert may take away older things again; never newer ones.
        if (target.kind !== "edit" || change.kind === "redo") if (written.version <= target.version) continue;
        // C-15: having moved or resized a new object is not using it, so it may go.
        const [id, path] = key.split(":") as [string, string | undefined];
        if ((path === "at" || path === "size") && !now.has(id)) continue;
        assert.deepEqual(now.get(key), value, `${change.kind} of ${target.id} by ${change.actor.kind} lost ${key}`);
      }
    }
    ledger.record(change, old, now);
    return change;
  };

  for (let step = 0; step < STEPS; step++) {
    const actor = r.next() < 0.5 ? user : agent;
    const before = s.doc();
    const roll = r.next();
    if (roll < 0.62) {
      const ops = Array.from({ length: 1 + r.int(4) }, () => randomOperation(before, actor, r));
      const stale = Math.max(0, before.version - (r.next() < 0.5 ? r.int(12) : 0));
      const result = await s.canvas.submit({ actor, ops, ...(actor.kind === "agent" && { base: stale }) }, { check: false });
      const change = settle(result, before, false);
      if (change && r.next() < 0.15) {
        // Nobody came in between, so undo and redo are exact.
        const done = s.doc();
        settle(await s.canvas.undo({ actor }), done, true);
        assert.deepEqual(leavesOf(s.doc()), leavesOf(before), "undo at once is not exact");
        const undone = s.doc();
        settle(await s.canvas.redo({ actor }), undone, true);
        assert.deepEqual(leavesOf(s.doc()), leavesOf(done), "redo at once is not exact");
      }
    } else if (roll < 0.8) {
      settle(await s.canvas.undo({ actor }), before, true);
    } else if (roll < 0.87) {
      settle(await s.canvas.redo({ actor }), before, true);
    } else {
      const { changes } = s.source.snapshot();
      const options = changes.filter((change) => actor.kind === "user" || change.actor.kind === "agent");
      if (options.length === 0) continue;
      const target = r.pick(options.slice(-12));
      const items = target.edits.length > 1 && r.next() < 0.3 ? [r.pick(target.edits).id] : undefined;
      const request = { actor, change: target.id, ...(items && { items }) };
      const first = await s.canvas.revert(request);
      // The other side's work is only at stake when somebody takes back a change of their own.
      const own = target.actor.kind === actor.kind;
      settle(first, before, own);
      if (first.ok) continue;
      const keys = first.errors.flatMap((error) => (error.conflict ? [error.conflict.key] : []));
      if (keys.length === 0) continue;
      const resolve = Object.fromEntries(keys.map((key) => [key, "keep" as const]));
      settle(await s.canvas.revert({ ...request, resolve }), before, own);
    }
  }
}

function randomOperation(doc: CanvasDocument, actor: Actor, r: ReturnType<typeof random>): Operation {
  const [nodes, boxes, edges, notes] = [doc.nodes, doc.boxes, doc.edges, doc.notes].map((group) => Object.keys(group)) as [string[], string[], string[], string[]];
  const text = () => `${actor.kind}-${r.int(1000)}`;
  const spot = () => (actor.kind === "user" && r.next() < 0.7
    ? { position: { x: r.int(1500), y: r.int(1000) } }
    : nodes.length > 0 && r.next() < 0.4 ? { place: { [r.pick(["after", "before", "above", "below", "near"])]: r.pick(nodes) } } : {});
  const add = (): Operation => {
    const place = spot();
    const box = boxes.length > 0 && !("place" in place) && r.next() < 0.6 ? { box: r.pick(boxes) } : {};
    return r.next() < 0.7
      ? { op: "addNode", type: "card", title: text(), data: { text: text() }, ...box, ...place }
      : { op: "addNode", type: "table", data: { rows: { r1: { name: text() }, r2: { name: text(), score: r.int(10) } } }, ...box, ...place };
  };
  const roll = r.int(20);
  if (roll < 4 || nodes.length < 3) return add();
  if (roll === 4 || boxes.length === 0) return { op: "addBox", title: text() };
  const id = r.pick(nodes);
  if (roll < 9) {
    if (r.next() < 0.3) return { op: "updateNode", id, title: text() };
    const path = `rows/r${1 + r.int(2)}/score`;
    return doc.nodes[id]?.type === "card"
      ? { op: "updateNode", id, data: r.next() < 0.2 ? { text: text() } : { status: r.pick(["todo", "done"]) } }
      : r.next() < 0.7 ? { op: "updateNode", id, set: { [path]: r.int(10) } } : { op: "updateNode", id, set: { [`rows/${r.pick(["r3", "r4"])}`]: { name: text() } } };
  }
  if (roll === 9) return { op: "moveNode", id, ...(r.next() < 0.5 ? { box: r.next() < 0.3 ? null : r.pick(boxes) } : { place: { near: id } }) };
  if (roll === 10) return { op: "removeNode", id };
  if (roll < 14) return { op: "addEdge", from: id, to: r.pick([...nodes, ...boxes]), label: text() };
  if (roll === 14 && edges.length > 0) return r.next() < 0.5 ? { op: "updateEdge", id: r.pick(edges), label: text() } : { op: "updateEdge", id: r.pick(edges), to: id };
  if (roll === 15 && edges.length > 0) return { op: "removeEdge", id: r.pick(edges) };
  if (roll === 16) return notes.length > 0 && r.next() < 0.5 ? { op: "addNote", replyTo: r.pick(notes), text: text() } : { op: "addNote", on: r.pick([...nodes, ...edges, ...boxes]), text: text() };
  if (roll === 17) {
    const box = r.pick(boxes);
    return r.next() < 0.5 ? { op: "removeBox", id: box, contents: r.next() < 0.3 ? "delete" : "keep" } : { op: "updateBox", id: box, title: text() };
  }
  if (roll === 18) return r.next() < 0.3 ? { op: "arrange", all: r.next() < 0.5 } : { op: "duplicate", ids: [id, r.pick(nodes)] };
  return r.next() < 0.5 ? { op: "resizeNode", id, size: { w: 100 + r.int(300), h: 60 + r.int(200) } } : { op: "updateNode", id, readonly: r.next() < 0.3 };
}
