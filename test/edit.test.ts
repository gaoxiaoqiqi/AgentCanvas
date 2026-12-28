// The calculations behind selecting, dragging and connecting; what they lead to in a browser is in test/browser/edit.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, createDocument } from "../src/core/index.ts";
import type { CanvasDocument, Operation } from "../src/core/index.ts";
import { NodeTypes } from "../src/core/nodes.ts";
import { draftRect, liftedBy } from "../src/react/draft.ts";
import { hitTest, inMarquee, isLocked, nextInDirection, ports, streamOf } from "../src/react/hit.ts";
import { COLLAPSED, buildScene, rectOf } from "../src/react/scene.ts";
import type { Scene } from "../src/react/scene.ts";
import { type } from "./view-helpers.ts";

const types = new NodeTypes([type]);
const size = { w: 100, h: 50 };
function make(extra: Operation[] = []): { document: CanvasDocument; scene: Scene } {
  const node = (id: string, x: number, y: number, box?: string): Operation =>
    ({ op: "addNode", type: "card", id, title: id, position: { x, y }, size, ...(box && { box }) });
  const result = apply(createDocument({ id: "d" }), {
    actor: { kind: "user", id: "u" },
    ops: [
      { op: "addBox", id: "b", title: "盒子", position: { x: 0, y: 0 }, size: { w: 400, h: 300 } },
      node("a", 20, 100, "b"), node("c", 200, 100, "b"), node("d", 600, 100), node("e", 600, 400),
      { op: "addEdge", id: "ac", from: "a", to: "c" }, { op: "addEdge", id: "cd", from: "c", to: "d" }, { op: "addEdge", id: "de", from: "d", to: "e" },
      ...extra,
    ],
  }, { types: [type] });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return { document: result.document, scene: buildScene(result.document, types) };
}

test("命中：节点在连线之上，连线在盒子之上；盒子里面的空白不算盒子", () => {
  const { scene } = make();
  assert.deepEqual(hitTest(scene, { x: 30, y: 110 }, 1), { kind: "node", id: "a" });
  assert.deepEqual(hitTest(scene, { x: 160, y: 128 }, 1), { kind: "edge", id: "ac" });
  assert.deepEqual(hitTest(scene, { x: 100, y: 20 }, 1), { kind: "box", id: "b" });
  assert.equal(hitTest(scene, { x: 100, y: 250 }, 1), undefined);
  assert.equal(hitTest(scene, { x: 160, y: 140 }, 1), undefined, "next to an edge");
  assert.deepEqual(hitTest(scene, { x: 160, y: 140 }, 4), { kind: "edge", id: "ac" }, "zoomed out, the same distance is less on screen");
});

test("命中：改大小的角、连线端点、拉线的圆点先于底下的东西", () => {
  const { scene } = make();
  assert.deepEqual(hitTest(scene, { x: 699, y: 149 }, 1, { corner: "d" }), { kind: "corner", id: "d" });
  const [, [side, at]] = ports(rectOf(scene, "d") as never, 1) as [never, ["right", { x: number; y: number }]];
  assert.deepEqual(hitTest(scene, at, 1, { ports: "d" }), { kind: "port", id: "d", side });
  assert.deepEqual(hitTest(scene, { x: 599, y: 125 }, 1, { ends: "cd" }), { kind: "end", id: "cd", end: "to" });
  assert.deepEqual(hitTest(scene, { x: 30, y: 110 }, 1, { ports: "gone", corner: "gone", ends: "gone" }), { kind: "node", id: "a" });
});

test("框选：碰到的节点，加上整个在里面的盒子；盒子选中时不再单列里面的节点", () => {
  const { scene } = make();
  assert.deepEqual(inMarquee(scene, { x: 250, y: 90, w: 400, h: 30 }), ["c", "d"]);
  assert.deepEqual(inMarquee(scene, { x: -10, y: -10, w: 800, h: 400 }), ["b", "d"]);
});

