import type { Point } from "../core/types.ts";
import { actionsOf } from "./boxes.ts";
import type { Commands } from "./commands.ts";
import { boxAt } from "./hit.ts";
import type { Hit } from "./hit.ts";

export interface MenuItem {
  id: string;
  label: string;
  /** Only shown; the keys themselves are handled elsewhere. */
  keys?: string;
  disabled?: boolean;
  danger?: boolean;
  /** Begins a new section. */
  divided?: boolean;
  /** Stands above the item and names the section that begins with it. */
  heading?: string;
  run(): unknown;
}

/** What the menu was opened on. */
export interface MenuContext {
  /** In canvas coordinates. */
  at: Point;
  kind: "node" | "box" | "edge" | "several" | "canvas";
  ids: readonly string[];
}

export function contextOf(commands: Commands, at: Point, hit: Hit | undefined): MenuContext {
  const { selected, scene } = commands.engine;
  if (!hit) {
    const box = boxAt(scene, at);
    return box === undefined ? { at, kind: "canvas", ids: [] } : { at, kind: "box", ids: [box] };
  }
  if (selected.length > 1 && selected.includes(hit.id)) return { at, kind: "several", ids: selected };
  const kind = scene.nodes.has(hit.id) ? "node" : scene.boxes.has(hit.id) ? "box" : "edge";
  return { at, kind, ids: [hit.id] };
}

/** What the library offers by itself. Hosts may add to it and leave things out. */
export function menuItems(commands: Commands, { at, kind, ids }: MenuContext, rename: (id: string) => void): MenuItem[] {
  const { engine } = commands;
  const { nodes, boxes } = engine.scene.document;
  const [id = ""] = ids;
  const [node, box] = [kind === "node" ? nodes[id] : undefined, kind === "box" ? boxes[id] : undefined];
  const all = engine.scene.document.readonly === true;
  const locked = all || (ids.length > 0 && ids.every((one) => commands.locked(one)));
  const sections: (MenuItem | false | undefined)[][] = [];

  if (kind === "canvas" || kind === "box") {
    sections.push(commands.can("create") ? [
      ...commands.types.list().map(({ type, title }) => ({
        id: `create:${type}`, label: `新建${title}`, disabled: locked, run: () => commands.createNode(type, at),
      })),
      kind === "canvas" && { id: "create-box", label: "新建盒子", disabled: locked, run: () => commands.createBox(at) },
      commands.can("copy") && commands.hasClip && { id: "paste", label: "粘贴", keys: "Ctrl V", disabled: locked, run: () => commands.paste(at) },
    ] : []);
  }
  if (kind === "canvas") {
    sections.push([
      commands.can("undo") && { id: "undo", label: "撤销", keys: "Ctrl Z", run: () => commands.undo() },
      commands.can("undo") && { id: "redo", label: "重做", keys: "Ctrl Shift Z", run: () => commands.redo() },
    ], commands.can("arrange") ? [
      { id: "arrange", label: "整理画布", disabled: all, run: () => commands.submit([{ op: "arrange" }]) },
      { id: "arrange-all", label: "整理画布，包括手动摆好的", disabled: all, run: () => commands.submit([{ op: "arrange", all: true }]) },
    ] : [], [
      commands.can("select") && { id: "select-all", label: "全选", keys: "Ctrl A", run: () => commands.selectAll() },
      { id: "fit", label: "看全图", keys: "Shift 1", run: () => engine.fit() },
      { id: "actual-size", label: "恢复 100%", keys: "Ctrl 0", run: () => commands.zoom(1) },
    ]);
    return join(sections);
  }

  sections.push([
    ids.length === 1 && commands.can("rename") && { id: "rename", label: kind === "edge" ? "改文字" : "改名", keys: "F2", disabled: locked, run: () => rename(id) },
    kind !== "edge" && { id: "locate", label: "放大到这里", run: () => engine.fit(ids) },
  ]);
  if (kind !== "edge" && commands.can("copy")) {
    sections.push([
      { id: "copy", label: "复制", keys: "Ctrl C", run: () => commands.copy(ids) },
      { id: "duplicate", label: "做一份副本", keys: "Ctrl D", disabled: all, run: () => commands.duplicate(ids) },
    ]);
  }
  if (box) {
    const size = commands.can("resize") && { id: "fit-box", label: "大小刚好装下内容", disabled: locked, run: () => commands.submit([{ op: "resizeBox", id, fit: true }]) };
    sections.push(actionsOf(engine.lookOf(id), box).map(({ id: name, label, title, disabled = false, run }) => ({ id: `action:${name}`, label: title ?? label, disabled, run })));
    sections.push([
      commands.can("collapse") && { id: "collapse", label: box.collapsed ? "展开" : "收起", disabled: locked, run: () => commands.collapse(id) },
      commands.can("arrange") && { id: "arrange-box", label: "整理盒子里的内容", disabled: locked, run: () => commands.submit([{ op: "arrange", box: id, all: true }]) },
      size,
      commands.can("move") && {
        id: "confine", label: box.confine ? "允许把节点拖出去" : "不许把节点拖出去", disabled: locked,
        run: () => commands.submit([{ op: "updateBox", id, confine: !box.confine }]),
      },
    ]);
  }
  const loose = kind === "several" ? ids.filter((one) => engine.scene.nodes.get(one)?.node.at.box === null) : [];
  sections.push([
    node?.size !== undefined && commands.can("resize") && {
      id: "natural-size", label: "恢复自然大小", disabled: locked, run: () => commands.submit([{ op: "resizeNode", id, fit: true }]),
    },
    loose.length > 1 && commands.can("create") && { id: "box-up", label: "放进一个新盒子", disabled: all, run: () => commands.boxUp(loose) },
    (node ?? box) && commands.can("lock") && {
      id: "readonly", label: (node ?? box)?.readonly ? "取消只读" : "设为只读", disabled: all || (node !== undefined && locked && !node.readonly),
      run: () => commands.submit([{ op: node ? "updateNode" : "updateBox", id, readonly: !(node ?? box)?.readonly }]),
    },
  ]);
  if (commands.can("remove")) {
    sections.push(box ? [
      { id: "remove", label: "删除盒子，留下里面的节点", keys: "Del", danger: true, disabled: locked, run: () => commands.remove(ids) },
      { id: "remove-contents", label: "连同里面的节点一起删除", danger: true, disabled: locked, run: () => commands.remove(ids, "delete") },
    ] : [{ id: "remove", label: "删除", keys: "Del", danger: true, disabled: locked, run: () => commands.remove(ids) }]);
  }
  return join(sections);
}

