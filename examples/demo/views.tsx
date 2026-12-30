// How people see the nodes: components inside cards, and shapes drawn on the canvas.
import { useField } from "../../src/react/index.ts";
import type { BodyProps, DrawShape, EdgeStyle, NodeView } from "../../src/react/index.ts";
import { MindBody } from "./mindmap.tsx";
import { Drop, NumberField, TextField, last, newKey } from "./parts.tsx";
import { COLORS, STATUS, STATUS_COLOR, inOrder, sums, total } from "./types.ts";
import type { Budget, Gate, Note, Person, Scores, Status, Task, Todo } from "./types.ts";
import { FileBody, ImageBody, LinkBody, MapBody, MetricBody, PersonBody, TableBody, VoteBody, drawTimeline } from "./views-more.tsx";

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
      <Drop what={text} paths={[`items/${id}`]} props={{ readonly, update }} />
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

/** Beside the title, where it does not scroll away. */
function TaskHeader({ node, data: { status }, readonly, update }: BodyProps<Task>) {
  const done = status === "done";
  return (
    <button type="button" className="tick" disabled={readonly} aria-pressed={done} title={done ? "还没完成" : "标为完成"} aria-label={`${node.title}：${done ? "还没完成" : "标为完成"}`}
      onClick={() => void update({ data: { status: done ? "doing" : "done" } })}
    >✓</button>
  );
}

function ScoresBody(props: BodyProps<Scores>) {
  const { data, readonly, update } = props;
  const rows = inOrder(data.rows);
  const best = Math.max(...rows.map(([, row]) => total(row)));
  const add = () => {
    const row = { order: last(rows), name: "新方案" };
    void update(data.rows ? { set: { [`rows/${newKey()}`]: row } } : { data: { rows: { [newKey()]: row } } });
  };
  return (
    <>
      <table className="table">
        <thead><tr><th>方案</th><th>时间</th><th>花费</th><th>有趣</th><th>合计</th>{!readonly && <th className="end" />}</tr></thead>
        <tbody>
          {rows.map(([id, row]) => (
            <tr key={id} data-item-id={id}>
              <td><TextField path={`rows/${id}/name`} label="方案" value={row.name} props={props} /></td>
              {(["time", "cost", "fun"] as const).map((key) => (
                <td key={key}>
                  <select value={row[key] ?? ""} disabled={readonly} aria-label={`${row.name}的分数`} onChange={(e) => void update({ set: { [`rows/${id}/${key}`]: Number(e.target.value) } })}>
                    <option value="" disabled>—</option>
                    {[0, 1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}
                  </select>
                </td>
              ))}
              <td><b data-best={total(row) === best ? "" : undefined}>{total(row)}</b></td>
              {!readonly && <td className="end"><Drop what={row.name} paths={[`rows/${id}`]} props={props} /></td>}
            </tr>
          ))}
        </tbody>
      </table>
      {!readonly && <div className="line"><button type="button" onClick={add}>加一个方案</button></div>}
    </>
  );
}

function BudgetRow({ id, name, plan, spent, props }: { id: string; name: string; plan: number; spent: number; props: BodyProps<Budget> }) {
  return (
    <tr data-item-id={id}>
      <td><TextField path={`rows/${id}/name`} label="项目" value={name} props={props} /></td>
      <td><NumberField path={`rows/${id}/plan`} label={`${name}，计划`} value={plan} props={props} /></td>
      <td><NumberField path={`rows/${id}/spent`} label={`${name}，已花`} value={spent} props={props} /></td>
      {!props.readonly && <td className="end"><Drop what={name} paths={[`rows/${id}`]} props={props} /></td>}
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
        <thead><tr><th>项目</th><th>计划</th><th>已花</th>{!readonly && <th className="end" />}</tr></thead>
        <tbody>{rows.map(([id, row]) => <BudgetRow key={id} id={id} name={row.name} plan={row.plan} spent={row.spent ?? 0} props={props} />)}</tbody>
      </table>
      <div className="sum">
        {!readonly && <button type="button" onClick={add}>加一项</button>}
        <span data-over={data.limit !== undefined && plan > data.limit ? "" : undefined}>计划 {plan}，已花 {spent}，上限 <NumberField path="limit" label="预算上限" value={data.limit} optional props={props} /></span>
      </div>
    </>
  );
}

const drawGate: DrawShape<Gate> = (pen, { node, data: { answer }, w, h }) => {
  const color = answer && (answer === "yes" ? "#3f9d63" : "#d0613a");
  pen.polygon({ points: [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], fill: "status", stroke: color ?? "accent", ...(color && { width: 2.5 }) });
  pen.text({ text: node.title, x: w / 5, y: h * 0.24, w: w * 0.6, h: h * 0.36, bold: true });
  pen.text({ text: answer ? (answer === "yes" ? "✓ 是" : "✗ 否") : "右键选是或否", x: w / 4, y: h * 0.6, w: w / 2, h: 20, size: answer ? 14 : 11, bold: answer !== undefined, color: color ?? "muted" });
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
    pen.rect({ x, y: 40, w: Math.max(1, wide - 2), h: 14, radius: 3, fill: STATUS_COLOR[status] ?? "grid" });
    x += wide;
  }
  pen.text({ text: parts.map(([status, n]) => `${STATUS[status]} ${n}`).join("　"), x: 12, y: 62, w: w - 24, h: 20, size: 12, color: "muted", align: "start" });
  pen.text({ text: `任务完成 ${count.done ?? 0}/${all}，清单勾了 ${count.ticked ?? 0}/${count.items ?? 0}`, x: 12, y: 86, w: w - 24, h: h - 98, align: "start" });
};

const tintOfTask = ({ status = "todo" }: Task) => STATUS_COLOR[status];
export const views: Record<string, NodeView> = {
  note: { Body: NoteBody, tint: ({ color = "yellow" }: Note) => COLORS[color].value }, todo: { Body: TodoBody }, task: { Body: TaskBody, Header: TaskHeader, tint: tintOfTask, border: ({ status }: Task) => (status === "blocked" ? STATUS_COLOR.blocked : undefined) },
  image: { Body: ImageBody }, file: { Body: FileBody }, link: { Body: LinkBody }, table: { Body: TableBody }, map: { Body: MapBody }, mindmap: { Body: MindBody },
  person: { Body: PersonBody, tint: ({ color = "blue" }: Person) => COLORS[color].value }, timeline: { draw: drawTimeline },
  vote: { Body: VoteBody }, scores: { Body: ScoresBody }, gate: { draw: drawGate },
  budget: { Body: BudgetBody, border: (data: Budget) => (data.limit !== undefined && sums(data).plan > data.limit ? "#d0613a" : undefined) }, metric: { Body: MetricBody }, chart: { draw: drawChart }, progress: { draw: drawProgress },
};
/** `active` and `inactive`: the ways out of a question that has been answered. */
export const edgeStyles: Record<string, EdgeStyle> = {
  hint: { dashed: true, color: "#c07a2c" }, blocks: { color: "#d0613a", width: 2.5 }, active: { color: "#3f9d63", width: 3 }, inactive: { color: "#8d98ac77", dashed: true },
};
