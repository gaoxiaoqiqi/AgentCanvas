import type { Actor, Json, ObjectKind } from "./types.ts";

/** Wording shared by errors, notices and readings. */

export const KIND_NAME: Record<ObjectKind | "canvas", string> = {
  canvas: "画布", box: "盒子", node: "节点", edge: "连线", note: "批注",
};

const FIELD_NAME: Record<string, string> = {
  title: "标题", at: "位置", size: "大小", readonly: "只读状态", collapsed: "收起状态", confine: "限制拖出",
  from: "起点", to: "终点", label: "文字", type: "类型", text: "内容", resolved: "处理状态",
};

export const fieldName = (path: string): string => FIELD_NAME[path] ?? path;

/** Hidden, direction-changing and line-breaking characters that JSON leaves as they are. */
const INVISIBLE = /[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e007f}]/gu;
const escapeInvisible = (text: string) =>
  text.replace(INVISIBLE, (char) => `\\u{${(char.codePointAt(0) as number).toString(16)}}`);

/** Shortens without cutting a character in half. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${text.slice(0, end)}…`;
}

/** Canvas content inside a line of structure: always quoted, never able to start a new line. */
export function quote(text: string, max = 200): string {
  let quoted: string;
  let length = max;
  // Escapes make text longer; cut the text itself, never an escape or the closing quote.
  do {
    quoted = escapeInvisible(JSON.stringify(clip(text, length)));
    length = Math.floor(length * 0.7);
  } while (quoted.length > max + 2 && length > 0);
  return quoted;
}

export const quoteValue = (value: Json | undefined, max = 120): string =>
  value === undefined ? "（没有）" : clip(escapeInvisible(JSON.stringify(value)), max);

/** Canvas content on lines of its own, each marked. */
export const block = (text: string): string[] =>
  text.split(/\r\n|[\n\r\u2028\u2029\u0085]/).map((line) => `| ${escapeInvisible(line.replaceAll("\t", "  "))}`);

export function actorName(actor: Actor): string {
  const label = actor.kind === "user" ? "用户" : "Agent";
  const name = actor.name ?? actor.id;
  return `${label} ${quote(name, 40)}`;
}
