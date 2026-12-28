import type { Layout, Place, Point, Rect, Size } from "./types.ts";

/** Distances the automatic placement keeps. */
export const GAP = 32;
export const ROOT_GAP = 64;
export const BOX_PAD = 24;
export const BOX_TOP = 56;
export const EMPTY_BOX: Size = { w: 320, h: 200 };

export function overlaps(a: Rect, b: Rect, margin = 0): boolean {
  return (
    a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin
  );
}

export function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
  );
}

export function boundsOf(rects: readonly Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.x);
    top = Math.min(top, r.y);
    right = Math.max(right, r.x + r.w);
    bottom = Math.max(bottom, r.y + r.h);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export interface Area {
  /** Everything already there. */
  taken: readonly Rect[];
  gap: number;
  /** Top-left limit; nothing is placed above or left of it. */
  min: Point;
  /** Rows wrap at this x. */
  right: number;
}

const isFree = (rect: Rect, area: Area) => !area.taken.some((other) => overlaps(rect, other, area.gap));

/** Slides straight down until nothing is in the way. Always ends: every step passes one obstacle. */
export function slideDown(rect: Rect, area: Area): Rect {
  let current = rect;
  for (;;) {
    const hit = area.taken.find((other) => overlaps(current, other, area.gap));
    if (!hit) return current;
    current = { ...current, y: hit.y + hit.h + area.gap };
  }
}

/** The first free spot in reading order: left to right, then the next row. */
export function firstFree(size: Size, area: Area): Rect {
  const rows = new Set([area.min.y]);
  for (const r of area.taken) if (r.y + r.h + area.gap > area.min.y) rows.add(r.y + r.h + area.gap);
  for (const y of [...rows].sort((a, b) => a - b)) {
    const inRow = area.taken
      .filter((r) => y < r.y + r.h + area.gap && r.y < y + size.h + area.gap)
      .sort((a, b) => a.x - b.x);
    let x = area.min.x;
    for (const r of inRow) {
      if (x + size.w + area.gap <= r.x) break;
      x = Math.max(x, r.x + r.w + area.gap);
    }
    if (x === area.min.x || x + size.w <= area.right) return { x, y, ...size };
  }
  // Unreachable: the row below everything is empty.
  throw new Error("no free row");
}

/** The free spot closest to `want`. */
export function nearestFree(want: Rect, area: Area): Rect {
  const start = { ...want, x: Math.max(want.x, area.min.x), y: Math.max(want.y, area.min.y) };
  if (isFree(start, area)) return start;
  const distance = (r: Point) => Math.hypot(r.x - want.x, r.y - want.y);
  const around = [...area.taken]
    .sort((a, b) => distance(a) - distance(b) || a.x - b.x || a.y - b.y)
    .slice(0, 24);
  const xs = new Set([start.x]);
  const ys = new Set([start.y]);
  for (const r of around) {
    xs.add(r.x + r.w + area.gap).add(r.x - area.gap - want.w);
    ys.add(r.y + r.h + area.gap).add(r.y - area.gap - want.h);
  }
  const spots: Rect[] = [];
  for (const x of xs) for (const y of ys) if (x >= area.min.x && y >= area.min.y) spots.push({ ...want, x, y });
  spots.sort((a, b) => distance(a) - distance(b) || a.y - b.y || a.x - b.x);
  return spots.find((spot) => isFree(spot, area)) ?? slideDown(start, area);
}

/** A spot relative to an anchor. `exact` is false when the wished side has no room. */
export function besideAnchor(side: keyof Place, anchor: Rect, { w, h }: Size, area: Area): { rect: Rect; exact: boolean } {
  const size = { w, h };
  const right = { x: anchor.x + anchor.w + area.gap, y: anchor.y, ...size };
  switch (side) {
    case "after":
      return { rect: slideDown(right, area), exact: true };
    case "below":
      return { rect: slideDown({ x: anchor.x, y: anchor.y + anchor.h + area.gap, ...size }, area), exact: true };
    case "before":
    case "above": {
      const step = side === "before" ? { x: -1, y: 0 } : { x: 0, y: -1 };
      let rect: Rect = side === "before"
        ? { x: anchor.x - area.gap - size.w, y: anchor.y, ...size }
        : { x: anchor.x, y: anchor.y - area.gap - size.h, ...size };
      while (rect.x >= area.min.x && rect.y >= area.min.y) {
        const hit = area.taken.find((other) => overlaps(rect, other, area.gap));
        if (!hit) return { rect, exact: true };
        rect = step.x ? { ...rect, x: hit.x - area.gap - size.w } : { ...rect, y: hit.y - area.gap - size.h };
      }
      return { rect: nearestFree({ ...size, x: Math.max(rect.x, area.min.x), y: Math.max(rect.y, area.min.y) }, area), exact: false };
    }
    case "near":
      return { rect: nearestFree(right, area), exact: true };
  }
}

