// The trees that mind maps show, and where each topic goes. Knows nothing of React.

/** Estimated pixels at 14px type. */
function textWidth(text: string): number {
  let width = 0;
  for (const char of text) width += (char.codePointAt(0) as number) > 0x2e7f ? 14 : 7.7;
  return width;
}

export interface TopicRow { text: string; parent?: string }
export interface Topic {
  /** Of the topic, or of the object on the canvas that it stands for. */
  id: string;
  text: string;
  /** The type of that object. */
  kind?: string;
  children: Topic[];
}

const DEEPEST = 40;

/** Topics whose parent is missing, or that go round in a circle, are not lost: they hang at the centre. */
export function topicTree(title: string, topics: Record<string, TopicRow & { order: string }>): Topic {
  const below = new Map<string, string[]>();
  const sorted = Object.entries(topics).sort(([, a], [, b]) => (a.order < b.order ? -1 : 1));
  const roots: string[] = [];
  for (const [id, { parent }] of sorted) {
    if (parent === undefined || !Object.hasOwn(topics, parent)) roots.push(id);
    else below.set(parent, [...(below.get(parent) ?? []), id]);
  }
  const seen = new Set<string>();
  const grow = (id: string, depth: number): Topic => {
    seen.add(id);
    const children = depth >= DEEPEST ? [] : (below.get(id) ?? []).filter((child) => !seen.has(child)).map((child) => grow(child, depth + 1));
    return { id, text: (topics[id] as TopicRow).text, children };
  };
  const children = roots.map((id) => grow(id, 1));
  for (const [id] of sorted) if (!seen.has(id)) children.push(grow(id, 1));
  return { id: "", text: title, children };
}

/** For agents: one line per topic. */
export function outline(topics: readonly Topic[], budget: number): string {
  const lines: string[] = [];
  let used = 0;
  let left = 0;
  const go = (list: readonly Topic[], depth: number): void => list.forEach(({ id, text, children }) => {
    const line = `${"  ".repeat(depth)}- ${id} ${text}`;
    if (used + line.length + 20 > budget) left++;
    else {
      lines.push(line);
      used += line.length + 1;
    }
    go(children, depth + 1);
  });
  go(topics, 0);
  return [...lines, ...(left > 0 ? [`（还有 ${left} 条没有列出）`] : [])].join("\n") || "还没有主题";
}

export const TOPIC = { h: 28, gap: 8, step: 34, widest: 220 };

export interface Spot {
  topic: Topic;
  parent: Topic | undefined;
  x: number;
  y: number;
  w: number;
  /** 1 to the right of the centre, -1 to the left, 0 the centre itself. */
  side: -1 | 0 | 1;
  /** Which of the main branches it belongs to; they have different colours. */
  branch: number;
  depth: number;
  folded: boolean;
}

/** The centre in the middle, the first branches to its right and the others to its left. */
export function placeTopics(root: Topic, isFolded: (topic: Topic, depth: number) => boolean): { spots: Spot[]; w: number; h: number } {
  const { h, gap, step, widest } = TOPIC;
  const wide = ({ text, kind }: Topic) => Math.min(widest, Math.max(44, Math.ceil(textWidth(text) * 1.05) + (kind ? 46 : 26)));
  const tall = new Map<Topic, number>();
  const stack = (topics: readonly Topic[]) => topics.reduce((sum, topic) => sum + (tall.get(topic) as number) + gap, -gap);
  const measure = (topic: Topic, depth: number): void => {
    const open = depth === 0 || !isFolded(topic, depth);
    if (open) topic.children.forEach((child) => measure(child, depth + 1));
    tall.set(topic, open ? Math.max(h, stack(topic.children)) : h);
  };
  measure(root, 0);

  const main = root.children;
  let count = 0;
  while (count < main.length && (count === 0 || stack(main.slice(0, count + 1)) <= stack(main) / 2 + h)) count++;
  const spots: Spot[] = [{ topic: root, parent: undefined, x: 0, y: -h / 2 - 4, w: wide(root) + 12, side: 0, branch: 0, depth: 0, folded: false }];
  const put = (topics: readonly Topic[], parent: Spot, side: 1 | -1, middle: number, from: number): void => {
    let top = middle - stack(topics) / 2;
    topics.forEach((topic, i) => {
      const own = tall.get(topic) as number;
      const w = wide(topic);
      const depth = parent.depth + 1;
      const folded = topic.children.length > 0 && isFolded(topic, depth);
      const spot: Spot = {
        topic, parent: parent.topic, x: side > 0 ? parent.x + parent.w + step : parent.x - step - w, y: top + (own - h) / 2, w, side,
        branch: depth === 1 ? from + i : parent.branch, depth, folded,
      };
      spots.push(spot);
      if (!folded) put(topic.children, spot, side, top + own / 2, 0);
      top += own + gap;
    });
  };
  put(main.slice(0, count), spots[0] as Spot, 1, 0, 0);
  put(main.slice(count), spots[0] as Spot, -1, 0, count);
  // Room for the round buttons at the outer ends.
  const [left, right] = [Math.min(...spots.map(({ x }) => x)) - 22, Math.max(...spots.map(({ x, w }) => x + w)) + 22];
  const [top, bottom] = [Math.min(...spots.map(({ y }) => y)) - 2, Math.max(...spots.map(({ y }) => y + h)) + 6];
  return { spots: spots.map((spot) => ({ ...spot, x: spot.x - left, y: spot.y - top })), w: right - left, h: bottom - top };
}
