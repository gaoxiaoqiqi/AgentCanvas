// The page that run.mjs opens. It offers scenarios on `window.bench`, each returning frame gaps.
import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { createCanvas, createDocument, createMemorySource, defineNode } from "../../src/core/index.ts";
import type { CanvasDocument, Operation, Size } from "../../src/core/index.ts";
import { CanvasView } from "../../src/react/index.ts";
import type { BodyProps, Camera, CanvasHandle, CanvasViewProps } from "../../src/react/index.ts";

interface Data { text?: string; rows?: string[] }
const card = defineNode<Data>({
  type: "card", title: "卡片", size: { default: { w: 320, h: 300 } },
  schema: { type: "object", properties: { text: { type: "string" }, rows: { type: "array", items: { type: "string" } } }, additionalProperties: false },
  describe: (data) => [data.text ?? "", ...(data.rows ?? [])].join("\n"), summary: (data) => ({ lines: data.rows ?? [], status: "进行中" }),
});

/** About 120 elements with form controls: what a card in a real application weighs. */
function Heavy({ node, data }: BodyProps<Data>) {
  return (
    <div>
      <input aria-label="名称" defaultValue={data.text} style={{ width: "90%" }} />
      <div style={{ display: "flex", gap: 4, margin: "4px 0" }}>
        {["甲", "乙", "丙", "丁"].map((t) => <button key={t} type="button">{t}</button>)}
        <select defaultValue="b"><option value="a">选项一</option><option value="b">选项二</option></select>
      </div>
      <table style={{ fontSize: 11, lineHeight: "15px", width: "100%" }}><tbody>
        {Array.from({ length: 9 }, (_, i) => (
          <tr key={i}>
            <td><input type="checkbox" defaultChecked={i % 2 === 0} aria-label={`第 ${i} 行`} /></td>
            <td><svg width="10" height="10"><circle cx="5" cy="5" r="4" fill="#2f6feb" /></svg></td>
            <td><b>{node.id}</b>-<i>{i}</i></td><td><span>{data.rows?.[i % 3]}</span></td><td><progress max={9} value={i} style={{ width: 40 }} /></td>
          </tr>
        ))}
      </tbody></table>
    </div>
  );
}
const Light = ({ data }: BodyProps<Data>) => <><p>{data.text}</p><textarea defaultValue="" aria-label="备注" /></>;

/** 500 cards close together without boxes: as many in view as there can reasonably be. */
export async function dense(count = 500): Promise<CanvasDocument> {
  const document = await build(count);
  const nodes = Object.values(document.nodes).map((node, i) =>
    [node.id, { ...node, at: { ...node.at, box: null, x: (i % 25) * 345, y: Math.floor(i / 25) * 325 } }] as const);
  return { ...document, boxes: {}, nodes: Object.fromEntries(nodes) };
}

export async function build(count: number): Promise<CanvasDocument> {
  const source = createMemorySource({ document: createDocument({ id: "bench" }) });
  const canvas = createCanvas({ source, types: [card] });
  const perBox = 25;
  const ops: Operation[] = Array.from({ length: Math.ceil(count / perBox) }, (_, b) => ({ op: "addBox", id: `box${b}`, title: `分区 ${b}` }));
  for (let i = 0; i < count; i++) {
    ops.push({ op: "addNode", type: "card", id: `k${i}`, box: `box${Math.floor(i / perBox)}`, title: `卡片 ${i}`, data: { text: `第 ${i} 条`, rows: ["第一行内容", "第二行内容", "第三行内容"] } });
  }
  for (let i = 0; i < count * 1.5; i++) ops.push({ op: "addEdge", type: i % 3 ? "main" : "ref", from: `k${i % count}`, to: `k${(i * 7 + 3) % count}` });
  const result = await canvas.submit({ actor: { kind: "user", id: "u" }, ops }, { check: false });
  if (!result.ok) throw new Error(result.errors[0]?.message);
  return source.snapshot().document;
}

