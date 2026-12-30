import { overlaps } from "../core/layout.ts";
import type { NodeTypes } from "../core/nodes.ts";
import type { CanvasNode, Rect } from "../core/types.ts";
import { BOX_PAD_TEXT, BUTTON_EDGE, widthOf } from "./boxes.ts";
import { draftRect } from "./draft.ts";
import type { Draft } from "./draft.ts";
import { CORNER, PORT_SIZE, ports } from "./hit.ts";
import { originOnScreen, viewRect } from "./camera.ts";
import type { Camera } from "./camera.ts";
import { BIG_BODY, BIG_LINE, BIG_TITLE, BIG_TOP, BODY, COLLAPSED_LINE, LINE, SUMMARY_PAD, TITLE, cut, rectOf, route, summaryText } from "./scene.ts";
import type { Scene, SceneBox, SceneEdge, SceneNode, SummaryText } from "./scene.ts";
import { colorOf, paintShape, recordShape } from "./shape.ts";
import type { DrawShape, Mark } from "./shape.ts";
import type { Theme } from "./theme.ts";

export interface EdgeStyle {
  color?: string;
  /** In canvas units. Default 1.5. */
  width?: number;
  /** Drawn only when nothing moves and cards show their content; solid otherwise (R-7). */
  dashed?: boolean;
}

/** A CSS colour that a card takes on lightly, in both of its forms; undefined for none. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Tint = (data: any, node: CanvasNode) => string | undefined;

/** The colour of the border of a card, in both of its forms. */
export type Border = Tint;

/** The colours a card of a type takes from its data. */
export type CardColors = (type: string) => { tint?: Tint | undefined; border?: Border | undefined } | undefined;

/** How much of the tint there is in the background of a card. */
export const TINT = 0.16;

export function tintOf(tint: Tint | undefined, node: CanvasNode): string | undefined {
  try {
    return tint?.(node.data, node);
  } catch {
    return undefined; // a missing colour is no reason to lose the card
  }
}

export interface Frame {
  camera: Camera;
  view: { w: number; h: number };
  dpr: number;
  theme: Theme;
  /** Gestures get solid lines. */
  moving: boolean;
  form: "full" | "summary";
  shownAsCard(id: string): boolean;
  /** Edges to stand out: what leads to the selected objects and away from them. */
  lit: ReadonlySet<string>;
  /** What a gesture moves at the moment. The lowest canvas leaves it out, the highest draws it. */
  lifted: ReadonlySet<string>;
}

/** What the highest canvas shows. */
export interface Marks {
  selected: readonly string[];
  /** Whose ports for new edges are shown. */
  ports: string | undefined;
  /** Whose corner for changing the size is shown. */
  corner: string | undefined;
  /** The edge whose ends can be moved. */
  ends: string | undefined;
  draft: Draft | undefined;
}

/**
 * Draws what lies under the cards: grid, boxes, edges, and nodes in their summary form.
 *
 * Every shape is a path of its own, and simple: a rectangle, a triangle, a straight line. Those the
 * graphics chip draws. A path of many shapes, or a curve wider than one device pixel, Chrome draws on
 * the processor instead, as a picture as large as the canvas; that took over 400 ms on a dense screen.
 */
export class Painter {
  readonly #types: NodeTypes;
  readonly #edgeStyles: Readonly<Record<string, EdgeStyle>>;
  // Cut texts stay valid as long as the scene entry does.
  readonly #small = new WeakMap<SceneNode, SummaryText>();
  readonly #big = new WeakMap<SceneNode, SummaryText>();
  readonly #shapes = new WeakMap<SceneNode, { draw: DrawShape; w: number; h: number; marks: Mark[] }>();
  readonly #shapeOf: (type: string) => DrawShape | undefined;
  readonly #colorsOf: CardColors;

  constructor(types: NodeTypes, edgeStyles: Readonly<Record<string, EdgeStyle>>, shapeOf: (type: string) => DrawShape | undefined = () => undefined,
    colorsOf: CardColors = () => undefined) {
    this.#types = types;
    this.#shapeOf = shapeOf;
    this.#colorsOf = colorsOf;
    this.#edgeStyles = edgeStyles;
  }

