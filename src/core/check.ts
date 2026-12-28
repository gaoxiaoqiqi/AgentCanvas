import type { ResolvedConfig } from "./config.ts";
import { nodesIn, origin } from "./document.ts";
import { cloneJson, equalJson, own } from "./json.ts";
import { BOX_PAD, contains, overlaps } from "./layout.ts";
import { contextOf, messageOf, textWidth } from "./nodes.ts";
import { contentSize } from "./plan.ts";
import { validate } from "./schema.ts";
import { quote } from "./text.ts";
import type { CanvasDocument, CanvasNode, Endpoint, NodeProblem, Operation, Problem, Rect } from "./types.ts";

interface Placed {
  id: string;
  rect: Rect;
  estimated: boolean;
  byUser: boolean;
  locked: boolean;
  box: string | null;
}

/** All problems of a document: layout, data and business checks. Pure; safe to call at any time. */
export function checkDocument(doc: CanvasDocument, config: ResolvedConfig): Problem[] {
  const problems: Problem[] = [];
  const nodes = new Map<string, Placed>();
  for (const node of Object.values(doc.nodes)) {
    const { size, estimated } = config.types.size(node);
    nodes.set(node.id, {
      id: node.id, rect: { ...origin(doc, node.at), ...size }, estimated, byUser: node.at.by === "user",
      locked: isLocked(doc, node), box: node.at.box,
    });
  }
  const boxes = new Map<string, Placed>();
  for (const box of Object.values(doc.boxes)) {
    boxes.set(box.id, {
      id: box.id, rect: { x: box.at.x, y: box.at.y, w: box.size.w, h: box.size.h }, estimated: false,
      byUser: box.at.by === "user", locked: (doc.readonly || box.readonly) === true, box: null,
    });
  }
  checkOverlaps(problems, nodes, boxes);
  checkBoxes(problems, doc, config, nodes, boxes);
  checkText(problems, doc, config, nodes);
  checkEdges(problems, doc, config, nodes);
  checkNodes(problems, doc, config);
  for (const check of config.checks) {
    try {
      for (const problem of check.run(doc)) problems.push({ ...problem, source: "business" });
    } catch (error) {
      problems.push(failed(`检查 ${quote(check.name)}`, error, []));
    }
  }
  return problems;
}

const isLocked = (doc: CanvasDocument, node: CanvasNode): boolean =>
  (doc.readonly || node.readonly || (node.at.box !== null && own(doc.boxes, node.at.box)?.readonly)) === true;

function layout(
  code: string, severity: Problem["severity"], ids: string[], message: string, estimated: boolean, fix?: Operation[],
): Problem {
  const problem: Problem = { code, source: "layout", severity, ids, message };
  if (estimated) {
    problem.estimated = true;
    problem.message += "（按估算的尺寸）";
  }
  if (fix && fix.length > 0) problem.fix = fix;
  return problem;
}

function checkOverlaps(out: Problem[], nodes: Map<string, Placed>, boxes: Map<string, Placed>): void {
  // Sweep from left to right, so that only neighbours are compared.
  const pairs = (items: Placed[], visit: (a: Placed, b: Placed) => void) => {
    const sorted = [...items].sort((a, b) => a.rect.x - b.rect.x);
    let active: Placed[] = [];
    for (const item of sorted) {
      active = active.filter((other) => other.rect.x + other.rect.w > item.rect.x);
      for (const other of active) if (overlaps(item.rect, other.rect)) visit(other, item);
      active.push(item);
    }
  };
  /** Move the one nobody placed by hand; between equals, the one further along. */
  const mover = (a: Placed, b: Placed): Placed | undefined => {
    const free = [b, a].filter((item) => !item.locked);
    return free.find((item) => !item.byUser) ?? free[0];
  };
  pairs([...nodes.values(), ...boxes.values()], (a, b) => {
    const aBox = boxes.has(a.id);
    const bBox = boxes.has(b.id);
    if (aBox && bBox) {
      const moving = mover(a, b);
      out.push(layout("box_overlap", "warning", [a.id, b.id], `盒子 ${a.id} 和 ${b.id} 重叠`, false,
        moving && [{ op: "moveBox", id: moving.id, place: { near: moving.id } }]));
    } else if (aBox !== bBox) {
      const [box, node] = aBox ? [a, b] : [b, a];
      // A node in a box is judged inside its own box; a stray one is reported as outside_box.
      if (node.box !== null) return;
      const fix: Operation[] = node.locked ? [] : [{ op: "moveNode", id: node.id, place: { near: node.id } }];
      out.push(layout("node_overlap", "warning", [node.id, box.id], `节点 ${node.id} 盖在盒子 ${box.id} 上，但不属于它`, node.estimated, fix));
    } else {
      if (a.box !== b.box) {
        // Their boxes overlap, or one lies on the other's box. That is reported already.
        const [x, y] = [a, b].map((item) => (item.box === null ? item : (boxes.get(item.box) as Placed)).rect);
        if (overlaps(x as Rect, y as Rect)) return;
      }
      const moving = mover(a, b);
      out.push(layout("node_overlap", "warning", [a.id, b.id], `节点 ${a.id} 和 ${b.id} 重叠`, a.estimated || b.estimated,
        moving && [{ op: "moveNode", id: moving.id, place: { near: moving.id } }]));
    }
  });
}

