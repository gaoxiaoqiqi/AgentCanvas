// A small plan that a user edits, and an "assistant" that is only a button: no model is called.
import { useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { createCanvas, createMemorySource, openDocument } from "../../src/core/index.ts";
import type { Actor, CanvasDocument, Operation } from "../../src/core/index.ts";
import { CanvasView, ZoomBar, useField } from "../../src/react/index.ts";
import type { BodyProps, CanvasHandle, DrawShape } from "../../src/react/index.ts";
import { inOrder, start, total, types } from "./plan.ts";
import type { Note, Scores, Todo } from "./plan.ts";

const KEY = "agentcanvas-example";
const me: Actor = { kind: "user", id: "me", name: "我" };
const assistant: Actor = { kind: "agent", id: "assistant", name: "助手" };

function saved(): CanvasDocument {
  try {
    const text = localStorage.getItem(KEY);
    if (text) return openDocument(JSON.parse(text));
  } catch (error) {
    console.warn("存下来的画布打不开，重新开始", error);
  }
  return start();
}
const source = createMemorySource({ document: saved() });
const canvas = createCanvas({
  source, types,
  canConnect: ({ to }, document) => (document.nodes[to.id]?.type === "todo" && to.item === undefined && document.nodes[to.id]?.readonly
    ? { allow: false, reason: "这张清单不接受连线" } : true),
});
const current = () => source.snapshot().document;
let saving: ReturnType<typeof setTimeout> | undefined;
source.subscribe(() => {
  clearTimeout(saving);
  saving = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(current())), 300);
});

function NoteBody({ data, readonly, update }: BodyProps<Note>) {
  const field = useField("text", data.text ?? "", (text) => update({ data: { text } }));
  return <textarea {...field} readOnly={readonly} aria-label="便签内容" placeholder="写点什么" className="note" />;
}

function TodoItem({ id, text, done, props: { readonly, update } }: { id: string; text: string; done: boolean; props: BodyProps<Todo> }) {
  const field = useField(id, text, (value) => update({ set: { [`items/${id}/text`]: value } }));
  return (
    <li data-item-id={id}>
      <input type="checkbox" checked={done} disabled={readonly} aria-label={`完成：${text}`} onChange={(e) => void update({ set: { [`items/${id}/done`]: e.target.checked } })} />
      <input {...field} readOnly={readonly} aria-label="事项" />
      {!readonly && <button type="button" aria-label={`删除：${text}`} onClick={() => void update({ unset: [`items/${id}`] })}>×</button>}
    </li>
  );
}
const newKey = () => `i${Math.random().toString(36).slice(2, 8)}`;
function TodoBody(props: BodyProps<Todo>) {
  const items = inOrder(props.data.items);
  const add = () => {
    const last = items.at(-1)?.[1].order ?? "";
    const item = { order: `${last}m`, text: "新事项" };
    void props.update(props.data.items ? { set: { [`items/${newKey()}`]: item } } : { data: { items: { [newKey()]: item } } });
  };
  return (
    <>
      <ul className="todo">{items.map(([id, item]) => <TodoItem key={id} id={id} text={item.text} done={item.done === true} props={props} />)}</ul>
      {!props.readonly && <button type="button" onClick={add}>加一项</button>}
    </>
  );
}

function ScoresBody({ data, readonly, update }: BodyProps<Scores>) {
  const rows = inOrder(data.rows);
  const best = Math.max(...rows.map(([, row]) => total(row)));
  return (
    <table className="scores">
      <thead><tr><th>方案</th><th>时间</th><th>花费</th><th>有趣</th><th>合计</th></tr></thead>
      <tbody>
        {rows.map(([id, row]) => (
          <tr key={id} data-item-id={id}>
            <td>{row.name}</td>
            {(["time", "cost", "fun"] as const).map((key) => (
              <td key={key}>
                <select value={row[key] ?? ""} disabled={readonly} aria-label={`${row.name}的分数`} onChange={(e) => void update({ set: { [`rows/${id}/${key}`]: Number(e.target.value) } })}>
                  <option value="" disabled>—</option>
                  {[0, 1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}
                </select>
              </td>
            ))}
            <td><b data-best={total(row) === best ? "" : undefined}>{total(row)}</b></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
const drawGate: DrawShape = (pen, { node, w, h }) => {
  pen.polygon({ points: [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], fill: "status", stroke: "accent" });
  pen.text({ text: node.title, x: w / 4, y: h / 4, w: w / 2, h: h / 2, bold: true });
};
const views = { note: { Body: NoteBody }, todo: { Body: TodoBody }, scores: { Body: ScoresBody }, gate: { draw: drawGate } };
const edgeStyles = { hint: { dashed: true, color: "#c07a2c" } };

/** Something an agent might do. Whoever wants a real one gives a model the same operations. */
async function assist(round: number): Promise<string> {
  const { document } = { document: await canvas.document() };
  const near = document.nodes["options"] ? "options" : Object.keys(document.nodes)[0];
  const ideas: { say: string; ops: Operation[] }[] = [
    { say: "补充了一条天气提醒", ops: [{ op: "addNode", type: "note", title: "助手：天气", data: { text: "周六午后可能有雷阵雨，建议上午出发" }, ...(near && { place: { below: near } }) }] },
    { say: "给打分表加了一个去处", ops: near === "options" ? [{ op: "updateNode", id: "options", set: { [`rows/${newKey()}`]: { order: `c${round}`, name: "植物园", time: 4, cost: 4, fun: 3 } } }] : [] },
    { say: "整理了位置", ops: [{ op: "arrange" }] },
  ];
  const idea = ideas[round % ideas.length] as { say: string; ops: Operation[] };
  const result = await canvas.submit({ actor: assistant, base: document.version, ops: idea.ops, reason: idea.say });
  return result.ok ? (result.change ? `助手${idea.say}` : "助手没有可改的") : `助手没有成功：${result.errors[0]?.message}`;
}

function App() {
  const document = useSyncExternalStore(source.subscribe, current);
  const view = useRef<CanvasHandle>(null);
  const [round, setRound] = useState(0);
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const [hints, setHints] = useState(true);
  return (
    <CanvasView
      ref={view} document={document} canvas={canvas} actor={me} types={types} views={views} edgeStyles={edgeStyles}
      theme={dark ? "dark" : "light"} hiddenEdgeTypes={hints ? NOTHING : HINTS}
    >
      <div className="bar">
        <b>{document.title}</b>
        <button type="button" onClick={async () => { setRound(round + 1); view.current?.notify(await assist(round)); }}>让助手改一下</button>
        <button type="button" onClick={() => void view.current?.commands.undo()}>撤销我的上一步</button>
        <button type="button" onClick={() => setHints(!hints)}>{hints ? "隐藏" : "显示"}虚线</button>
        <button type="button" onClick={() => setDark(!dark)}>{dark ? "浅色" : "深色"}</button>
        <button type="button" onClick={() => { if (confirm("清掉所有改动，重新开始？")) { clearTimeout(saving); localStorage.removeItem(KEY); location.reload(); } }}>重新开始</button>
      </div>
      <p className="help">拖空白移动，滚轮上下移动，Ctrl 加滚轮缩放。拖标题栏移动卡片，从卡片边上的圆点拉出连线，Shift 拖空白框选，右键看更多。</p>
      <div className="zoom"><ZoomBar /></div>
    </CanvasView>
  );
}
const NOTHING: string[] = [];
const HINTS = ["hint"];

createRoot(document.getElementById("app") as HTMLElement).render(<App />);
