import { BOX_TOP } from "../core/layout.ts";
import type { Endpoint, Operation, Point, Rect } from "../core/types.ts";
import type { Commands } from "./commands.ts";
import { round } from "./commands.ts";
import type { Draft } from "./draft.ts";
import type { Engine } from "./engine.ts";
import { boxAt, hitTest, inMarquee, nextInDirection, nodeAt, within } from "./hit.ts";
import type { Hit, Side } from "./hit.ts";
import { rectOf } from "./scene.ts";

/** What the pointer and the keyboard need from the interface around the canvas. */
export interface Surface {
  root: HTMLElement;
  openMenu(at: Point, hit: Hit | undefined): void;
  rename(id: string): void;
  /** A short text at the pointer, such as why two things cannot be connected. */
  tip(text: string | undefined, at?: Point): void;
}

/** Pixels the pointer may move before a press becomes a drag. */
const SLACK = 4;
const EDGE = 28;
const MIN_BOX = { w: 160, h: 100 };

type Gesture =
  | { kind: "pan"; last: Point }
  | { kind: "marquee"; keep: readonly string[] }
  | { kind: "move"; ids: readonly string[]; from: Map<string, Point>; main: string }
  | { kind: "resize"; id: string; rect: Rect }
  /** `end`: which end of an existing edge is on the move; otherwise a new edge is drawn. */
  | { kind: "connect"; fixed: Endpoint; edge?: string; end: "from" | "to"; target?: string; refused?: string };

interface Press {
  pointer: number;
  /** In view pixels. */
  start: Point;
  origin: Point;
  /** What a drag from here does. */
  begin: (() => Gesture | undefined) | undefined;
  click: (() => void) | undefined;
}

const EDITABLE = "input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=range]), textarea, select, [contenteditable=''], [contenteditable=true]";
/** What handles clicks itself: nothing is dragged or renamed from there. */
const OWN = ".ac-card-body, .ac-card-head, .ac-box-bar button";
const SIDES: Record<string, Side> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom" };

/** Turns pointer, wheel and keys into gestures and commands. Writes only when a gesture is complete. */
export class Input {
  readonly #commands: Commands;
  readonly #engine: Engine;
  readonly #surface: Surface;
  #press: Press | undefined;
  #gesture: Gesture | undefined;
  /** Where the pointer was last, in view pixels. */
  #at: Point = { x: 0, y: 0 };
  #inside = false;
  #space = false;
  #scrolling = 0;
  /** Steps with the arrow keys that are not written yet. */
  #nudge: { timer: ReturnType<typeof setTimeout>; ids: readonly string[]; from: Map<string, Point>; by: Point } | undefined;

  constructor(commands: Commands, surface: Surface) {
    this.#commands = commands;
    this.#engine = commands.engine;
    this.#surface = surface;
  }

