// Works out what charts, timelines, people and mind maps show, as a data source of your own might do.
import type { CanvasDocument, CanvasNode, JsonObject, MemorySource } from "../../src/core/index.ts";
import type { Topic } from "./mind.ts";
import { inOrder, types } from "./types.ts";
import type { Budget, MindMap, Task, Todo } from "./types.ts";

type Work = (node: CanvasNode, document: CanvasDocument) => JsonObject | null;
const works: Record<string, Work> = {
  chart(node, document) {
    const rows = before(node, document).flatMap((from) => (from.type === "budget" ? inOrder((from.data as Budget).rows) : []))
      .map(([, { name, plan, spent = 0 }]) => ({ name, plan, spent }));
    return rows.length > 0 ? { rows } : null;
  },
  progress(_, { nodes }) {
    const count = { done: 0, doing: 0, blocked: 0, todo: 0, items: 0, ticked: 0 };
    for (const { type, data } of Object.values(nodes)) {
      if (type === "task") count[(data as Task).status ?? "todo"]++;
      const items = type === "todo" ? Object.values((data as Todo).items ?? {}) : [];
      count.items += items.length;
      count.ticked += items.filter((item) => item.done).length;
    }
    return count;
  },
  timeline(node, document) {
    const tasks = [...new Set(before(node, document))].filter(({ type }) => type === "task").map(({ title, data }) => {
      const { due = "", status = "todo", owner = "" } = data as Task;
      return { title, due, status, owner };
    });
    return tasks.length > 0 ? { tasks: tasks.sort((a, b) => ((a.due || "9") < (b.due || "9") ? -1 : 1)) } : null;
  },
  person({ title }, { nodes }) {
    const tasks = Object.values(nodes).filter(({ type, data }) => type === "task" && (data as Task).owner === title);
    return { tasks: tasks.map(({ id, title: name, data }) => ({ id, title: name, status: (data as Task).status ?? "todo" })) };
  },
  mindmap(node, document) {
    const { show = "own" } = node.data as unknown as MindMap;
    return show === "own" ? null : { tree: tree(document, show === "files") as never };
  },
};

/** Writes only what has changed, or it would never come to rest. */
export function follow(source: MemorySource): void {
  const { document } = source.snapshot();
  const values: Record<string, JsonObject | null> = {};
  for (const node of Object.values(document.nodes)) {
    if (!Object.hasOwn(works, node.type)) continue;
    const next = (works[node.type] as Work)(node, document);
    if (JSON.stringify(next) !== JSON.stringify(node.computed ?? null)) values[node.id] = next;
  }
  if (Object.keys(values).length > 0) source.setComputed(values);
}

/** The nodes with an edge to this one; a box stands for the nodes in it. */
function before({ id }: CanvasNode, { nodes, edges }: CanvasDocument): CanvasNode[] {
  return Object.values(edges).filter((edge) => edge.to.id === id)
    .flatMap(({ from }) => nodes[from.id] ?? Object.values(nodes).filter(({ at }) => at.box === from.id));
}

const FILES = ["image", "file", "link"];
const MOST = 300;

/** Boxes with their nodes, and nodes with their items. `files`: only pictures, files and links. */
function tree({ boxes, nodes }: CanvasDocument, files: boolean): Topic[] {
  let count = 0;
  const topics = (box: string | null): Topic[] => Object.values(nodes)
    .filter(({ at, type }) => at.box === box && (!files || FILES.includes(type)))
    .flatMap(({ id, title, type, data }) => {
      if (++count > MOST) return [];
      const items = files ? [] : types.find((one) => one.type === type)?.items?.(data as never, {}) ?? [];
      return [{ id, text: title, kind: type, children: items.slice(0, 20).map((item) => ({ id, text: item.label || item.id, children: [] })) }];
    });
  const inBoxes = Object.values(boxes).map(({ id, title }) => ({ id, text: title, kind: "box", children: topics(id) }));
  const all = [...inBoxes.filter(({ children }) => !files || children.length > 0), ...topics(null)];
  return count > MOST ? [...all, { id: "", text: `还有 ${count - MOST} 个没有列出`, children: [] }] : all;
}
