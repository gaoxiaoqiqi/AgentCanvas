// Nodes with a shape of their own; how they look and behave in a browser is in test/browser/edit.test.mjs.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { textWidth } from "../src/core/nodes.ts";
import type { CanvasNode } from "../src/core/types.ts";
import { recordShape, wrap } from "../src/react/shape.ts";
import { build } from "./view-helpers.ts";

const node = build(1).document.nodes["k0"] as CanvasNode;
const texts = (marks: ReturnType<typeof recordShape>) => marks.flatMap((mark) => (mark.kind === "text" ? [mark.line] : []));

test("断行：中文随处可断，英文按词断，放不下的末行加省略号，每行都不超宽", () => {
  assert.deepEqual(wrap("一二三四五", 28, 9), ["一二", "三四", "五"]);
  assert.deepEqual(wrap("one two three", 60, 9), ["one two", "three"]);
  assert.deepEqual(wrap("一\n二", 100, 9), ["一", "二"]);
  assert.deepEqual(wrap("", 100, 9), [""]);
  for (const text of ["一二三四五六七八九十", "supercalifragilistic word", "混排 mixed 文字 and 更多 more"]) {
    for (const most of [1, 2, 3]) {
      const lines = wrap(text, 62, most);
      assert.ok(lines.length <= most, text);
      for (const line of lines) assert.ok(textWidth(line) <= 62, `${line} is ${textWidth(line)}`);
    }
  }
  assert.match(wrap("一二三四五六七八九十", 62, 2)[1] as string, /…$/);
});

test("图形：记下要画什么；文字在区域里居中；数据是副本，改了也不影响文档", () => {
  const marks = recordShape((pen, { data, w, h }) => {
    (data as { text?: string }).text = "改掉";
    pen.polygon({ points: [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], fill: "card", stroke: "accent" });
    pen.text({ text: "是否", x: 0, y: 0, w, h });
  }, node, 100, 60);
  assert.deepEqual(marks[0], { kind: "polygon", points: [[50, 0], [100, 30], [50, 60], [0, 30]], paint: { fill: "card", stroke: "accent", width: 1.5 } });
  assert.deepEqual(marks[1], { kind: "text", x: 50, y: 30, line: "是否", size: 14, bold: false, color: "text", align: "center" });
  assert.equal((node.data as { text?: string }).text, "内容 0");
});

test("图形出错、给出不是数字的位置、画得太多：都只在这个节点里说明，不留下半张图", () => {
  const quiet = mock.method(console, "error", () => {});
  const cases: [Parameters<typeof recordShape>[0], RegExp][] = [
    [(pen) => { pen.rect({ x: 0, y: 0, w: 1, h: 1 }); throw new Error("没有数据"); }, /没有数据/],
    [(pen) => pen.line({ points: [[0, 0], [NaN, 1]] }), /要是数字/],
    [(pen) => { for (;;) pen.rect({ x: 0, y: 0, w: 1, h: 1 }); }, /最多 300/],
    [(pen) => pen.line({ points: Array.from({ length: 201 }, () => [0, 0] as const) }), /最多 200/],
  ];
  for (const [draw, why] of cases) {
    const marks = recordShape(draw, node, 400, 200);
    assert.match(texts(marks).join(""), why);
    assert.equal(marks.filter((mark) => mark.kind !== "text").length, 1, "only the plain card");
  }
  assert.equal(quiet.mock.callCount(), cases.length);
  quiet.mock.restore();
});
