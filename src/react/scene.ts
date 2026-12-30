import { origin } from "../core/document.ts";
import { overlaps } from "../core/layout.ts";
import { textWidth } from "../core/nodes.ts";
import type { NodeTypes } from "../core/nodes.ts";
import type { CanvasBox, CanvasDocument, CanvasEdge, CanvasNode, Rect } from "../core/types.ts";
import { NO_LOOKS, buttonsOf, footOf, linesOf, lookOf, sameLook } from "./boxes.ts";
import type { BoxButton, BoxLook, Looks } from "./boxes.ts";

export interface SceneNode {
  id: string;
  node: CanvasNode;
  rect: Rect;
  /** The node, its box or the whole canvas is read-only. */
  locked: boolean;
}

export interface SceneBox {
  id: string;
  box: CanvasBox;
  /** What is drawn. A collapsed box keeps its full size in the document, so that opening it hits nothing. */
  rect: Rect;
  /** How many nodes are in it. */
  count: number;
  look: BoxLook;
  /** What it says while it is collapsed. */
  lines: readonly string[];
  /** In its title bar, and at the bottom while it is collapsed. */
  buttons: readonly BoxButton[];
  foot: BoxButton | undefined;
}

export interface SceneEdge {
  /** The first of `ids`. */
  edge: CanvasEdge;
  /** Edges of the same type between the same two objects are drawn as one. */
  ids: readonly string[];
  /** The objects it is drawn between: for a node in a collapsed box, that box. */
  from: string;
  to: string;
  label: string;
  /** Start, two control points, end. */
  curve: readonly [number, number, number, number, number, number, number, number];
  bounds: Rect;
}

export interface Scene {
  document: CanvasDocument;
  /** Without those in collapsed boxes. */
  nodes: Map<string, SceneNode>;
  boxes: Map<string, SceneBox>;
  edges: SceneEdge[];
}

/** The height of a collapsed box with one line, and how much each further line adds. */
export const COLLAPSED = 84;
export const COLLAPSED_LINE = 26;

/** What the document does not say about boxes. */
export interface BoxExtras {
  looks: Looks;
  /** Whether users may collapse and open boxes. */
  collapsible: boolean;
}
const NO_EXTRAS: BoxExtras = { looks: NO_LOOKS, collapsible: false };

/** Geometry of a document. Entries that did not change keep their identity from `previous`. */
export function buildScene(document: CanvasDocument, types: NodeTypes, previous?: Scene, hidden: ReadonlySet<string> = NONE,
  { looks, collapsible }: BoxExtras = NO_EXTRAS): Scene {
  const counts = new Map<string, number>();
  for (const { at: { box } } of Object.values(document.nodes)) if (box !== null) counts.set(box, (counts.get(box) ?? 0) + 1);
  const boxes = new Map<string, SceneBox>();
  for (const box of Object.values(document.boxes)) {
    const [look, count, w] = [lookOf(looks, box.id), counts.get(box.id) ?? 0, box.size.w];
    const lines = box.collapsed ? linesOf(look, count) : [];
    const h = box.collapsed ? Math.min(COLLAPSED + Math.max(0, lines.length - 1) * COLLAPSED_LINE, box.size.h) : box.size.h;
    const item: SceneBox = {
      id: box.id, box, rect: { x: box.at.x, y: box.at.y, w, h }, count, look, lines,
      buttons: buttonsOf(look, box, w, collapsible && document.readonly !== true && box.readonly !== true), foot: footOf(look, box, w),
    };
    const old = previous?.boxes.get(box.id);
    // All else follows from these.
    const same = old && old.box === box && old.count === count && old.buttons.length === item.buttons.length && sameLook(old.look, look);
    boxes.set(box.id, same ? old : item);
  }
  const nodes = new Map<string, SceneNode>();
  const inside = new Map<string, string>();
  for (const node of Object.values(document.nodes)) {
    const home = node.at.box === null ? undefined : boxes.get(node.at.box);
    if (home?.box.collapsed) {
      inside.set(node.id, home.id);
      continue;
    }
    const at = origin(document, node.at);
    const { size } = types.size(node);
    const old = previous?.nodes.get(node.id);
    const locked = document.readonly === true || home?.box.readonly === true || node.readonly === true;
    const same = old && old.node === node && old.locked === locked && old.rect.x === at.x && old.rect.y === at.y && old.rect.w === size.w && old.rect.h === size.h;
    nodes.set(node.id, same ? old : { id: node.id, node, rect: { x: at.x, y: at.y, w: size.w, h: size.h }, locked });
  }
  const groups = new Map<string, { edge: CanvasEdge; ids: string[]; from: string; to: string }>();
  for (const edge of Object.values(document.edges)) {
    if (hidden.has(edge.type)) continue;
    const [from, to] = [inside.get(edge.from.id) ?? edge.from.id, inside.get(edge.to.id) ?? edge.to.id];
    if (from === to) continue; // both ends in one collapsed box
    const key = JSON.stringify([edge.type, from, to]);
    const group = groups.get(key);
    if (group) group.ids.push(edge.id);
    else groups.set(key, { edge, ids: [edge.id], from, to });
  }
  const edges: SceneEdge[] = [];
  for (const { edge, ids, from, to } of groups.values()) {
    const [a, b] = [(boxes.get(from) ?? nodes.get(from))?.rect, (boxes.get(to) ?? nodes.get(to))?.rect];
    const label = ids.length > 1 ? `${edge.label === "" ? "" : `${edge.label} 等 `}${ids.length} 条` : edge.label;
    if (a && b) edges.push({ edge, ids, from, to, label, ...route(a, b) });
  }
  return { document, nodes, boxes, edges };
}

const NONE: ReadonlySet<string> = new Set();

/** The rectangle of a node or a box. */
export function rectOf(scene: Scene, id: string): Rect | undefined {
  return (scene.nodes.get(id) ?? scene.boxes.get(id))?.rect;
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

/** What a summary says, cut to the size of the node. `big`: in larger type, and with fewer lines. */
export function summaryText(item: SceneNode, types: NodeTypes, big: boolean): SummaryText {
  const { title, lines = [], status } = types.summary(item.node);
  const room = item.rect.w - 2 * SUMMARY_PAD;
  const text = title ?? item.node.title;
  if (big) {
    const rows = Math.max(0, Math.floor((item.rect.h - BIG_TOP - 8) / BIG_LINE));
    const said = status === undefined ? lines : [status, ...lines];
    return { title: cut(text, room * (14 / BIG_TITLE)), lines: said.filter((line) => line !== "").slice(0, rows).map((line) => cut(line, room * (14 / BIG_BODY))), status };
  }
  return {
    title: cut(text, room * (14 / TITLE)),
    lines: lines.slice(0, Math.max(0, Math.floor((item.rect.h - 40) / LINE))).map((line) => cut(line, room * (14 / BODY))),
    status,
  };
}

export const SUMMARY_PAD = 12;
export const BIG_TITLE = 26;
export const BIG_BODY = 21;
export const BIG_LINE = 29;
/** Where the lines begin below a title in large type. */
export const BIG_TOP = 52;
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