function checkBoxes(
  out: Problem[], doc: CanvasDocument, config: ResolvedConfig, nodes: Map<string, Placed>, boxes: Map<string, Placed>,
): void {
  const roots = [...boxes.values(), ...[...nodes.values()].filter((node) => node.box === null)];
  for (const box of Object.values(doc.boxes)) {
    const placed = boxes.get(box.id) as Placed;
    let growFix: Operation[] | undefined;
    const canGrow = () => {
      if (growFix) return growFix;
      const needed = contentSize(doc, box.id, (node) => config.types.size(node).size);
      const grown: Rect = { ...placed.rect, w: Math.max(needed.w, box.size.w), h: Math.max(needed.h, box.size.h) };
      const hits = roots.some((other) => other.id !== box.id && overlaps(grown, other.rect) && !overlaps(placed.rect, other.rect));
      return (growFix = placed.locked || hits ? [] : [{ op: "resizeBox", id: box.id, size: { w: grown.w, h: grown.h } }]);
    };
    for (const { id } of nodesIn(doc, box.id)) {
      const node = nodes.get(id) as Placed;
      if (contains(placed.rect, node.rect)) continue;
      const beyondStart = node.rect.x < placed.rect.x || node.rect.y < placed.rect.y;
      let fix: Operation[] = beyondStart ? [] : canGrow();
      if (fix.length === 0 && !node.locked) fix = [{ op: "moveNode", id, place: { near: id } }];
      out.push(layout("outside_box", "warning", [id, box.id], `节点 ${id} 超出了盒子 ${box.id}`, node.estimated, fix));
    }
    if (Math.min(1000, textWidth(box.title) + 2 * BOX_PAD) > box.size.w) {
      out.push(layout("text_overflow", "info", [box.id], `盒子 ${box.id} 的标题放不下`, true, canGrow()));
    }
  }
}

function checkText(out: Problem[], doc: CanvasDocument, config: ResolvedConfig, nodes: Map<string, Placed>): void {
  for (const node of Object.values(doc.nodes)) {
    if (!node.size) continue;
    const { size: natural, estimated } = config.types.natural(node);
    if (natural.w <= node.size.w + 1 && natural.h <= node.size.h + 1) continue;
    const fix: Operation[] = nodes.get(node.id)?.locked ? [] : [{ op: "resizeNode", id: node.id, fit: true }];
    out.push(layout("text_overflow", "warning", [node.id], `节点 ${node.id} 的内容放不下`, estimated, fix));
  }
}

