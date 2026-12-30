import type { NodeTypes } from "../core/nodes.ts";
import type { CanvasDocument, Point, Rect, Size } from "../core/types.ts";
import { boundsOf, overlaps } from "../core/layout.ts";
import { NO_LOOKS, lookOf, sameLook } from "./boxes.ts";
import type { BoxLook, Looks } from "./boxes.ts";
import { clampZoom, fitRect, originOnScreen, toCanvas, viewRect, zoomAt } from "./camera.ts";
import type { Camera } from "./camera.ts";
import { draftRect, liftedBy } from "./draft.ts";
import type { Draft } from "./draft.ts";
import { BatchSize, DEFAULT_FORMS, LATE, nextMode } from "./forms.ts";
import type { FormOptions } from "./forms.ts";
import { streamOf } from "./hit.ts";
import type { Handles } from "./hit.ts";
import { Painter } from "./painter.ts";
import type { CardColors, EdgeStyle, Frame } from "./painter.ts";
import { buildScene, nodesInArea } from "./scene.ts";
import type { Scene, SceneBox, SceneNode } from "./scene.ts";
import type { DrawShape } from "./shape.ts";
import { readTheme } from "./theme.ts";
import type { Theme } from "./theme.ts";

export interface EngineOptions {
  types: NodeTypes;
  document: CanvasDocument;
  /** Runs `change` so that React has committed it when the call returns. */
  commit(change: () => void): void;
  edgeStyles?: Readonly<Record<string, EdgeStyle>>;
  forms?: Partial<FormOptions>;
  /** How nodes of a type are drawn if they are not cards. */
  shapeOf?(type: string): DrawShape | undefined;
  colorsOf?: CardColors;
  onMeasure?(sizes: Record<string, Size>): void;
  onCamera?(camera: Camera): void;
}

/** View pixels along the borders that are covered by controls. */
export interface Inset { top: number; right: number; bottom: number; left: number }

interface Layers {
  root: HTMLElement;
  /** Holds the three others and is all that moves during a gesture. */
  sheet: HTMLElement;
  base: HTMLCanvasElement;
  content: HTMLElement;
  overlay: HTMLCanvasElement;
}

/** View pixels around the view in which cards are mounted, and beyond which they go again. */
const MOUNT_MARGIN = 200;
const KEEP_MARGIN = 500;
/** View pixels that the canvases reach beyond the view on each side. Whole device pixels at any ratio. */
const SPARE = 320;
const SETTLE = 140;
/** Cards out of the way that may stay while others are still to be mounted. With short rests between
 * long moves the mounting never ends, and without a limit they would pile up. */
const SURPLUS = 12;

/**
 * Owns the camera, the canvases, and which nodes are mounted as cards.
 *
 * A gesture repaints nothing: canvases and cards lie on one sheet, and only the sheet is moved and
 * scaled, which the browser does with the pictures it already has. The canvases reach a little
 * beyond the view and are painted anew when the view leaves them. Cards are mounted, and drawn
 * sharp for a new zoom, once the camera rests.
 *
 * All work of a frame happens in one animation callback, in this order: document, cards, positions,
 * canvases. That keeps the layers together (R-5) and every node in exactly one form (R-1).
 */
export class Engine {
  readonly #options: EngineOptions;
  readonly #forms: FormOptions;
  readonly #painter: Painter;
  readonly #batch = new BatchSize();
  #layers: Layers | undefined;
  #contexts: { base: CanvasRenderingContext2D; overlay: CanvasRenderingContext2D } | undefined;
  #theme: Theme | undefined;
  #scene: Scene;
  #nextDocument: CanvasDocument | undefined;
  /** The scene of what comes next, once somebody has asked for it. */
  #nextScene: Scene | undefined;
  #looks: Looks = NO_LOOKS;
  #collapsible = false;
  #camera: Camera = { x: 0, y: 0, zoom: 1 };
  /** The camera for which the cards are laid out on the sheet, and the one the canvases were painted for. */
  #laid: Camera | undefined;
  #painted: Camera | undefined;
  /** Cards whose pictures were made for another zoom. All at once would take the browser too long. */
  #dull = new Set<string>();
  /** Cards the browser may draw at the present zoom, with the number of frames still to go. */
  readonly #fresh = new Map<HTMLElement, number>();
  readonly #sharpenBatch = new BatchSize(4);
  #resting = false;
  #view = { w: 0, h: 0 };
  #dpr = 1;
  #form: "full" | "summary" = "full";
  #moving = false;
  #movedAt = 0;
  #selected: readonly string[] = [];
  #handles: Handles = {};
  #hidden: ReadonlySet<string> = new Set();
  #lit: ReadonlySet<string> = new Set();
  #draft: Draft | undefined;
  /** The draft goes once the document has this version, which contains its result. */
  #draftUntil: number | undefined;
  #lifted: ReadonlySet<string> = new Set();
  /** Cards that lie elsewhere than React has put them. */
  #shifted = new Set<string>();
  readonly #cameraListeners = new Set<() => void>();
  readonly #selectionListeners = new Set<() => void>();
  /** Text in cards that nobody has submitted yet, by node and field. */
  readonly typed = new Map<string, string>();
  /** How far the content of cards was scrolled when they went away. */
  readonly #scrolled = new Map<string, number[]>();
  #editing: string | undefined;

