// How people see the nodes: components inside cards, and shapes drawn on the canvas.
import { useField } from "../../src/react/index.ts";
import type { BodyProps, DrawShape, EdgeStyle, NodeView } from "../../src/react/index.ts";
import { STATUS, inOrder, sums, total } from "./types.ts";
import type { Budget, Note, Scores, Status, Task, Todo } from "./types.ts";

export const newKey = (): string => `i${Math.random().toString(36).slice(2, 8)}`;
/** Sorts after everything there is. */
const last = (rows: [string, { order: string }][]) => `${rows.at(-1)?.[1].order ?? ""}m`;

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
function TodoBody(props: BodyProps<Todo>) {
  const items = inOrder(props.data.items);
  const add = () => {
    const item = { order: last(items), text: "新事项" };
    void props.update(props.data.items ? { set: { [`items/${newKey()}`]: item } } : { data: { items: { [newKey()]: item } } });
  };
  return (
    <>
      <ul className="todo">{items.map(([id, item]) => <TodoItem key={id} id={id} text={item.text} done={item.done === true} props={props} />)}</ul>
      {!props.readonly && <button type="button" onClick={add}>加一项</button>}
    </>
  );
}

function TaskBody({ node, data, readonly, update }: BodyProps<Task>) {
  const owner = useField("owner", data.owner ?? "", (value) => update({ data: { owner: value } }));
  const due = useField("due", data.due ?? "", (value) => update({ data: { due: value } }));
  const text = useField("text", data.text ?? "", (value) => update({ data: { text: value } }));
  const status = data.status ?? "todo";
  return (
    <div className="task" data-status={status}>
      <select value={status} disabled={readonly} aria-label={`${node.title}的状态`} onChange={(e) => void update({ data: { status: e.target.value } })}>
        {(Object.keys(STATUS) as Status[]).map((key) => <option key={key} value={key}>{STATUS[key]}</option>)}
      </select>
      <input {...due} type="date" readOnly={readonly} aria-label="截止日期" />
      <input {...owner} readOnly={readonly} aria-label="负责人" placeholder="谁负责" />
      <input {...text} readOnly={readonly} aria-label="说明" placeholder="说明" className="wide" />
    </div>
  );
}

