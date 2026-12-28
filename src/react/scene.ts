import { origin } from "../core/document.ts";
import { overlaps } from "../core/layout.ts";
import { textWidth } from "../core/nodes.ts";
import type { NodeTypes } from "../core/nodes.ts";
import type { CanvasBox, CanvasDocument, CanvasEdge, CanvasNode, Endpoint, Rect } from "../core/types.ts";

export interface SceneNode {
  id: string;
  node: CanvasNode;
  rect: Rect;
}

export interface SceneEdge {
  edge: CanvasEdge;
  /** Start, two control points, end. */
  curve: readonly [number, number, number, number, number, number, number, number];
  bounds: Rect;
}

export interface Scene {
  document: CanvasDocument;
  nodes: Map<string, SceneNode>;
  boxes: CanvasBox[];
  edges: SceneEdge[];
}

/** Geometry of a document. Entries that did not change keep their identity from `previous`. */
export function buildScene(document: CanvasDocument, types: NodeTypes, previous?: Scene): Scene {
  const nodes = new Map<string, SceneNode>();
  for (const node of Object.values(document.nodes)) {
    const at = origin(document, node.at);
    const { size } = types.size(node);
    const old = previous?.nodes.get(node.id);
    const same = old && old.node === node && old.rect.x === at.x && old.rect.y === at.y && old.rect.w === size.w && old.rect.h === size.h;
    nodes.set(node.id, same ? old : { id: node.id, node, rect: { x: at.x, y: at.y, w: size.w, h: size.h } });
  }
  const rectOf = (end: Endpoint): Rect | undefined => {
    const box = Object.hasOwn(document.boxes, end.id) ? document.boxes[end.id] : undefined;
    return box ? { x: box.at.x, y: box.at.y, w: box.size.w, h: box.size.h } : nodes.get(end.id)?.rect;
  };
  const edges: SceneEdge[] = [];
  for (const edge of Object.values(document.edges)) {
    const from = rectOf(edge.from);
    const to = rectOf(edge.to);
    if (from && to) edges.push({ edge, ...route(from, to) });
  }
  return { document, nodes, boxes: Object.values(document.boxes), edges };
}

/** A curve between the sides that face each other. */
export function route(from: Rect, to: Rect): Pick<SceneEdge, "curve" | "bounds"> {
  const [ax, ay, bx, by] = [from.x + from.w / 2, from.y + from.h / 2, to.x + to.w / 2, to.y + to.h / 2];
  const gapX = Math.max(to.x - (from.x + from.w), from.x - (to.x + to.w));
  const gapY = Math.max(to.y - (from.y + from.h), from.y - (to.y + to.h));
  let curve: SceneEdge["curve"];
  if (gapX >= gapY) {
    const side = bx >= ax ? 1 : -1;
    const [x1, x2] = [ax + (side * from.w) / 2, bx - (side * to.w) / 2];
    const bend = side * Math.max(24, Math.abs(x2 - x1) / 2);
    curve = [x1, ay, x1 + bend, ay, x2 - bend, by, x2, by];
  } else {
    const side = by >= ay ? 1 : -1;
    const [y1, y2] = [ay + (side * from.h) / 2, by - (side * to.h) / 2];
    const bend = side * Math.max(24, Math.abs(y2 - y1) / 2);
    curve = [ax, y1, ax, y1 + bend, bx, y2 - bend, bx, y2];
  }
  const [x1, y1, x2, y2, x3, y3, x4, y4] = curve;
  const [left, top] = [Math.min(x1, x2, x3, x4) - 8, Math.min(y1, y2, y3, y4) - 8];
  return {
    curve,
    bounds: { x: left, y: top, w: Math.max(x1, x2, x3, x4) + 8 - left, h: Math.max(y1, y2, y3, y4) + 8 - top },
  };
}

/** Nodes touching `area`, the ones closest to its middle first. */
export function nodesInArea(scene: Scene, area: Rect): SceneNode[] {
  const [cx, cy] = [area.x + area.w / 2, area.y + area.h / 2];
  const distance = ({ rect }: SceneNode) => (rect.x + rect.w / 2 - cx) ** 2 + (rect.y + rect.h / 2 - cy) ** 2;
  return [...scene.nodes.values()].filter(({ rect }) => overlaps(rect, area)).sort((a, b) => distance(a) - distance(b));
}

export interface SummaryText {
  title: string;
  lines: string[];
  status: string | undefined;
}

/** What a summary says, cut to the width of the node. `big`: only the title, in larger type. */
export function summaryText(item: SceneNode, types: NodeTypes, big: boolean): SummaryText {
  const { title, lines = [], status } = types.summary(item.node);
  const room = item.rect.w - 2 * SUMMARY_PAD;
  const text = title ?? item.node.title;
  if (big) return { title: cut(text, room * (14 / BIG_TITLE)), lines: [], status };
  return {
    title: cut(text, room * (14 / TITLE)),
    lines: lines.slice(0, Math.max(0, Math.floor((item.rect.h - 40) / LINE))).map((line) => cut(line, room * (14 / BODY))),
    status,
  };
}

export const SUMMARY_PAD = 12;
export const BIG_TITLE = 26;
export const TITLE = 16;
export const BODY = 13;
export const LINE = 20;

/** Cuts by estimated width: measuring every text exactly would take longer than drawing it. */
export function cut(text: string, width: number): string {
  if (textWidth(text) <= width) return text;
  let end = 0;
  let used = 14;
  for (const char of text) {
    used += textWidth(char);
    if (used > width) break;
    end += char.length;
  }
  return `${text.slice(0, end)}…`;
}