  /** Mounted cards, oldest first. New ones go to the end, so that no card changes its place in the DOM. */
  #cards: readonly string[] = [];
  #mounted = new Set<string>();
  /** Mounted but not yet shown; the canvas still draws their summary. */
  #waiting = new Set<string>();
  readonly #listListeners = new Set<() => void>();
  readonly #cardListeners = new Map<string, Set<() => void>>();
  readonly #elements = new Map<string, HTMLElement>();
  /** The boxes whose buttons are mounted. They come and go like cards, but there are few of them. */
  #bars: readonly SceneBox[] = [];
  readonly #barListeners = new Set<() => void>();
  readonly #barElements = new Map<string, HTMLElement>();
  #shiftedBars = new Set<string>();
  #sizes: ResizeObserver | undefined;
  #measured: Record<string, Size> = {};

  #raf = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #lastFrame = 0;
  /** Places where a card came or went, so that the canvas has to be painted there. */
  #patch: Rect[] = [];
  #dirty = { size: true, base: true, overlay: true, camera: true };
  /** Counted for tests and measurements. */
  readonly stats = { frames: 0, basePaints: 0, overlayPaints: 0, commits: 0 };

  constructor(options: EngineOptions) {
    this.#options = options;
    this.#forms = { ...DEFAULT_FORMS, ...options.forms };
    this.#painter = new Painter(options.types, options.edgeStyles ?? {}, options.shapeOf, options.colorsOf);
    this.#scene = buildScene(options.document, options.types);
  }