function checkEdges(out: Problem[], doc: CanvasDocument, config: ResolvedConfig, nodes: Map<string, Placed>): void {
  const connected = new Set<string>();
  const rectOf = (end: Endpoint): Rect => {
    const box = own(doc.boxes, end.id);
    return box ? { ...box.at, w: box.size.w, h: box.size.h } : (nodes.get(end.id) as Placed).rect;
  };
  const estimatedOf = (end: Endpoint) => nodes.get(end.id)?.estimated === true;
  const all = [...nodes.values()];
  for (const edge of Object.values(doc.edges)) {
    connected.add(edge.from.id).add(edge.to.id);
    for (const end of [edge.from, edge.to]) {
      const node = own(doc.nodes, end.id);
      const items = end.item !== undefined && node ? config.types.items(node) : undefined;
      if (items && !items.some((item) => item.id === end.item)) {
        out.push({
          code: "edge_item_missing", source: "data", severity: "warning", ids: [edge.id, end.id],
          message: `连线 ${edge.id} 指向 ${end.id} 里的 ${quote(end.item as string, 64)}，这一项已不存在`,
        });
      }
    }
    const [a, b] = [rectOf(edge.from), rectOf(edge.to)];
    const [x1, y1, x2, y2] = [a.x + a.w / 2, a.y + a.h / 2, b.x + b.w / 2, b.y + b.h / 2];
    const [left, right, top, bottom] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(y1, y2), Math.max(y1, y2)];
    for (const node of all) {
      const r = node.rect;
      if (r.x >= right || r.x + r.w <= left || r.y >= bottom || r.y + r.h <= top) continue;
      if (node.id === edge.from.id || node.id === edge.to.id) continue;
      // An edge to a box naturally runs over the nodes in it.
      if (node.box !== null && (node.box === edge.from.id || node.box === edge.to.id)) continue;
      if (!crosses(x1, y1, x2, y2, r)) continue;
      out.push(layout("edge_crosses_node", "info", [edge.id, node.id], `连线 ${edge.id} 穿过节点 ${node.id}`,
        node.estimated || estimatedOf(edge.from) || estimatedOf(edge.to)));
    }
  }
  if (nodes.size < 2) return;
  for (const node of all) {
    if (node.box === null && !connected.has(node.id)) {
      out.push(layout("isolated_node", "info", [node.id], `节点 ${node.id} 不在任何盒子里，也没有连线`, false));
    }
  }
}

/** Whether a segment passes through the inside of a rectangle (Liang–Barsky clipping). */
function crosses(x1: number, y1: number, x2: number, y2: number, r: Rect): boolean {
  let enter = 0;
  let leave = 1;
  const clip = (delta: number, distance: number): boolean => {
    if (delta === 0) return distance > 0;
    const t = distance / delta;
    if (delta < 0) enter = Math.max(enter, t);
    else leave = Math.min(leave, t);
    return enter < leave;
  };
  const dx = x2 - x1;
  const dy = y2 - y1;
  return clip(-dx, x1 - r.x) && clip(dx, r.x + r.w - x1) && clip(-dy, y1 - r.y) && clip(dy, r.y + r.h - y1);
}

function checkNodes(out: Problem[], doc: CanvasDocument, config: ResolvedConfig): void {
  for (const node of Object.values(doc.nodes)) {
    const type = config.types.get(node.type);
    if (!type) {
      out.push({
        code: "data_invalid", source: "data", severity: "error", ids: [node.id],
        message: `节点 ${node.id} 的类型 ${quote(node.type, 64)} 没有注册`,
      });
      continue;
    }
    for (const issue of validate(type.schema, node.data)) {
      out.push({
        code: "data_invalid", source: "data", severity: "error", ids: [node.id],
        message: `节点 ${node.id} 的 data${issue.path ? `/${issue.path}` : ""}：${issue.message}`,
      });
    }
    if (!type.check) continue;
    try {
      for (const problem of type.check(cloneJson(node.data), contextOf(node))) out.push(ofNode(node.id, problem));
    } catch (error) {
      out.push(failed(`节点 ${node.id} 的检查`, error, [node.id]));
    }
  }
}

function ofNode(id: string, { code, message, severity, fix }: NodeProblem): Problem {
  const problem: Problem = {
    code: code ?? "business", source: "business", severity: severity ?? "warning", ids: [id], message,
  };
  if (fix) problem.fix = fix;
  return problem;
}

const failed = (what: string, error: unknown, ids: string[]): Problem => ({
  code: "check_failed", source: "business", severity: "error", ids, message: `${what}出错：${quote(messageOf(error))}`,
});

/**
 * One batch that carries out the fixes of several problems. A fix that moves an object is used
 * once per object, since later ones start from where it then is.
 */
export function collectFixes(problems: readonly Problem[]): Operation[] {
  const fixes: Operation[] = [];
  for (const operation of problems.flatMap((problem) => problem.fix ?? [])) {
    if (!fixes.some((known) => equalJson(known, operation))) fixes.push(operation);
  }
  return fixes;
}
