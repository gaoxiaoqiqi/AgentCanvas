// A small canvas: a weekend, and where to go.
import { apply, createDocument } from "../../src/core/index.ts";
import type { CanvasDocument } from "../../src/core/index.ts";
import { types } from "./types.ts";

export function start(): CanvasDocument {
  const result = apply(createDocument({ id: "demo", title: "周末去哪儿" }), {
    actor: { kind: "user", id: "me" },
    ops: [
      { op: "addBox", id: "facts", title: "已知条件" },
      { op: "addNode", type: "note", id: "who", box: "facts", title: "谁去", data: { text: "四个人，其中一个孩子" } },
      { op: "addNode", type: "note", id: "budget", place: { after: "who" }, title: "预算", data: { text: "每人不超过 300 元\n不住宿" } },
      { op: "addNode", type: "note", id: "wishes", place: { below: "who" }, title: "想要什么", data: { text: "少走路，有吃的，下雨也能去" } },
      { op: "addBox", id: "compare", title: "比较", place: { after: "facts" } },
      { op: "addNode", type: "scores", id: "options", box: "compare", title: "三个去处", data: { rows: {
        lake: { order: "a", name: "湖边野餐", time: 4, cost: 5, fun: 3 }, museum: { order: "b", name: "科技馆", time: 3, cost: 4, fun: 4 }, hill: { order: "c", name: "爬山", time: 2, cost: 5, fun: 3 },
      } } },
      { op: "addNode", type: "note", id: "weather", place: { below: "options" }, title: "天气", data: { text: "周六有雨，周日转晴" } },
      { op: "addBox", id: "result", title: "决定", place: { after: "compare" } },
      { op: "addNode", type: "note", id: "decision", box: "result", title: "结论", data: { text: "周六去科技馆" } },
      { op: "addNode", type: "gate", id: "rain", place: { below: "weather" }, title: "会下雨吗？" },
      { op: "addNode", type: "todo", id: "prepare", place: { below: "decision" }, title: "出发前", data: { items: {
        t1: { order: "a", text: "买门票", done: true }, t2: { order: "b", text: "查地铁末班车" }, t3: { order: "c", text: "带雨伞" },
      } } },
      { op: "addEdge", from: "budget", to: "options", label: "限制花费" },
      { op: "addEdge", from: "wishes", to: "options" },
      { op: "addEdge", from: "options", to: "decision", label: "选最高分" },
      { op: "addEdge", from: "weather", to: "rain", type: "hint" },
      { op: "addEdge", from: "rain", to: "decision", label: "会" },
      { op: "addEdge", from: "decision", to: "prepare" },
    ],
  }, { types });
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.document;
}
