import type { Canvas, SubmitResult } from "../core/canvas.ts";
import { BOX_PAD, BOX_TOP, EMPTY_BOX, GAP, boundsOf, nearestFree } from "../core/layout.ts";
import { messageOf } from "../core/nodes.ts";
import type { NodeTypes } from "../core/nodes.ts";
import { validate } from "../core/schema.ts";
import type { Actor, Clip, Endpoint, JsonObject, Layout, Operation, Point, Rect, Size } from "../core/types.ts";
import type { Engine } from "./engine.ts";
import { boxAt, isLocked } from "./hit.ts";
import type { MenuItem } from "./menu.ts";
import { rectOf } from "./scene.ts";

/** What users can do. A host can turn off each of them. */
export type Feature =
  | "select" | "move" | "resize" | "create" | "remove" | "connect" | "rename" | "collapse" | "lock" | "undo" | "copy" | "arrange" | "menu" | "keyboard";

export interface CommandOptions {
  /** Without it the canvas can only be looked at. */
  canvas: Canvas | undefined;
  actor: Actor;
  features: Partial<Record<Feature, boolean>>;
  /** The type of edges drawn by hand. */
  edgeType: string | undefined;
  /** A short message for the user. */
  notify(message: string): void;
  /** Opens a menu below a button, or closes the one it has opened. */
  openMenu(button: HTMLElement, items: MenuItem[]): void;
}

const LOOKING: readonly Feature[] = ["select", "menu", "keyboard"];

/** Everything menu, keyboard and pointer make happen. All changes are submitted as operations. */
export class Commands {
  readonly engine: Engine;
  readonly types: NodeTypes;
  readonly #options: () => CommandOptions;
  /** One after the other, or a slow source could carry them out in another order. */
  #last: Promise<unknown> = Promise.resolve();
  #clip: Clip | undefined;

  constructor(engine: Engine, types: NodeTypes, options: () => CommandOptions) {
    this.engine = engine;
    this.types = types;
    this.#options = options;
  }

  can(feature: Feature): boolean {
    const { canvas, features } = this.#options();
    return features[feature] !== false && (canvas !== undefined || LOOKING.includes(feature));
  }

  locked(id: string): boolean {
    return this.#options().canvas === undefined || isLocked(this.engine.scene.document, id);
  }

  notify(message: string): void {
    this.#options().notify(message);
  }

  openMenu(button: HTMLElement, items: MenuItem[]): void {
    this.#options().openMenu(button, items);
  }

  get hasClip(): boolean {
    return this.#clip !== undefined;
  }

  // --- writing -------------------------------------------------------------------

  submit(ops: Operation[]): Promise<SubmitResult | undefined> {
    return ops.length === 0 ? Promise.resolve(undefined) : this.#run((canvas, actor) => canvas.submit({ actor, ops }));
  }

  /** Why these operations would be refused, or undefined if they would not. */
  async refusal(ops: Operation[]): Promise<string | undefined> {
    const { canvas, actor } = this.#options();
    const result = await canvas?.submit({ actor, ops }, { dryRun: true, check: false });
    return result && !result.ok ? result.errors[0]?.message : undefined;
  }

