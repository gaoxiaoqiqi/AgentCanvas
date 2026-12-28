import { overlaps } from "../core/layout.ts";
import type { NodeTypes } from "../core/nodes.ts";
import type { Rect } from "../core/types.ts";
import { originOnScreen, viewRect } from "./camera.ts";
import type { Camera } from "./camera.ts";
import { BIG_TITLE, BODY, LINE, SUMMARY_PAD, TITLE, cut, summaryText } from "./scene.ts";
import type { Scene, SceneEdge, SceneNode, SummaryText } from "./scene.ts";
import type { Theme } from "./theme.ts";

export interface EdgeStyle {
  color?: string;
  /** In canvas units. Default 1.5. */
  width?: number;
  /** Drawn only when nothing moves and cards show their content; solid otherwise (R-7). */
  dashed?: boolean;
}

export interface Frame {
  camera: Camera;
  view: { w: number; h: number };
  dpr: number;
  theme: Theme;
  /** Gestures get solid lines. */
  moving: boolean;
  form: "full" | "summary";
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

  constructor(types: NodeTypes, edgeStyles: Readonly<Record<string, EdgeStyle>>) {
    this.#types = types;
    this.#edgeStyles = edgeStyles;
  }

  base(ctx: CanvasRenderingContext2D, scene: Scene, frame: Frame, shownAsCard: (id: string) => boolean, only?: readonly Rect[]): void {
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
        this.#layers(ctx, scene, area, frame, shownAsCard);
        ctx.restore();
      }
      return;
    }
    this.#layers(ctx, scene, viewRect(camera, view, 4), frame, shownAsCard);
  }

  #layers(ctx: CanvasRenderingContext2D, scene: Scene, area: Rect, frame: Frame, shownAsCard: (id: string) => boolean): void {
    ctx.fillStyle = frame.theme.background;
    ctx.fillRect(area.x, area.y, area.w, area.h);
    this.#grid(ctx, area, frame);
    this.#boxes(ctx, scene, area, frame);
    this.#edges(ctx, scene, area, frame);
    this.#summaries(ctx, scene, area, frame, shownAsCard);
  }

  /** Marks on top of everything. */
  overlay(ctx: CanvasRenderingContext2D, scene: Scene, frame: Frame, selected: readonly string[]): void {
    const { camera, dpr, theme } = frame;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (selected.length === 0) return;
    const start = originOnScreen(camera, dpr);
    const scale = camera.zoom * dpr;
    ctx.setTransform(scale, 0, 0, scale, start.x * dpr, start.y * dpr);
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2 / camera.zoom;
    for (const id of selected) {
      const box = scene.boxes.find((b) => b.id === id);
      const r = box ? { x: box.at.x, y: box.at.y, w: box.size.w, h: box.size.h } : scene.nodes.get(id)?.rect;
      if (!r) continue;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 8);
      ctx.stroke();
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

  #boxes(ctx: CanvasRenderingContext2D, scene: Scene, area: Rect, { camera, theme }: Frame): void {
    const seen = scene.boxes.filter(({ at, size }) => overlaps({ x: at.x, y: at.y, w: size.w, h: size.h }, area));
    ctx.fillStyle = theme.box;
    ctx.strokeStyle = theme.boxBorder;
    ctx.lineWidth = Math.max(1, 1 / camera.zoom);
    for (const { at, size } of seen) {
      ctx.beginPath();
      ctx.roundRect(at.x, at.y, size.w, size.h, 12);
      ctx.fill();
      ctx.stroke();
    }
    // Titles keep a readable size as long as they fit above the first card.
    const type = Math.min(30, Math.max(16, 11 / camera.zoom));
    if (type * camera.zoom < 5) return;
    ctx.fillStyle = theme.text;
    ctx.font = `600 ${type}px ${theme.font}`;
    ctx.textBaseline = "middle";
    for (const { at, size, title } of seen) ctx.fillText(cut(title, (size.w - 48) * (14 / type)), at.x + 24, at.y + 29);
  }

  #edges(ctx: CanvasRenderingContext2D, scene: Scene, area: Rect, { camera, dpr, theme, moving, form }: Frame): void {
    const byType = new Map<string, SceneEdge[]>();
    for (const item of scene.edges) {
      if (!overlaps(item.bounds, area)) continue;
      const list = byType.get(item.edge.type);
      if (list) list.push(item);
      else byType.set(item.edge.type, [item]);
    }
    for (const [type, items] of byType) {
      const style = Object.hasOwn(this.#edgeStyles, type) ? (this.#edgeStyles[type] as EdgeStyle) : {};
      const width = Math.max(style.width ?? 1.5, 1 / camera.zoom);
      const head = Math.max(8, 5 / camera.zoom);
      ctx.strokeStyle = ctx.fillStyle = style.color ?? theme.edge;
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
    for (const items of byType.values()) {
      for (const { edge, curve: c } of items) {
        if (edge.label === "") continue;
        const x = (c[0] + 3 * c[2] + 3 * c[4] + c[6]) / 8;
        const y = (c[1] + 3 * c[3] + 3 * c[5] + c[7]) / 8;
        const label = cut(edge.label, 180);
        ctx.strokeText(label, x, y);
        ctx.fillText(label, x, y);
      }
    }
    ctx.textAlign = "start";
  }

  #summaries(ctx: CanvasRenderingContext2D, scene: Scene, area: Rect, { camera, theme }: Frame, shownAsCard: (id: string) => boolean): void {
    const seen: SceneNode[] = [];
    for (const item of scene.nodes.values()) if (overlaps(item.rect, area) && !shownAsCard(item.id)) seen.push(item);
    if (seen.length === 0) return;
    ctx.fillStyle = theme.card;
    ctx.strokeStyle = theme.cardBorder;
    ctx.lineWidth = Math.max(1, 0.75 / camera.zoom);
    for (const { rect: r } of seen) {
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    const big = camera.zoom < 0.4;
    if ((big ? BIG_TITLE : BODY) * camera.zoom < 4) return; // too small to read, so not worth drawing
    const cache = big ? this.#big : this.#small;
    const texts = seen.map((item) => {
      let text = cache.get(item);
      if (!text) cache.set(item, (text = summaryText(item, this.#types, big)));
      return text;
    });
    ctx.textBaseline = "middle";
    const size = big ? BIG_TITLE : TITLE;
    ctx.fillStyle = theme.text;
    ctx.font = `600 ${size}px ${theme.font}`;
    seen.forEach(({ rect: r }, i) => ctx.fillText((texts[i] as SummaryText).title, r.x + SUMMARY_PAD, r.y + (big ? Math.min(r.h / 2, 32) : 20)));
    if (big) return;
    ctx.fillStyle = theme.muted;
    ctx.font = `${BODY}px ${theme.font}`;
    seen.forEach(({ rect: r }, i) => {
      const { lines, status } = texts[i] as SummaryText;
      lines.forEach((line, row) => ctx.fillText(line, r.x + SUMMARY_PAD, r.y + 44 + row * LINE));
      if (status !== undefined && r.h > 60 + lines.length * LINE) {
        ctx.fillText(cut(status, r.w - 2 * SUMMARY_PAD), r.x + SUMMARY_PAD, r.y + r.h - 16);
      }
    });
  }
}

const DASH = [6, 5];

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
