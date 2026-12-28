// What is where. Everything here works in canvas coordinates; `px` is the size of one view pixel in them.
import { overlaps } from "../core/layout.ts";
import type { CanvasDocument, Point, Rect } from "../core/types.ts";
import { BOX_TOP } from "../core/layout.ts";
import { rectOf } from "./scene.ts";
import type { Scene, SceneEdge } from "./scene.ts";

export type Side = "left" | "right" | "top" | "bottom";

export type Hit =
  | { kind: "node" | "box" | "edge"; id: string }
  /** The corner that changes the size. */
  | { kind: "corner"; id: string }
  /** Where a new edge starts. */
  | { kind: "port"; id: string; side: Side }
  /** The end of a selected edge. */
  | { kind: "end"; id: string; end: "from" | "to" };

export const PORT_GAP = 14;
export const PORT_SIZE = 5;
export const CORNER = 5;

export function within(rect: Rect, at: Point, margin = 0): boolean {
  return at.x >= rect.x - margin && at.y >= rect.y - margin && at.x <= rect.x + rect.w + margin && at.y <= rect.y + rect.h + margin;
}

const near = (a: Point, b: Point, distance: number) => Math.hypot(a.x - b.x, a.y - b.y) <= distance;

export function ports(rect: Rect, px: number): [Side, Point][] {
  const gap = PORT_GAP * px;
  const [cx, cy] = [rect.x + rect.w / 2, rect.y + rect.h / 2];
  return [
    ["left", { x: rect.x - gap, y: cy }], ["right", { x: rect.x + rect.w + gap, y: cy }],
    ["top", { x: cx, y: rect.y - gap }], ["bottom", { x: cx, y: rect.y + rect.h + gap }],
  ];
}

export interface Handles {
  /** The object whose ports are shown. */
  ports?: string;
  /** The object whose size can be changed. */
  corner?: string;
  /** The edge whose ends can be moved. */
  ends?: string;
}

/** The topmost thing at a point. Inside an open box only its title counts; the rest is empty canvas. */
export function hitTest(scene: Scene, at: Point, px: number, handles: Handles = {}): Hit | undefined {
  const { corner, ends } = handles;
  const sized = corner === undefined ? undefined : rectOf(scene, corner);
  if (corner !== undefined && sized && near(at, { x: sized.x + sized.w, y: sized.y + sized.h }, (CORNER + 5) * px)) return { kind: "corner", id: corner };
  const line = ends === undefined ? undefined : scene.edges.find((e) => e.edge.id === ends);
  if (line && line.ids.length === 1) {
    const { curve: c } = line;
    if (near(at, { x: c[6], y: c[7] }, 9 * px)) return { kind: "end", id: line.edge.id, end: "to" };
    if (near(at, { x: c[0], y: c[1] }, 9 * px)) return { kind: "end", id: line.edge.id, end: "from" };
  }
  const open = handles.ports === undefined ? undefined : rectOf(scene, handles.ports);
  if (handles.ports !== undefined && open) {
    for (const [side, point] of ports(open, px)) if (near(at, point, (PORT_SIZE + 4) * px)) return { kind: "port", id: handles.ports, side };
  }
  const node = nodeAt(scene, at);
  if (node !== undefined) return { kind: "node", id: node };
  const edge = edgeAt(scene, at, 6 * px);
  if (edge) return { kind: "edge", id: edge.edge.id };
  const box = boxAt(scene, at);
  if (box === undefined) return undefined;
  const { rect, box: { collapsed } } = scene.boxes.get(box) as { rect: Rect; box: { collapsed?: boolean } };
  return collapsed || at.y <= rect.y + BOX_TOP ? { kind: "box", id: box } : undefined;
}

export function nodeAt(scene: Scene, at: Point): string | undefined {
  let found: string | undefined;
  for (const { id, rect } of scene.nodes.values()) if (within(rect, at)) found = id;
  return found;
}

export function boxAt(scene: Scene, at: Point): string | undefined {
  let found: string | undefined;
  for (const { id, rect } of scene.boxes.values()) if (within(rect, at)) found = id;
  return found;
}

