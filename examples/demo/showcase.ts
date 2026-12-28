// Every kind of node once or more, around one small plan: a balcony garden.
import { apply, createDocument } from "../../src/core/index.ts";
import type { CanvasDocument, JsonObject, Operation } from "../../src/core/index.ts";
import { types } from "./types.ts";
import type { MindMap, Places, Status, StoredFile, Table, Vote } from "./types.ts";

type Area = [x: number, y: number, w: number, h: number];
const place = ([x, y, w, h]: Area) => ({ position: { x, y }, size: { w, h } });
const BOXES: Record<string, [title: string, area: Area]> = {
  facts: ["资料", [0, 0, 1180, 560]], plan: ["计划", [1220, 0, 1180, 560]],
  choice: ["决定", [0, 600, 800, 580]], numbers: ["数字", [840, 600, 760, 580]], maps: ["思维导图", [1640, 600, 760, 580]],
};
/** The area counts from the corner of the box. */
const node = (type: string, id: string, home: string, title: string, [x, y, w, h]: Area, data: object = {}): Operation => {
  const [left, top] = BOXES[home]?.[1] ?? [0, 0];
  return { op: "addNode", type, id, box: home, title, ...place([left + x, top + y, w, h]), data: data as JsonObject };
};
const edge = (from: string, to: string, label = "", type?: string): Operation => ({ op: "addEdge", from, to, label, ...(type && { type }) });
const letters = "abcdefghij";
/** Rows in the order in which they are written. */
const rows = <T extends object>(all: Record<string, T>) =>
  Object.fromEntries(Object.entries(all).map(([id, row], i) => [id, { order: letters[i] as string, ...row }]));

