// A larger canvas: a neighbourhood book festival, from the first questions to the day itself.
import { apply, createDocument } from "../../src/core/index.ts";
import type { CanvasDocument, Operation } from "../../src/core/index.ts";
import type { Budget, Scores, Status, Todo } from "./types.ts";
import { types } from "./types.ts";

const box = (id: string, title: string): Operation => ({ op: "addBox", id, title });
const node = (type: string, id: string, home: string, title: string, data: object = {}): Operation =>
  ({ op: "addNode", type, id, box: home, title, data: data as never });
const note = (id: string, home: string, title: string, text: string) => node("note", id, home, title, { text });
const task = (id: string, home: string, title: string, owner: string, due: string, status: Status, text = "") =>
  node("task", id, home, title, { ...(owner && { owner }), due, status, ...(text && { text }) });
const letters = "abcdefghij";
const todo = (id: string, home: string, title: string, items: [text: string, done?: true][]) => node("todo", id, home, title, {
  items: Object.fromEntries(items.map(([text, done], i) => [`t${i + 1}`, { order: letters[i] as string, text, ...(done && { done }) }])),
} satisfies Todo);
const edge = (from: string, to: string, label = "", type?: "hint" | "blocks"): Operation => ({ op: "addEdge", from, to, label, ...(type && { type }) });

const venues: Scores = { rows: {
  square: { order: "a", name: "文化广场", time: 5, cost: 4, fun: 5 }, school: { order: "b", name: "小学操场", time: 3, cost: 5, fun: 4 },
  centre: { order: "c", name: "社区中心", time: 4, cost: 3, fun: 3 }, park: { order: "d", name: "河边公园", time: 2, cost: 4, fun: 5 },
} };
const money: Budget = { limit: 8000, rows: {
  stage: { order: "a", name: "舞台和音响", plan: 2600, spent: 1300 }, tents: { order: "b", name: "帐篷桌椅", plan: 1800, spent: 0 },
  print: { order: "c", name: "海报印刷", plan: 900, spent: 860 }, guests: { order: "d", name: "讲座嘉宾", plan: 1200, spent: 400 },
  craft: { order: "e", name: "手作材料", plan: 700, spent: 120 }, water: { order: "f", name: "饮水和急救", plan: 500, spent: 0 },
} };

export function start(): CanvasDocument {
  const result = apply(createDocument({ id: "festival", title: "社区图书节" }), {
    actor: { kind: "user", id: "me" },
    ops: [
      box("goal", "目标和限制"), box("research", "前期了解"), box("venue", "选场地"), box("money", "预算"), box("program", "活动"),
      box("people", "人手"), box("publicity", "宣传"), box("risks", "风险"), box("day", "当天"),

      note("why", "goal", "为什么办", "让邻居互相认识，也让闲置的书流动起来"),
      note("limits", "goal", "限制", "总花费不超过 8000 元\n志愿者最多 20 人\n五月的一个周六"),
      todo("success", "goal", "怎样算办成了", [["到场 300 人以上"], ["交换 500 本书"], ["一半以上是家庭"]]),

      task("survey", "research", "发问卷", "小林", "2030-03-08", "done", "收回 126 份"),
      note("wishes", "research", "大家想要什么", "亲子活动 71%\n旧书交换 64%\n作者见面 38%"),
      note("lessons", "research", "去年的问题", "下午两点太晒；指示牌太少；饮水不够"),

      node("scores", "venues", "venue", "四个场地", venues),
      node("gate", "rain", "venue", "预报有雨？"),
      note("indoor", "venue", "雨天方案", "搬进社区中心一楼，讲座改到二楼教室"),
      task("permit", "venue", "申请使用场地", "小周", "2030-04-02", "doing", "表格已交，等回复"),

      node("budget", "costs", "money", "花费", money), node("chart", "spending", "money", "计划和实际"),

      task("swap", "program", "旧书交换", "小陈", "2030-05-10", "doing", "按年龄分四个区，一本换一本"),
      task("talk", "program", "作者讲座", "小林", "2030-05-10", "blocked", "嘉宾要等场地确定才能答复"),
      task("picture", "program", "亲子绘本", "小吴", "2030-05-08", "todo", "三场，每场 25 人"),
      task("craft", "program", "手作书签", "", "2030-05-08", "todo"),
      note("schedule", "program", "时间表", "9:30 开场\n10:00 绘本、交换\n14:30 讲座（避开最晒的时候）\n16:30 收尾"),

      task("recruit", "people", "招志愿者", "小周", "2030-04-20", "doing", "已报名 13 人，还差 7 人"),
      todo("groups", "people", "分组", [["签到和指路 4 人", true], ["交换区 6 人"], ["绘本和手作 6 人"], ["机动 4 人"]]),

      task("poster", "publicity", "设计海报", "小吴", "2030-04-10", "done"),
      task("notice", "publicity", "发预告", "小陈", "2030-04-25", "todo", "场地定了以后再发"),
      todo("signs", "publicity", "要印的东西", [["海报 40 张", true], ["指示牌 12 块"], ["交换规则 4 块"], ["志愿者胸牌 20 个"]]),

      node("gate", "crowded", "risks", "同时超过 200 人？"),
      note("queue", "risks", "人太多怎么办", "交换区限流，绘本加一场"),
      note("heat", "risks", "天热", "搭遮阳棚，备 300 瓶水和急救包"),

      todo("before", "day", "开场前", [["搭帐篷"], ["试音响"], ["贴指示牌"], ["志愿者签到"]]),
      todo("after", "day", "收尾", [["剩下的书送图书角"], ["归还桌椅"], ["整理照片"], ["给大家写一封感谢信"]]),
      { op: "addNode", type: "progress", id: "progress", title: "总进度", place: { below: "goal" } },

      edge("why", "success"), edge("limits", "costs", "上限"), edge("limits", "recruit", "人数"),
      edge("survey", "wishes"), edge("wishes", "picture", "71%"), edge("wishes", "swap", "64%"), edge("lessons", "schedule", "避开两点", "hint"),
      edge("lessons", "heat", "", "hint"), edge("lessons", "signs", "多印指示牌", "hint"), edge("why", "venues"),
      edge("venues", "permit", "选最高分"), edge("rain", "indoor", "是"), edge("venues", "rain"),
      edge("permit", "talk", "等场地", "blocks"), edge("permit", "notice", "等场地", "blocks"),
      edge("costs", "spending"), edge("costs", "talk", "", "hint"), edge("costs", "craft", "", "hint"),
      edge("swap", "schedule"), edge("talk", "schedule"), edge("picture", "schedule"), edge("craft", "schedule"),
      edge("recruit", "groups"), edge("groups", "before"), edge("poster", "notice"), edge("poster", "signs"), edge("signs", "before"),
      edge("crowded", "queue", "是"), edge("queue", "before", "", "hint"), edge("heat", "before"), edge("schedule", "before"), edge("notice", "crowded", "", "hint"),
      edge("before", "after"),
      { op: "arrange", all: true },
    ],
  }, { types });
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.document;
}
