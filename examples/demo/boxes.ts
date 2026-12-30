// What the example shows on boxes. It is worked out from the tasks and lists in them, and is not part of the document.
import type { BoxInfo, BoxLook, Commands } from "../../src/react/index.ts";
import type { CanvasBox } from "../../src/core/index.ts";
import { STATUS_COLOR } from "./types.ts";
import type { Status, Task, Todo } from "./types.ts";

/** `locate` shows a node, also when the box around it was collapsed until now. */
export function lookOfBox(box: CanvasBox, { nodes, count }: BoxInfo, locate: (id: string) => void): BoxLook {
  if (count === 0) return { border: { dashed: true, width: 1 }, collapsed: { lines: ["还是空的"] } };
  const tasks = nodes.filter(({ type }) => type === "task");
  const [done, blocked] = (["done", "blocked"] as Status[]).map((status) => tasks.filter(({ data }) => (data as Task).status === status)) as [typeof tasks, typeof tasks];
  const items = nodes.flatMap(({ type, data }) => (type === "todo" ? Object.values((data as Todo).items ?? {}) : []));
  const lines = [
    `${count} 个节点`,
    ...(tasks.length > 0 ? [`任务完成 ${done.length}/${tasks.length}`] : []),
    ...(items.length > 0 ? [`清单勾了 ${items.filter((item) => item.done).length}/${items.length}`] : []),
  ];
  const [first] = blocked;
  if (first) {
    const color = STATUS_COLOR.blocked as string;
    const action = { id: "blocked", label: "看卡住的", title: `看卡住的：${first.title}`, run: () => locate(first.id) };
    return {
      status: { text: `${blocked.length} 个卡住了`, color }, border: { color },
      ...(box.collapsed ? { collapsed: { lines: [...lines, `卡住了：${first.title}`], action } } : { actions: [action] }),
    };
  }
  const status = tasks.length === 0 ? undefined
    : done.length === tasks.length ? { text: "全部完成", color: STATUS_COLOR.done as string } : { text: `完成 ${done.length}/${tasks.length}` };
  return { ...(status && { status }), collapsed: { lines } };
}

/** Opens the box of a node first, if it has to. */
export async function reveal(commands: Commands, id: string): Promise<void> {
  const { nodes, boxes } = commands.engine.scene.document;
  const home = boxes[nodes[id]?.at.box ?? ""];
  if (home?.collapsed) await commands.collapse(home.id);
  commands.engine.select([id]);
  commands.reveal(id);
}