test("按方向找下一个：近的、正前方的优先", () => {
  const { scene } = make();
  const from = (id: string) => rectOf(scene, id) as never;
  assert.equal(nextInDirection(scene, from("d"), "bottom", "d"), "e");
  assert.equal(nextInDirection(scene, from("d"), "left", "d"), "c");
  assert.equal(nextInDirection(scene, from("d"), "right", "d"), undefined);
});

test("上下游：两个方向一直找到底，有环也能结束", () => {
  assert.deepEqual([...streamOf(make().scene, ["c"])].sort(), ["ac", "cd", "de"]);
  assert.deepEqual([...streamOf(make().scene, ["d"])].sort(), ["ac", "cd", "de"]);
  const { scene } = make([{ op: "addNode", type: "card", id: "f", title: "f", position: { x: 900, y: 400 }, size }, { op: "addEdge", id: "fd", from: "f", to: "d" }]);
  assert.deepEqual([...streamOf(scene, ["a"])].sort(), ["ac", "cd", "de"], "not other ways into what lies downstream");
  assert.deepEqual([...streamOf(make([{ op: "addEdge", id: "ea", from: "e", to: "a" }]).scene, ["a"])].sort(), ["ac", "cd", "de", "ea"]);
});

test("收起的盒子：里面的节点不画，连线接到盒子上并合并，两端都在里面的不画", () => {
  const { scene } = make([
    { op: "addEdge", from: "a", to: "d", label: "还有" }, { op: "updateBox", id: "b", collapsed: true },
  ]);
  assert.deepEqual([...scene.nodes.keys()], ["d", "e"]);
  assert.equal(rectOf(scene, "b")?.h, COLLAPSED);
  assert.equal(scene.boxes.get("b")?.count, 2);
  assert.deepEqual(scene.edges.map(({ from, to, ids }) => [from, to, ids.length]), [["b", "d", 2], ["d", "e", 1]]);
  assert.deepEqual(hitTest(scene, { x: 100, y: 70 }, 1), { kind: "box", id: "b" }, "all of it can be grabbed");
});

test("拖动草稿：从起点算，对方移动了也不跳；盒子里的节点跟着盒子；相关连线一起离开底层", () => {
  const { scene } = make();
  const move = { from: new Map([["d", { x: 600, y: 100 }]]), by: { x: 5, y: 6 } };
  assert.deepEqual(draftRect(scene, { move }, "d"), { x: 605, y: 106, ...size });
  const moved = make([{ op: "moveNode", id: "d", position: { x: 0, y: 900 } }]).scene;
  assert.deepEqual(draftRect(moved, { move }, "d"), { x: 605, y: 106, ...size });
  assert.deepEqual([...liftedBy(scene, { move })].sort(), ["cd", "d", "de"]);
  const box = { move: { from: new Map([["b", { x: 0, y: 0 }]]), by: { x: 10, y: 0 } } };
  assert.deepEqual(draftRect(scene, box, "a"), { x: 30, y: 100, ...size });
  assert.equal(draftRect(scene, box, "d"), undefined);
  assert.deepEqual([...liftedBy(scene, box)].sort(), ["a", "ac", "b", "c", "cd"]);
  assert.equal(liftedBy(scene, { marquee: { x: 0, y: 0, w: 1, h: 1 } }).size, 0);
});

test("只读：画布、盒子、节点各自算数，节点随盒子", () => {
  assert.deepEqual(["a", "b", "d"].map((id) => isLocked(make([{ op: "updateBox", id: "b", readonly: true }]).document, id)), [true, true, false]);
  assert.deepEqual(["a", "b", "d"].map((id) => isLocked(make([{ op: "updateNode", id: "a", readonly: true }]).document, id)), [true, false, false]);
  const { document, scene } = make([{ op: "updateCanvas", readonly: true }]);
  assert.equal(isLocked(document, "d"), true);
  assert.equal(scene.nodes.get("d")?.locked, true);
});
