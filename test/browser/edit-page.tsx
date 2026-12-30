// A canvas that can be edited. Everything the tests touch hangs on `window.e`.
import { StrictMode, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { createCanvas, createDocument, createMemorySource, defineNode } from "../../src/core/index.ts";
import type { CanvasConfig, MemorySource, Operation } from "../../src/core/index.ts";
import { CanvasView, Toolbar, useField } from "../../src/react/index.ts";
import type { BodyProps, CanvasHandle, CanvasViewProps, DrawShape, ToolbarProps } from "../../src/react/index.ts";

interface Data { text?: string; long?: boolean }
const card = defineNode<Data>({
  type: "card", title: "卡片", size: { default: { w: 200, h: 120 }, min: { w: 100, h: 60 } },
  schema: { type: "object", properties: { text: { type: "string" }, long: { type: "boolean" } }, additionalProperties: false },
  describe: (data) => data.text ?? "", summary: (data) => ({ lines: [data.text ?? ""] }), items: () => [{ id: "row", label: "一行" }],
});
/** Drawn on the canvas instead of being a card. */
const gate = defineNode<{ bad?: boolean }>({
  type: "gate", title: "判断", size: { default: { w: 160, h: 100 }, min: { w: 80, h: 50 } },
  schema: { type: "object", properties: { bad: { type: "boolean" } }, additionalProperties: false },
  describe: () => "", summary: () => ({}),
});
const drawGate: DrawShape<{ bad?: boolean }> = (pen, { node, data, w, h }) => {
  e.drawn++;
  if (data.bad) throw new Error("画不了");
  pen.polygon({ points: [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], fill: "#ff0000", stroke: "text", width: 2 });
  pen.text({ text: node.title, x: w / 4, y: h / 4, w: w / 2, h: h / 2 });
};
/** A card with something of its own beside the title. */
const job = defineNode<{ bad?: boolean }>({
  type: "job", title: "任务", size: { default: { w: 200, h: 120 }, min: { w: 80, h: 50 } },
  schema: { type: "object", properties: { bad: { type: "boolean" } }, additionalProperties: false },
  describe: () => "", summary: () => ({}),
});
const JobHeader = ({ data }: BodyProps<{ bad?: boolean }>) => <button type="button" className="mark" onClick={() => { e.marked++; }}>{data.bad ? "有问题" : "好"}</button>;
const JobBody = () => <div style={{ height: 400 }}>很长</div>;

function Body({ node, data, readonly, update }: BodyProps<Data>) {
  const field = useField("text", data.text ?? "", (text) => update({ data: { text } }));
  return (
    <>
      <input {...field} readOnly={readonly} aria-label={node.id} style={{ width: 150 }} />
      <p data-item-id="row" style={{ margin: 0, height: 20 }}>可以选中的文字</p>
      {data.long && <div data-keep-scroll className="long" style={{ height: 50, overflow: "auto" }}><div style={{ height: 400 }}>很长</div></div>}
    </>
  );
}

const VIEWS = { card: { Body, tint: ({ text }: Data) => (text === "红" ? "#ff0000" : undefined) }, gate: { draw: drawGate },
  job: { Body: JobBody, Header: JobHeader, border: ({ bad }: { bad?: boolean }) => (bad ? "#ff0000" : undefined) } };
const TYPES = [card, gate, job];
const me = { kind: "user", id: "me" } as const;
const agent = { kind: "agent", id: "a" } as const;
let source: MemorySource;
let root: Root | undefined;
let handle: CanvasHandle | null = null;
const frame = () => new Promise((done) => requestAnimationFrame(done));

/** Box `b` with `k1` and `k2`, and `k3` beside it; k1 → k2 → k3. */
const START: Operation[] = [
  { op: "addBox", id: "b", title: "盒子", position: { x: 100, y: 100 }, size: { w: 520, h: 300 } },
  { op: "addNode", type: "card", id: "k1", title: "一", box: "b", position: { x: 130, y: 170 }, size: { w: 200, h: 120 } },
  { op: "addNode", type: "card", id: "k2", title: "二", box: "b", position: { x: 390, y: 170 }, size: { w: 200, h: 120 } },
  { op: "addNode", type: "card", id: "k3", title: "三", position: { x: 760, y: 170 }, size: { w: 200, h: 120 } },
  { op: "addEdge", id: "e1", from: "k1", to: "k2" }, { op: "addEdge", id: "e2", from: "k2", to: "k3", label: "然后" },
];

const e = {
  get handle() { return handle; },
  get doc() { return source.snapshot().document; },
  get changes() { return source.snapshot().changes; },
  selected: [] as readonly string[],
  /** How often a shape was asked what to draw. */
  drawn: 0,
  marked: 0,
  /** Changes properties of the canvas that is open. */
  set: (_props: Partial<CanvasViewProps>): void => undefined,
  agent: async (ops: Operation[]) => (await createCanvas({ source, types: TYPES }).submit({ actor: agent, base: source.snapshot().document.version, ops })).ok,
  async open(props: Partial<CanvasViewProps> & { extra?: Operation[]; noCanvas?: boolean; bar?: boolean | ToolbarProps } = {}, config: CanvasConfig = {}) {
    e.close();
    const { extra = [], noCanvas, bar, ...others } = props;
    source = createMemorySource({ document: createDocument({ id: "d", title: "测试" }) });
    const canvas = createCanvas({ source, types: TYPES, ...config });
    const result = await canvas.submit({ actor: { kind: "user", id: "setup" }, ops: [...START, ...extra] });
    if (!result.ok) throw new Error(result.errors[0]?.message);
    function App() {
      const document = useSyncExternalStore(source.subscribe, () => source.snapshot().document);
      const [changed, set] = useState<Partial<CanvasViewProps>>({});
      e.set = set;
      return (
        <CanvasView
          ref={(h) => { handle = h; }} document={document} {...(!noCanvas && { canvas })} actor={me} types={TYPES} views={VIEWS}
          initialCamera={{ x: 0, y: 0, zoom: 1 }} onSelect={(ids) => { e.selected = ids; }} {...others} {...changed}
        >
          {bar && <div style={{ position: "absolute", left: 12, bottom: 12 }}><Toolbar {...(bar === true ? {} : bar)} /></div>}
        </CanvasView>
      );
    }
    root = createRoot(document.getElementById("app") as HTMLElement);
    root.render(<StrictMode><App /></StrictMode>);
    while (!handle) await frame();
    await e.still();
  },
  close() {
    root?.unmount();
    root = undefined;
    handle = null;
    e.selected = [];
  },
  async still() {
    const { stats } = (handle as CanvasHandle).engine;
    for (let seen = -1; seen !== stats.frames;) {
      seen = stats.frames;
      await new Promise((done) => setTimeout(done, 200));
      await frame();
    }
  },
};
Object.assign(window, { e });