const nextFrame = () => new Promise<number>((done) => requestAnimationFrame(done));
export const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const tasks: { start: number; ms: number }[] = [];
new PerformanceObserver((list) => {
  for (const { startTime, duration } of list.getEntries()) tasks.push({ start: startTime, ms: Math.round(duration) });
}).observe({ type: "longtask" });

/** Elements added under the canvas while recording: proof that cards really were mounted. */
let added = 0;
new MutationObserver((records) => {
  for (const { addedNodes } of records) for (const node of addedNodes) if (node instanceof HTMLElement && node.matches(".ac-card")) added++;
}).observe(window.document.documentElement, { childList: true, subtree: true });

const share = (gaps: number[]) => `${gaps.filter((g) => g > 33).length}/${gaps.length} max ${Math.round(Math.max(0, ...gaps))}`;

/** Calls `step` in every frame for `ms`, and reports the gaps between frames. */
export async function record(ms: number, step: (t: number, frame: number) => void) {
  await nextFrame();
  const from = performance.now();
  let last = await nextFrame();
  const begin = last;
  const gaps: number[] = [];
  const [inHand, atRest]: [number[], number[]] = [[], []];
  let [since, early] = [0, 0]; // slow frames right after a gesture began: work left over from the rest before it
  added = 0;
  const before = { ...handle?.engine.stats };
  let [most, forms, form] = [0, 0, handle?.engine.form];
  for (let frame = 0; last - begin < ms; frame++) {
    step(last - begin, frame);
    const now = await nextFrame();
    gaps.push(now - last);
    if (handle?.engine.moving) {
      inHand.push(now - last);
      if (++since <= 6 && now - last > 33) early++;
    } else {
      atRest.push(now - last);
      since = 0;
    }
    last = now;
    most = Math.max(most, handle?.engine.cards().length ?? 0);
    if (handle && handle.engine.form !== form) forms++;
    form = handle?.engine.form;
  }
  const stats = handle?.engine.stats;
  const mounted = added;
  const work = stats && {
    paints: stats.basePaints - (before.basePaints ?? 0), commits: stats.commits - (before.commits ?? 0), mounted, most, switches: forms,
    elements: window.document.querySelectorAll(".ac-card *").length,
  };
  await wait(60); // long tasks are reported a little later
  const sorted = [...gaps].sort((a, b) => a - b);
  const at = (p: number) => Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] as number) * 10) / 10;
  const long = tasks.filter((t) => t.start >= from).map((t) => t.ms);
  return {
    frames: gaps.length, p50: at(0.5), p95: at(0.95), max: at(1),
    slow: Math.round((gaps.filter((g) => g > 33).length / gaps.length) * 1000) / 10, long: long.length, longest: Math.max(0, ...long),
    work: { ...work, hand: `${share(inHand)} (${early} at the start)`, rest: share(atRest) },
  };
}

