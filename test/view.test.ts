// The parts of the view that need no browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeTypes } from "../src/core/nodes.ts";
import type { CanvasBox } from "../src/core/types.ts";
import { fitRect, originOnScreen, toCanvas, zoomAt } from "../src/react/camera.ts";
import { BatchSize, DEFAULT_FORMS, nextMode } from "../src/react/forms.ts";
import { COLLAPSE, buttonsOf, looksOf } from "../src/react/boxes.ts";
import type { BoxLook } from "../src/react/boxes.ts";
import { buildScene, cut, route } from "../src/react/scene.ts";
import { build } from "./view-helpers.ts";

test("R-2 切换倍率上下有间隔，不来回跳", () => {
  const next = (mode: "full" | "summary", zoom: number) => nextMode(mode, zoom, DEFAULT_FORMS);
  assert.equal(next("full", 0.54), "full");
  assert.equal(next("full", 0.52), "summary");
  assert.equal(next("summary", 0.56), "summary");
  assert.equal(next("summary", 0.58), "full");
});

test("R-3 每帧挂载数量随耗时增减，至少一个", () => {
  const batch = new BatchSize(6);
  for (let i = 0; i < 10; i++) batch.report(1, 16);
  assert.equal(batch.size, 6);
  for (let i = 0; i < 10; i++) batch.report(30, 60);
  assert.equal(batch.size, 1);
});

test("缩放时光标下的点不动", () => {
  const camera = { x: 100, y: -40, zoom: 0.8 };
  const at = { x: 300, y: 200 };
  const before = toCanvas(camera, at);
  const after = toCanvas(zoomAt(camera, at, 1.7), at);
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9);
});

test("看全图时内容居中，且不放大", () => {
  const camera = fitRect({ x: 0, y: 0, w: 100, h: 100 }, { w: 1000, h: 500 });
  assert.deepEqual(camera, { x: -450, y: -200, zoom: 1 });
});

test("R-5 两层共用的原点落在整设备像素上", () => {
  for (const dpr of [1, 1.5, 2]) {
    const { x, y } = originOnScreen({ x: 12.345, y: -7.77, zoom: 0.83 }, dpr);
    assert.ok(Math.abs(x * dpr - Math.round(x * dpr)) < 1e-9 && Math.abs(y * dpr - Math.round(y * dpr)) < 1e-9);
  }
});

test("没变的节点在新场景里保持原对象", () => {
  const { document, type } = build(6);
  const types = new NodeTypes([type]);
  const first = buildScene(document, types);
  const node = document.nodes["k2"];
  assert.ok(node);
  const second = buildScene({ ...document, nodes: { ...document.nodes, k2: { ...node, title: "新" } } }, types, first);
  assert.notEqual(second.nodes.get("k2"), first.nodes.get("k2"));
  assert.equal(second.nodes.get("k3"), first.nodes.get("k3"));
});

test("连线从相对的两边出入", () => {
  const { curve } = route({ x: 0, y: 0, w: 100, h: 50 }, { x: 300, y: 0, w: 100, h: 50 });
  assert.deepEqual([curve[0], curve[6]], [100, 300]);
  const down = route({ x: 0, y: 0, w: 100, h: 50 }, { x: 0, y: 200, w: 100, h: 50 }).curve;
  assert.deepEqual([down[1], down[7]], [50, 200]);
});

test("截断文字不切开字符", () => {
  assert.equal(cut("短", 100), "短");
  const text = cut("😀😀😀😀😀😀😀😀", 60);
  assert.ok(text.endsWith("…") && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(text));
});


/** A document with one box and two nodes in it. */
function boxed(collapsed: boolean) {
  const { document, type } = build(2);
  const box: CanvasBox = { id: "b", title: "盒子", at: { x: 0, y: 0, box: null, by: "user" }, size: { w: 400, h: 150, by: "user" }, collapsed };
  const nodes = Object.fromEntries(Object.values(document.nodes).map((node) => [node.id, { ...node, at: { ...node.at, box: "b" } }]));
  return { document: { ...document, nodes, boxes: { b: box } }, types: new NodeTypes([type]), box };
}

test("盒子的附加显示：没有变化时场景里仍是原来的盒子，也不写进文档", () => {
  const { document, types, box } = boxed(false);
  const view = (text: string) => looksOf(document, (_, { count, nodes }) => ({ status: { text: `${text} ${count} ${nodes.length}` }, actions: [{ id: "a", label: "做", run: () => text }] }));
  const scene = (text: string, previous?: ReturnType<typeof buildScene>) => buildScene(document, types, previous, new Set(), { looks: view(text), collapsible: true });
  const first = scene("好");
  assert.equal(first.boxes.get("b")?.look.status?.text, "好 2 2");
  assert.equal(scene("好", first).boxes.get("b"), first.boxes.get("b"), "a new function that says the same");
  assert.notEqual(scene("坏", first).boxes.get("b"), first.boxes.get("b"));
  assert.equal(first.boxes.get("b")?.box, box);
});

test("收起的盒子：行数决定高度，最多四行，不超过原来的高度；不给内容时写明节点数", () => {
  const height = (look: BoxLook) => {
    const { document, types } = boxed(true);
    const { rect, lines } = buildScene(document, types, undefined, new Set(), { looks: new Map([["b", look]]), collapsible: true }).boxes.get("b") ?? assert.fail();
    return [rect.h, lines.length, lines[0]];
  };
  assert.deepEqual(height({}), [84, 1, "已收起，2 个节点"]);
  assert.deepEqual(height({ collapsed: { lines: ["甲", "乙", "丙"] } }), [136, 3, "甲"]);
  assert.deepEqual(height({ collapsed: { lines: ["甲", "乙", "丙", "丁", "戊"] } }), [150, 4, "甲"]);
});

test("盒子的按钮：放不下的不显示，收起按钮总在；一个盒子出错不影响别的", (t) => {
  const { document, box } = boxed(false);
  const actions = ["一个很长的按钮", "又一个很长的按钮", "第三个很长的按钮"].map((label, i) => ({ id: `${i}`, label, run: () => undefined }));
  const shown = (width: number, collapsible = true) => buttonsOf({ actions }, box, width, collapsible).map(({ id }) => id);
  assert.deepEqual(shown(800), ["0", "1", "2", COLLAPSE]);
  assert.deepEqual(shown(400), ["0", COLLAPSE]);
  assert.deepEqual(shown(160), [COLLAPSE]);
  assert.deepEqual(shown(160, false), []);
  t.mock.method(console, "error", () => undefined);
  const two = { ...document, boxes: { b: box, c: { ...box, id: "c" } } };
  const looks = looksOf(two, ({ id }) => { if (id === "b") throw new Error("坏了"); return { status: { text: "好" } }; });
  assert.deepEqual([...looks.keys()], ["c"]);
});
