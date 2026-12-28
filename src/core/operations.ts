import type { OperationName, Schema } from "./types.ts";

const id: Schema = { type: "string", minLength: 1, maxLength: 128, description: "标识，或同一批里用 ref 起的名字，如 $a" };
const newId: Schema = { type: "string", description: "自带的标识，可省略" };
const ref: Schema = { type: "string", pattern: "^\\$[A-Za-z0-9_-]{1,31}$", description: "给新对象起的临时名字，如 $a，后面的操作可以用它" };
const title: Schema = { type: "string", maxLength: 200 };
const text: Schema = { type: "string", minLength: 1, maxLength: 4000 };
const flag: Schema = { type: "boolean" };
const length: Schema = { type: "number", minimum: 1, maximum: 100000 };
const coordinate: Schema = { type: "number", minimum: -10000000, maximum: 10000000 };
const size: Schema = object({ w: length, h: length }, ["w", "h"]);
const fit: Schema = { const: true, description: "刚好装下内容；与 size 二选一" };
const box: Schema = { type: ["string", "null"], description: "放进哪个盒子；null 表示不在盒子里" };
const place: Schema = {
  ...object({ after: id, before: id, above: id, below: id, near: id }, []),
  description: "相对另一个节点或盒子的位置，只能用其中一个",
};
const position: Schema = {
  ...object({ x: coordinate, y: coordinate }, ["x", "y"]),
  description: "左上角的画布坐标；Agent 默认不能用",
};
const endpoint: Schema = {
  anyOf: [id, object({ id, item: { type: "string", minLength: 1 } }, ["id"])],
  description: "节点或盒子的标识，或 { id, item } 表示节点里的某一项",
};
const creating = { id: newId, ref };
const placing = { place, position };
const states = { collapsed: flag, confine: flag, readonly: flag };

function object(properties: Record<string, Schema>, required: string[]): Schema {
  return { type: "object", properties, required, additionalProperties: false };
}

function operation(name: OperationName, description: string, properties: Record<string, Schema>, required: string[]): Schema {
  const base: Schema = { type: "integer", minimum: 0, description: "只对这一条生效：最近一次读到这个对象时的版本" };
  return { description, ...object({ op: { const: name }, ...properties, base }, ["op", ...required]) };
}

/** The format of every operation. Submissions are checked against exactly these. */
export const operationSchemas: Record<OperationName, Schema> = {
  updateCanvas: operation("updateCanvas", "改画布标题或只读状态", { title, readonly: flag }, []),
  addBox: operation("addBox", "新建盒子", { ...creating, title, size, ...states, ...placing }, ["title"]),
  updateBox: operation("updateBox", "改盒子的标题或状态", { id, title, ...states }, ["id"]),
  moveBox: operation("moveBox", "移动盒子，里面的节点一起走", { id, ...placing }, ["id"]),
  resizeBox: operation("resizeBox", "改盒子大小", { id, size, fit }, ["id"]),
  removeBox: operation("removeBox", "删除盒子", {
    id,
    contents: { enum: ["keep", "delete"], description: "里面的节点：keep 留在原处（默认），delete 一起删除" },
  }, ["id"]),
  addNode: operation("addNode", "新建节点", {
    ...creating, type: { type: "string" }, title, data: { type: "object" }, box, size, readonly: flag, ...placing,
  }, ["type"]),
  updateNode: operation("updateNode", "改节点的标题或数据", {
    id, title, readonly: flag,
    data: { type: "object", description: "替换列出的顶层键，其余不动" },
    set: { type: "object", description: "按路径改深处的值，如 { \"rows/r1/score\": 3 }" },
    unset: { type: "array", items: { type: "string", minLength: 1 }, description: "删除这些路径上的值" },
  }, ["id"]),
  moveNode: operation("moveNode", "移动节点", { id, box, ...placing }, ["id"]),
  resizeNode: operation("resizeNode", "改节点大小", { id, size, fit }, ["id"]),
  removeNode: operation("removeNode", "删除节点，相关连线和批注一并删除", { id }, ["id"]),
  addEdge: operation("addEdge", "新建连线", { ...creating, from: endpoint, to: endpoint, type: { type: "string" }, label: title }, ["from", "to"]),
  updateEdge: operation("updateEdge", "改接连线，或改它的类型和文字", { id, from: endpoint, to: endpoint, type: { type: "string" }, label: title }, ["id"]),
  removeEdge: operation("removeEdge", "删除连线", { id }, ["id"]),
  addNote: operation("addNote", "留言或回复，on 和 replyTo 至少一个", { ...creating, on: id, replyTo: id, text }, ["text"]),
  updateNote: operation("updateNote", "改留言，或标记为已处理", { id, text, resolved: flag }, ["id"]),
  removeNote: operation("removeNote", "删除留言和它的回复", { id }, ["id"]),
  arrange: operation("arrange", "自动排列；默认不动用户摆好的对象", {
    box: { ...id, description: "只排这个盒子的内部" },
    all: { type: "boolean", description: "连用户摆好的也重排" },
    layout: { enum: ["right", "down", "grid", "mind"], description: "right 沿连线从左到右（默认），down 沿连线从上到下，grid 不看连线，排成网格，mind 像思维导图：源头在中间，分支向两边展开" },
  }, []),
  duplicate: operation("duplicate", "复制对象，保留它们之间的连线", { ids: { type: "array", items: id, minItems: 1 }, box, ...placing }, ["ids"]),
  paste: operation("paste", "粘贴之前复制的对象", {
    clip: object({
      boxes: { type: "array", items: { type: "object" } },
      nodes: { type: "array", items: { type: "object" } },
      edges: { type: "array", items: { type: "object" } },
    }, ["boxes", "nodes", "edges"]),
    box, ...placing,
  }, ["clip"]),
};