const picture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#cfe6f5"/><circle cx="262" cy="42" r="20" fill="#f6c945"/>
<path d="M0 118Q80 88 160 112T320 98V200H0Z" fill="#a9cfa2"/><rect y="150" width="320" height="50" fill="#c98f63"/><path d="M0 150H320" stroke="#8f5f3c" stroke-width="5"/>
<g fill="#b5562f"><path d="M34 122H94L86 160H42Z"/><path d="M130 122H190L182 160H138Z"/><path d="M226 122H286L278 160H234Z"/></g>
<g stroke="#2f7d46" stroke-width="5" fill="none"><path d="M64 122V72M64 98L46 84M64 90L82 74M160 122V62M160 100L140 86M160 88L180 70M256 122V80M256 104L238 92M256 98L274 86"/></g>
<g fill="#d8412f"><circle cx="46" cy="82" r="8"/><circle cx="82" cy="72" r="8"/><circle cx="64" cy="66" r="8"/></g>
<g fill="#7cb342"><circle cx="140" cy="84" r="9"/><circle cx="180" cy="68" r="9"/><circle cx="160" cy="58" r="10"/></g>
<g fill="#ef8fb4"><circle cx="238" cy="90" r="8"/><circle cx="274" cy="84" r="8"/><circle cx="256" cy="76" r="9"/></g></svg>`;

const watering = "日期,植物,浇水(毫升)\n04-06,番茄,300\n04-06,薄荷,200\n04-08,番茄,350\n04-08,薄荷,180\n04-10,草莓,250\n";
const bytes = new TextEncoder().encode(watering);
const record: StoredFile = { name: "浇水记录.csv", size: bytes.length, kind: "text/csv", content: `data:text/csv;base64,${btoa(String.fromCharCode(...bytes))}` };

const plants: Table = {
  columns: rows({ name: { name: "植物" }, light: { name: "光照" }, water: { name: "浇水" }, sow: { name: "播种" }, eat: { name: "收获" } }),
  rows: rows({
    tomato: { cells: { name: "番茄", light: "6 小时以上", water: "两天一次", sow: "4 月", eat: "7 月" } },
    mint: { cells: { name: "薄荷", light: "半天", water: "每天少量", sow: "3 月", eat: "5 月起" } },
    berry: { cells: { name: "草莓", light: "6 小时", water: "两天一次", sow: "3 月", eat: "5 月" } },
  }),
};
const parks: Places = { places: rows({ hill: { name: "景山公园", lat: 39.925, lon: 116.396 }, lake: { name: "北海公园", lat: 39.9255, lon: 116.389 }, water: { name: "什刹海", lat: 39.94, lon: 116.385 } }) };
const first: Vote = { options: rows({ tomato: { text: "番茄" }, mint: { text: "薄荷" }, berry: { text: "草莓" } }), votes: { lin: "tomato", chen: "tomato", zhou: "berry" } };
const topics: MindMap = { topics: rows({
  soil: { text: "土和盆" }, plant: { text: "种什么" }, care: { text: "照看" }, share: { text: "收获以后" },
  drain: { text: "盆底要能排水", parent: "soil" }, mix: { text: "营养土加珍珠岩", parent: "soil" },
  eat: { text: "能吃的", parent: "plant" }, see: { text: "好看的", parent: "plant" },
  holiday: { text: "出门时谁浇水", parent: "care" }, bugs: { text: "生虫了怎么办", parent: "care" },
}) };
const task = (id: string, title: string, x: number, owner: string, due: string, status: Status, text: string) => node("task", id, "plan", title, [x, 56, 268, 150], { owner, due, status, text });

export function start(): CanvasDocument {
  const result = apply(createDocument({ id: "showcase", title: "阳台小花园" }), {
    actor: { kind: "user", id: "me" },
    ops: [
      ...Object.entries(BOXES).map(([id, [title, area]]): Operation => ({ op: "addBox", id, title, ...place(area) })),

      node("note", "goal", "facts", "目标", [24, 56, 260, 160], { text: "把朝南的小阳台变成能吃、能看的小花园" }),
      node("link", "guide", "facts", "参考", [24, 240, 260, 140], { url: "https://zh.wikipedia.org/wiki/园艺", text: "园艺的基本知识" }),
      node("file", "quote", "facts", "报价单", [24, 404, 260, 132], { name: "花盆报价.pdf", size: 1_540_000, kind: "application/pdf" }),
      node("image", "sketch", "facts", "想要的样子", [308, 56, 280, 244], { src: `data:image/svg+xml,${encodeURIComponent(picture)}`, caption: "三个大盆靠着栏杆", ratio: 0.625 }),
      node("file", "record", "facts", "记录", [308, 316, 280, 220], record),
      node("table", "plants", "facts", "三种植物", [612, 56, 544, 218], plants),
      node("map", "parks", "facts", "可以去看看的公园", [612, 290, 544, 246], parks),

      task("clean", "清理阳台", 24, "小林", "2030-03-09", "done", "旧花盆已经送人"),
      task("buy", "买土和花盆", 308, "小陈", "2030-03-16", "doing", "土买好了，还差两个盆"),
      task("sow", "播种", 592, "小林", "2030-04-06", "todo", "等夜里不低于 10 度"),
      node("timeline", "dates", "plan", "什么时候做什么", [24, 280, 836, 256]),
      node("person", "lin", "plan", "小林", [896, 56, 260, 200], { role: "种植和浇水", color: "green" }),
      node("todo", "shopping", "plan", "要买的", [896, 280, 260, 256], { items: rows({ soil: { text: "营养土 40 升", done: true }, pots: { text: "花盆 3 个" }, seeds: { text: "种子" }, can: { text: "小水壶" } }) }),

      node("scores", "watering", "choice", "怎么浇水", [24, 56, 400, 232], { rows: rows({ hand: { name: "手动", time: 2, cost: 5, fun: 4 }, drip: { name: "滴灌", time: 5, cost: 2, fun: 3 }, wick: { name: "棉绳吸水", time: 4, cost: 4, fun: 4 } }) }),
      node("vote", "first", "choice", "先种哪一种", [448, 56, 328, 232], first),
      node("gate", "sunny", "choice", "太阳够六小时？", [300, 375, 200, 120]),
      node("note", "sun", "choice", "种番茄和草莓", [24, 370, 220, 130], { text: "靠栏杆放，每天转一下盆", color: "orange" }),
      node("note", "shade", "choice", "种薄荷和蕨", [556, 370, 220, 130], { text: "半阴也长得好", color: "blue" }),

      node("budget", "costs", "numbers", "花费", [24, 56, 360, 300], { limit: 600, rows: rows({ soil: { name: "营养土", plan: 120, spent: 110 }, pots: { name: "花盆", plan: 210, spent: 70 }, seeds: { name: "种子", plan: 60 }, tools: { name: "工具", plan: 150, spent: 45 } }) }),
      node("chart", "spending", "numbers", "计划和实际", [408, 56, 328, 300]),
      node("metric", "pots", "numbers", "种上的盆数", [24, 380, 300, 176], { value: 2, goal: 6, unit: "盆" }),
      node("progress", "progress", "numbers", "总进度", [348, 380, 388, 176]),

      node("mindmap", "ideas", "maps", "怎么开始", [24, 56, 712, 244], topics),
      node("mindmap", "whole", "maps", "整张画布", [24, 316, 348, 240], { show: "canvas", topics: {} }),
      node("mindmap", "files", "maps", "文件", [396, 316, 340, 240], { show: "files", topics: {} }),

      edge("clean", "dates"), edge("buy", "dates"), edge("sow", "dates"), edge("costs", "spending"),
      edge("sunny", "sun", "是"), edge("sunny", "shade", "否"), edge("guide", "goal", "", "hint"),
    ],
  }, { types });
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.document;
}
