// Three canvases that a user edits, and an "assistant" that is only a button: no model is called.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { DragEvent } from "react";
import { createRoot } from "react-dom/client";
import type { Actor, Point } from "../../src/core/index.ts";
import { CanvasView, Toolbar, ZoomBar, useControls } from "../../src/react/index.ts";
import type { BoxView, CanvasHandle, Commands } from "../../src/react/index.ts";
import { contentOf } from "./assets.ts";
import { lookOfBox, reveal } from "./boxes.ts";
import { menuFor } from "./menu.ts";
import { Page } from "./parts.tsx";
import { open, samples } from "./store.ts";
import type { Opened, Sample } from "./store.ts";
import { COMMON, GROUPS, types } from "./types.ts";
import { edgeStyles, views } from "./views.tsx";

const me: Actor = { kind: "user", id: "me", name: "我" };
const assistant: Actor = { kind: "agent", id: "assistant", name: "助手" };
const LAST = "agentcanvas-example-open";
const EDGE_NAMES: Record<string, string> = { hint: "参考（虚线）", blocks: "阻塞（红线）" };

/** Something an agent might do. Whoever wants a real one gives a model the same operations. */
async function assist({ canvas }: Opened, { ideas }: Sample, round: number): Promise<string> {
  const idea = ideas[round % ideas.length] as Sample["ideas"][number];
  const document = await canvas.document();
  const result = await canvas.submit({ actor: assistant, base: document.version, ops: idea.ops(document), reason: idea.say });
  return result.ok ? (result.change ? `助手${idea.say}` : "助手看了看，没有可改的") : `助手没有成功：${result.errors[0]?.message}`;
}

/** Shows an object and selects it; one in a collapsed box cannot be seen, so then the box. */
function locate({ engine }: Commands, id: string): void {
  const { nodes, boxes } = engine.scene.document;
  const home = boxes[nodes[id]?.at.box ?? ""];
  const shown = home?.collapsed ? home.id : id;
  engine.select([shown]);
  engine.fit([shown]);
}

/** Files from the desktop become nodes where they are dropped. */
async function drop({ commands }: CanvasHandle, files: File[], at: Point): Promise<void> {
  let { x } = at;
  for (const file of files.slice(0, 10)) {
    const { type, title, data } = await contentOf(file);
    const [id = ""] = await commands.createNode(type, { x, y: at.y }, undefined, { title, data: { ...data } });
    x += (commands.engine.scene.nodes.get(id)?.rect.w ?? 280) + 24;
    if (type === "file" && !data.content) commands.notify(`“${file.name}”超过 200 KB，画布里只记名字和大小`);
  }
  if (files.length > 10) commands.notify("一次最多放 10 个文件，其余的没有放上来");
}

/** Type part of a title, and the canvas goes there. */
function Find() {
  const { commands, document } = useControls();
  const [text, setText] = useState("");
  const all = [...Object.values(document.boxes), ...Object.values(document.nodes)];
  const go = () => {
    const found = text.trim() === "" ? undefined : (all.find(({ title }) => title === text) ?? all.find(({ title }) => title.includes(text.trim())));
    if (!found) {
      if (text.trim() !== "") commands.notify(`没有标题里含“${text.trim()}”的对象`);
      return;
    }
    locate(commands, found.id);
  };
  return (
    <form className="find" onSubmit={(event) => { event.preventDefault(); go(); }}>
      <input value={text} onChange={(event) => setText(event.target.value)} list="titles" placeholder="查找，回车定位" aria-label="按标题查找" />
      <datalist id="titles">{all.map(({ id, title }) => <option key={id} value={title} />)}</datalist>
    </form>
  );
}

function More({ hidden, setHidden, dark, setDark, restart }: { hidden: string[]; setHidden(types: string[]): void; dark: boolean; setDark(dark: boolean): void; restart(): void }) {
  const { commands, document } = useControls();
  const menu = [
    ...Object.entries(EDGE_NAMES).map(([type, name]) => ({
      id: `edges:${type}`, label: `${hidden.includes(type) ? "显示" : "隐藏"}连线：${name}`,
      run: () => setHidden(hidden.includes(type) ? hidden.filter((other) => other !== type) : [...hidden, type]),
    })),
    { id: "theme", label: dark ? "换成浅色" : "换成深色", divided: true, run: () => setDark(!dark) },
    { id: "lock", label: document.readonly ? "取消整张只读" : "整张画布设为只读", run: () => commands.submit([{ op: "updateCanvas", readonly: !document.readonly }]) },
    { id: "restart", label: "重新开始", danger: true, divided: true, run: () => { if (confirm("清掉这张画布上的所有改动，重新开始？")) restart(); } },
  ];
  return <button type="button" aria-haspopup="menu" onClick={(event) => commands.openMenu(event.currentTarget, menu)}>更多 ▾</button>;
}