  base(ctx: CanvasRenderingContext2D, scene: Scene, frame: Frame, only?: readonly Rect[]): void {
    const { camera, view, dpr } = frame;
    const start = originOnScreen(camera, dpr);
    const scale = camera.zoom * dpr;
    ctx.setTransform(scale, 0, 0, scale, start.x * dpr, start.y * dpr);
    if (only) {
      for (const rect of only) {
        const area = { x: rect.x - 2, y: rect.y - 2, w: rect.w + 4, h: rect.h + 4 };
        ctx.save();
        ctx.beginPath();
        ctx.rect(area.x, area.y, area.w, area.h);
        ctx.clip();
        this.#layers(ctx, scene, area, frame);
        ctx.restore();
      }
      return;
    }
    this.#layers(ctx, scene, viewRect(camera, view, 4), frame);
  }

  #layers(ctx: CanvasRenderingContext2D, scene: Scene, area: Rect, frame: Frame): void {
    const { lifted } = frame;
    ctx.fillStyle = frame.theme.background;
    ctx.fillRect(area.x, area.y, area.w, area.h);
    this.#grid(ctx, area, frame);
    this.#boxes(ctx, [...scene.boxes.values()].filter(({ id, rect }) => !lifted.has(id) && overlaps(rect, area)), frame, true);
    this.#edges(ctx, scene.edges.filter(({ edge, bounds }) => !lifted.has(edge.id) && overlaps(bounds, area)), area, frame);
    const seen = [...scene.nodes.values()].filter(({ id, rect }) => overlaps(rect, area) && !lifted.has(id) && !frame.shownAsCard(id));
    this.#nodes(ctx, seen.map((item) => [item, item.rect]), frame);
  }

  /** Marks on top of everything, and what a gesture moves. */
  overlay(ctx: CanvasRenderingContext2D, scene: Scene, frame: Frame, marks: Marks): void {
    const { camera, dpr, theme, view, lifted } = frame;
    const { draft, selected } = marks;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    const start = originOnScreen(camera, dpr);
    const scale = camera.zoom * dpr;
    ctx.setTransform(scale, 0, 0, scale, start.x * dpr, start.y * dpr);
    const px = 1 / camera.zoom;
    const area = viewRect(camera, view, 4);
    const now = (id: string) => draftRect(scene, draft, id) ?? rectOf(scene, id);

    if (lifted.size > 0) {
      const boxes = [...scene.boxes.values()].filter(({ id }) => lifted.has(id)).map((item) => ({ ...item, rect: now(item.id) as Rect }));
      this.#boxes(ctx, boxes, frame, false);
      const edges: SceneEdge[] = [];
      for (const item of scene.edges) {
        if (!lifted.has(item.edge.id) || item.edge.id === draft?.without) continue;
        const [from, to] = [now(item.from), now(item.to)];
        if (from && to) edges.push({ ...item, ...route(from, to) });
      }
      this.#edges(ctx, edges.filter(({ bounds }) => overlaps(bounds, area)), area, { ...frame, moving: true });
      const nodes = [...scene.nodes.values()].filter(({ id }) => lifted.has(id) && !frame.shownAsCard(id)).map((item) => [item, now(item.id) as Rect] as const);
      this.#nodes(ctx, nodes.filter(([, rect]) => overlaps(rect, area)), frame);
    }

    ctx.strokeStyle = theme.accent;
    ctx.fillStyle = theme.card;
    const outline = (rect: Rect, width: number) => {
      ctx.lineWidth = width * px;
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 8);
      ctx.stroke();
    };
    for (const id of selected) {
      const rect = now(id);
      if (rect) outline(rect, 2);
    }
    const target = draft?.target === undefined ? undefined : now(draft.target);
    if (target) outline(target, 4);
    if (draft?.line) {
      const { curve } = route(draft.line.from, draft.line.to);
      ctx.lineWidth = 2 * px;
      lines(ctx, curve, area, 2 * px, scale, false);
    }
    if (draft?.marquee) {
      const { x, y, w, h } = draft.marquee;
      ctx.lineWidth = px;
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = theme.accent;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 1;
      ctx.strokeRect(x, y, w, h);
    }
    if (draft) return;
    const dot = (x: number, y: number, size: number) => {
      ctx.beginPath();
      ctx.roundRect(x - size * px, y - size * px, 2 * size * px, 2 * size * px, size * px);
      ctx.fill();
      ctx.stroke();
    };
    ctx.lineWidth = 1.5 * px;
    ctx.fillStyle = theme.card;
    const open = marks.ports === undefined ? undefined : now(marks.ports);
    if (open) for (const [, at] of ports(open, px)) dot(at.x, at.y, PORT_SIZE);
    const line = marks.ends === undefined ? undefined : scene.edges.find(({ edge }) => edge.id === marks.ends);
    if (line && line.ids.length === 1) {
      dot(line.curve[0], line.curve[1], PORT_SIZE);
      dot(line.curve[6], line.curve[7], PORT_SIZE);
    }
    const sized = marks.corner === undefined ? undefined : now(marks.corner);
    if (sized) {
      const [x, y] = [sized.x + sized.w - CORNER * px, sized.y + sized.h - CORNER * px];
      ctx.fillRect(x, y, 2 * CORNER * px, 2 * CORNER * px);
      ctx.strokeRect(x, y, 2 * CORNER * px, 2 * CORNER * px);
    }
  }

  #grid(ctx: CanvasRenderingContext2D, area: Rect, { camera, theme }: Frame): void {
    let step = 32;
    while (step * camera.zoom < 20) step *= 4;
    const width = 1 / camera.zoom;
    ctx.fillStyle = theme.grid;
    for (let x = Math.ceil(area.x / step) * step; x <= area.x + area.w; x += step) ctx.fillRect(x - width / 2, area.y, width, area.h);
    for (let y = Math.ceil(area.y / step) * step; y <= area.y + area.h; y += step) ctx.fillRect(area.x, y - width / 2, area.w, width);
  }

  /** `filled`: not for a box being moved, which is drawn above the cards and would veil them. */
  #boxes(ctx: CanvasRenderingContext2D, seen: readonly SceneBox[], { camera: { zoom }, theme, form }: Frame, filled: boolean): void {
    ctx.fillStyle = theme.box;
    for (const { rect: r, look: { border } } of seen) {
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, BOX_CORNER);
      if (filled) ctx.fill();
      ctx.strokeStyle = theme.boxBorder;
      ctx.strokeStyle = colorOf(border?.color, theme, theme.boxBorder); // one the canvas does not know leaves the former
      ctx.lineWidth = border ? Math.max(border.width ?? 2, 2 / zoom) : Math.max(1, 1 / zoom);
      if (border?.dashed) dashedBorder(ctx, r, Math.max(1, 0.7 / zoom));
      else ctx.stroke();
    }
    // Titles keep a readable size as long as they fit above the first card.
    const wanted = 11 / zoom;
    const type = Math.min(30, Math.max(16, wanted));
    if (type * zoom < 5) {
      for (const { rect: r, look: { status } } of seen) {
        if (!status) continue;
        ctx.fillStyle = theme.muted;
        ctx.fillStyle = colorOf(status.color, theme, theme.muted);
        ctx.fillRect(r.x + BOX_PAD_TEXT, r.y + BOX_PAD_TEXT, Math.min(20 / zoom, r.w - 2 * BOX_PAD_TEXT), Math.min(8 / zoom, r.h - 2 * BOX_PAD_TEXT));
      }
      return;
    }
    ctx.textBaseline = "middle";
    ctx.fillStyle = theme.text;
    const small = Math.min(30, Math.max(13, wanted)); // for the status
    for (const { rect: r, box, look: { status }, buttons } of seen) {
      const left = r.x + BOX_PAD_TEXT;
      // Buttons are there as long as cards are.
      const taken = form === "full" && buttons.length > 0 ? widthOf(buttons) + BUTTON_EDGE : BOX_PAD_TEXT;
      let room = r.w - BOX_PAD_TEXT - taken;
      let [text, chip] = ["", 0];
      if (status) {
        ctx.font = `600 ${small}px ${theme.font}`;
        text = cut(status.text, (room - 1.2 * small) * (14 / small));
        chip = Math.min(room, ctx.measureText(text).width + 1.2 * small);
        room -= chip + 12;
      }
      ctx.font = `600 ${type}px ${theme.font}`;
      const title = room < 2 * type ? "" : cut(box.title, room * (14 / type));
      if (title !== "") ctx.fillText(title, left, r.y + 29, room);
      if (!status) continue;
      const x = title === "" ? left : left + Math.min(room, ctx.measureText(title).width) + 12;
      const h = Math.min(38, small * 1.6);
      ctx.beginPath();
      ctx.roundRect(x, r.y + 29 - h / 2, chip, h, 6);
      ctx.strokeStyle = ctx.fillStyle = theme.muted;
      ctx.strokeStyle = ctx.fillStyle = colorOf(status.color, theme, theme.muted);
      ctx.globalAlpha = 0.18;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = Math.max(1.5, 1 / zoom);
      ctx.stroke();
      ctx.fillStyle = theme.text;
      ctx.font = `600 ${small}px ${theme.font}`;
      ctx.fillText(text, x + 0.6 * small, r.y + 30, chip - 1.2 * small);
    }

    // Fewer lines, but readable ones, when seen from afar.
    const size = Math.min(28, type);
    const step = Math.max(COLLAPSED_LINE, size * 1.25);
    const top = size > 20 ? 50 : 46;
    ctx.fillStyle = theme.muted;
    ctx.font = `${size}px ${theme.font}`;
    for (const { rect: r, box, lines, foot } of seen) {
      if (!box.collapsed) continue;
      const rows = Math.max(1, Math.floor((r.h - top) / step));
      lines.slice(0, rows).forEach((line, i, shown) => {
        const beside = foot && form === "full" && i === shown.length - 1 ? foot.w : 0;
        const room = r.w - 2 * BOX_PAD_TEXT - beside;
        ctx.fillText(cut(line, room * (14 / size)), r.x + BOX_PAD_TEXT, r.y + top + (i + 0.5) * step, room);
      });
    }
  }

  #edges(ctx: CanvasRenderingContext2D, seen: readonly SceneEdge[], area: Rect, { camera, dpr, theme, moving, form, lit }: Frame): void {
    const byStyle = new Map<string, SceneEdge[]>();
    for (const item of seen) {
      const key = `${lit.has(item.edge.id) ? "lit" : "plain"} ${item.edge.type}`;
      const list = byStyle.get(key);
      if (list) list.push(item);
      else byStyle.set(key, [item]);
    }
    // Lit ones last, above the others.
    for (const [key, items] of [...byStyle].sort(([a], [b]) => Number(a.startsWith("lit")) - Number(b.startsWith("lit")))) {
      const [bright, type] = [key.startsWith("lit"), (items[0] as SceneEdge).edge.type];
      const style = Object.hasOwn(this.#edgeStyles, type) ? (this.#edgeStyles[type] as EdgeStyle) : {};
      const width = Math.max(style.width ?? 1.5, 1 / camera.zoom) * (bright ? 1.6 : 1);
      const head = Math.max(8, 5 / camera.zoom);
      ctx.strokeStyle = ctx.fillStyle = bright ? theme.accent : (style.color ?? theme.edge);
      ctx.lineWidth = width;
      const dashed = style.dashed === true && !moving && form === "full";
      const scale = camera.zoom * dpr;
      if (dashed) ctx.setLineDash(DASH);
      if (dashed || width * scale > 1) for (const { curve } of items) lines(ctx, curve, area, width, scale, dashed);
      else {
        for (const { curve: c } of items) {
          ctx.beginPath();
          ctx.moveTo(c[0], c[1]);
          ctx.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]);
          ctx.stroke();
        }
      }
      if (dashed) ctx.setLineDash([]);
      for (const { curve: c } of items) {
        if (!overlaps({ x: c[6] - head, y: c[7] - head, w: 2 * head, h: 2 * head }, area)) continue;
        const [dx, dy] = [Math.sign(c[6] - c[4]), Math.sign(c[7] - c[5])]; // curves end along an axis
        ctx.beginPath();
        ctx.moveTo(c[6], c[7]);
        ctx.lineTo(c[6] - dx * head - (dy * head) / 2, c[7] - dy * head - (dx * head) / 2);
        ctx.lineTo(c[6] - dx * head + (dy * head) / 2, c[7] - dy * head + (dx * head) / 2);
        ctx.closePath();
        ctx.fill();
      }
    }
    if (form === "summary") return;
    ctx.font = `12px ${theme.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 4;
    ctx.strokeStyle = theme.background;
    ctx.fillStyle = theme.muted;
    for (const { label, curve: c } of seen) {
      if (label === "") continue;
      const x = (c[0] + 3 * c[2] + 3 * c[4] + c[6]) / 8;
      const y = (c[1] + 3 * c[3] + 3 * c[5] + c[7]) / 8;
      const text = cut(label, 180);
      ctx.strokeText(text, x, y);
      ctx.fillText(text, x, y);
    }
    ctx.textAlign = "start";
  }

  /** Nodes that are not on screen as cards: those with a shape of their own, and summaries. */
  #nodes(ctx: CanvasRenderingContext2D, seen: readonly (readonly [SceneNode, Rect])[], frame: Frame): void {
    const plain: (readonly [SceneNode, Rect])[] = [];
    for (const entry of seen) {
      const [item, rect] = entry;
      const draw = this.#shapeOf(item.node.type);
      if (!draw) {
        plain.push(entry);
        continue;
      }
      let known = this.#shapes.get(item);
      if (known?.draw !== draw || known.w !== rect.w || known.h !== rect.h) {
        known = { draw, w: rect.w, h: rect.h, marks: recordShape(draw, item.node, rect.w, rect.h) };
        this.#shapes.set(item, known);
      }
      paintShape(ctx, known.marks, rect, frame.theme, frame.camera.zoom);
    }
    this.#summaries(ctx, plain, frame);
  }

  #summaries(ctx: CanvasRenderingContext2D, seen: readonly (readonly [SceneNode, Rect])[], { camera, theme }: Frame): void {
    if (seen.length === 0) return;
    ctx.fillStyle = theme.card;
    ctx.strokeStyle = theme.cardBorder;
    ctx.lineWidth = Math.max(1, 0.75 / camera.zoom);
    for (const [{ node }, r] of seen) {
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 8);
      ctx.fill();
      const colors = this.#colorsOf(node.type);
      const color = tintOf(colors?.tint, node);
      if (color) {
        ctx.globalAlpha = TINT;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = theme.card;
      }
      const border = tintOf(colors?.border, node);
      if (border) {
        ctx.save();
        ctx.strokeStyle = border;
        ctx.lineWidth = Math.max(2, 2 / camera.zoom);
        ctx.stroke();
        ctx.restore();
      } else ctx.stroke();
    }

    const big = camera.zoom < 0.4;
    if ((big ? BIG_TITLE : BODY) * camera.zoom < 4) return; // too small to read, so not worth drawing
    const cache = big ? this.#big : this.#small;
    const texts = seen.map(([item]) => {
      let text = cache.get(item);
      if (!text) cache.set(item, (text = summaryText(item, this.#types, big)));
      return text;
    });
    ctx.textBaseline = "middle";
    const size = big ? BIG_TITLE : TITLE;
    ctx.fillStyle = theme.text;
    ctx.font = `600 ${size}px ${theme.font}`;
    seen.forEach(([, r], i) => ctx.fillText((texts[i] as SummaryText).title, r.x + SUMMARY_PAD, r.y + (big ? Math.min(r.h / 2, 32) : 20)));
    if (big) {
      if (BIG_BODY * camera.zoom < 7) return;
      ctx.fillStyle = theme.muted;
      ctx.font = `${BIG_BODY}px ${theme.font}`;
      seen.forEach(([, r], i) => (texts[i] as SummaryText).lines.forEach((line, row) => ctx.fillText(line, r.x + SUMMARY_PAD, r.y + BIG_TOP + (row + 0.5) * BIG_LINE)));
      return;
    }
    ctx.fillStyle = theme.muted;
    ctx.font = `${BODY}px ${theme.font}`;
    seen.forEach(([, r], i) => {
      const { lines, status } = texts[i] as SummaryText;
      lines.forEach((line, row) => ctx.fillText(line, r.x + SUMMARY_PAD, r.y + 44 + row * LINE));
      if (status !== undefined && r.h > 60 + lines.length * LINE) {
        ctx.fillText(cut(status, r.w - 2 * SUMMARY_PAD), r.x + SUMMARY_PAD, r.y + r.h - 16);
      }
    });
  }
}

const DASH = [6, 5];
const BOX_CORNER = 12;

/** Side by side and corner by corner, all of it straight, for the reason given at `Painter`. */
function dashedBorder(ctx: CanvasRenderingContext2D, { x, y, w, h }: Rect, unit: number): void {
  const r = Math.min(BOX_CORNER, w / 2, h / 2);
  const line = (...points: readonly (readonly [number, number])[]) => points.slice(1).forEach(([toX, toY], i) => {
    const [fromX, fromY] = points[i] as readonly [number, number];
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(toX, toY);
    ctx.stroke();
  });
  ctx.setLineDash([9 * unit, 6 * unit]);
  ctx.lineDashOffset = 0;
  line([x + r, y], [x + w - r, y]);
  line([x + r, y + h], [x + w - r, y + h]);
  line([x, y + r], [x, y + h - r]);
  line([x + w, y + r], [x + w, y + h - r]);
  ctx.setLineDash([]);
  for (const [cx, cy, start] of [[x + r, y + r, 2], [x + w - r, y + r, 3], [x + w - r, y + h - r, 0], [x + r, y + h - r, 1]] as const) {
    line(...[0, 1, 2, 3, 4].map((i) => {
      const angle = ((start + i / 4) * Math.PI) / 2;
      return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)] as const;
    }));
  }
}

/** Draws a curve as straight lines, close enough to look like one, leaving out what is not in `area`. */
function lines(ctx: CanvasRenderingContext2D, c: SceneEdge["curve"], area: Rect, width: number, scale: number, dashed: boolean): void {
  const at = (i: 0 | 1, t: number) => {
    const u = 1 - t;
    return u * u * u * c[i] + 3 * u * u * t * (c[i + 2] as number) + 3 * u * t * t * (c[i + 4] as number) + t * t * t * (c[i + 6] as number);
  };
  // The usual bound for the distance between a cubic curve and its chords: at most a quarter of a device pixel.
  const bend = Math.max(Math.hypot(c[0] - 2 * c[2] + c[4], c[1] - 2 * c[3] + c[5]), Math.hypot(c[2] - 2 * c[4] + c[6], c[3] - 2 * c[5] + c[7]));
  const steps = Math.min(64, Math.max(1, Math.ceil(Math.sqrt(3 * bend * scale))));
  const [left, top, right, bottom] = [area.x - width, area.y - width, area.x + area.w + width, area.y + area.h + width];
  let [x, y] = [c[0], c[1]];
  let drawn = 0; // so that the pattern goes on from line to line
  for (let i = 1; i <= steps; i++) {
    const [nx, ny] = [at(0, i / steps), at(1, i / steps)];
    if (Math.max(x, nx) >= left && Math.min(x, nx) <= right && Math.max(y, ny) >= top && Math.min(y, ny) <= bottom) {
      if (dashed) ctx.lineDashOffset = drawn;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(nx, ny);
      ctx.stroke();
    }
    if (dashed) drawn += Math.hypot(nx - x, ny - y);
    [x, y] = [nx, ny];
  }
}
