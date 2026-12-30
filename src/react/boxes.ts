// What a host shows on a box beyond its title. All of it is worked out from the present data; none of it is in the document.
import { textWidth } from "../core/nodes.ts";
import type { CanvasBox, CanvasDocument, CanvasNode } from "../core/types.ts";
import type { ShapeColor } from "./shape.ts";

export interface BoxAction {
  /** Unique in its box. */
  id: string;
  label: string;
  /** Says more than a short label can. Also what the menu shows. */
  title?: string;
  disabled?: boolean;
  run(): unknown;
}

export interface BoxLook {
  /** A few words behind the title. From afar, when they can no longer be read, their colour is left. */
  status?: { text: string; color?: ShapeColor };
  /** `width` in canvas units; never thinner than two pixels. Default 2. */
  border?: { color?: ShapeColor; width?: number; dashed?: boolean };
  /** Buttons at the right of the title bar, and entries of the menu. */
  actions?: readonly BoxAction[];
  /** For a collapsed box: at most four lines, instead of the number of nodes, and one more button. */
  collapsed?: { lines?: readonly string[]; action?: BoxAction };
}

export interface BoxInfo {
  /** What is in the box. */
  nodes: readonly CanvasNode[];
  count: number;
  document: CanvasDocument;
}

export type BoxView = (box: CanvasBox, info: BoxInfo) => BoxLook | undefined;

/** How large a button is has to be known on the canvas too, so it does not depend on the browser. */
export interface BoxButton { id: string; label: string; title: string; disabled: boolean; w: number }

export type Looks = ReadonlyMap<string, BoxLook>;

export const NO_LOOKS: Looks = new Map();
const PLAIN: BoxLook = {};
const MOST_LINES = 4;
/** From the border of a box to its text. */
export const BOX_PAD_TEXT = 24;
/** From the border to the buttons, and between them. */
export const BUTTON_EDGE = 12;
export const BUTTON_GAP = 4;
/** What the buttons leave to title and status. */
const TITLE_ROOM = 96;
/** The id of the library's own button, which no host is likely to use. */
export const COLLAPSE = "ac:collapse";

/** Asks the host about every box. A mistake in one costs that box its extras, and nothing else. */
export function looksOf(document: CanvasDocument, view: BoxView | undefined): Looks {
  if (!view) return NO_LOOKS;
  const inside = new Map<string, CanvasNode[]>(Object.keys(document.boxes).map((id) => [id, []]));
  for (const node of Object.values(document.nodes)) if (node.at.box !== null) inside.get(node.at.box)?.push(node);
  const looks = new Map<string, BoxLook>();
  for (const box of Object.values(document.boxes)) {
    try {
      const nodes = inside.get(box.id) as CanvasNode[];
      const look = view(box, { nodes, count: nodes.length, document });
      if (look) looks.set(box.id, look);
    } catch (error) {
      console.error(`盒子 "${box.id}" 的显示内容出错`, error);
    }
  }
  return looks;
}

export const lookOf = (looks: Looks, id: string): BoxLook => looks.get(id) ?? PLAIN;

/** Whether both show the same; what their buttons do is not compared. */
export function sameLook(a: BoxLook, b: BoxLook): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** What a collapsed box says instead of showing its nodes. */
export function linesOf({ collapsed }: BoxLook, count: number): readonly string[] {
  return collapsed?.lines?.slice(0, MOST_LINES) ?? [`已收起，${count} 个节点`];
}

/** All the host offers for a box in its present state. */
export function actionsOf({ actions = [], collapsed }: BoxLook, box: CanvasBox): readonly BoxAction[] {
  return box.collapsed && collapsed?.action ? [collapsed.action, ...actions] : actions;
}

const buttonOf = ({ id, label, title, disabled }: Omit<BoxAction, "run">): BoxButton =>
  ({ id, label, title: title ?? label, disabled: disabled === true, w: Math.max(28, textWidth(label) + 16) });

/** The buttons in the title bar, from left to right. Those that do not fit are only in the menu. */
export function buttonsOf(look: BoxLook, box: CanvasBox, width: number, collapsible: boolean): BoxButton[] {
  const own = collapsible ? [buttonOf({ id: COLLAPSE, label: "", title: box.collapsed ? "展开" : "收起" })] : [];
  const shown: BoxButton[] = [];
  let room = width - BOX_PAD_TEXT - TITLE_ROOM - BUTTON_EDGE - widthOf(own);
  for (const action of look.actions ?? []) {
    const button = buttonOf(action);
    room -= button.w + BUTTON_GAP;
    if (room < 0) break;
    shown.push(button);
  }
  return [...shown, ...own];
}

/** The button beside the last line of a collapsed box. */
export function footOf({ collapsed }: BoxLook, box: CanvasBox, width: number): BoxButton | undefined {
  const button = box.collapsed && collapsed?.action ? buttonOf(collapsed.action) : undefined;
  return button && button.w + 2 * BUTTON_EDGE <= width ? button : undefined;
}

/** What buttons take up, with the gap before the first. */
export const widthOf = (buttons: readonly BoxButton[]): number => buttons.reduce((sum, { w }) => sum + w + BUTTON_GAP, 0);