export function pointOn(c: SceneEdge["curve"], t: number): Point {
  const u = 1 - t;
  const [a, b, d, e] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: a * c[0] + b * c[2] + d * c[4] + e * c[6], y: a * c[1] + b * c[3] + d * c[5] + e * c[7] };
}

export function edgeAt(scene: Scene, at: Point, tolerance: number): SceneEdge | undefined {
  let [best, found]: [number, SceneEdge | undefined] = [tolerance, undefined];
  for (const item of scene.edges) {
    if (!within(item.bounds, at, tolerance)) continue;
    let last = pointOn(item.curve, 0);
    for (let i = 1; i <= 24; i++) {
      const next = pointOn(item.curve, i / 24);
      const [dx, dy] = [next.x - last.x, next.y - last.y];
      const along = Math.max(0, Math.min(1, ((at.x - last.x) * dx + (at.y - last.y) * dy) / (dx * dx + dy * dy || 1)));
      const distance = Math.hypot(last.x + along * dx - at.x, last.y + along * dy - at.y);
      if (distance <= best) [best, found] = [distance, item];
      last = next;
    }
  }
  return found;
}

/** Nodes that touch the area, and boxes that are entirely in it. */
export function inMarquee(scene: Scene, area: Rect): string[] {
  const nodes = [...scene.nodes.values()].filter(({ rect }) => overlaps(rect, area));
  const boxes = [...scene.boxes.values()].filter(({ rect }) =>
    rect.x >= area.x && rect.y >= area.y && rect.x + rect.w <= area.x + area.w && rect.y + rect.h <= area.y + area.h);
  const taken = new Set(boxes.map(({ id }) => id));
  return [...taken, ...nodes.filter(({ node }) => !taken.has(node.at.box ?? "")).map(({ id }) => id)];
}

/** The next object in a direction: near, and rather straight ahead than to the side. */
export function nextInDirection(scene: Scene, from: Rect, side: Side, except?: string): string | undefined {
  const [cx, cy] = [from.x + from.w / 2, from.y + from.h / 2];
  let [best, found]: [number, string | undefined] = [Infinity, undefined];
  for (const { id, rect } of [...scene.nodes.values(), ...scene.boxes.values()]) {
    const [dx, dy] = [rect.x + rect.w / 2 - cx, rect.y + rect.h / 2 - cy];
    const [ahead, aside] = side === "left" ? [-dx, dy] : side === "right" ? [dx, dy] : side === "top" ? [-dy, dx] : [dy, dx];
    if (id === except || ahead <= 1) continue;
    const cost = ahead + 2 * Math.abs(aside);
    if (cost < best) [best, found] = [cost, id];
  }
  return found;
}

/** The edges that lead to the given objects and away from them, any number of steps. */
export function streamOf(scene: Scene, ids: readonly string[]): Set<string> {
  const [into, out] = [new Map<string, SceneEdge[]>(), new Map<string, SceneEdge[]>()];
  for (const edge of scene.edges) {
    for (const [map, key] of [[out, edge.from], [into, edge.to]] as const) {
      const list = map.get(key);
      if (list) list.push(edge);
      else map.set(key, [edge]);
    }
  }
  const lit = new Set<string>();
  for (const [map, far] of [[into, "from"], [out, "to"]] as const) {
    const [seen, open] = [new Set(ids), [...ids]];
    for (let id = open.pop(); id !== undefined; id = open.pop()) {
      for (const edge of map.get(id) ?? []) {
        lit.add(edge.edge.id);
        if (seen.has(edge[far])) continue;
        seen.add(edge[far]);
        open.push(edge[far]);
      }
    }
  }
  return lit;
}

/** Whether nothing about this object may be changed, so that a gesture need not even begin. */
export function isLocked(document: CanvasDocument, id: string): boolean {
  if (document.readonly) return true;
  const node = Object.hasOwn(document.nodes, id) ? document.nodes[id] : undefined;
  const home = node ? node.at.box : id;
  const box = home !== null && Object.hasOwn(document.boxes, home) ? document.boxes[home] : undefined;
  return node?.readonly === true || box?.readonly === true;
}