  attach(): () => void {
    const { root } = this.#surface;
    const stop = new AbortController();
    const { signal } = stop;
    const cancel = () => this.cancel();
    root.addEventListener("pointerdown", (event) => this.#down(event), { signal });
    root.addEventListener("pointermove", (event) => this.#move(event), { signal });
    root.addEventListener("pointerup", (event) => this.#up(event), { signal });
    root.addEventListener("pointercancel", cancel, { signal });
    root.addEventListener("lostpointercapture", cancel, { signal });
    root.addEventListener("pointerleave", () => { this.#inside = false; this.#offer(); }, { signal });
    root.addEventListener("dblclick", (event) => this.#double(event), { signal });
    root.addEventListener("contextmenu", (event) => this.#context(event), { signal });
    root.addEventListener("wheel", (event) => this.#wheel(event), { signal, passive: false }); // or the page would zoom
    root.addEventListener("keydown", (event) => this.#key(event), { signal });
    window.addEventListener("keyup", (event) => { if (event.key === " ") this.#holdSpace(false); }, { signal });
    window.addEventListener("blur", () => { this.#holdSpace(false); this.cancel(); }, { signal });
    // Wherever the focus is: a drag can always be called off.
    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !this.#gesture) return;
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    }, { signal, capture: true });
    return () => {
      this.cancel();
      this.flush();
      stop.abort();
    };
  }

  /** Ends a gesture as if it had not happened. What others changed meanwhile stays. */
  cancel(): void {
    const { pointer } = this.#press ?? {};
    const active = this.#gesture;
    this.#press = this.#gesture = undefined;
    cancelAnimationFrame(this.#scrolling);
    this.#scrolling = 0;
    if (!active) return;
    if (active.kind !== "pan") this.#engine.setDraft(undefined);
    this.#surface.tip(undefined);
    this.#cursor();
    if (pointer !== undefined && this.#surface.root.hasPointerCapture(pointer)) this.#surface.root.releasePointerCapture(pointer);
  }

  // --- pointer -------------------------------------------------------------------

  #view(event: MouseEvent): Point {
    const { left, top } = this.#surface.root.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  }

  #hit(at: Point): Hit | undefined {
    return hitTest(this.#engine.scene, this.#engine.toCanvas(at), 1 / this.#engine.camera.zoom, this.#engine.handles);
  }

  #down(event: PointerEvent): void {
    const target = event.target as Element;
    if (this.#press || target.closest(".ac-controls")) return;
    this.flush();
    const start = this.#view(event);
    this.#at = start;
    const press = (begin: Press["begin"], click?: () => void) => {
      this.#press = { pointer: event.pointerId, start, origin: this.#engine.toCanvas(start), begin, click };
    };
    const pan = (): Gesture => ({ kind: "pan", last: start });
    if (event.button === 1 || (event.button === 0 && this.#space)) {
      event.preventDefault();
      press(pan);
      return;
    }
    if (event.button !== 0) return;

    const hit = this.#hit(start);
    if (hit?.kind === "corner" || hit?.kind === "port" || hit?.kind === "end") {
      event.preventDefault();
      this.#surface.root.focus({ preventScroll: true }); // what was just prevented would have done it
      press(() => this.#beginHandle(hit));
      return;
    }
    const card = target.closest<HTMLElement>(".ac-card")?.dataset["nodeId"];
    const holder = card ?? target.closest<HTMLElement>(".ac-box-bar")?.dataset["boxId"];
    const adding = event.shiftKey || event.ctrlKey || event.metaKey;
    const canSelect = this.#commands.can("select");
    if (holder !== undefined && target.closest(OWN)) {
      // The content is the card's own: text can be selected in it, and its controls work as always.
      if (canSelect && !this.#engine.selected.includes(holder)) this.#engine.select([holder]);
      return;
    }
    const id = card ?? (hit as { id: string } | undefined)?.id;
    if (id === undefined) {
      const keep = adding ? this.#engine.selected : [];
      press(event.shiftKey && canSelect ? () => ({ kind: "marquee", keep }) : pan, () => { if (!adding) this.#engine.select([]); });
      return;
    }
    const { selected } = this.#engine;
    const had = selected.includes(id);
    if (canSelect && !had) this.#engine.select(adding ? [...selected, id] : [id]);
    press(() => this.#beginMove(id), () => {
      if (!canSelect || !had) return;
      this.#engine.select(adding ? selected.filter((other) => other !== id) : [id]);
    });
  }

  #beginHandle(hit: Extract<Hit, { kind: "corner" | "port" | "end" }>): Gesture | undefined {
    const { scene } = this.#engine;
    if (hit.kind === "corner") {
      const rect = rectOf(scene, hit.id);
      return rect && { kind: "resize", id: hit.id, rect };
    }
    if (hit.kind === "port") return { kind: "connect", fixed: { id: hit.id }, end: "to" };
    const edge = scene.document.edges[hit.id];
    return edge && { kind: "connect", fixed: hit.end === "to" ? edge.from : edge.to, edge: hit.id, end: hit.end };
  }

  #beginMove(main: string): Gesture | undefined {
    if (!this.#commands.can("move")) return undefined;
    const picked = this.#engine.selected.includes(main) ? this.#engine.selected : [main];
    const from = this.#movable(picked);
    return from.has(main) || from.size > 0 ? { kind: "move", ids: [...from.keys()], from, main } : undefined;
  }

  /** Those of the given objects that can be moved, with their places. Nodes go along with their box. */
  #movable(ids: readonly string[]): Map<string, Point> {
    const { scene } = this.#engine;
    const chosen = new Set(ids);
    const from = new Map<string, Point>();
    for (const id of ids) {
      const rect = rectOf(scene, id);
      const home = scene.nodes.get(id)?.node.at.box;
      if (rect && !this.#commands.locked(id) && !(home && chosen.has(home))) from.set(id, { x: rect.x, y: rect.y });
    }
    return from;
  }

  #move(event: PointerEvent): void {
    this.#at = this.#view(event);
    const press = this.#press;
    if (!press) {
      // Not from `pointerenter`: that is long past if the canvas appears under a resting pointer.
      this.#inside = true;
      this.#offer(event.target as Element);
      return;
    }
    if (event.pointerId !== press.pointer) return;
    if (event.buttons === 0) { // let go where nobody could tell us
      this.cancel();
      return;
    }
    if (!this.#gesture) {
      if (Math.hypot(this.#at.x - press.start.x, this.#at.y - press.start.y) < SLACK) return;
      this.#gesture = press.begin?.();
      if (!this.#gesture) {
        this.#press = undefined;
        return;
      }
      this.#surface.root.setPointerCapture(press.pointer);
      this.#cursor(this.#gesture.kind === "pan" || this.#gesture.kind === "move" ? "grabbing" : undefined);
    }
    this.#update();
    if (this.#gesture.kind !== "pan" && this.#scrolling === 0) this.#scrolling = requestAnimationFrame(() => this.#scroll());
  }

  /** While something is dragged near the border, the canvas moves along. */
  #scroll(): void {
    this.#scrolling = 0;
    if (!this.#gesture) return;
    const { w, h } = this.#engine.view;
    const pull = (at: number, size: number) => (at < EDGE ? Math.max(-1, (at - EDGE) / EDGE) : at > size - EDGE ? Math.min(1, (at - size + EDGE) / EDGE) : 0);
    const [x, y] = [pull(this.#at.x, w) * 16, pull(this.#at.y, h) * 16];
    if (x === 0 && y === 0) return;
    this.#engine.panBy({ x, y });
    this.#update();
    this.#scrolling = requestAnimationFrame(() => this.#scroll());
  }

  /** Shows the gesture for the present place of the pointer. */
  #update(): void {
    const [gesture, press] = [this.#gesture, this.#press];
    if (!gesture || !press) return;
    if (gesture.kind === "pan") {
      this.#engine.panBy({ x: gesture.last.x - this.#at.x, y: gesture.last.y - this.#at.y });
      gesture.last = this.#at;
      return;
    }
    const at = this.#engine.toCanvas(this.#at);
    const by = { x: at.x - press.origin.x, y: at.y - press.origin.y };
    const { scene } = this.#engine;
    if (gesture.kind === "marquee") {
      this.#engine.setDraft({ marquee: areaOf(press.origin, at) });
    } else if (gesture.kind === "move") {
      const target = scene.nodes.has(gesture.main) ? this.#landing(gesture.main, gesture.from, by) : undefined;
      const home = scene.nodes.get(gesture.main)?.node.at.box ?? undefined;
      this.#engine.setDraft({ move: { from: gesture.from, by }, ...(target !== undefined && target !== home && { target }) });
    } else if (gesture.kind === "resize") {
      const { rect, id } = gesture;
      const wanted = { w: Math.max(1, rect.w + by.x), h: Math.max(1, rect.h + by.y) };
      const node = scene.nodes.get(id)?.node;
      const size = node ? this.#commands.types.clamp(node.type, wanted) : { w: Math.max(MIN_BOX.w, wanted.w), h: Math.max(MIN_BOX.h, wanted.h) };
      this.#engine.setDraft({ resize: { id, rect: { x: rect.x, y: rect.y, ...size } } });
    } else {
      this.#updateLine(gesture, at);
    }
  }

  #updateLine(gesture: Extract<Gesture, { kind: "connect" }>, at: Point): void {
    const { scene } = this.#engine;
    const under = nodeAt(scene, at) ?? boxAt(scene, at);
    const target = under === gesture.fixed.id || under === scene.document.nodes[gesture.fixed.id]?.at.box ? undefined : under;
    if (target !== gesture.target) {
      delete gesture.refused;
      if (target === undefined) delete gesture.target;
      else {
        gesture.target = target;
        void this.#commands.refusal([this.#lineOp(gesture, { id: target })]).then((reason) => {
          if (this.#gesture !== gesture || gesture.target !== target || reason === undefined) return;
          gesture.refused = reason;
          this.#surface.tip(reason, this.#at);
        });
      }
    }
    this.#surface.tip(gesture.refused, this.#at);
    const fixed = rectOf(scene, gesture.fixed.id) ?? pointRect(at);
    const free = (target === undefined ? undefined : rectOf(scene, target)) ?? pointRect(at);
    const line = gesture.end === "to" ? { from: fixed, to: free } : { from: free, to: fixed };
    this.#engine.setDraft({ line, ...(target !== undefined && { target }), ...(gesture.edge !== undefined && { without: gesture.edge }) });
  }

  #lineOp({ fixed, edge, end }: Extract<Gesture, { kind: "connect" }>, free: Endpoint): Operation {
    if (edge !== undefined) return { op: "updateEdge", id: edge, [end]: free };
    return end === "to" ? this.#commands.edge(fixed, free) : this.#commands.edge(free, fixed);
  }

  #up(event: PointerEvent): void {
    const [press, gesture] = [this.#press, this.#gesture];
    if (!press || event.pointerId !== press.pointer) return;
    this.#at = this.#view(event);
    if (gesture) this.#update();
    this.#press = this.#gesture = undefined; // first, or losing the capture would call the gesture off
    if (!gesture) {
      press.click?.();
      return;
    }
    cancelAnimationFrame(this.#scrolling);
    this.#scrolling = 0;
    this.#surface.tip(undefined);
    this.#cursor();
    const { draft } = this.#engine;
    if (gesture.kind === "marquee") {
      this.#engine.setDraft(undefined);
      if (draft?.marquee) this.#engine.select([...new Set([...gesture.keep, ...inMarquee(this.#engine.scene, draft.marquee)])]);
    } else if (gesture.kind === "move" && draft?.move) {
      this.#write(draft, this.#moveOps(gesture.from, draft.move.by));
    } else if (gesture.kind === "resize" && draft?.resize) {
      const { id, rect: { w, h } } = draft.resize;
      const size = { w: Math.round(w), h: Math.round(h) };
      this.#write(draft, [this.#engine.scene.nodes.has(id) ? { op: "resizeNode", id, size } : { op: "resizeBox", id, size }]);
    } else if (gesture.kind === "connect") {
      this.#engine.setDraft(undefined);
      if (gesture.target === undefined) return;
      const item = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-item-id]")?.dataset["itemId"];
      void this.#commands.submit([this.#lineOp(gesture, { id: gesture.target, ...(item !== undefined && { item }) })]);
    }
  }

  /** Writes the result of a gesture, which stays in view until the document contains it. */
  #write(draft: Draft, ops: Operation[]): void {
    void this.#commands.submit(ops).then((result) => {
      if (this.#engine.draft !== draft) return; // the next gesture has begun
      if (result?.ok) this.#engine.releaseDraft(result.version);
      else this.#engine.setDraft(undefined);
    });
  }

  /** The box a dragged node would land in: the one under its middle, or its own if it may not leave. */
  #landing(id: string, from: ReadonlyMap<string, Point>, by: Point): string | undefined {
    const { scene } = this.#engine;
    const item = scene.nodes.get(id);
    const start = from.get(id);
    if (!item || !start) return undefined;
    const { box } = item.node.at;
    if (box !== null && scene.boxes.get(box)?.box.confine) return box;
    return boxAt(scene, { x: start.x + by.x + item.rect.w / 2, y: start.y + by.y + Math.min(item.rect.h / 2, BOX_TOP) });
  }

  #moveOps(from: ReadonlyMap<string, Point>, by: Point): Operation[] {
    const { scene } = this.#engine;
    const ops: Operation[] = [];
    for (const [id, start] of from) {
      let position = { x: start.x + by.x, y: start.y + by.y };
      if (scene.boxes.has(id)) ops.push({ op: "moveBox", id, position: round(position) });
      const item = scene.nodes.get(id);
      if (!item) continue; // a box, or removed by somebody else meanwhile
      const box = this.#landing(id, from, by);
      const home = box === undefined ? undefined : scene.boxes.get(box);
      if (home?.box.collapsed) {
        ops.push({ op: "moveNode", id, box: home.id });
        continue;
      }
      if (home?.box.confine && item.node.at.box === home.id) {
        const { rect } = home;
        position = {
          x: Math.max(rect.x, Math.min(position.x, rect.x + rect.w - item.rect.w)),
          y: Math.max(rect.y + BOX_TOP, Math.min(position.y, rect.y + rect.h - item.rect.h)),
        };
      }
      ops.push({ op: "moveNode", id, box: box ?? null, position: round(position) });
    }
    return ops;
  }

  // --- what the pointer is over -----------------------------------------------------

  /** Shows what can be grabbed here, and the pointer that goes with it. */
  #offer(target?: Element): void {
    if (this.#press || this.#engine.moving) return;
    const { scene, selected, camera, handles: old } = this.#engine;
    const px = 1 / camera.zoom;
    const only = selected.length === 1 ? (selected[0] as string) : undefined;
    const outside = !this.#inside || target?.closest(".ac-controls");
    const at = this.#engine.toCanvas(this.#at);
    const hit = outside ? undefined : this.#hit(this.#at);
    const free = (id: string | undefined) => (id !== undefined && !scene.document.readonly && rectOf(scene, id) ? id : undefined);
    let open = hit?.kind === "node" || hit?.kind === "box" || hit?.kind === "port" ? hit.id : undefined;
    // On the way from an object to its ports it is no longer under the pointer.
    const last = old.ports === undefined ? undefined : rectOf(scene, old.ports);
    if (open === undefined && !outside && last && within(last, at, 26 * px)) open = old.ports;
    const connecting = this.#commands.can("connect") && camera.zoom > 0.25 ? (free(open) ?? free(only)) : undefined;
    const corner = this.#commands.can("resize") && only !== undefined && !this.#commands.locked(only) && !scene.boxes.get(only)?.box.collapsed ? free(only) : undefined;
    const ends = this.#commands.can("connect") && only !== undefined && Object.hasOwn(scene.document.edges, only) && !scene.document.readonly ? only : undefined;
    this.#engine.offer({ ...(connecting !== undefined && { ports: connecting }), ...(corner !== undefined && { corner }), ...(ends !== undefined && { ends }) });
    if (target?.closest(OWN)) this.#cursor();
    else this.#cursor(hit?.kind === "corner" ? "resize" : hit?.kind === "port" || hit?.kind === "end" ? "connect" : hit ? "pointer" : undefined);
  }

  /** As an attribute: the engine takes a change of `style` for a change of the theme. */
  #cursor(name?: string): void {
    const shown = name ?? (this.#space ? "grab" : undefined);
    const { root } = this.#surface;
    if (shown === undefined) delete root.dataset["cursor"];
    else if (root.dataset["cursor"] !== shown) root.dataset["cursor"] = shown;
  }

  #holdSpace(on: boolean): void {
    if (this.#space === on) return;
    this.#space = on;
    if (!this.#gesture) this.#cursor();
  }

  #double(event: MouseEvent): void {
    const target = event.target as Element;
    if (target.closest(`.ac-controls, ${OWN}`)) return;
    const at = this.#view(event);
    const hit = this.#hit(at);
    if (hit?.kind === "node" && !this.#engine.showsCard(hit.id) && !(this.#engine.isShape(hit.id) && this.#engine.form === "full")) this.#engine.fit([hit.id]);
    else if (hit?.kind === "node" || hit?.kind === "box" || hit?.kind === "edge") this.#surface.rename(hit.id);
    else if (!hit && this.#commands.can("create")) this.#surface.openMenu(at, undefined);
  }

  #context(event: MouseEvent): void {
    const target = event.target as Element;
    if (target.closest(`.ac-controls, ${EDITABLE}`) || !this.#commands.can("menu")) return;
    event.preventDefault();
    this.cancel();
    this.flush();
    const byKey = event.button !== 2;
    const { selected, scene, camera } = this.#engine;
    const rect = byKey && selected[0] !== undefined ? rectOf(scene, selected[0]) : undefined;
    if (rect) {
      this.#surface.openMenu({ x: (rect.x - camera.x) * camera.zoom + 20, y: (rect.y - camera.y) * camera.zoom + 20 }, { kind: "node", id: selected[0] as string });
      return;
    }
    const at = this.#view(event);
    const hit = this.#hit(at);
    if (hit && this.#commands.can("select") && !selected.includes(hit.id)) this.#engine.select([hit.id]);
    this.#surface.openMenu(at, hit);
  }

  #wheel(event: WheelEvent): void {
    const zooming = event.ctrlKey || event.metaKey;
    if (!zooming && this.#scrollsItself(event)) return;
    if ((event.target as Element).closest(".ac-controls") && !zooming) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 20 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : 1;
    if (zooming) this.#engine.zoomAt(this.#view(event), this.#engine.camera.zoom * Math.exp((-event.deltaY * unit) / 300));
    else if (event.shiftKey && event.deltaX === 0) this.#engine.panBy({ x: event.deltaY * unit, y: 0 });
    else this.#engine.panBy({ x: event.deltaX * unit, y: event.deltaY * unit });
  }

  /**
   * Whether something in a card scrolls, and thus gets the wheel, also when it is at its end already:
   * otherwise the canvas would run away as soon as one has read to the bottom.
   */
  #scrollsItself(event: WheelEvent): boolean {
    const card = (event.target as Element).closest(".ac-card");
    if (!card || this.#engine.moving) return false; // the canvas is already on its way under the pointer
    for (let e: Element | null = event.target as Element; e && card.contains(e); e = e.parentElement) {
      const { overflowY, overflowX } = getComputedStyle(e);
      const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll";
      if (event.deltaY !== 0 && scrolls(overflowY) && e.scrollHeight > e.clientHeight + 1) return true;
      if (event.deltaX !== 0 && scrolls(overflowX) && e.scrollWidth > e.clientWidth + 1) return true;
    }
    return false;
  }

  // --- keys ----------------------------------------------------------------------

  #key(event: KeyboardEvent): void {
    const target = event.target as Element;
    if (event.defaultPrevented || event.isComposing || !this.#commands.can("keyboard") || target.closest(".ac-controls")) return;
    if (target.closest(EDITABLE)) {
      if (event.key === "Escape") this.#surface.root.focus({ preventScroll: true });
      return;
    }
    const command = event.ctrlKey || event.metaKey;
    if (!command && target.closest(".ac-card, .ac-box-bar")?.matches(":has(:focus)")) return; // a button in a card or on a box has its own keys
    if (this.#shortcut(event, command)) event.preventDefault();
  }

  /** Returns whether the key meant something. */
  #shortcut(event: KeyboardEvent, command: boolean): boolean {
    const [commands, engine] = [this.#commands, this.#engine];
    const { selected } = engine;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const does = (allowed: boolean, work: () => unknown) => {
      if (!allowed) return false;
      this.flush();
      work();
      return true;
    };
    if (command) {
      if (key === "z") return does(commands.can("undo"), () => (event.shiftKey ? commands.redo() : commands.undo()));
      if (key === "y") return does(commands.can("undo"), () => commands.redo());
      if (key === "a") return does(commands.can("select"), () => commands.selectAll());
      if (key === "c" && !String(getSelection())) return does(commands.can("copy") && selected.length > 0, () => commands.copy(selected));
      if (key === "v") return does(commands.can("copy") && commands.hasClip, () => commands.paste(this.#inside ? engine.toCanvas(this.#at) : undefined));
      if (key === "d") return does(commands.can("copy") && selected.length > 0, () => commands.duplicate(selected));
      if (key === "0") return does(true, () => commands.zoom(1));
      if (key === "=" || key === "+") return does(true, () => commands.zoom(engine.camera.zoom * 1.25));
      if (key === "-") return does(true, () => commands.zoom(engine.camera.zoom / 1.25));
      return false;
    }
    const side = SIDES[key];
    if (side && event.altKey) return does(commands.can("select"), () => this.#go(side));
    if (side) return this.#step(side, event.shiftKey ? 32 : 8);
    if (key === "Delete" || key === "Backspace") return does(commands.can("remove") && selected.length > 0, () => commands.remove(selected));
    if (key === "Escape") return does(selected.length > 0, () => engine.select([]));
    if (key === "F2" || key === "Enter") return does(commands.can("rename") && selected.length === 1, () => this.#surface.rename(selected[0] as string));
    if (key === "PageDown" || key === "PageUp") return does(commands.can("select"), () => this.#nextInList(key === "PageDown" ? 1 : -1));
    if (event.code === "Digit1" && event.shiftKey) return does(true, () => engine.fit());
    if (key === " ") {
      this.#holdSpace(true);
      return true;
    }
    return false;
  }

  /** Selects the next object in a direction, beginning with the one closest to the middle of the view. */
  #go(side: Side): void {
    const { scene, selected, camera, view } = this.#engine;
    const [first] = selected;
    const rect = first === undefined ? undefined : rectOf(scene, first);
    const middle = pointRect({ x: camera.x + view.w / camera.zoom / 2, y: camera.y + view.h / camera.zoom / 2 });
    const next = rect ? nextInDirection(scene, rect, side, first) : (nodeAt(scene, middle) ?? closest(scene, middle));
    this.#choose(next);
  }

  #nextInList(step: 1 | -1): void {
    const { scene, selected } = this.#engine;
    const ids = [...scene.boxes.keys(), ...scene.nodes.keys()];
    const at = selected[0] === undefined ? -1 : ids.indexOf(selected[0]);
    this.#choose(ids[at < 0 ? (step > 0 ? 0 : ids.length - 1) : (at + step + ids.length) % ids.length]);
  }

  #choose(id: string | undefined): void {
    if (id === undefined) return;
    this.#engine.select([id]);
    this.#commands.reveal(id);
  }

  /** Moves what is selected, or else the view. Steps in quick succession are written as one change. */
  #step(side: Side, distance: number): boolean {
    const { selected } = this.#engine;
    const [x, y] = side === "left" ? [-distance, 0] : side === "right" ? [distance, 0] : side === "top" ? [0, -distance] : [0, distance];
    if (selected.length === 0) {
      this.#engine.panBy({ x: x * 8, y: y * 8 });
      return true;
    }
    if (!this.#commands.can("move") || this.#gesture) return false;
    const last = this.#nudge;
    if (last) clearTimeout(last.timer);
    const from = last?.from ?? this.#movable(selected);
    if (from.size === 0) return true;
    const by = { x: (last?.by.x ?? 0) + x, y: (last?.by.y ?? 0) + y };
    this.#nudge = { ids: selected, from, by, timer: setTimeout(() => this.flush(), 500) };
    this.#engine.setDraft({ move: { from, by } });
    return true;
  }

  /** Writes pending steps of the arrow keys. */
  flush(): void {
    const pending = this.#nudge;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#nudge = undefined;
    const { draft } = this.#engine;
    if (draft) this.#write(draft, this.#moveOps(pending.from, pending.by));
  }
}

const pointRect = ({ x, y }: Point): Rect => ({ x, y, w: 0, h: 0 });

const areaOf = (a: Point, b: Point): Rect =>
  ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

function closest(scene: Engine["scene"], { x, y }: Point): string | undefined {
  let [best, found]: [number, string | undefined] = [Infinity, undefined];
  for (const { id, rect } of scene.nodes.values()) {
    const distance = Math.hypot(rect.x + rect.w / 2 - x, rect.y + rect.h / 2 - y);
    if (distance < best) [best, found] = [distance, id];
  }
  return found;
}
