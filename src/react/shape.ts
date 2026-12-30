// Nodes with a shape of their own. Hosts say what to draw; when, where and how sharp is the library's business.
import { cloneJson } from "../core/json.ts";
import { textWidth } from "../core/nodes.ts";
import type { CanvasNode, JsonObject, Rect } from "../core/types.ts";
import type { Theme } from "./theme.ts";

/** A colour of the theme, which follows light and dark, or any CSS colour. */
export type ShapeColor = Exclude<keyof Theme, "font"> | (string & {});

interface Area { x: number; y: number; w: number; h: number }
interface Paint {
  fill?: ShapeColor;
  stroke?: ShapeColor;
  /** Of the line, in canvas units. Default 1.5. */
  width?: number;
}
type Points = readonly (readonly [x: number, y: number])[];

/** All that can be drawn. Coordinates count from the top left corner of the node. */
export interface ShapePen {
  rect(shape: Area & Paint & { radius?: number }): void;
  /** The ellipse that fills the area. */
  ellipse(shape: Area & Paint): void;
  polygon(shape: Paint & { points: Points }): void;
  line(shape: Omit<Paint, "fill"> & { points: Points }): void;
  /** In the middle of the area, broken into lines and cut where it does not fit. */
  text(shape: Area & { text: string; size?: number; bold?: boolean; color?: ShapeColor; align?: "start" | "center" }): void;
}

export interface ShapeInfo<Data extends object = JsonObject> {
  node: CanvasNode;
  data: Data;
  computed: JsonObject | undefined;
  /** The size of the node. */
  w: number;
  h: number;
}

/** Called when the node changes or gets another size, not in every frame. */
export type DrawShape<Data extends object = JsonObject> = (pen: ShapePen, info: ShapeInfo<Data>) => void;

export type Mark =
  | { kind: "rect"; area: Area; radius: number; paint: Paint }
  | { kind: "ellipse"; area: Area; paint: Paint }
  | { kind: "polygon" | "line"; points: Points; paint: Paint }
  | { kind: "text"; x: number; y: number; line: string; size: number; bold: boolean; color: ShapeColor; align: "start" | "center" };

const MOST_MARKS = 300;
const MOST_POINTS = 200;

/** Runs `draw` once and keeps what it wants drawn. A mistake in it shows in this node, and nowhere else. */
export function recordShape(draw: DrawShape, node: CanvasNode, w: number, h: number): Mark[] {
  const marks: Mark[] = [];
  const add = (mark: Mark) => {
    if (marks.length >= MOST_MARKS) throw new RangeError(`图形最多 ${MOST_MARKS} 笔`);
    marks.push(mark);
  };
  const paint = ({ fill, stroke, width = 1.5 }: Paint): Paint => {
    finite(width);
    return { ...(fill !== undefined && { fill }), ...(stroke !== undefined && { stroke }), width };
  };
  const points = (list: Points): Points => {
    if (list.length > MOST_POINTS) throw new RangeError(`一条线最多 ${MOST_POINTS} 个点`);
    return list.map(([x, y]) => [finite(x), finite(y)] as const);
  };
  const pen: ShapePen = {
    rect: (shape) => add({ kind: "rect", area: areaOf(shape), radius: Math.max(0, finite(shape.radius ?? 0)), paint: paint(shape) }),
    ellipse: (shape) => add({ kind: "ellipse", area: areaOf(shape), paint: paint(shape) }),
    polygon: (shape) => add({ kind: "polygon", points: points(shape.points), paint: paint(shape) }),
    line: (shape) => add({ kind: "line", points: points(shape.points), paint: paint({ stroke: "edge", ...shape }) }),
    text({ text, size = 14, bold = false, color = "text", align = "center", ...rest }) {
      const area = areaOf(rest);
      const height = finite(size) * 1.4;
      const lines = wrap(String(text), (area.w * 14) / size, Math.max(1, Math.floor(area.h / height)));
      const top = area.y + (area.h - lines.length * height) / 2 + height / 2;
      const x = align === "center" ? area.x + area.w / 2 : area.x;
      lines.forEach((line, i) => add({ kind: "text", x, y: top + i * height, line, size, bold, color, align }));
    },
  };
  try {
    draw(pen, { node, data: cloneJson(node.data), computed: node.computed && cloneJson(node.computed), w, h });
    return marks;
  } catch (error) {
    console.error(`节点 "${node.id}" 的图形出错`, error);
    marks.length = 0;
    pen.rect({ x: 0, y: 0, w, h, radius: 8, fill: "card", stroke: "cardBorder" });
    pen.text({ text: `${node.title}\n图形出错：${error instanceof Error ? error.message : String(error)}`, x: 8, y: 8, w: w - 16, h: h - 16, color: "muted" });
    return marks;
  }
}

