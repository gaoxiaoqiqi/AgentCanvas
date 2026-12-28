// The page under test. Everything the tests touch hangs on `window.t`.
import { StrictMode, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { CanvasDocument, Size } from "../../src/core/index.ts";
import { CanvasView } from "../../src/react/index.ts";
import type { BodyProps, Camera, CanvasHandle } from "../../src/react/index.ts";
import { build, type } from "../view-helpers.ts";

let current: CanvasDocument;
const listeners = new Set<() => void>();
const state = {
  handle: null as CanvasHandle | null, measured: {} as Record<string, Size>, mounts: {} as Record<string, number>, texts: {} as Record<string, string>,
};

function Body({ node, data }: BodyProps<{ text?: string }>) {
  const [text, setText] = useState("");
  if (data.text === "坏") throw new Error("故意出错");
  return (
    <>
      <p>{data.text}</p>
      <textarea
        value={text} aria-label={node.id} rows={2} style={{ width: 200 }}
        onChange={(event) => { state.texts[node.id] = event.target.value; setText(event.target.value); }}
      />
    </>
  );
}

function App({ initial }: { initial: Camera | "fit" }) {
  const document = useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, () => current);
  return (
    <CanvasView
      ref={(h) => { state.handle = h; }} document={document} types={[type]} views={{ card: { Body } }} initialCamera={initial}
      onMeasure={(sizes) => { Object.assign(state.measured, sizes); }}
    />
  );
}

let root: Root | undefined;
const frame = () => new Promise((done) => requestAnimationFrame(done));
const t = {
  state,
  frame,
  async open(count: number, initial: Camera | "fit" = { x: 0, y: 0, zoom: 1 }) {
    t.close();
    current = build(count).document;
    root = createRoot(document.getElementById("app") as HTMLElement);
    root.render(<StrictMode><App initial={initial} /></StrictMode>);
    while (!state.handle) await frame();
    await t.still();
  },
  close() {
    root?.unmount();
    root = undefined;
    state.handle = null;
    state.measured = {};
    state.texts = {};
  },
  /** Waits until the canvas has drawn nothing for a while. */
  async still() {
    const { stats } = (state.handle as CanvasHandle).engine;
    let seen = -1;
    while (seen !== stats.frames) {
      seen = stats.frames;
      await new Promise((done) => setTimeout(done, 250));
      await frame(); // on a busy machine a requested frame may still be on its way
    }
  },
  get document() { return current; },
  set(next: CanvasDocument) {
    current = next;
    for (const listener of listeners) listener();
  },
  edit(id: string, change: object) {
    t.set({ ...current, version: current.version + 1, nodes: { ...current.nodes, [id]: { ...(current.nodes[id] as object), ...change } as never } });
  },
  /** Which nodes show as a card, and which the canvas draws instead, in view. */
  forms() {
    const engine = (state.handle as CanvasHandle).engine;
    const cards = [...document.querySelectorAll<HTMLElement>(".ac-card")].filter((e) => e.getBoundingClientRect().top > -1e5).map((e) => e.dataset["nodeId"] as string);
    return { cards, wrong: Object.keys(current.nodes).filter((id) => engine.showsCard(id) !== cards.includes(id)) };
  },
  /** How far, in device pixels, any card that is shown is from where the canvas would draw it. */
  offset() {
    const { engine } = state.handle as CanvasHandle;
    const canvas = document.querySelector("canvas") as HTMLCanvasElement;
    const matrix = (canvas.getContext("2d") as CanvasRenderingContext2D).getTransform();
    const box = canvas.getBoundingClientRect();
    const scale = box.width / canvas.width;
    let worst = 0;
    for (const card of document.querySelectorAll<HTMLElement>(".ac-card")) {
      if (!engine.showsCard(card.dataset["nodeId"] as string)) continue; // not ready yet and kept far away; `forms` checks that its summary is there
      const { left, top } = card.getBoundingClientRect();
      const { x, y } = (current.nodes[card.dataset["nodeId"] as string] as { at: { x: number; y: number } }).at;
      const drawn = matrix.transformPoint({ x, y });
      worst = Math.max(worst, Math.abs(box.left + drawn.x * scale - left), Math.abs(box.top + drawn.y * scale - top));
    }
    return worst * devicePixelRatio;
  },
  order: () => [...document.querySelectorAll<HTMLElement>(".ac-card")].map((e) => e.dataset["nodeId"]),
  /** The colour the lowest canvas has at a point of the view. */
  pixel(x: number, y: number) {
    const canvas = document.querySelector("canvas") as HTMLCanvasElement;
    const { left, top, width } = canvas.getBoundingClientRect(); // it is larger than the view, and scaled during a zoom
    const scale = canvas.width / width;
    return [...(canvas.getContext("2d") as CanvasRenderingContext2D).getImageData(Math.floor((x - left) * scale), Math.floor((y - top) * scale), 1, 1).data.slice(0, 3)];
  },
};
Object.assign(window, { t });