function ScoresBody({ data, readonly, update }: BodyProps<Scores>) {
  const rows = inOrder(data.rows);
  const best = Math.max(...rows.map(([, row]) => total(row)));
  return (
    <table className="table">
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

function Amount({ name, label, value, props: { readonly, update } }: { name: string; label: string; value: number; props: BodyProps<Budget> }) {
  // What is no number is sent as it is: the check says so, and the field keeps it.
  const field = useField(name, String(value), (text) => update({ set: { [name]: text.trim() === "" || Number.isNaN(Number(text)) ? text : Number(text) } }));
  return <input {...field} inputMode="decimal" readOnly={readonly} aria-label={label} className="amount" />;
}
function BudgetRow({ id, name, plan, spent, props }: { id: string; name: string; plan: number; spent: number; props: BodyProps<Budget> }) {
  const field = useField(id, name, (value) => props.update({ set: { [`rows/${id}/name`]: value } }));
  return (
    <tr data-item-id={id}>
      <td><input {...field} readOnly={props.readonly} aria-label="项目" /></td>
      <td><Amount name={`rows/${id}/plan`} label={`${name}，计划`} value={plan} props={props} /></td>
      <td><Amount name={`rows/${id}/spent`} label={`${name}，已花`} value={spent} props={props} /></td>
    </tr>
  );
}
function BudgetBody(props: BodyProps<Budget>) {
  const { data, readonly, update } = props;
  const rows = inOrder(data.rows);
  const { plan, spent } = sums(data);
  const add = () => {
    const row = { order: last(rows), name: "新项目", plan: 0 };
    void update(data.rows ? { set: { [`rows/${newKey()}`]: row } } : { data: { rows: { [newKey()]: row } } });
  };
  return (
    <>
      <table className="table">
        <thead><tr><th>项目</th><th>计划</th><th>已花</th></tr></thead>
        <tbody>{rows.map(([id, row]) => <BudgetRow key={id} id={id} name={row.name} plan={row.plan} spent={row.spent ?? 0} props={props} />)}</tbody>
      </table>
      <div className="sum">
        {!readonly && <button type="button" onClick={add}>加一项</button>}
        <span data-over={data.limit !== undefined && plan > data.limit ? "" : undefined}>计划 {plan}，已花 {spent}，上限 {data.limit ?? "未定"}</span>
      </div>
    </>
  );
}

const drawGate: DrawShape = (pen, { node, w, h }) => {
  pen.polygon({ points: [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], fill: "status", stroke: "accent" });
  pen.text({ text: node.title, x: w / 4, y: h / 4, w: w / 2, h: h / 2, bold: true });
};

const drawChart: DrawShape = (pen, { node, computed, w, h }) => {
  pen.rect({ x: 0, y: 0, w, h, radius: 8, fill: "card", stroke: "cardBorder" });
  pen.text({ text: node.title, x: 12, y: 8, w: w - 24, h: 20, bold: true, align: "start" });
  const rows = ((computed?.["rows"] ?? []) as { name: string; plan: number; spent: number }[]).slice(0, 12);
  if (rows.length === 0) {
    pen.text({ text: "从预算表拉一条线过来，这里就会画出花费", x: 20, y: 40, w: w - 40, h: h - 60, color: "muted" });
    return;
  }
  const most = Math.max(1, ...rows.flatMap(({ plan, spent }) => [plan, spent]));
  const [top, bottom, step] = [54, h - 46, (w - 24) / rows.length];
  pen.text({ text: "浅色：计划　深色：已花", x: 12, y: 28, w: w - 24, h: 18, size: 12, color: "muted", align: "start" });
  rows.forEach(({ name, plan, spent }, i) => {
    const x = 12 + i * step;
    const bar = (value: number, left: number, fill: "status" | "accent" | "edge") => {
      const tall = ((bottom - top) * value) / most;
      if (tall > 0) pen.rect({ x: x + left * step, y: bottom - tall, w: 0.34 * step, h: tall, radius: 2, fill, ...(fill === "status" && { stroke: "edge", width: 1 }) });
    };
    bar(plan, 0.14, "status");
    bar(spent, 0.52, "accent");
    pen.text({ text: name, x: x + 2, y: bottom + 4, w: step - 4, h: 36, size: 11, color: "muted" });
  });
  pen.line({ points: [[12, bottom], [w - 12, bottom]], stroke: "edge", width: 1 });
};

const STATUS_COLOR: Record<Status, string> = { done: "#3f9d63", doing: "accent", blocked: "#d0613a", todo: "grid" };
const drawProgress: DrawShape = (pen, { node, computed, w, h }) => {
  const count = (computed ?? {}) as Partial<Record<Status | "items" | "ticked", number>>;
  const parts = (["done", "doing", "blocked", "todo"] as const).map((status) => [status, count[status] ?? 0] as const);
  const all = parts.reduce((sum, [, n]) => sum + n, 0);
  pen.rect({ x: 0, y: 0, w, h, radius: 8, fill: "card", stroke: "cardBorder" });
  pen.text({ text: node.title, x: 12, y: 10, w: w - 24, h: 20, bold: true, align: "start" });
  let x = 12;
  for (const [status, n] of parts) {
    if (n === 0) continue;
    const wide = ((w - 24) * n) / all;
    pen.rect({ x, y: 40, w: Math.max(1, wide - 2), h: 14, radius: 3, fill: STATUS_COLOR[status] });
    x += wide;
  }
  pen.text({ text: parts.map(([status, n]) => `${STATUS[status]} ${n}`).join("　"), x: 12, y: 62, w: w - 24, h: 20, size: 12, color: "muted", align: "start" });
  pen.text({ text: `任务完成 ${count.done ?? 0}/${all}，清单勾了 ${count.ticked ?? 0}/${count.items ?? 0}`, x: 12, y: 86, w: w - 24, h: h - 98, align: "start" });
};

export const views: Record<string, NodeView> = {
  note: { Body: NoteBody }, todo: { Body: TodoBody }, task: { Body: TaskBody }, scores: { Body: ScoresBody }, budget: { Body: BudgetBody },
  gate: { draw: drawGate }, chart: { draw: drawChart }, progress: { draw: drawProgress },
};
export const edgeStyles: Record<string, EdgeStyle> = { hint: { dashed: true, color: "#c07a2c" }, blocks: { color: "#d0613a", width: 2.5 } };