  #run(work: (canvas: Canvas, actor: Actor) => Promise<SubmitResult>): Promise<SubmitResult | undefined> {
    const next = this.#last.then(async () => {
      const { canvas, actor } = this.#options();
      if (!canvas) return undefined;
      try {
        const result = await work(canvas, actor);
        if (!result.ok) {
          const [first, ...others] = result.errors;
          this.notify(`${first?.message ?? "没有成功"}${others.length > 0 ? `（另有 ${others.length} 处）` : ""}`);
        }
        return result;
      } catch (error) {
        this.notify(`没有成功：${messageOf(error)}`);
        return undefined;
      }
    });
    this.#last = next;
    return next;
  }

  async #submitAndSelect(ops: Operation[]): Promise<string[]> {
    const result = await this.submit(ops);
    if (!result?.ok || !result.change) return [];
    const added = result.change.edits.flatMap((e) => (e.op === "add" && (e.kind === "node" || e.kind === "box") ? [e] : []));
    const boxes = new Set(added.filter((e) => e.kind === "box").map((e) => e.id));
    // A new box stands for the new nodes in it.
    const ids = added.filter((e) => e.kind === "box" || !boxes.has((e.value as { at: { box: string | null } }).at.box ?? "")).map((e) => e.id);
    await this.#shown(result.version);
    this.engine.select(ids);
    return ids;
  }

  /** Waits a moment until the host shows a version that has just been written. */
  async #shown(version: number): Promise<void> {
    for (let i = 0; i < 30 && this.engine.scene.document.version < version; i++) await new Promise((done) => setTimeout(done, i === 0 ? 0 : 16));
  }

  /** What a new node contains: nothing if its type allows that, else the example. */
  #newData(typeName: string): JsonObject {
    const type = this.types.get(typeName);
    return !type || validate(type.schema, {}).length === 0 ? {} : this.types.example(type);
  }

  sizeOfNew(typeName: string): Size {
    return this.types.size({ id: "", type: typeName, title: "", data: this.#newData(typeName), at: { box: null, x: 0, y: 0, by: "user" } }).size;
  }

  /** Creates a node with its corner at a point, by default in the box that is there and with nothing in it. */
  createNode(typeName: string, at: Point, box: string | null = boxAt(this.engine.scene, at) ?? null, content: { title?: string; data?: JsonObject } = {}): Promise<string[]> {
    if (!this.types.get(typeName)) return Promise.resolve([]);
    const hidden = box !== null && this.engine.scene.boxes.get(box)?.box.collapsed; // nobody sees where in it
    return this.#submitAndSelect([{ op: "addNode", type: typeName, box, ...(!hidden && { position: round(at) }), data: this.#newData(typeName), ...content }]);
  }

  /** Creates a node where there is room: in the selected box, or else close to the middle of the view. */
  async addNode(typeName: string): Promise<string[]> {
    if (!this.types.get(typeName)) return [];
    const { selected, scene } = this.engine;
    const box = selected.length === 1 ? scene.boxes.get(selected[0] as string) : undefined;
    const ids = box && !box.box.collapsed
      ? await this.#submitAndSelect([{ op: "addNode", type: typeName, box: box.id, data: this.#newData(typeName) }])
      : await this.createNode(typeName, this.#room(this.sizeOfNew(typeName)), null);
    if (ids[0] !== undefined) this.reveal(ids[0]);
    return ids;
  }

  /** Puts the selected nodes into a new box, or creates an empty one close to the middle of the view. */
  async addBox(): Promise<string[]> {
    const nodes = this.engine.selected.filter((id) => this.engine.scene.nodes.has(id));
    const ids = nodes.length > 0 ? await this.boxUp(nodes) : await this.createBox(this.#room(EMPTY_BOX));
    if (ids[0] !== undefined) this.reveal(ids[0]);
    return ids;
  }

  /** The free spot closest to the middle of the view. */
  #room({ w, h }: Size): Point {
    const { scene, camera, view } = this.engine;
    const taken = [...[...scene.boxes.values()].map((item) => ({ ...item.rect, h: item.box.size.h })), ...[...scene.nodes.values()].filter(({ node }) => node.at.box === null).map(({ rect }) => rect)];
    const middle = { x: camera.x + view.w / camera.zoom / 2, y: camera.y + view.h / camera.zoom / 2 };
    return nearestFree({ x: middle.x - w / 2, y: middle.y - h / 2, w, h }, { taken, gap: GAP, min: { x: -Infinity, y: -Infinity }, right: Infinity });
  }

  /** Lays out the whole canvas anew and shows it. `all`: also what somebody has placed by hand. */
  async arrange(layout: Layout, all = true): Promise<void> {
    const result = await this.submit([{ op: "arrange", layout, all }]);
    if (!result?.ok || !result.change) return;
    await this.#shown(result.version);
    this.engine.fit();
  }

  /** Collapses a box, or opens it if it is collapsed. Resolves once that can be seen. */
  async collapse(id: string): Promise<void> {
    const box = this.engine.scene.document.boxes[id];
    const result = await this.submit(box ? [{ op: "updateBox", id, collapsed: !box.collapsed }] : []);
    if (result?.ok) await this.#shown(result.version);
  }

  /** Collapses or opens all boxes that are not read-only. */
  async collapseAll(collapsed: boolean): Promise<void> {
    const boxes = Object.values(this.engine.scene.document.boxes).filter((box) => (box.collapsed ?? false) !== collapsed && !this.locked(box.id));
    await this.submit(boxes.map(({ id }) => ({ op: "updateBox", id, collapsed })));
  }

  /** Whether the user has a step to undo and one to redo. */
  async steps(): Promise<{ undo: boolean; redo: boolean }> {
    const { canvas, actor } = this.#options();
    try {
      return (await canvas?.steps(actor)) ?? { undo: false, redo: false };
    } catch {
      return { undo: true, redo: true }; // cannot tell; trying says why
    }
  }

  createBox(at: Point): Promise<string[]> {
    return this.#submitAndSelect([{ op: "addBox", title: "新盒子", position: round(at) }]);
  }

  /** Puts a new box around the given nodes, which stay where they are. */
  boxUp(ids: readonly string[]): Promise<string[]> {
    const { scene } = this.engine;
    const nodes = ids.flatMap((id) => scene.nodes.get(id) ?? []);
    const around = boundsOf(nodes.map(({ rect }) => rect));
    if (!around) return Promise.resolve([]);
    return this.#submitAndSelect([
      {
        op: "addBox", title: "新盒子", ref: "$box", position: { x: Math.round(around.x - BOX_PAD), y: Math.round(around.y - BOX_TOP) },
        size: { w: Math.round(around.w + 2 * BOX_PAD), h: Math.round(around.h + BOX_TOP + BOX_PAD) },
      },
      ...nodes.map(({ id, rect }) => ({ op: "moveNode" as const, id, box: "$box", position: round(rect) })),
    ]);
  }

  /** Removes the given objects and the edges at them. Nodes in a box stay unless `contents` says otherwise. */
  async remove(ids: readonly string[], contents: "keep" | "delete" = "keep"): Promise<void> {
    const { document } = this.engine.scene;
    const nodes = ids.filter((id) => Object.hasOwn(document.nodes, id));
    const gone = new Set(nodes);
    const boxes = ids.filter((id) => Object.hasOwn(document.boxes, id));
    const inBoxes = (id: string) => contents === "delete" && boxes.includes(document.nodes[id]?.at.box ?? "");
    const edges = ids.flatMap((id) => this.#sameLine(id)).filter((id) => {
      const edge = document.edges[id];
      return edge && ![edge.from.id, edge.to.id].some((end) => gone.has(end) || boxes.includes(end) || inBoxes(end));
    });
    await this.submit([
      ...edges.map((id) => ({ op: "removeEdge" as const, id })),
      ...nodes.filter((id) => !inBoxes(id)).map((id) => ({ op: "removeNode" as const, id })),
      ...boxes.map((id) => ({ op: "removeBox" as const, id, contents })),
    ]);
  }

  /** Edges drawn as one line are removed as one. */
  #sameLine(id: string): readonly string[] {
    return Object.hasOwn(this.engine.scene.document.edges, id) ? (this.engine.scene.edges.find(({ edge }) => edge.id === id)?.ids ?? [id]) : [];
  }

  connect(from: Endpoint, to: Endpoint): Promise<SubmitResult | undefined> {
    return this.submit([this.edge(from, to)]);
  }

  edge(from: Endpoint, to: Endpoint): Operation {
    const { edgeType } = this.#options();
    return { op: "addEdge", from, to, ...(edgeType !== undefined && { type: edgeType }) };
  }

  /** The text that `rename` changes. */
  nameOf(id: string): string | undefined {
    const { nodes, boxes, edges } = this.engine.scene.document;
    if (Object.hasOwn(edges, id)) return edges[id]?.label;
    return (Object.hasOwn(nodes, id) ? nodes[id] : Object.hasOwn(boxes, id) ? boxes[id] : undefined)?.title;
  }

  async rename(id: string, text: string): Promise<void> {
    if (text === this.nameOf(id)) return;
    const { nodes, boxes } = this.engine.scene.document;
    if (Object.hasOwn(nodes, id)) await this.submit([{ op: "updateNode", id, title: text }]);
    else if (Object.hasOwn(boxes, id)) await this.submit([{ op: "updateBox", id, title: text }]);
    else await this.submit([{ op: "updateEdge", id, label: text }]);
  }

  async undo(): Promise<void> {
    await this.#step("undo");
  }

  async redo(): Promise<void> {
    await this.#step("redo");
  }

  async #step(mode: "undo" | "redo"): Promise<void> {
    const result = await this.#run((canvas, actor) => canvas[mode]({ actor }));
    const skipped = result?.ok ? result.skipped : [];
    if (skipped.length > 0) this.notify(`有 ${skipped.length} 处没有${mode === "undo" ? "撤销" : "重做"}：${skipped[0]?.message}`);
  }

  // --- copies --------------------------------------------------------------------

  async copy(ids: readonly string[]): Promise<void> {
    const { nodes, boxes } = this.engine.scene.document;
    const real = ids.filter((id) => Object.hasOwn(nodes, id) || Object.hasOwn(boxes, id));
    if (real.length === 0) return;
    await this.#last;
    this.#clip = await this.#options().canvas?.copy(real);
  }

  /** Pastes at a point, or else at the nearest free spot. */
  async paste(at?: Point): Promise<void> {
    if (!this.#clip) return;
    const box = at && this.#clip.boxes.length === 0 ? boxAt(this.engine.scene, at) : undefined;
    await this.#submitAndSelect([{ op: "paste", clip: this.#clip, ...(at && { position: round(at) }), ...(box !== undefined && { box }) }]);
  }

  async duplicate(ids: readonly string[]): Promise<void> {
    const { nodes, boxes } = this.engine.scene.document;
    const real = ids.filter((id) => Object.hasOwn(nodes, id) || Object.hasOwn(boxes, id));
    if (real.length > 0) await this.#submitAndSelect([{ op: "duplicate", ids: real }]);
  }

  // --- looking --------------------------------------------------------------------

  selectAll(): void {
    const { boxes, nodes } = this.engine.scene;
    this.engine.select([...boxes.keys(), ...[...nodes.values()].filter(({ node }) => node.at.box === null).map(({ id }) => id)]);
  }

  /** Zooms around the middle of the view. */
  zoom(to: number): void {
    const { view } = this.engine;
    this.engine.zoomAt({ x: view.w / 2, y: view.h / 2 }, to);
  }

  /** Moves the view just far enough to show an object. */
  reveal(id: string): void {
    const rect = rectOf(this.engine.scene, id);
    const { camera, view, inset } = this.engine;
    if (!rect) return;
    const pad = 40 / camera.zoom;
    const [left, top] = [camera.x + inset.left / camera.zoom, camera.y + inset.top / camera.zoom];
    const [w, h] = [(view.w - inset.left - inset.right) / camera.zoom, (view.h - inset.top - inset.bottom) / camera.zoom];
    const shift = (start: number, size: number, from: number, room: number) =>
      (start < from + pad ? start - pad - from : start + size > from + room - pad ? Math.min(start - pad, start + size + pad - room) - from : 0);
    this.engine.setCamera({ ...camera, x: camera.x + shift(rect.x, rect.w, left, w), y: camera.y + shift(rect.y, rect.h, top, h) });
  }
}

export const round = ({ x, y }: Point | Rect): Point => ({ x: Math.round(x), y: Math.round(y) });
