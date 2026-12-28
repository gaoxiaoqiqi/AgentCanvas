import { apply, createDocument, defineNode } from "../src/core/index.ts";
import type { CanvasDocument, NodeType } from "../src/core/index.ts";

export const type: NodeType<{ text?: string }> = defineNode<{ text?: string }>({
  type: "card", title: "卡片", size: { default: { w: 300, h: 200 } },
  schema: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false },
  describe: (data) => data.text ?? "", summary: (data) => ({ lines: [data.text ?? ""] }),
});

/** Nodes k0, k1, … in rows of five, 400 by 300 apart. */
export function build(count: number): { document: CanvasDocument; type: typeof type } {
  const result = apply(createDocument({ id: "d" }), {
    actor: { kind: "user", id: "u" },
    ops: Array.from({ length: count }, (_, i) => ({
      op: "addNode" as const, type: "card", id: `k${i}`, title: `卡片 ${i}`, data: { text: `内容 ${i}` },
      position: { x: (i % 5) * 400, y: Math.floor(i / 5) * 300 },
    })),
  }, { types: [type] });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return { document: result.document, type };
}
