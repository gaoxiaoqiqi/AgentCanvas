// The mind map: topics of its own, or the canvas itself seen as a tree.
import { useContext, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useField } from "../../src/react/index.ts";
import type { BodyProps } from "../../src/react/index.ts";
import { TOPIC, placeTopics } from "./mind.ts";
import type { Spot, Topic } from "./mind.ts";
import { Page, last, newKey } from "./parts.tsx";
import { COLORS, inOrder, treeOf } from "./types.ts";
import type { MindMap } from "./types.ts";

const SHOW = { own: "自己写", canvas: "整张画布", files: "只看文件" };
const BRANCHES = [COLORS.blue, COLORS.green, COLORS.orange, COLORS.purple, COLORS.pink, COLORS.yellow].map(({ value }) => value);
const ICONS: Record<string, string> = { box: "▣ ", image: "🖼 ", file: "📄 ", link: "🔗 " };

/** What is folded is each viewer's own business and in no document. Kept here, as cards come and go. */
const folds = new Map<string, boolean>();
/** The topic that has just been added, to be written at once. */
let fresh: string | undefined;

export function MindBody(props: BodyProps<MindMap>) {
  const { node, data, computed, readonly, update } = props;
  const { locate } = useContext(Page);
  const [, again] = useState(0);
  const show = data.show ?? "own";
  const own = show === "own";
  const tree = treeOf(node.title, data, computed);
  const key = ({ id, text }: Topic) => JSON.stringify([node.id, show, id, own ? "" : text]);
  const room = { w: (node.size ?? node.measured ?? { w: 600 }).w - 26, h: node.size ? node.size.h - 84 : 420 };
  const placed = (open: number) => {
    const layout = placeTopics(tree, (topic, depth) => topic.children.length > 0 && (folds.get(key(topic)) ?? depth >= open));
    return { ...layout, zoom: Math.min(1, room.w / layout.w, room.h / layout.h) };
  };
  // A canvas is shown down to its nodes if they are still legible then, otherwise only the boxes; the user opens more.
  const all = placed(own ? Infinity : 2);
  const { spots, w, h, zoom: fitting } = own || all.zoom >= 0.7 ? all : placed(1);
  const zoom = Math.max(0.6, fitting);
  const place = new Map(spots.map((spot) => [spot.topic, spot]));

  const fold = (topic: Topic, folded: boolean) => { folds.set(key(topic), folded); again((n) => n + 1); };
  const foldAll = (folded: boolean) => {
    const go = (topics: Topic[]): void => topics.forEach((topic) => { if (topic.children.length > 0) folds.set(key(topic), folded); go(topic.children); });
    go(tree.children);
    again((n) => n + 1);
  };
  const add = (parent: string | undefined) => {
    const id = newKey();
    fresh = id;
    const beside = inOrder(data.topics).filter(([, topic]) => topic.parent === parent);
    void update({ set: { [`topics/${id}`]: { order: last(beside), text: "新主题", ...(parent !== undefined && { parent }) } } });
  };
  const remove = (topic: Topic) => {
    const ids: string[] = [];
    const go = ({ id, children }: Topic): void => { ids.push(id); children.forEach(go); };
    go(topic);
    void update({ unset: ids.map((id) => `topics/${id}`) });
  };

  return (
    <>
      <div className="line">
        <select value={show} disabled={readonly} aria-label="画什么" onChange={(event) => void update({ data: { show: event.target.value } })}>
          {Object.entries(SHOW).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
        {own && !readonly && <button type="button" onClick={() => add(undefined)}>加分支</button>}
        <button type="button" onClick={() => foldAll(false)}>全部展开</button>
        <button type="button" onClick={() => foldAll(true)}>全部收起</button>
      </div>
      <div className="mind" data-keep-scroll style={{ height: node.size ? room.h : Math.min(room.h, Math.ceil(h * zoom)) }}>
        <div style={{ width: w, height: h, zoom }}>
          <svg width={w} height={h} aria-hidden>
            {spots.map((spot, i) => {
              const from = spot.parent && place.get(spot.parent);
              if (!from) return null;
              const [x1, y1] = [spot.side > 0 ? from.x + from.w : from.x, from.y + (from.depth === 0 ? TOPIC.h + 8 : TOPIC.h) / 2];
              const [x2, y2] = [spot.side > 0 ? spot.x : spot.x + spot.w, spot.y + TOPIC.h / 2];
              return <path key={i} d={`M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`} stroke={colorOf(spot)} strokeWidth={spot.depth === 1 ? 2.5 : 1.5} fill="none" />;
            })}
          </svg>
          {spots.map((spot, i) => {
            const { topic, x, y, w: wide, side, depth, folded } = spot;
            const id = own && depth > 0 ? topic.id : undefined;
            return (
              <div
                key={id ?? `${i} ${topic.id}`} className="topic" data-depth={Math.min(depth, 2)} data-side={side} data-item-id={id}
                style={{ left: x, top: y, width: wide, height: depth === 0 ? TOPIC.h + 8 : TOPIC.h, ...(depth > 0 && { borderColor: colorOf(spot), background: `color-mix(in srgb, ${colorOf(spot)} ${depth === 1 ? 22 : 7}%, var(--ac-card))` }) }}
              >
                {id !== undefined
                  ? <OwnTopic topic={topic} props={props} next={() => add(data.topics[id]?.parent)} />
                  : depth === 0 || topic.id === "" ? <span title={topic.text}>{topic.text}</span>
                    : <button type="button" title={`${topic.text}（点一下，在画布上找到它）`} onClick={() => locate(topic.id)}>{ICONS[topic.kind ?? ""] ?? ""}{topic.text}</button>}
                {depth > 0 && topic.children.length > 0 && (
                  <button type="button" className="fold" aria-expanded={!folded} aria-label={`${folded ? "展开" : "收起"}：${topic.text}`} onClick={() => fold(topic, !folded)}>{folded ? topic.children.length : "−"}</button>
                )}
                {id !== undefined && !readonly && (
                  <span className="tools">
                    <button type="button" aria-label={`在“${topic.text}”下面加一条`} title="加下一级" onClick={() => { folds.delete(key(topic)); add(id); }}>+</button>
                    <button type="button" aria-label={`删除：${topic.text}`} title={topic.children.length > 0 ? "连同下级一起删除" : "删除"} onClick={() => remove(topic)}>×</button>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {tree.children.length === 0 && <div className="muted">{own ? "还没有主题，点“加分支”开始" : show === "files" ? "画布上还没有图片、文件和链接" : "画布上还没有东西"}</div>}
    </>
  );
}

const colorOf = ({ branch }: Spot): string => BRANCHES[branch % BRANCHES.length] as string;

function OwnTopic({ topic: { id, text }, props: { readonly, update }, next }: { topic: Topic; props: BodyProps<MindMap>; next(): void }) {
  const input = useRef<HTMLInputElement>(null);
  const field = useField(`topics/${id}`, text, (value) => update({ set: { [`topics/${id}/text`]: value } }));
  useEffect(() => {
    if (fresh !== id) return;
    fresh = undefined;
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [id]);
  const keys = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || readonly) return;
    event.preventDefault();
    input.current?.blur(); // writes it down
    next();
  };
  return <input ref={input} {...field} readOnly={readonly} aria-label="主题" title={readonly ? undefined : "回车加一条同级的"} onKeyDown={keys} />;
}
