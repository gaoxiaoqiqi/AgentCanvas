// Pictures, files, links, people, votes, numbers, tables and maps.
import { useContext, useState } from "react";
import type { ReactNode } from "react";
import { useField } from "../../src/react/index.ts";
import type { BodyProps, DrawShape } from "../../src/react/index.ts";
import { shrink, stored } from "./assets.ts";
import { Drop, NumberField, Page, Pick, TextField, last, newKey } from "./parts.tsx";
import { COLORS, STATUS, STATUS_COLOR, fileSize, inOrder, isPicture, tally, tasksOf, textOf, webAddress } from "./types.ts";
import type { Image, Link, Metric, Person, Place, Places, Status, StoredFile, Table, Vote } from "./types.ts";

export function ImageBody(props: BodyProps<Image>) {
  const { node, data, readonly, update } = props;
  const { notify } = useContext(Page);
  const [broken, setBroken] = useState<string>();
  const src = data.src && isPicture(data.src) ? data.src : undefined;
  const pick = async (file: File) => {
    const next = await shrink(file).catch(() => undefined);
    if (next) await update({ data: { ...next }, ...(node.title === "图片" && { title: file.name.replace(/\.[^.]+$/, "") || "图片" }) });
    else notify(`浏览器打不开“${file.name}”，换成 JPG 或 PNG 再试`);
  };
  return (
    <div className="picture">
      {src && broken !== src
        ? <img src={src} alt={data.caption || node.title} draggable={false} referrerPolicy="no-referrer" style={data.ratio ? { aspectRatio: 1 / data.ratio } : undefined} onError={() => setBroken(src)} />
        : <div className="nothing">{data.src ? "这张图片打不开" : "还没有图片"}</div>}
      {!data.src && !readonly && <TextField path="src" label="图片地址" value="" placeholder="粘贴 https 地址" props={props} />}
      <div className="line">
        <TextField path="caption" label="图片说明" value={data.caption ?? ""} placeholder={readonly ? "" : "写一句说明"} props={props} />
        {!readonly && <Pick accept="image/*" onPick={pick}>{data.src ? "换一张" : "选择图片"}</Pick>}
      </div>
    </div>
  );
}

export function FileBody({ data, readonly, update }: BodyProps<StoredFile>) {
  const { notify } = useContext(Page);
  const inside = textOf(data);
  const extension = /\.([a-z0-9]{1,5})$/i.exec(data.name ?? "")?.[1]?.toUpperCase() ?? "?";
  const pick = async (file: File) => {
    const next = await stored(file);
    if (await update({ data: { ...next }, ...(!next.content && data.content && { unset: ["content"] }) }) && !next.content) notify("这个文件超过 200 KB，画布里只记名字和大小");
  };
  return (
    <div className="file">
      {data.name ? (
        <div className="line">
          <span className="paper">{extension}</span>
          <span className="name" title={data.name}>{data.name}<small>{fileSize(data.size ?? 0)}{data.content ? "" : "，内容不在画布里"}</small></span>
        </div>
      ) : <div className="nothing">还没有文件</div>}
      {inside !== undefined && <pre data-keep-scroll>{inside.slice(0, 4000)}</pre>}
      <div className="line">
        {data.content?.startsWith("data:") && <a href={data.content} download={data.name}>下载</a>}
        {!readonly && <Pick onPick={pick}>{data.name ? "换一个" : "选择文件"}</Pick>}
      </div>
    </div>
  );
}

export function LinkBody(props: BodyProps<Link>) {
  const { data, readonly, update } = props;
  const address = webAddress(data.url);
  // People leave out the beginning of an address.
  const field = useField("url", data.url, (text) => update({ data: { url: webAddress(text.trim()) || text.trim() === "" ? text.trim() : `https://${text.trim()}` } }));
  return (
    <div className="link">
      <TextField path="text" label="链接说明" value={data.text ?? ""} placeholder="这是什么" props={props} />
      <input {...field} readOnly={readonly} aria-label="网址" className="muted" />
      {address ? <a href={address.href} target="_blank" rel="noopener noreferrer">打开 {address.host} ↗</a> : <span className="wrong">网址打不开，检查一下</span>}
    </div>
  );
}