// ---------------------------------------------------------------------------
// Arranging
// ---------------------------------------------------------------------------

export interface Item extends Size {
  id: string;
}

/** Places items as a layout wants them. */
export function layOut(layout: Layout, items: readonly Item[], links: readonly (readonly [string, string])[], gap: number): Map<string, Point> {
  if (layout === "right") return arrangeItems(items, links, gap);
  if (layout === "grid") return arrangeItems(items, [], gap);
  if (layout === "mind") return mindMap(items, links, gap);
  // Downwards is the same with the two axes exchanged.
  const turned = arrangeItems(items.map(({ id, w, h }) => ({ id, w: h, h: w })), links, gap);
  return new Map([...turned].map(([id, { x, y }]) => [id, { x: y, y: x }]));
}

/**
 * Every group of linked items becomes a tree around the item it starts from, one below the other,
 * with unlinked items in a grid at the end. Links that are not part of a tree change nothing.
 */
function mindMap(items: readonly Item[], links: readonly (readonly [string, string])[], gap: number): Map<string, Point> {
  const index = new Map(items.map((item, i) => [item.id, i]));
  const near = items.map(() => new Set<number>());
  const inputs = new Uint32Array(items.length);
  for (const [from, to] of links) {
    const [a, b] = [index.get(from), index.get(to)];
    if (a === undefined || b === undefined || a === b || near[a]?.has(b)) continue;
    near[a]?.add(b);
    near[b]?.add(a);
    inputs[b] = (inputs[b] as number) + 1;
  }
  const size = (i: number) => items[i] as Item;
  const result = new Map<string, Point>();
  const seen = new Uint8Array(items.length);
  let bottom = 0;
  for (let first = 0; first < items.length; first++) {
    if (seen[first] || near[first]?.size === 0) continue;
    const group = [first];
    seen[first] = 1;
    for (const i of group) for (const n of near[i] as Set<number>) if (!seen[n]) { seen[n] = 1; group.push(n); }
    // The root: nothing leads to it, and it has the most branches.
    const branches = (i: number) => (near[i] as Set<number>).size;
    const root = group.reduce((a, b) => ((Number(inputs[b] === 0) - Number(inputs[a] === 0) || branches(b) - branches(a) || a - b) > 0 ? b : a));

    // Breadth first, so that parents come before their children and nothing has to recurse.
    const children = new Map<number, number[]>();
    const depth = new Map([[root, 0]]);
    const order = [root];
    for (const i of order) {
      const next = [...(near[i] as Set<number>)].filter((n) => !depth.has(n)).sort((a, b) => a - b);
      children.set(i, next);
      for (const n of next) {
        depth.set(n, (depth.get(i) as number) + 1);
        order.push(n);
      }
    }
    const tall = new Map<number, number>(); // of an item with all its branches
    const stack = (list: readonly number[]) => list.reduce((sum, i) => sum + (tall.get(i) as number) + gap, -gap);
    for (const i of [...order].reverse()) if (i !== root) tall.set(i, Math.max(size(i).h, stack(children.get(i) as number[])));

    // The first branches go to the right until half the height is used up.
    const main = children.get(root) as number[];
    const half = stack(main) / 2;
    let count = 0;
    while (count < main.length && (count === 0 || stack(main.slice(0, count + 1)) <= half + gap)) count++;
    const height = Math.max(size(root).h, stack(main.slice(0, count)), stack(main.slice(count)));
    const spots = new Map([[root, { x: 0, y: (height - size(root).h) / 2 }]]);
    for (const [side, list] of [[1, main.slice(0, count)], [-1, main.slice(count)]] as const) {
      const widths: number[] = [];
      const top = new Map<number, number>();
      const spread = (list: readonly number[], middle: number) => {
        let y = middle - stack(list) / 2;
        for (const i of list) {
          top.set(i, y);
          y += (tall.get(i) as number) + gap;
        }
      };
      spread(list, height / 2);
      const own: number[] = [...list];
      for (const i of own) {
        const d = depth.get(i) as number;
        widths[d] = Math.max(widths[d] ?? 0, size(i).w);
        const middle = (top.get(i) as number) + (tall.get(i) as number) / 2;
        spread(children.get(i) as number[], middle);
        own.push(...(children.get(i) as number[]));
      }
      const starts: number[] = []; // distance of each column from the root's left edge
      let x = side > 0 ? size(root).w + 2 * gap : 2 * gap;
      for (let d = 1; d < widths.length; d++) {
        starts[d] = x;
        x += (widths[d] as number) + 2 * gap;
      }
      for (const i of own) {
        const start = starts[depth.get(i) as number] as number;
        const y = (top.get(i) as number) + ((tall.get(i) as number) - size(i).h) / 2;
        spots.set(i, { x: side > 0 ? start : -start - size(i).w, y });
      }
    }
    const left = [...spots.values()].reduce((least, { x }) => Math.min(least, x), 0);
    for (const [i, { x, y }] of spots) result.set(size(i).id, { x: Math.round(x - left), y: Math.round(bottom + y) });
    bottom += height + 2 * gap;
  }
  const loose = items.filter((_, i) => !seen[i]);
  for (const [id, { x, y }] of arrangeItems(loose, [], gap)) result.set(id, { x, y: y + Math.round(bottom) });
  return result;
}