let root: Root | undefined;
let handle: CanvasHandle | null = null;
let current: CanvasDocument;
let listeners = new Set<() => void>();
export const measured: Record<string, Size> = {};
export const setDocument = (document: CanvasDocument) => {
  current = document;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** Status, dashed border and buttons on every box, and a button beside every title. */
const extras: Partial<CanvasViewProps> = {
  views: { card: { Body: Heavy, Header: () => <button type="button">✓</button>, border: () => "#d0613a" } },
  boxView: (_, { count }) => ({
    status: { text: `${count} 个待定`, color: "#d0613a" }, border: { color: "#d0613a", dashed: true },
    actions: ["重算", "查看"].map((label) => ({ id: label, label, run: () => undefined })),
  }),
};
function App({ heavy, initial, more }: { heavy: boolean; initial: Camera | "fit"; more: boolean }) {
  const document = useSyncExternalStore(subscribe, () => current);
  return (
    <CanvasView
      ref={(h) => { handle = h; }} document={document} types={[card]} views={{ card: { Body: heavy ? Heavy : Light } }} initialCamera={initial}
      edgeStyles={{ ref: { dashed: true, color: "#c07a2c" } }} onMeasure={(sizes) => Object.assign(measured, sizes)}
      {...(more && extras)}
    />
  );
}
export async function open(document: CanvasDocument, options: { heavy?: boolean; initial?: Camera | "fit"; more?: boolean } = {}): Promise<CanvasHandle> {
  close();
  current = document;
  root = createRoot(window.document.getElementById("app") as HTMLElement);
  root.render(<App heavy={options.heavy ?? true} initial={options.initial ?? "fit"} more={options.more ?? false} />);
  while (!handle) await nextFrame();
  await wait(600);
  for (let last = -1; last !== handle.engine.stats.frames;) { last = handle.engine.stats.frames; await wait(300); await nextFrame(); }
  return handle;
}
export function close(): void {
  root?.unmount();
  root = undefined;
  handle = null;
  listeners = new Set();
}

/** The prototype of requirement 6.1: rounded cards, texts and curves, all drawn in every frame. */
export async function prototype(count: number, dashed: boolean, ms: number) {
  close();
  const host = window.document.getElementById("app") as HTMLElement;
  const canvas = window.document.createElement("canvas");
  canvas.width = innerWidth * devicePixelRatio;
  canvas.height = innerHeight * devicePixelRatio;
  canvas.style.cssText = "width:100%;height:100%;display:block";
  host.replaceChildren(canvas);
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const columns = Math.ceil(Math.sqrt(count * 1.7));
  const [w, h] = [260, 140];
  const at = (i: number) => ({ x: (i % columns) * (w + 80), y: Math.floor(i / columns) * (h + 80) });
  const zoom = Math.min(innerWidth / (columns * (w + 80)), innerHeight / (Math.ceil(count / columns) * (h + 80)));
  const result = await record(ms, (t) => {
    const s = zoom * devicePixelRatio;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#f6f7f9";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(s, 0, 0, s, Math.sin(t / 400) * 60, Math.cos(t / 400) * 40);
    ctx.strokeStyle = "#8d98ac";
    ctx.lineWidth = 2;
    ctx.setLineDash(dashed ? [6, 5] : []);
    for (let i = 0; i < count * 1.5; i++) {
      const [a, b] = [at(i % count), at((i * 7 + 3) % count)];
      ctx.beginPath();
      ctx.moveTo(a.x + w, a.y + h / 2);
      ctx.bezierCurveTo(a.x + w + 80, a.y + h / 2, b.x - 80, b.y + h / 2, b.x, b.y + h / 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (let i = 0; i < count; i++) {
      const { x, y } = at(i);
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 8);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#1d2330";
      ctx.font = "600 16px sans-serif";
      ctx.fillText(`卡片 ${i}`, x + 12, y + 26);
    }
  });
  host.replaceChildren();
  return result;
}

type Result = Awaited<ReturnType<typeof record>>;
async function dragBox(ms: number, more: boolean): Promise<Result> {
  const view = await open(await build(500), { initial: { x: 0, y: 0, zoom: 0.6 }, more });
  const [box] = [...view.engine.scene.boxes.values()];
  if (!box) throw new Error("no box");
  return record(ms, (t) => view.engine.setDraft({ move: { from: new Map([[box.id, box.rect]]), by: { x: 200 * Math.sin(t / 300), y: 150 * Math.cos(t / 300) } } }));
}
export const scenarios: Record<string, (ms: number) => Promise<Result>> = {
  "原型 60 个，虚线": (ms) => prototype(60, true, ms),
  "原型 60 个，实线": (ms) => prototype(60, false, ms),
  "原型 500 个，虚线": (ms) => prototype(500, true, ms),
  "原型 500 个，实线": (ms) => prototype(500, false, ms),
  "500 个看全图，平移": async (ms) => {
    const view = await open(await build(500));
    const start = view.camera;
    return record(ms, (t) => view.setCamera({ ...start, x: start.x + (Math.sin(t / 400) * 80) / start.zoom, y: start.y + (Math.cos(t / 400) * 50) / start.zoom }));
  },
  "500 个，摘要形态 40%，平移": async (ms) => {
    const view = await open(await build(500), { initial: { x: 0, y: 0, zoom: 0.4 } });
    return record(ms, () => view.engine.panBy({ x: 14, y: 6 }));
  },
  "500 个，100%，重卡片，平移": async (ms) => {
    const view = await open(await build(500), { initial: { x: 0, y: 0, zoom: 1 } });
    return record(ms, (t) => view.engine.panBy({ x: Math.sin(t / 900) * 18, y: 7 }));
  },
  "500 个，60%，重卡片，平移": async (ms) => {
    const view = await open(await build(500), { initial: { x: 0, y: 0, zoom: 0.6 } });
    return record(ms, (t) => view.engine.panBy({ x: Math.sin(t / 900) * 18, y: 7 }));
  },
  "500 个，60%，重卡片，平移，盒子和标题栏带内容": async (ms) => {
    const view = await open(await build(500), { initial: { x: 0, y: 0, zoom: 0.6 }, more: true });
    return record(ms, (t) => view.engine.panBy({ x: Math.sin(t / 900) * 18, y: 7 }));
  },
  "500 个，连续缩放 20%–120%，重卡片": async (ms) => {
    const view = await open(await build(500), { initial: { x: 0, y: 0, zoom: 1.2 } });
    const middle = { x: innerWidth / 2, y: innerHeight / 2 };
    return record(ms, (t) => view.engine.zoomAt(middle, 0.2 * 6 ** ((1 + Math.cos(t / 500)) / 2)));
  },
  "500 个，反复跨过切换倍率，重卡片": async (ms) => {
    const view = await open(await build(500), { initial: { x: 0, y: 0, zoom: 0.62 } });
    const middle = { x: innerWidth / 2, y: innerHeight / 2 };
    return record(ms, (t) => view.engine.zoomAt(middle, 0.55 + 0.07 * Math.cos(t / 250)));
  },
  // The settling after each gesture is part of the recording here: shadows, dashes, unmounting.
  "密集，冷切换（摘要 → 完整 → 摘要，反复），重卡片": async (ms) => {
    const view = await open(await dense(), { initial: { x: 3000, y: 2000, zoom: 0.4 } });
    const middle = { x: innerWidth / 2, y: innerHeight / 2 };
    return record(ms * 2, (t) => {
      const phase = t % 2400;
      if (phase < 300) view.engine.zoomAt(middle, 0.4 + (phase / 300) * 0.25);
      else if (phase >= 1200 && phase < 1500) view.engine.zoomAt(middle, 0.65 - ((phase - 1200) / 300) * 0.25);
    });
  },
  "小幅平移，60%，卡片不增减": async (ms) => {
    const view = await open(await dense(), { initial: { x: 500, y: 500, zoom: 0.6 } });
    return record(ms, (t) => view.setCamera({ x: 500 + 40 * Math.sin(t / 200), y: 500, zoom: 0.6 }));
  },
  "密集，连续缩放 60%–120%": async (ms) => {
    const view = await open(await dense(), { initial: { x: 500, y: 500, zoom: 0.6 } });
    return record(ms * 2, (t) => { if (t % 1200 < 700) view.engine.zoomAt({ x: 700, y: 400 }, 0.9 - 0.3 * Math.cos(t / 300)); });
  },
  "密集，100%，甩动 0.5 秒停 0.5 秒，重卡片": async (ms) => {
    const view = await open(await dense(), { initial: { x: 500, y: 500, zoom: 1 } });
    return record(ms * 2, (t) => { if (t % 1000 < 500) view.engine.panBy({ x: 60 * (t % 4000 < 2000 ? 1 : -1), y: 25 }); });
  },
  "密集，60%，甩动 0.5 秒停 0.5 秒，重卡片": async (ms) => {
    const view = await open(await dense(), { initial: { x: 500, y: 500, zoom: 0.6 } });
    return record(ms * 2, (t) => { if (t % 1000 < 500) view.engine.panBy({ x: 60 * (t % 4000 < 2000 ? 1 : -1), y: 25 }); });
  },
  "拖一张重卡片，60%，周围也是": async (ms) => {
    const view = await open(await dense(), { initial: { x: 500, y: 500, zoom: 0.6 } });
    const { id, rect } = [...view.engine.scene.nodes.values()].find(({ rect: r }) => r.x > 1200 && r.y > 900) as { id: string; rect: { x: number; y: number } };
    return record(ms, (t) => view.engine.setDraft({ move: { from: new Map([[id, rect]]), by: { x: 200 * Math.sin(t / 300), y: 150 * Math.cos(t / 300) } } }));
  },
  "拖一个装着 25 张重卡片的盒子，60%": (ms) => dragBox(ms, false),
  "拖一个装着 25 张重卡片的盒子，60%，盒子和标题栏带内容": (ms) => dragBox(ms, true),
  "平移时 Agent 在同一页面提交 200 个操作": async (ms) => {
    const source = createMemorySource({ document: await build(500) });
    const canvas = createCanvas({ source, types: [card] });
    const view = await open(source.snapshot().document, { initial: { x: 0, y: 0, zoom: 1 } });
    return record(ms, (t, frame) => {
      view.engine.panBy({ x: 6, y: Math.sin(t / 300) * 6 });
      if (frame % 50 !== 20) return;
      const ops: Operation[] = Array.from({ length: 200 }, (_, i) => ({ op: "updateNode", id: `k${i}`, title: `第 ${frame} 版` }));
      const base = source.snapshot().document.version;
      void canvas.submit({ actor: { kind: "agent", id: "a" }, base, ops }).then((result) => {
        if (!result.ok) throw new Error(result.errors[0]?.message);
        setDocument(source.snapshot().document);
      });
    });
  },
  // A control that must come out slow, or frames of DOM content are not being measured at all.
  "对照：大面积模糊的 DOM": async (ms) => {
    close();
    const host = window.document.getElementById("app") as HTMLElement;
    host.innerHTML = Array.from({ length: 12 }, () => '<div style="position:absolute;inset:0;backdrop-filter:blur(60px);background:#fff1"></div>').join("");
    const result = await record(ms, (_, frame) => { host.style.background = frame % 2 ? "linear-gradient(red,blue)" : "linear-gradient(blue,red)"; });
    host.replaceChildren();
    host.style.background = "";
    return result;
  },
  "平移时收到 200 个改动，重卡片": async (ms) => {
    const start = await build(500);
    const view = await open(start, { initial: { x: 0, y: 0, zoom: 1 } });
    // What a host sends after the agent's change: a finished document.
    const versions = [start];
    for (let v = 1; v < 6; v++) {
      const last = versions[v - 1] as CanvasDocument;
      const nodes = { ...last.nodes };
      for (let i = 0; i < 200; i++) nodes[`k${i}`] = { ...(nodes[`k${i}`] as CanvasDocument["nodes"][string]), title: `第 ${v} 版` };
      versions.push({ ...last, version: last.version + 1, nodes });
    }
    return record(ms, (t, frame) => {
      view.engine.panBy({ x: 6, y: Math.sin(t / 300) * 6 });
      if (frame % 40 === 20) setDocument(versions[(frame - 20) / 40 % 6] as CanvasDocument);
    });
  },
};

Object.assign(window, { bench: { scenarios, build, dense, open, close, record, wait, setDocument, measured, handle: () => handle } });