function finite(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError(`图形的尺寸和位置要是数字，收到 ${String(value)}`);
  return value;
}
const areaOf = ({ x, y, w, h }: Area): Area => ({ x: finite(x), y: finite(y), w: Math.max(0, finite(w)), h: Math.max(0, finite(h)) });

/** Breaks a text into at most `most` lines. `width` as for type of 14 pixels, estimated like all texts on the canvas. */
export function wrap(text: string, width: number, most: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    // Between full-width characters a line may break anywhere, otherwise after a space.
    for (const word of paragraph.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+\s*|\s+/gu) ?? []) {
      if (line !== "" && textWidth(line + word.trimEnd()) > width) {
        lines.push(line.trimEnd());
        line = "";
      }
      for (const char of word) { // a word may be wider than the whole line
        if (line !== "" && textWidth(line + char) > width && char.trim() !== "") {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    lines.push(line.trimEnd());
    if (lines.length > most) break;
  }
  if (lines.length <= most) return lines;
  const last = [...(lines[most - 1] as string)];
  while (last.length > 0 && textWidth(`${last.join("")}…`) > width) last.pop();
  return [...lines.slice(0, most - 1), `${last.join("")}…`];
}

/** Whether a colour of the theme or any other; `fallback` for one that does not exist. */
export function colorOf(wanted: ShapeColor | undefined, theme: Theme, fallback: string): string {
  if (wanted === undefined) return fallback;
  return Object.hasOwn(theme, wanted) ? theme[wanted as keyof Theme] : CSS.supports("color", wanted) ? wanted : fallback;
}

/** Draws at `rect`, on a canvas whose unit is the canvas unit. Nothing gets far beyond the node. */
export function paintShape(ctx: CanvasRenderingContext2D, marks: readonly Mark[], rect: Rect, theme: Theme, zoom: number): void {
  const color = (wanted: ShapeColor, fallback: string) => colorOf(wanted, theme, fallback);
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x - SPILL, rect.y - SPILL, rect.w + 2 * SPILL, rect.h + 2 * SPILL);
  ctx.clip();
  ctx.translate(rect.x, rect.y);
  ctx.lineCap = "round";
  ctx.textBaseline = "middle";
  for (const mark of marks) {
    if (mark.kind === "text") {
      if (mark.size * zoom < 4) continue; // too small to read
      ctx.fillStyle = color(mark.color, theme.text);
      ctx.font = `${mark.bold ? "600 " : ""}${mark.size}px ${theme.font}`;
      ctx.textAlign = mark.align;
      ctx.fillText(mark.line, mark.x, mark.y);
      continue;
    }
    const { fill, stroke, width = 1.5 } = mark.paint;
    ctx.beginPath();
    if (mark.kind === "rect") ctx.roundRect(mark.area.x, mark.area.y, mark.area.w, mark.area.h, mark.radius);
    else if (mark.kind === "ellipse") {
      const { x, y, w, h } = mark.area;
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
    } else {
      mark.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      if (mark.kind === "polygon") ctx.closePath();
    }
    if (fill !== undefined && mark.kind !== "line") {
      ctx.fillStyle = color(fill, theme.card);
      ctx.fill();
    }
    if (stroke === undefined || width <= 0) continue;
    ctx.strokeStyle = color(stroke, theme.edge);
    ctx.lineWidth = Math.max(width, 0.75 / zoom);
    if (mark.kind === "rect" || mark.kind === "ellipse") {
      ctx.stroke();
      continue;
    }
    // Line by line, for the reason given at `Painter`.
    const ends = mark.kind === "polygon" ? [...mark.points, ...mark.points.slice(0, 1)] : mark.points;
    ends.slice(1).forEach(([x, y], i) => {
      const [fromX, fromY] = ends[i] as readonly [number, number];
      ctx.beginPath();
      ctx.moveTo(fromX, fromY);
      ctx.lineTo(x, y);
      ctx.stroke();
    });
  }
  ctx.restore();
}
/** Room for lines along the border of the node. */
const SPILL = 4;
