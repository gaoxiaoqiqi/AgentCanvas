// What the example adds to the menu of the right button.
import type { CanvasDocument, Operation } from "../../src/core/index.ts";
import type { Commands, MenuContext, MenuItem } from "../../src/react/index.ts";
import { COLORS, COMMON } from "./types.ts";
import type { Color, Gate } from "./types.ts";

/** Answers a question and marks the way that is taken, all in one step that can be undone. */
export function answering({ nodes, edges }: CanvasDocument, id: string, answer: Gate["answer"]): Operation[] {
  if ((nodes[id]?.data as Gate | undefined)?.answer === answer) return [];
  const ways = Object.values(edges).filter(({ from, label }) => from.id === id && ["是", "否"].includes(label));
  return [
    { op: "updateNode", id, ...(answer ? { data: { answer } } : { unset: ["answer"] }) },
    ...ways.map((edge): Operation => ({ op: "updateEdge", id: edge.id, type: !answer ? "default" : (edge.label === "是") === (answer === "yes") ? "active" : "inactive" })),
  ];
}

export function menuFor(commands: Commands, items: MenuItem[], { kind, ids }: MenuContext): MenuItem[] {
  // All other types are in the toolbar; twenty of them would leave no room for anything else.
  const kept = items.filter(({ id }) => !id.startsWith("create:") || COMMON.includes(id.slice(7)));
  const { document } = commands.engine.scene;
  const node = kind === "node" ? document.nodes[ids[0] ?? ""] : undefined;
  if (!node) return kept;
  const disabled = commands.locked(node.id);
  const own: MenuItem[] = [];
  if (node.type === "gate") {
    const { answer } = node.data as Gate;
    const choose = (next: Gate["answer"]) => () => commands.submit(answering(commands.engine.scene.document, node.id, next));
    own.push(
      { id: "yes", label: `${answer === "yes" ? "✓ " : ""}选“是”`, disabled, heading: "答案", run: choose("yes") },
      { id: "no", label: `${answer === "no" ? "✓ " : ""}选“否”`, disabled, run: choose("no") },
    );
    if (answer) own.push({ id: "open", label: "先不定", disabled, run: choose(undefined) });
  }
  if (node.type === "note" || node.type === "person") {
    const now = node.data["color"] ?? (node.type === "note" ? "yellow" : "blue");
    own.push(...(Object.keys(COLORS) as Color[]).map((color, i): MenuItem => ({
      id: `color:${color}`, label: `${now === color ? "✓ " : ""}${COLORS[color].name}`, disabled, ...(i === 0 && { heading: "颜色" }),
      run: () => commands.submit([{ op: "updateNode", id: node.id, data: { color } }]),
    })));
  }
  return own.length === 0 ? kept : [...own, ...kept.map((item, i) => (i === 0 ? { ...item, divided: true } : item))];
}