/**
 * Places linked items in columns that follow the direction of the links, and the rest in a grid
 * below. Depends only on its input and its order. Links that would close a cycle are ignored.
 */
export function arrangeItems(items: readonly Item[], links: readonly (readonly [string, string])[], gap: number): Map<string, Point> {
  const index = new Map(items.map((item, i) => [item.id, i]));
  const out: number[][] = items.map(() => []);
  const linked = new Set<number>();
  const known = new Set<string>();
  for (const [from, to] of links) {
    const a = index.get(from);
    const b = index.get(to);
    if (a === undefined || b === undefined || a === b || known.has(`${a} ${b}`)) continue;
    known.add(`${a} ${b}`);
    (out[a] as number[]).push(b);
    linked.add(a).add(b);
  }

  const result = new Map<string, Point>();
  const columns = orderColumns(items.length, out, linked);
  const heights = columns.map((column) => column.reduce((sum, i) => sum + (items[i] as Item).h + gap, -gap));
  const tallest = Math.max(0, ...heights);
  let x = 0;
  columns.forEach((column, c) => {
    let y = Math.round((tallest - (heights[c] as number)) / 2);
    let width = 0;
    for (const i of column) {
      const item = items[i] as Item;
      result.set(item.id, { x, y });
      y += item.h + gap;
      width = Math.max(width, item.w);
    }
    x += width + gap;
  });

  const loose = items.filter((_, i) => !linked.has(i));
  if (loose.length > 0) {
    const area = loose.reduce((sum, item) => sum + (item.w + gap) * (item.h + gap), 0);
    const widest = Math.max(...loose.map((item) => item.w));
    const wrap = Math.max(x - gap, widest, Math.sqrt(area) * 1.3);
    let left = 0;
    let top = columns.length > 0 ? tallest + gap : 0;
    let rowHeight = 0;
    for (const item of loose) {
      if (left > 0 && left + item.w > wrap) {
        left = 0;
        top += rowHeight + gap;
        rowHeight = 0;
      }
      result.set(item.id, { x: left, y: top });
      left += item.w + gap;
      rowHeight = Math.max(rowHeight, item.h);
    }
  }
  return result;
}

/** Layers by longest path, then reduces crossings by averaging neighbour positions. */
function orderColumns(count: number, out: number[][], linked: Set<number>): number[][] {
  // Depth-first without recursion. A link to a node still being visited closes a cycle.
  const state = new Uint8Array(count); // 0 new, 1 open, 2 done
  const next = new Uint32Array(count);
  const forward: number[][] = out.map(() => []);
  const back: number[][] = out.map(() => []);
  const finished: number[] = [];
  const hasInput = new Uint8Array(count);
  for (const targets of out) for (const b of targets) hasInput[b] = 1;
  // Start from the sources, so that a cycle is cut where it is entered.
  const starts = [...linked].sort((a, b) => (hasInput[a] as number) - (hasInput[b] as number) || a - b);
  for (const start of starts) {
    if (state[start]) continue;
    const stack = [start];
    state[start] = 1;
    while (stack.length > 0) {
      const a = stack[stack.length - 1] as number;
      const b = (out[a] as number[])[(next[a] as number)++];
      if (b === undefined) {
        state[a] = 2;
        finished.push(a);
        stack.pop();
      } else if (state[b] !== 1) {
        (forward[a] as number[]).push(b);
        (back[b] as number[]).push(a);
        if (state[b] === 0) {
          state[b] = 1;
          stack.push(b);
        }
      }
    }
  }
  const layer = new Uint32Array(count);
  for (const a of finished.reverse()) {
    for (const b of forward[a] as number[]) layer[b] = Math.max(layer[b] as number, (layer[a] as number) + 1);
  }
  const columns: number[][] = [];
  for (const i of [...linked].sort((a, b) => a - b)) (columns[layer[i] as number] ??= []).push(i);

  const rank = new Float64Array(count);
  const remember = (column: number[]) => column.forEach((i, r) => (rank[i] = (r + 0.5) / column.length));
  columns.forEach(remember);
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0;
    for (const column of down ? columns : [...columns].reverse()) {
      const weight = new Map(column.map((i) => {
        const near = (down ? back : forward)[i] as number[];
        const mean = near.reduce((sum, n) => sum + (rank[n] as number), 0) / near.length;
        return [i, near.length > 0 ? mean : (rank[i] as number)];
      }));
      column.sort((a, b) => (weight.get(a) as number) - (weight.get(b) as number) || a - b);
      remember(column);
    }
  }
  return columns;
}