function Example({ sample, choose, restart }: { sample: Sample; choose(key: string): void; restart(): void }) {
  const [opened] = useState(() => open(sample));
  const { source, canvas } = opened;
  const document = useSyncExternalStore(source.subscribe, () => source.snapshot().document);
  const view = useRef<CanvasHandle>(null);
  const [round, setRound] = useState(0);
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const [hidden, setHidden] = useState<string[]>([]);
  const bar = useRef<HTMLDivElement>(null);
  const [covered, setCovered] = useState(0); // in a narrow window the bar takes several lines
  useLayoutEffect(() => {
    const element = bar.current as HTMLDivElement;
    const measure = () => setCovered(element.offsetTop + element.offsetHeight);
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    measure();
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    opened.warn = (message) => view.current?.notify(message);
    return () => { delete opened.warn; };
  }, [opened]);
  const page = useMemo(() => ({
    locate: (id: string) => { if (view.current) locate(view.current.commands, id); },
    notify: (message: string) => view.current?.notify(message),
  }), []);
  const boxView = useCallback<BoxView>((box, info) => lookOfBox(box, info, (id) => { if (view.current) void reveal(view.current.commands, id); }), []);
  const dropping = {
    onDragOver: (event: DragEvent) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); },
    onDrop: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault(); // or the browser would open the file instead of this page
      const { left, top } = event.currentTarget.getBoundingClientRect();
      const { current } = view;
      if (current && !document.readonly) void drop(current, [...event.dataTransfer.files], current.engine.toCanvas({ x: event.clientX - left, y: event.clientY - top }));
    },
  };
  return (
    <Page value={page}>
      <div className="whole" {...dropping}>
        <CanvasView
          ref={view} document={document} canvas={canvas} actor={me} types={types} views={views} boxView={boxView} edgeStyles={edgeStyles}
          theme={dark ? "dark" : "light"} hiddenEdgeTypes={hidden} inset={{ top: covered, bottom: 40 }}
          menu={(items, context) => (view.current ? menuFor(view.current.commands, items, context) : items)}
        >
          <div ref={bar} className="top">
            <select className="samples" value={sample.key} aria-label="选择示例" onChange={(event) => choose(event.target.value)}>
              {samples.map(({ key, title }) => <option key={key} value={key}>{title}</option>)}
            </select>
            <Toolbar types={COMMON} more={GROUPS}>
              <button type="button" title="只是模拟，没有调用模型" onClick={async () => { setRound(round + 1); view.current?.notify(await assist(opened, sample, round)); }}>让助手改一下</button>
              <More hidden={hidden} setHidden={setHidden} dark={dark} setDark={setDark} restart={() => { opened.restart(); restart(); }} />
            </Toolbar>
            <Find />
          </div>
          <p className="help">点工具栏里的节点就添加；图片和文件可以从桌面直接拖进来。拖空白移动画布，Ctrl 加滚轮缩放，Shift 拖空白框选，右键能改颜色、回答判断。</p>
          <div className="zoom"><ZoomBar /></div>
        </CanvasView>
      </div>
    </Page>
  );
}

function App() {
  const [open_, setOpen] = useState(() => ({ key: localStorage.getItem(LAST) ?? "", times: 0 }));
  const sample = samples.find(({ key }) => key === open_.key) ?? (samples[0] as Sample);
  return (
    <Example
      key={`${sample.key} ${open_.times}`} sample={sample} restart={() => setOpen({ key: sample.key, times: open_.times + 1 })}
      choose={(key) => { localStorage.setItem(LAST, key); setOpen({ key, times: open_.times }); }}
    />
  );
}

createRoot(document.getElementById("app") as HTMLElement).render(<App />);