/** What the button for layouts offers. */
export function layoutItems(commands: Commands): MenuItem[] {
  const boxes = Object.values(commands.engine.scene.document.boxes);
  return join([
    [
      { id: "layout:right", label: "从左到右", run: () => commands.arrange("right") },
      { id: "layout:down", label: "从上到下", run: () => commands.arrange("down") },
      { id: "layout:grid", label: "网格", run: () => commands.arrange("grid") },
      { id: "layout:mind", label: "思维导图", run: () => commands.arrange("mind") },
    ],
    [{ id: "layout:tidy", label: "只整理没有手动摆过的", run: () => commands.arrange("right", false) }],
    boxes.length > 0 && commands.can("collapse") ? [
      { id: "collapse-all", label: "收起所有盒子", disabled: boxes.every((box) => box.collapsed), run: () => commands.collapseAll(true) },
      { id: "open-all", label: "展开所有盒子", disabled: !boxes.some((box) => box.collapsed), run: () => commands.collapseAll(false) },
    ] : [],
  ]);
}

function join(sections: (MenuItem | false | undefined)[][]): MenuItem[] {
  return sections.flatMap((section, i) => section.filter((item) => item !== false && item !== undefined)
    .map((item, j) => (i > 0 && j === 0 ? { ...item, divided: true } : item)))
    .map((item, i) => (i === 0 && item.divided ? { ...item, divided: false } : item));
}