export function PersonBody(props: BodyProps<Person>) {
  const { node, data, computed, readonly } = props;
  const { locate } = useContext(Page);
  const tasks = tasksOf(computed);
  return (
    <div className="person">
      <div className="line">
        <span className="face" style={{ background: COLORS[data.color ?? "blue"].value }}>{[...node.title][0]}</span>
        <TextField path="role" label="职责" value={data.role ?? ""} placeholder={readonly ? "" : "负责什么"} props={props} />
      </div>
      {tasks.length === 0 && <div className="muted">还没有任务。把任务的负责人写成“{node.title}”，就会列在这里</div>}
      {tasks.map(({ id, title, status }) => (
        <button key={id} type="button" className="row" title="在画布上找到它" onClick={() => locate(id)}>
          <Dot status={status} />{title}<small>{STATUS[status]}</small>
        </button>
      ))}
    </div>
  );
}
const Dot = ({ status }: { status: Status }): ReactNode => <i className="dot" style={{ background: STATUS_COLOR[status] ?? "var(--ac-edge)" }} />;

/** Whoever looks at the page votes as this one. */
const ME = "me";
export function VoteBody(props: BodyProps<Vote>) {
  const { data, readonly, update } = props;
  const rows = tally(data);
  const all = Object.keys(data.votes).length;
  return (
    <div className="vote">
      {rows.map(([id, label, count]) => {
        const [mine, part] = [data.votes[ME] === id, all === 0 ? 0 : Math.round((100 * count) / all)];
        return (
          <div key={id} data-item-id={id} className="option" style={{ backgroundSize: `${part}% 100%` }}>
            <button
              type="button" className="tick" aria-pressed={mine} aria-label={`投给：${label}`} disabled={readonly}
              onClick={() => void update(mine ? { unset: [`votes/${ME}`] } : { set: { [`votes/${ME}`]: id } })}
            >{mine ? "✓" : ""}</button>
            <TextField path={`options/${id}/text`} label="选项" value={label} props={props} />
            <span>{count} 票</span>
            {rows.length > 1 && <Drop what={label} paths={[`options/${id}`, ...Object.keys(data.votes).filter((who) => data.votes[who] === id).map((who) => `votes/${who}`)]} props={props} />}
          </div>
        );
      })}
      <div className="sum">
        {!readonly && <button type="button" onClick={() => void update({ set: { [`options/${newKey()}`]: { order: last(inOrder(data.options)), text: "新选项" } } })}>加一项</button>}
        <span>{all} 人投了{data.votes[ME] ? "，再点一次可以取消" : ""}</span>
      </div>
    </div>
  );
}

export function MetricBody(props: BodyProps<Metric>) {
  const { data: { value, goal, unit = "" }, readonly, update } = props;
  const part = goal ? Math.max(0, Math.min(1, value / goal)) : undefined;
  const step = (by: number) => void update({ set: { value: Math.round((value + by) * 1000) / 1000 } });
  return (
    <div className="metric">
      <div className="line">
        {!readonly && <button type="button" aria-label="减一" onClick={() => step(-1)}>−</button>}
        <NumberField path="value" label="现在的数" value={value} className="big" props={props} />
        <TextField path="unit" label="单位" value={unit} placeholder="单位" className="unit" props={props} />
        {!readonly && <button type="button" aria-label="加一" onClick={() => step(1)}>+</button>}
      </div>
      {part !== undefined && <div className="bar"><i style={{ width: `${part * 100}%`, ...(part === 1 && { background: STATUS_COLOR.done }) }} /></div>}
      <div className="line muted">目标 <NumberField path="goal" label="目标" value={goal} optional props={props} />{part !== undefined && <span>{Math.round((100 * value) / (goal as number))}%</span>}</div>
    </div>
  );
}