  /** Starts drawing. Returns how to stop; can be started again afterwards. */
  attach(layers: Layers): () => void {
    this.#layers = layers;
    this.#contexts = {
      base: layers.base.getContext("2d", { alpha: false }) as CanvasRenderingContext2D,
      overlay: layers.overlay.getContext("2d") as CanvasRenderingContext2D,
    };
    const stop = new AbortController();
    const { signal } = stop;
    // Device pixels: also reports a move to a screen with another pixel ratio, and page zoom (R-8).
    const resized = new ResizeObserver(() => this.#invalidate("size"));
    resized.observe(layers.root, { box: "device-pixel-content-box" });
    this.#sizes = new ResizeObserver((entries) => this.#collectSizes(entries));
    for (const element of this.#elements.values()) this.#sizes.observe(element);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.refreshTheme(), { signal });
    const styled = new MutationObserver(() => this.refreshTheme());
    styled.observe(layers.root, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    layers.content.addEventListener("focusin", (event) => this.#focus(event.target), { signal });
    layers.content.addEventListener("focusout", () => {
      // Leaving the window also sends this event, but the element keeps the focus then.
      queueMicrotask(() => this.#focus(document.activeElement));
    }, { signal });
    this.#theme = undefined;
    this.#laid = undefined;
    this.#invalidate("size");
    return () => {
      stop.abort();
      resized.disconnect();
      styled.disconnect();
      this.#sizes?.disconnect();
      this.#sizes = undefined;
      cancelAnimationFrame(this.#raf);
      clearTimeout(this.#timer);
      this.#raf = 0;
      this.#timer = undefined;
      this.#moving = false; // the timer that would have ended it is gone
      this.#layers = undefined;
      this.#contexts = undefined;
    };
  }

  // --- input ---------------------------------------------------------------------

  setDocument(document: CanvasDocument): void {
    if (document === (this.#nextDocument ?? this.#scene.document)) return;
    this.#rebuild(document);
  }

  /** What the host shows on boxes, and whether users may collapse them. */
  setLooks(looks: Looks, collapsible: boolean): void {
    const old = this.#looks;
    this.#looks = looks;
    const same = collapsible === this.#collapsible && (old === looks
      || (old.size === looks.size && [...looks].every(([id, look]) => sameLook(look, lookOf(old, id)))));
    this.#collapsible = collapsible;
    if (!same) this.#rebuild();
  }

  /** With what its buttons do at present. */
  lookOf(id: string): BoxLook {
    return lookOf(this.#looks, id);
  }

  #rebuild(document = this.#nextDocument ?? this.#scene.document): void {
    this.#nextDocument = document;
    this.#nextScene = undefined;
    this.#request();
  }

  get camera(): Camera {
    return this.#camera;
  }

  get moving(): boolean {
    return this.#moving;
  }

  get form(): "full" | "summary" {
    return this.#form;
  }

  /** `fit` keeps clear of this. */
  inset: Inset = { top: 0, right: 0, bottom: 0, left: 0 };

  /** The size of the view in CSS pixels. */
  get view(): Size {
    return this.#view;
  }

  /** What is drawn, with the newest document. */
  get scene(): Scene {
    return this.#latestScene();
  }

  get selected(): readonly string[] {
    return this.#selected;
  }

  get handles(): Handles {
    return this.#handles;
  }

  get draft(): Draft | undefined {
    return this.#draft;
  }

  /** The canvas point under a point of the view. */
  toCanvas(at: Point): Point {
    return toCanvas(this.#camera, at);
  }

  readonly subscribeSelection = (listener: () => void): (() => void) => {
    this.#selectionListeners.add(listener);
    return () => void this.#selectionListeners.delete(listener);
  };

  /** Called in every frame in which the camera has moved. */
  readonly subscribeCamera = (listener: () => void): (() => void) => {
    this.#cameraListeners.add(listener);
    return () => void this.#cameraListeners.delete(listener);
  };

  setCamera(camera: Camera): void {
    const next = { x: camera.x, y: camera.y, zoom: clampZoom(camera.zoom) };
    const old = this.#camera;
    if (next.x === old.x && next.y === old.y && next.zoom === old.zoom) return;
    this.#camera = next;
    this.#movedAt = performance.now();
    this.#moving = true;
    this.#timer ??= setTimeout(() => this.#settle(), SETTLE);
    this.#invalidate("camera");
  }

  panBy(delta: Point): void {
    const { x, y, zoom } = this.#camera;
    this.setCamera({ x: x + delta.x / zoom, y: y + delta.y / zoom, zoom });
  }

  zoomAt(at: Point, zoom: number): void {
    this.setCamera(zoomAt(this.#camera, at, zoom));
  }

  /** Shows the given objects, or everything. */
  fit(ids?: readonly string[]): void {
    const { nodes, boxes } = this.#latestScene();
    const all = [...boxes.values(), ...nodes.values()];
    const bounds = boundsOf(all.filter(({ id }) => !ids || ids.includes(id)).map(({ rect }) => rect));
    const { root } = this.#layers ?? {};
    const view = this.#view.w > 0 || !root ? this.#view : { w: root.clientWidth, h: root.clientHeight };
    if (!bounds || view.w === 0) return;
    const { top, right, bottom, left } = this.inset;
    const { x, y, zoom } = fitRect(bounds, { w: Math.max(1, view.w - left - right), h: Math.max(1, view.h - top - bottom) });
    this.setCamera({ x: x - left / zoom, y: y - top / zoom, zoom });
  }

  select(ids: readonly string[]): void {
    const old = this.#selected;
    if (ids.length === old.length && ids.every((id, i) => id === old[i])) return;
    this.#selected = ids;
    this.#light();
    this.#invalidate("overlay");
    for (const listener of this.#selectionListeners) listener();
  }

  /** Which ports, corner and ends are offered to the pointer. */
  offer(handles: Handles): void {
    const old = this.#handles;
    if (old.ports === handles.ports && old.corner === handles.corner && old.ends === handles.ends) return;
    this.#handles = handles;
    this.#invalidate("overlay");
  }

  /** Edges of these types are not drawn. */
  hideEdges(types: readonly string[]): void {
    if (types.length === this.#hidden.size && types.every((type) => this.#hidden.has(type))) return;
    this.#hidden = new Set(types);
    this.#rebuild();
  }

  /** Shows a gesture that has not been written yet. */
  setDraft(draft: Draft | undefined): void {
    this.#draft = draft;
    this.#draftUntil = undefined;
    this.#invalidate("overlay");
  }

  /** Keeps the draft until the document shown has caught up, so that nothing jumps back in between. */
  releaseDraft(version: number): void {
    if (!this.#draft) return;
    this.#draftUntil = version;
    this.#invalidate("overlay");
  }

  /** Lights the edges around what is selected. The lowest canvas is painted anew only if that differs. */
  #light(): void {
    const lit = this.#selected.length > 0 ? streamOf(this.#scene, this.#selected) : new Set<string>();
    if (sameSet(lit, this.#lit)) return;
    this.#lit = lit;
    this.#invalidate("base");
  }

  refreshTheme(): void {
    this.#theme = undefined;
    this.#invalidate("base");
    this.#invalidate("overlay");
  }

  // --- what React renders ------------------------------------------------------------

  readonly subscribeCards = (listener: () => void): (() => void) => {
    this.#listListeners.add(listener);
    return () => this.#listListeners.delete(listener);
  };

  readonly cards = (): readonly string[] => this.#cards;

  subscribeCard(id: string, listener: () => void): () => void {
    let listeners = this.#cardListeners.get(id);
    if (!listeners) this.#cardListeners.set(id, (listeners = new Set()));
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.#cardListeners.delete(id);
    };
  }

  card(id: string): SceneNode | undefined {
    return this.#scene.nodes.get(id);
  }

  readonly subscribeBars = (listener: () => void): (() => void) => {
    this.#barListeners.add(listener);
    return () => this.#barListeners.delete(listener);
  };

  readonly bars = (): readonly SceneBox[] => this.#bars;

  observeBar(id: string, element: HTMLElement): () => void {
    this.#barElements.set(id, element);
    this.#refresh(element);
    return () => void this.#barElements.delete(id);
  }

  /** Called by a card with its element, so that its natural size can be measured. */
  observe(id: string, element: HTMLElement): () => void {
    this.#elements.set(id, element);
    if (this.#waiting.has(id)) element.setAttribute("data-waiting", "");
    this.#sizes?.observe(element);
    const scrolled = this.#scrolled.get(id);
    if (scrolled) scrollers(element).forEach((part, i) => { part.scrollTop = scrolled[i] ?? 0; });
    return () => {
      const now = scrollers(element).map((part) => part.scrollTop);
      if (now.some((top) => top > 0)) this.#scrolled.set(id, now);
      else this.#scrolled.delete(id);
      this.#elements.delete(id);
      this.#sizes?.unobserve(element);
    };
  }

  // --- frames ------------------------------------------------------------------------

  #invalidate(part: "size" | "base" | "overlay" | "camera"): void {
    this.#dirty[part] = true;
    this.#request();
  }

  #request(): void {
    if (this.#raf === 0 && this.#layers) this.#raf = requestAnimationFrame((now) => this.#frame(now));
  }

  #settle(): void {
    this.#timer = undefined;
    const rest = SETTLE - (performance.now() - this.#movedAt);
    if (rest > 1) {
      this.#timer = setTimeout(() => this.#settle(), rest);
      return;
    }
    this.#moving = false;
    this.#invalidate("camera");
    this.#options.onCamera?.(this.#camera);
  }

  #frame(now: number): void {
    this.#raf = 0;
    const { layers, contexts } = { layers: this.#layers, contexts: this.#contexts };
    if (!layers || !contexts) return;
    this.stats.frames++;
    const interval = this.#lastFrame === 0 ? 16 : now - this.#lastFrame;
    this.#lastFrame = now;

    // A change of the pixel ratio alone is not always reported.
    if (devicePixelRatio !== this.#dpr) this.#dirty.size = true;
    if (this.#dirty.size) this.#resize(layers);
    const changed = this.#takeDocument();
    const form = nextMode(this.#form, this.#camera.zoom, this.#forms);
    if (form !== this.#form) {
      this.#form = form;
      this.#dirty.base = true;
    }
    if (this.#draft && this.#draftUntil !== undefined && this.#scene.document.version >= this.#draftUntil) this.#draft = this.#draftUntil = undefined;
    if (this.#draft || this.#lifted.size > 0) {
      const lifted = liftedBy(this.#scene, this.#draft);
      if (!sameSet(lifted, this.#lifted)) this.#dirty.base = true;
      this.#lifted = lifted;
    }
    const more = this.#updateCards(changed, interval);
    this.#updateBars();
    this.#shiftCards();
    this.#shiftBars();
    if (this.#dirty.size || (!this.#moving && this.#camera !== this.#painted) || !this.#covered()) this.#dirty.base = true;
    if (this.#dirty.base) this.#painted = this.#camera;
    this.#place(layers);
    this.#sharpen(layers.sheet, interval);

    const painted = this.#painted as Camera;
    const frame: Frame = {
      camera: { x: painted.x - SPARE / painted.zoom, y: painted.y - SPARE / painted.zoom, zoom: painted.zoom },
      view: { w: this.#view.w + 2 * SPARE, h: this.#view.h + 2 * SPARE },
      dpr: this.#dpr, theme: (this.#theme ??= readTheme(layers.root)), moving: this.#moving, form: this.#form,
      shownAsCard: (id) => this.showsCard(id), lit: this.#lit, lifted: this.#lifted,
    };
    if (this.#dirty.base) {
      this.stats.basePaints++;
      this.#painter.base(contexts.base, this.#scene, frame);
    } else if (this.#patch.length > 0) {
      this.stats.basePaints++;
      this.#painter.base(contexts.base, this.#scene, frame, this.#patch);
    }
    this.#patch = [];
    if (this.#dirty.base || this.#dirty.overlay) {
      this.stats.overlayPaints++;
      // An empty layer over everything still costs the graphics chip something in every frame.
      const marks = { ports: undefined, corner: undefined, ends: undefined, ...this.#handles, selected: this.#selected, draft: this.#draft };
      const shown = this.#selected.length > 0 || marks.ports !== undefined || this.#draft !== undefined;
      layers.overlay.style.display = shown ? "" : "none";
      if (shown) this.#painter.overlay(contexts.overlay, this.#scene, frame, marks);
    }
    if (this.#dirty.camera || this.#dirty.size) for (const listener of this.#cameraListeners) listener();
    this.#dirty = { size: false, base: false, overlay: false, camera: false };
    if (more || this.#fresh.size > 0 || (!this.#moving && this.#dull.size > 0)) this.#request();
    else this.#lastFrame = 0;
  }

  /** Whether the canvases, as last painted, fill the view. */
  #covered(): boolean {
    if (!this.#painted) return false;
    const has = viewRect(this.#painted, this.#view, SPARE);
    const needs = viewRect(this.#camera, this.#view);
    return has.x <= needs.x && has.y <= needs.y && has.x + has.w >= needs.x + needs.w && has.y + has.h >= needs.y + needs.h;
  }

  /** Puts sheet, cards and canvases where the camera wants them. */
  #place({ sheet, base, content, overlay }: Layers): void {
    const camera = this.#camera;
    const at = originOnScreen(camera, this.#dpr);
    const old = this.#laid && originOnScreen(this.#laid, this.#dpr);
    const far = old && Math.abs(at.x - old.x) + Math.abs(at.y - old.y) > 100_000;
    // Laying out anew paints every card, so it waits for the end of the gesture, and for cards to be seen.
    const seen = this.#form === "full" || this.#editing !== undefined;
    if (!this.#laid || (!this.#moving && ((seen && this.#laid.zoom !== camera.zoom) || far))) {
      if (this.#laid && this.#laid.zoom !== camera.zoom) {
        this.#dull = this.#byView(this.#cards);
        for (const bar of this.#barElements.values()) this.#refresh(bar);
      }
      this.#laid = camera;
      setTransform(content, at.x, at.y, camera.zoom);
    }
    const laid = originOnScreen(this.#laid, this.#dpr);
    const scale = camera.zoom / this.#laid.zoom;
    setTransform(sheet, at.x - scale * laid.x, at.y - scale * laid.y, scale);
    const painted = this.#painted as Camera;
    const from = originOnScreen(painted, this.#dpr);
    const ratio = this.#laid.zoom / painted.zoom;
    for (const canvas of [base, overlay]) setTransform(canvas, laid.x - ratio * (SPARE + from.x), laid.y - ratio * (SPARE + from.y), ratio);
    if (content.dataset["form"] !== this.#form) content.dataset["form"] = this.#form;
  }

  /** Lets the browser draw a few cards anew for the present zoom; see the styles. */
  #sharpen(sheet: HTMLElement, interval: number): void {
    for (const [card, frames] of this.#fresh) {
      if (frames > 0 && !this.#moving) this.#fresh.set(card, frames - 1);
      else {
        card.removeAttribute("data-fresh");
        this.#fresh.delete(card);
      }
    }
    if (!this.#moving && this.#dull.size > 0) {
      this.#sharpenBatch.report(0, interval);
      for (const id of [...this.#dull].slice(0, this.#sharpenBatch.size)) {
        this.#dull.delete(id);
        if (!this.#waiting.has(id)) this.#refresh(this.#elements.get(id));
      }
    }
    sheet.toggleAttribute("data-fresh", this.#fresh.size > 0);
  }

  #refresh(card: HTMLElement | undefined): void {
    if (!card) return;
    card.setAttribute("data-fresh", "");
    this.#fresh.set(card, 3);
  }

  /** The cards in view first. */
  #byView(ids: readonly string[]): Set<string> {
    const seen = new Set(nodesInArea(this.#scene, viewRect(this.#camera, this.#view)).map(({ id }) => id));
    return new Set([...ids.filter((id) => seen.has(id)), ...ids]);
  }

  #resize({ root, base, overlay }: Layers): void {
    this.#view = { w: root.clientWidth, h: root.clientHeight };
    this.#dpr = devicePixelRatio;
    const [w, h] = [this.#view.w + 2 * SPARE, this.#view.h + 2 * SPARE];
    const [across, down] = [Math.round(w * this.#dpr), Math.round(h * this.#dpr)];
    for (const canvas of [base, overlay]) {
      if (canvas.width !== across) canvas.width = across;
      if (canvas.height !== down) canvas.height = down;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
  }

  #latestScene(): Scene {
    if (!this.#nextDocument) return this.#scene;
    return (this.#nextScene ??= buildScene(this.#nextDocument, this.#options.types, this.#scene, this.#hidden, { looks: this.#looks, collapsible: this.#collapsible }));
  }

  /** Brings in a new document. Returns the mounted cards that look different now. */
  #takeDocument(): string[] {
    if (!this.#nextDocument) return [];
    const old = this.#scene;
    this.#scene = this.#latestScene();
    this.#nextDocument = this.#nextScene = undefined;
    this.#dirty.base = this.#dirty.overlay = true;
    const { nodes, boxes, document } = this.#scene;
    // The pointer has not moved, but there is nothing to grab any more.
    if (boxes.get(this.#handles.corner ?? "")?.box.collapsed) {
      const { corner: _, ...others } = this.#handles;
      this.#handles = others;
    }
    const left = this.#selected.filter((id) => nodes.has(id) || boxes.has(id) || Object.hasOwn(document.edges, id));
    if (left.length < this.#selected.length) this.select(left);
    else this.#light();
    return this.#cards.filter((id) => this.#scene.nodes.get(id) !== old.nodes.get(id));
  }

  /** True while the node is on screen as a card; otherwise the canvas draws its summary. */
  showsCard(id: string): boolean {
    return this.#mounted.has(id) && !this.#waiting.has(id) && (this.#form === "full" || id === this.#editing);
  }

  /** Whether the node is always drawn on the canvas and has no card. */
  isShape(id: string): boolean {
    const type = this.#scene.nodes.get(id)?.node.type;
    return type !== undefined && this.#options.shapeOf?.(type) !== undefined;
  }

  /** Mounts and unmounts a few cards. Returns whether there is more to do. */
  #updateCards(changed: string[], interval: number): boolean {
    const { nodes } = this.#scene;
    const near = this.#view.w > 0 && this.#form === "full"
      ? nodesInArea(this.#scene, viewRect(this.#camera, this.#view, MOUNT_MARGIN)).filter(({ id }) => !this.isShape(id)).map(({ id }) => id) : [];
    const missing = this.#moving ? [] : near.filter((id) => !this.#mounted.has(id));
    // The browser's own work for new cards shows only as a late next frame. Then it gets one to catch up.
    this.#resting = interval > LATE && !this.#resting;
    const coming = this.#resting || this.#dull.size > 0 ? [] : missing.slice(0, this.#batch.size);
    // Unmounting waits as well; in summary form the cards are hidden, not in the way.
    const keep = new Set(this.#form === "full" ? nodesInArea(this.#scene, viewRect(this.#camera, this.#view, KEEP_MARGIN)).map(({ id }) => id) : []);
    const idle = this.#cards.filter((id) => nodes.has(id) && !keep.has(id) && id !== this.#editing);
    const gone = this.#cards.filter((id) => !nodes.has(id));
    // Browsers do not report the lost focus of a removed element.
    if (this.#editing !== undefined && !nodes.has(this.#editing)) this.#editing = undefined;
    const leaving = new Set([...gone, ...(this.#moving || (missing.length > 0 && idle.length <= SURPLUS) ? [] : idle.slice(0, 4))]);

    for (const id of leaving) this.#waiting.delete(id);
    if (!this.#moving && !this.#resting) this.#reveal();
    for (const id of coming) this.#waiting.add(id);
    const listChanged = coming.length > 0 || leaving.size > 0;
    if (listChanged) {
      this.#cards = [...this.#cards.filter((id) => !leaving.has(id)), ...coming];
      this.#mounted = new Set(this.#cards);
      for (const id of leaving) {
        const rect = nodes.get(id)?.rect;
        if (rect) this.#patch.push(rect);
      }
    }
    const redraw = changed.filter((id) => this.#mounted.has(id));
    if (listChanged || redraw.length > 0) {
      const start = performance.now();
      this.stats.commits++;
      this.#options.commit(() => {
        if (listChanged) for (const listener of this.#listListeners) listener();
        for (const id of redraw) for (const listener of this.#cardListeners.get(id) ?? []) listener();
      });
      if (coming.length > 0) this.#batch.report(performance.now() - start, interval);
    }
    return this.#waiting.size > 0 || missing.length > 0 || (!this.#moving && idle.length > 4);
  }

  /** Mounts the buttons of the boxes around the view, once it rests. */
  #updateBars(): void {
    const { boxes } = this.#scene;
    const still = !this.#moving && this.#form === "full" && this.#view.w > 0;
    const area = viewRect(this.#camera, this.#view, KEEP_MARGIN);
    const near = still ? [...boxes.values()].filter(({ rect }) => overlaps(rect, area)) : this.#bars.flatMap(({ id }) => boxes.get(id) ?? []);
    const bars = near.filter(({ buttons, foot }) => buttons.length > 0 || foot);
    if (bars.length === this.#bars.length && bars.every((bar, i) => bar === this.#bars[i])) return;
    const root = this.#layers?.root;
    const changed = bars.filter((bar) => !this.#bars.includes(bar));
    const focused = document.activeElement?.closest(".ac-box-bar");
    this.#bars = bars;
    this.stats.commits++;
    this.#options.commit(() => { for (const listener of this.#barListeners) listener(); });
    for (const { id } of changed) this.#refresh(this.#barElements.get(id));
    // A button may take itself away; the keyboard must not be lost with it.
    if (focused && root && document.activeElement === document.body) root.focus({ preventScroll: true });
  }

  /** Shows the cards mounted in the frame before, so that one frame does not both build and draw them. */
  #reveal(): void {
    if (this.#waiting.size === 0) return;
    for (const id of this.#waiting) {
      const element = this.#elements.get(id);
      element?.removeAttribute("data-waiting");
      this.#refresh(element); // or its first picture is made for a zoom of 1
      const rect = this.#scene.nodes.get(id)?.rect;
      if (rect) this.#patch.push(rect);
    }
    this.#waiting.clear();
  }

  /**
   * Moves the cards that a gesture holds. React knows nothing of it, and need not work for it.
   *
   * By `left` and `top`, not by a transform: when that changes on a card with a dropdown (`select`) in
   * it, Chrome lays the card out and draws it anew, in every frame.
   */
  #shiftCards(): void {
    const held = [...this.#lifted].filter((id) => this.#elements.has(id) && this.showsCard(id));
    for (const id of this.#shifted) {
      const [card, item] = [this.#elements.get(id), this.#scene.nodes.get(id)];
      if (!card || held.includes(id)) continue;
      card.style.zIndex = "";
      this.#refresh(card); // in its new place it is drawn anew, and should be so for the present zoom
      if (item) {
        card.style.left = `${item.rect.x}px`;
        card.style.top = `${item.rect.y}px`;
        card.style.width = `${item.rect.w}px`;
        card.style.height = item.node.size ? `${item.rect.h}px` : "";
        card.toggleAttribute("data-sized", item.node.size !== undefined);
      }
    }
    for (const id of held) {
      const card = this.#elements.get(id) as HTMLElement;
      const rect = draftRect(this.#scene, this.#draft, id) as Rect;
      card.style.left = `${rect.x}px`;
      card.style.top = `${rect.y}px`;
      card.style.zIndex = "1";
      if (this.#draft?.resize?.id !== id) continue;
      card.style.width = `${rect.w}px`;
      card.style.height = `${rect.h}px`;
      card.setAttribute("data-sized", "");
    }
    this.#shifted = new Set(held);
  }

  /** The same for the buttons of boxes. */
  #shiftBars(): void {
    const held = new Set([...this.#barElements.keys()].filter((id) => this.#lifted.has(id)));
    for (const id of new Set([...held, ...this.#shiftedBars])) {
      const [bar, rect] = [this.#barElements.get(id), draftRect(this.#scene, this.#draft, id) ?? this.#scene.boxes.get(id)?.rect];
      if (!bar || !rect) continue;
      bar.style.left = `${rect.x}px`;
      bar.style.top = `${rect.y}px`;
      bar.style.width = `${rect.w}px`;
      bar.style.height = `${rect.h}px`;
      bar.style.zIndex = held.has(id) ? "1" : "";
      if (!held.has(id)) this.#refresh(bar);
    }
    this.#shiftedBars = held;
  }

  // --- editing and measuring --------------------------------------------------------------

  #focus(target: EventTarget | null): void {
    const element = target instanceof Element ? target.closest<HTMLElement>("[data-node-id]") : null;
    const id = element && this.#layers?.content.contains(element) ? element.dataset["nodeId"] : undefined;
    if (id === this.#editing) return;
    if (this.#editing !== undefined) this.#elements.get(this.#editing)?.removeAttribute("data-editing");
    this.#editing = id;
    if (id !== undefined) this.#elements.get(id)?.setAttribute("data-editing", "");
    this.#invalidate("base");
  }

  #collectSizes(entries: ResizeObserverEntry[]): void {
    for (const { target, borderBoxSize } of entries) {
      const id = (target as HTMLElement).dataset["nodeId"] ?? "";
      const node = this.#scene.nodes.get(id)?.node;
      const size = borderBoxSize[0];
      // A hidden card has no size, and a card sized by hand says nothing about its content.
      if (!node || !size || node.size || size.blockSize === 0 || this.#lifted.has(id)) continue;
      const [w, h] = [Math.round(size.inlineSize), Math.round(size.blockSize)];
      if (node.measured?.w === w && node.measured.h === h) delete this.#measured[id];
      else this.#measured[id] = { w, h };
    }
    if (Object.keys(this.#measured).length > 0) setTimeout(() => this.#reportSizes(), 200);
  }

  #reportSizes(): void {
    const sizes = this.#measured;
    if (Object.keys(sizes).length === 0) return;
    this.#measured = {};
    this.#options.onMeasure?.(sizes);
  }
}

/** The parts of a card whose scroll position is kept. */
const scrollers = (card: HTMLElement): HTMLElement[] => [...card.querySelectorAll<HTMLElement>(".ac-card-body, [data-keep-scroll]")];

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

/** Two-dimensional on purpose: with translate3d Chrome draws all cards anew in every frame of a gesture. */
function setTransform(element: HTMLElement, x: number, y: number, scale: number): void {
  const value = `translate(${x}px, ${y}px) scale(${scale})`;
  if (element.style.transform !== value) element.style.transform = value;
}