export function TableBody(props: BodyProps<Table>) {
  const { data, readonly, update } = props;
  const [columns, rows] = [inOrder(data.columns), inOrder(data.rows)];
  return (
    <>
      <div className="wide-table" data-keep-scroll>
        <table className="table free">
          <thead>
            <tr>
              {columns.map(([id, { name }]) => (
                <th key={id}>
                  <div className="line">
                    <TextField path={`columns/${id}/name`} label="列名" value={name} props={props} />
                    {columns.length > 1 && <Drop what={`${name}这一列`} paths={[`columns/${id}`, ...rows.filter(([, row]) => Object.hasOwn(row.cells, id)).map(([row]) => `rows/${row}/cells/${id}`)]} props={props} />}
                  </div>
                </th>
              ))}
              {!readonly && <th className="end" />}
            </tr>
          </thead>
          <tbody>
            {rows.map(([row, { cells }], i) => (
              <tr key={row} data-item-id={row}>
                {columns.map(([id, { name }]) => <td key={id}><TextField path={`rows/${row}/cells/${id}`} label={`第 ${i + 1} 行，${name}`} value={cells[id] ?? ""} props={props} /></td>)}
                {!readonly && <td className="end"><Drop what={`第 ${i + 1} 行`} paths={[`rows/${row}`]} props={props} /></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!readonly && (
        <div className="line">
          <button type="button" onClick={() => void update({ set: { [`rows/${newKey()}`]: { order: last(rows), cells: {} } } })}>加一行</button>
          <button type="button" onClick={() => void update({ set: { [`columns/${newKey()}`]: { order: last(columns), name: "新列" } } })}>加一列</button>
        </div>
      )}
    </>
  );
}

/** Maps for which somebody has asked for the real one; cards come and go. */
const loaded = new Set<string>();
const [WIDE, HIGH] = [400, 170];

export function MapBody(props: BodyProps<Places>) {
  const { node, data, readonly, update } = props;
  const [, again] = useState(0);
  const [chosen, setChosen] = useState<string>();
  const places = inOrder(data.places);
  const [, focus] = places.find(([id]) => id === chosen) ?? places[0] ?? [];
  const view = area(places.map(([, place]) => place));
  const real = loaded.has(node.id) && focus !== undefined;
  const embed = `https://www.openstreetmap.org/export/embed.html?${new URLSearchParams({ bbox: [view.west, view.south, view.east, view.north].map((n) => n.toFixed(5)).join(), layer: "mapnik", ...(focus && { marker: `${focus.lat},${focus.lon}` }) })}`;
  const add = () => {
    const spot = { name: "新地点", lat: round((view.north + view.south) / 2), lon: round((view.west + view.east) / 2) };
    void update({ set: { [`places/${newKey()}`]: { order: last(places), ...spot } } });
  };
  return (
    <div className="map">
      <div>
        {real
          ? <iframe title={`${node.title}，OpenStreetMap`} src={embed} loading="lazy" referrerPolicy="no-referrer-when-downgrade" sandbox="allow-scripts allow-same-origin" tabIndex={-1} />
          : <Sketch places={places} view={view} chosen={focus} choose={setChosen} />}
        <div className="line">
          <button type="button" disabled={!focus} title={real ? undefined : "会连接 openstreetmap.org"} onClick={() => { if (real) loaded.delete(node.id); else loaded.add(node.id); again((n) => n + 1); }}>{real ? "换回示意图" : "加载真实地图"}</button>
          {!readonly && <button type="button" onClick={add}>加地点</button>}
          {focus && <a href={`https://www.openstreetmap.org/?mlat=${focus.lat}&mlon=${focus.lon}#map=15/${focus.lat}/${focus.lon}`} target="_blank" rel="noopener noreferrer">新窗口 ↗</a>}
        </div>
      </div>
      <div className="places">{places.map(([id, place], i) => <PlaceRow key={id} id={id} number={i + 1} place={place} on={place === focus} choose={() => setChosen(id)} props={props} />)}</div>
    </div>
  );
}

function PlaceRow({ id, number, place, on, choose, props }: { id: string; number: number; place: Place; on: boolean; choose(): void; props: BodyProps<Places> }) {
  const { notify } = useContext(Page);
  const field = useField(`${id} spot`, `${place.lat}, ${place.lon}`, (text) => {
    const [, lat, lon] = /^\s*(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text) ?? [];
    if (lat !== undefined && lon !== undefined) return props.update({ set: { [`places/${id}/lat`]: Number(lat), [`places/${id}/lon`]: Number(lon) } });
    notify("位置写成“纬度, 经度”，例如 39.925, 116.396");
    return false;
  });
  return (
    <div className="line place" data-item-id={id}>
      <button type="button" className="pin" aria-pressed={on} aria-label={`看：${place.name}`} onClick={choose}>{number}</button>
      <TextField path={`places/${id}/name`} label="地点名" value={place.name} props={props} />
      <input {...field} readOnly={props.readonly} aria-label={`${place.name}的纬度和经度`} className="muted" />
      <Drop what={place.name} paths={[`places/${id}`]} props={props} />
    </div>
  );
}

const round = (degrees: number) => Math.round(degrees * 10000) / 10000;

/** A piece of the earth that shows all places, in the proportions of the picture. */
function area(places: readonly Place[]) {
  const [lats, lons] = [places.map(({ lat }) => lat), places.map(({ lon }) => lon)];
  const range = (values: number[]) => (values.length === 0 ? [0, 0] as const : [Math.min(...values), Math.max(...values)] as const);
  const [[south, north], [west, east]] = [range(lats), range(lons)];
  const [lat, lon] = [(south + north) / 2, (west + east) / 2];
  const narrow = Math.cos((lat * Math.PI) / 180); // a degree of longitude is shorter than one of latitude
  const high = Math.max(0.004, (north - south) * 1.9, ((east - west) * narrow * 1.35 * HIGH) / WIDE);
  const wide = (high * WIDE) / HIGH / narrow;
  return { south: lat - high / 2, north: lat + high / 2, west: lon - wide / 2, east: lon + wide / 2, km: high * 111.2 };
}

/** Where the places lie to each other, without asking anybody for a map. */
function Sketch({ places, view, chosen, choose }: { places: [string, Place][]; view: ReturnType<typeof area>; chosen: Place | undefined; choose(id: string): void }) {
  const perKm = HIGH / view.km;
  const bar = [2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1].find((km) => km * perKm <= 110) ?? 0.1;
  const step = bar * perKm < 40 ? 2 * bar * perKm : bar * perKm;
  const lines = (length: number) => Array.from({ length: Math.min(60, Math.floor(length / step)) }, (_, i) => (i + 1) * step);
  const spots = places.map(([, { lat, lon }]) => [((lon - view.west) / (view.east - view.west)) * WIDE, ((view.north - lat) / (view.north - view.south)) * HIGH] as const);
  return (
    <svg viewBox={`0 0 ${WIDE} ${HIGH}`} role="img" aria-label={`示意图：${places.map(([, { name }]) => name).join("、")}`}>
      <rect width={WIDE} height={HIGH} rx="6" className="ground" />
      {lines(WIDE).map((x) => <path key={`x${x}`} d={`M${x} 0V${HIGH}`} className="grid" />)}
      {lines(HIGH).map((y) => <path key={`y${y}`} d={`M0 ${y}H${WIDE}`} className="grid" />)}
      {places.map(([id, place], i) => {
        const [x, y] = spots[i] as readonly [number, number];
        const close = spots.slice(0, i).some(([left, top]) => Math.abs(left - x) < 80 && Math.abs(top - y) < 16);
        return (
          <g key={id} transform={`translate(${x} ${y})`} data-on={place === chosen ? "" : undefined} onClick={() => choose(id)}>
            <path d="M0 0C-3-7-9-10-9-17A9 9 0 0 1 9-17C9-10 3-7 0 0Z" />
            <text y="-13.5" className="number">{i + 1}</text>
            <text y={close ? -31 : 13}>{place.name}</text>
          </g>
        );
      })}
      <path d={`M12 ${HIGH - 10}v4h${bar * perKm}v-4`} className="scale" />
      <text x={18 + bar * perKm} y={HIGH - 5} className="far">{bar < 1 ? `${bar * 1000} 米` : `${bar} 公里`}</text>
    </svg>
  );
}

const MOST = 24;
export const drawTimeline: DrawShape = (pen, { node, computed, w, h }) => {
  pen.rect({ x: 0, y: 0, w, h, radius: 8, fill: "card", stroke: "cardBorder" });
  pen.text({ text: node.title, x: 12, y: 8, w: w - 24, h: 20, bold: true, align: "start" });
  const all = (computed?.["tasks"] ?? []) as { title: string; due: string; status: Status; owner: string }[];
  if (all.length === 0) {
    pen.text({ text: "从任务，或者装着任务的盒子拉一条线过来，这里就按日期排开", x: 20, y: 40, w: w - 40, h: h - 60, color: "muted" });
    return;
  }
  const tasks = all.slice(0, MOST);
  if (all.length > MOST) pen.text({ text: `只画了前 ${MOST} 个，共 ${all.length} 个`, x: w / 2, y: 8, w: w / 2 - 12, h: 20, size: 12, color: "muted" });
  const [middle, step] = [(h + 30) / 2, (w - 32) / tasks.length];
  const beside = step >= 96; // otherwise in turn above and below the line, with twice the width
  pen.line({ points: [[16, middle], [w - 16, middle]], stroke: "edge", width: 2 });
  tasks.forEach(({ title, due, status, owner }, i) => {
    const x = 16 + (i + 0.5) * step;
    const color = STATUS_COLOR[status];
    const wide = beside ? step - 10 : 2 * step - 8;
    const above = beside || i % 2 === 0;
    pen.ellipse({ x: x - 8, y: middle - 8, w: 16, h: 16, fill: color ?? "card", stroke: color ?? "edge", width: 2 });
    const date = { text: due ? due.slice(5).replace("-", "/") : "未定", x: x - wide / 2, w: wide, h: 18, size: 13, color: "muted" };
    if (beside) {
      pen.text({ ...date, y: middle - 34 });
      pen.text({ text: title, x: x - wide / 2, y: middle + 14, w: wide, h: 22, bold: true });
      pen.text({ text: `${STATUS[status]}${owner ? `，${owner}` : ""}`, x: x - wide / 2, y: middle + 36, w: wide, h: 18, size: 12, color: color ?? "muted" });
    } else {
      pen.text({ ...date, y: above ? middle - 52 : middle + 34 });
      pen.text({ text: title, x: x - wide / 2, y: above ? middle - 34 : middle + 14, w: wide, h: 20, bold: true });
    }
  });
};
