import { describeChange } from "./changes.ts";
import type { ChangeItem } from "./changes.ts";
import { checkDocument } from "./check.ts";
import { decide, resolveConfig } from "./config.ts";
import type { ResolvedConfig } from "./config.ts";
import { DocumentError, assertVersion, invertEdits, kindOf, sameActor } from "./document.ts";
import { editKey, nextToRedo, nextToUndo, planReverse } from "./history.ts";
import type { Reverse, ReverseInput } from "./history.ts";
import { canonical, cloneJson, hashText, isObject } from "./json.ts";
import { copyObjects, planOperations } from "./plan.ts";
import type { Plan } from "./plan.ts";
import { ReadError, digestChanges, readDocument } from "./read.ts";
import type { Digest, ReadOptions, Reading, View } from "./read.ts";
import type { CanvasSource } from "./source.ts";
import { KIND_NAME, quote } from "./text.ts";
import type {
  Actor, CanvasConfig, CanvasDocument, CanvasError, Change, ChangeKind, Clip, Decision, Edit, EditRequest, Notice,
  PermissionRequest, Problem, Size, Skipped,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Pure use: a document in, a document out
// ---------------------------------------------------------------------------

export type ApplyResult =
  | {
      ok: true;
      document: CanvasDocument;
      /** Null when nothing differs from before. */
      change: Change | null;
      /** Edits that take the change back, for hosts that keep their own undo. */
      inverse: Edit[];
      refs: Record<string, string>;
      warnings: Notice[];
    }
  | { ok: false; errors: CanvasError[] };

/**
 * Applies a batch to a document without storing anything. `changes` are those made after the
 * request's `base`; they are needed only if the document has moved on since. `authorize` must
 * answer at once here.
 */
export function apply(
  document: CanvasDocument, request: EditRequest, config: CanvasConfig = {}, changes?: readonly Change[],
): ApplyResult {
  const settings = resolveConfig(config);
  const now = settings.now();
  const errors = [...versionErrors(document), ...requestErrors(request)];
  if (errors.length > 0) return { ok: false, errors };
  const oldest = oldestBase(request);
  if (oldest !== undefined && oldest < document.version && !changes) return { ok: false, errors: [noHistory(oldest)] };
  const plan = planOperations(
    { document, actor: request.actor, ops: request.ops, base: request.base, since: changes ?? [], now }, settings);
  const denied = plan.asks.flatMap((ask) => {
    const answer = settings.authorize?.(ask) ?? true;
    if (answer instanceof Promise) throw new TypeError("apply 需要同步的 authorize；异步的请用 createCanvas");
    return refusal(ask, answer) ?? [];
  });
  if (plan.errors.length + denied.length > 0) return { ok: false, errors: [...plan.errors, ...denied] };
  const change = plan.edits.length === 0 ? null : makeChange(document, request.actor, "edit", plan.edits, now, {
    ...describeRequest(request), ...refsOf(plan),
  });
  return {
    ok: true, document: plan.document, change, inverse: invertEdits(plan.edits), refs: plan.refs, warnings: plan.warnings,
  };
}

// ---------------------------------------------------------------------------
// Canvas
// ---------------------------------------------------------------------------

export interface SubmitOptions {
  /** Work everything out, report it, write nothing. */
  dryRun?: boolean;
  /** Check the touched objects afterwards. Default: for agents and dry runs. */
  check?: boolean;
  /** Most characters for the list of what others changed. Default 2000. */
  newsBudget?: number;
}

export type SubmitResult = {
  /** The version of the document now. */
  version: number;
  /** What the actor now knows. Pass it on as the next `base`. */
  base: number;
  /** What others changed since the request's `base`, as text for an agent. */
  news?: Digest;
} & (
  | {
      ok: true;
      /** Null when nothing had to be written. */
      change: Change | null;
      refs: Record<string, string>;
      warnings: Notice[];
      /** For undo, redo and revert: what was left as it is. */
      skipped: Skipped[];
      /** Problems of the touched objects. */
      problems: Problem[];
      dryRun: boolean;
      /** The same request had been carried out before; nothing was written this time. */
      replayed: boolean;
    }
  | { ok: false; errors: CanvasError[] }
);

export interface StepRequest {
  actor: Actor;
  reason?: string;
  requestId?: string;
}

export interface RevertRequest extends StepRequest {
  /** Id of the change to take back. */
  change: string;
  /** Only these: object ids, or `id:path` for single fields. */
  items?: string[];
  /** Answers to the conflicts of an earlier attempt, by their `key`. */
  resolve?: Record<string, "keep" | "revert">;
}

const MAX_TRIES = 8;

/** Works on a canvas through its source. Holds neither the document nor any history itself. */
export class Canvas {
  readonly #source: CanvasSource;
  readonly #config: ResolvedConfig;

  constructor(source: CanvasSource, config: CanvasConfig = {}) {
    this.#source = source;
    this.#config = resolveConfig(config);
  }

  /** Carries out a batch: all of it or nothing. */
  async submit(request: EditRequest, options: SubmitOptions = {}): Promise<SubmitResult> {
    return this.#write(request.actor, options, request.base, async (document) => {
      const errors = requestErrors(request);
      if (errors.length > 0) return { errors };
      const extras = { ...describeRequest(request) };
      const replay = await this.#replay(request.actor, extras);
      if (replay) return replay;

      const oldest = oldestBase(request);
      let since: readonly Change[] = [];
      if (oldest !== undefined && oldest < document.version) {
        const history = await this.#source.read.changes({ after: oldest });
        if (!history.complete) return { errors: [noHistory(oldest)] };
        since = history.changes.filter((change) => change.version <= document.version);
      }
      const now = this.#config.now();
      const plan = planOperations({ document, actor: request.actor, ops: request.ops, base: request.base, since, now }, this.#config);
      const denied = await this.#refused(plan.asks);
      const all = [...plan.errors, ...denied.map(({ error }) => error)];
      if (all.length > 0) return { errors: all };
      return {
        change: plan.edits.length === 0 ? null
          : makeChange(document, request.actor, "edit", plan.edits, now, { ...extras, ...refsOf(plan) }),
        document: plan.document, refs: plan.refs, warnings: plan.warnings, ops: request.ops,
      };
    });
  }

  /** Takes back the actor's own latest step. Fields somebody else has written since stay. */
  undo(request: StepRequest): Promise<SubmitResult> {
    return this.#step("undo", request);
  }

  /** Repeats the actor's latest undone step. */
  redo(request: StepRequest): Promise<SubmitResult> {
    return this.#step("redo", request);
  }

  /** Whether the actor has a step to undo and one to redo, for buttons. */
  async steps(actor: Actor): Promise<{ undo: boolean; redo: boolean }> {
    const document = await this.#source.read.document();
    const [undo, redo] = await Promise.all([nextToUndo, nextToRedo].map((pick) => this.#search(document, (changes) => pick(changes, actor))));
    return { undo: undo?.change !== undefined, redo: redo?.change !== undefined };
  }

  #step(mode: "undo" | "redo", request: StepRequest): Promise<SubmitResult> {
    return this.#write(request.actor, {}, undefined, async (document) => {
      const errors = stepErrors(request);
      if (errors.length > 0) return { errors };
      const extras = { ...describeRequest({ ...request, ops: mode }) };
      const replay = await this.#replay(request.actor, extras);
      if (replay) return replay;

      const pick = mode === "undo" ? nextToUndo : nextToRedo;
      const found = await this.#search(document, (changes) => pick(changes, request.actor));
      if (!found.change) {
        const message = `没有可以${mode === "undo" ? "撤销" : "重做"}的改动${found.complete ? "" : "，更早的历史已被清理"}`;
        return { errors: [{ code: "nothing_to_undo", message }] };
      }
      const input: ReverseInput = { document, actor: request.actor, target: found.change, later: found.later, mode };
      const denied = new Map<string, string>();
      let result: Reverse;
      // Whatever the host refuses is left out, so that a locked object cannot block older steps.
      for (;;) {
        result = planReverse({ ...input, denied }, this.#config);
        const refused = await this.#refused(result.asks);
        const news = refused.filter(({ ask }) => !denied.has(ask.id));
        if (refused.length === 0) break;
        if (news.length === 0) return { errors: refused.map(({ error }) => error) };
        for (const { ask, reason } of news) denied.set(ask.id, reason);
      }
      const { edits, skipped } = result;
      // Recorded even if everything was skipped; otherwise the next undo would try this step again.
      const change = makeChange(document, request.actor, mode, edits, this.#config.now(), {
        ...extras, target: found.change.id, ...(skipped.length > 0 && { skipped }),
      });
      return { change, document: { ...result.document, version: change.version }, skipped };
    });
  }

  /** Takes back any one change, or parts of it. Lists conflicts instead of overwriting. */
  revert(request: RevertRequest, options: SubmitOptions = {}): Promise<SubmitResult> {
    return this.#write(request.actor, options, undefined, async (document) => {
      const errors = [...stepErrors(request), ...revertErrors(request)];
      if (errors.length > 0) return { errors };
      const { actor, items, resolve } = request;
      const extras = { ...describeRequest({ ...request, ops: ["revert", request.change, items ?? null, resolve ?? null] }) };
      const replay = await this.#replay(actor, extras);
      if (replay) return replay;

      const found = await this.#search(document, (changes) => changes.find((change) => change.id === request.change));
      const target = found.change;
      if (!target) {
        const message = `找不到改动 ${quote(request.change, 64)}${found.complete ? "" : "，它可能在已清理的历史里"}`;
        return { errors: [{ code: "change_not_found", message }] };
      }
      if (target.undoable === false) {
        return { errors: [{ code: "not_undoable", id: target.id, message: `改动 ${target.id} 不能撤回` }] };
      }
      const allowed = decide(this.#config.allowRevert(actor, target));
      if (!allowed.allow) {
        const reason = allowed.reason ?? (sameActor(actor, target.actor) ? "使用方不允许" : "这是别人的改动");
        return { errors: [{ code: "not_allowed_to_revert", id: target.id, message: `不能退回 ${target.id}：${reason}` }] };
      }
      const result = planReverse({ document, actor, target, later: found.later, mode: "revert", items, resolve }, this.#config);
      if (result.unknown.length > 0) {
        const keys = [...new Set(target.edits.map(editKey))];
        return {
          errors: result.unknown.map((name) => ({
            code: "invalid_request" as const, field: "items", allowed: keys, message: `改动 ${target.id} 里没有 ${quote(name, 120)}`,
          })),
        };
      }
      const refused = await this.#refused(result.asks);
      const all: CanvasError[] = [
        ...result.conflicts.map(({ info, message }) => ({ code: "conflict" as const, id: info.id, message, conflict: info })),
        ...refused.map(({ error }) => error),
      ];
      if (all.length > 0) return { errors: all };
      const { edits, skipped } = result;
      const change = edits.length === 0 ? null : makeChange(document, actor, "revert", edits, this.#config.now(), {
        ...extras, target: target.id, ...(skipped.length > 0 && { skipped }),
      });
      return { change, document: result.document, skipped };
    });
  }

  /** Text for an agent. See `View` for what can be asked. Throws `ReadError` for a wrong request. */
  async read(view: View, options: ReadOptions = {}): Promise<Reading> {
    const document = await this.#document();
    const since = view.kind === "changes" ? view.since : options.since;
    let changes: readonly Change[] = [];
    if (since !== undefined && since < document.version) {
      const history = await this.#source.read.changes({ after: since });
      if (!history.complete) throw new ReadError("history_unavailable", noHistory(since).message);
      // A change may have come in between the two reads; it belongs to the next reading.
      changes = history.changes.filter((change) => change.version <= document.version);
    }
    return readDocument(document, changes, view, options, this.#config);
  }

  async document(): Promise<CanvasDocument> {
    return this.#document();
  }

  async check(): Promise<Problem[]> {
    return checkDocument(await this.#document(), this.#config);
  }

  /** The list of changes for an interface, oldest first, with what each did to every object. */
  async changes(query: { after?: number } = {}): Promise<{ changes: { change: Change; items: ChangeItem[] }[]; complete: boolean }> {
    const document = await this.#document();
    const { changes, complete } = await this.#source.read.changes({ after: query.after ?? 0 });
    return { complete, changes: changes.map((change) => ({ change, items: describeChange(change, document, this.#config.types) })) };
  }

  /** A copy of some objects for the `paste` operation. */
  async copy(ids: readonly string[]): Promise<Clip> {
    return copyObjects(await this.#document(), ids, this.#config.derivedEdges);
  }

  /** Reports measured sizes, for an interface that shows the canvas. */
  async measure(sizes: Record<string, Size>): Promise<void> {
    await this.#source.execute.measure?.(sizes);
  }

  // --- shared by everything that writes ----------------------------------------------

  async #document(): Promise<CanvasDocument> {
    const document = await this.#source.read.document();
    assertVersion(document);
    return document;
  }

  async #write(
    actor: Actor, options: SubmitOptions, base: number | undefined, work: (document: CanvasDocument) => Promise<Work>,
  ): Promise<SubmitResult> {
    let document: CanvasDocument;
    try {
      document = await this.#document();
    } catch (error) {
      if (!(error instanceof DocumentError) || error.code !== "unsupported_version") throw error;
      return { ok: false, version: 0, base: base ?? 0, errors: [{ code: "unsupported_version", message: error.message }] };
    }
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      if (tries > 0) document = await this.#document();
      const result = await work(document);
      if ("errors" in result) {
        return { ok: false, errors: result.errors, ...(await this.#outlook(document, actor, base, options)) };
      }
      const { skipped = [], refs = {}, warnings = [] } = result;
      const done = { ok: true as const, skipped, refs, warnings, replayed: "replayed" in result };
      const check = options.check ?? (options.dryRun || actor?.kind === "agent");
      const finish = async (change: Change | null, after: CanvasDocument, dryRun: boolean): Promise<SubmitResult> => {
        // A large batch takes a while to plan and again to check. In between, whoever works on the
        // same thread, such as a canvas on screen, gets a turn.
        if (check && change) await pause();
        return {
          ...done, change, dryRun, problems: check && change ? this.#problemsOf(change, after) : [],
          ...(await this.#outlook(dryRun ? document : after, actor, base, options)),
        };
      };
      if (done.replayed || !result.change) return finish(result.change, document, options.dryRun === true && !done.replayed);
      if (options.dryRun) return finish(result.change, result.document, true);

      const answer = await this.#source.execute.commit({
        change: result.change, expectedVersion: document.version, document: result.document,
        ...(result.ops && { ops: result.ops }),
      });
      if (answer.ok) {
        if (!answer.change) return finish(result.change, result.document, false);
        // The source wrote something of its own: its word counts, about the change and its names.
        const after = await this.#document();
        done.refs = answer.change.refs ?? refs;
        const lost = Object.entries(done.refs).filter(([, id]) => !kindOf(after, id));
        if (!answer.change.refs && lost.length > 0) {
          done.refs = Object.fromEntries(Object.entries(done.refs).filter(([, id]) => kindOf(after, id)));
          done.warnings = [...warnings, {
            code: "refs_missing", ids: [], message: `数据来源换了标识，却没有给出 refs，所以不知道 ${lost.map(([name]) => name).join("、")} 是哪个对象`,
          }];
        }
        return finish(answer.change, after, false);
      }
      if (!answer.stale) {
        const error: CanvasError = { code: "rejected", message: answer.reason };
        if (answer.code !== undefined) error.sourceCode = answer.code;
        return { ok: false, errors: [error], ...(await this.#outlook(document, actor, base, options)) };
      }
    }
    return {
      ok: false, errors: [{ code: "busy", message: `画布一直在变，试了 ${MAX_TRIES} 次都没能写入，请稍后再试` }],
      ...(await this.#outlook(document, actor, base, options)),
    };
  }

  /** What the actor learns besides the outcome: the version, and what others did. */
  async #outlook(document: CanvasDocument, actor: Actor, base: number | undefined, options: SubmitOptions) {
    const { version } = document;
    if (typeof base !== "number" || base >= version || base < 0) return { version, base: version };
    const { changes, complete } = await this.#source.read.changes({ after: base });
    if (!complete) return { version, base };
    const news = digestChanges(changes, { since: base, until: version, actor, budget: Math.max(240, options.newsBudget ?? 2000) });
    return news.count > 0 ? { version, base: news.base, news } : { version, base: news.base };
  }

  #problemsOf(change: Change, document: CanvasDocument): Problem[] {
    const touched = new Set(change.edits.map((edit) => edit.id));
    return checkDocument(document, this.#config).filter((problem) => problem.ids.some((id) => touched.has(id)));
  }

  /** Requirement A-13: the outcome of the same request, if it was carried out before. */
  async #replay(actor: Actor, extras: Partial<Change>): Promise<Work | undefined> {
    const { requestId, requestHash } = extras;
    if (requestId === undefined) return undefined;
    const { read } = this.#source;
    const earlier = read.request
      ? await read.request(actor, requestId)
      : (await read.changes({ after: 0 })).changes.find((change) => change.requestId === requestId && sameActor(change.actor, actor));
    if (!earlier) return undefined;
    if (earlier.requestHash !== undefined && earlier.requestHash !== requestHash) {
      return { errors: [{ code: "request_id_reused", field: "requestId", message: `requestId ${quote(requestId, 64)} 已用于另一个不同的请求（改动 ${earlier.id}）` }] };
    }
    return { replayed: true, change: earlier, document: await this.#document(), refs: earlier.refs ?? {}, skipped: earlier.skipped ?? [] };
  }

  /** Reads the history backwards in growing steps, so that a recent change is found quickly. */
  async #search(document: CanvasDocument, pick: (changes: readonly Change[]) => Change | undefined) {
    for (let span = 64; ; span *= 4) {
      const after = Math.max(0, document.version - span);
      const history = await this.#source.read.changes({ after });
      const changes = history.changes.filter((change) => change.version <= document.version);
      const change = pick(changes);
      if (change) return { change, later: changes.filter((c) => c.version > change.version), complete: true };
      if (after === 0 || !history.complete) return { change: undefined, later: [], complete: history.complete };
    }
  }

  async #refused(asks: readonly PermissionRequest[]): Promise<{ ask: PermissionRequest; error: CanvasError; reason: string }[]> {
    const { authorize } = this.#config;
    if (!authorize) return [];
    const answers = await Promise.all(asks.map(async (ask) => ({ ask, answer: await authorize(ask) })));
    return answers.flatMap(({ ask, answer }) => {
      const error = refusal(ask, answer);
      return error ? { ask, error, reason: decide(answer).reason ?? "使用方不允许" } : [];
    });
  }
}

type Work =
  | { errors: CanvasError[] }
  | {
      change: Change | null;
      document: CanvasDocument;
      refs?: Record<string, string>;
      warnings?: Notice[];
      skipped?: Skipped[];
      ops?: EditRequest["ops"];
      replayed?: true;
    };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeChange(
  document: CanvasDocument, actor: Actor, kind: ChangeKind, edits: Edit[], now: Date, extras: Partial<Change>,
): Change {
  const version = document.version + 1;
  return { id: `c${version}`, version, kind, actor: cloneJson(actor), at: now.toISOString(), edits, ...extras };
}

const refsOf = (plan: Plan): Partial<Change> => (Object.keys(plan.refs).length > 0 ? { refs: plan.refs } : {});

/** The parts of a change that come straight from the request. */
function describeRequest(request: { reason?: string; requestId?: string; ops: unknown }): Partial<Change> {
  const extras: Partial<Change> = {};
  if (request.reason !== undefined) extras.reason = request.reason;
  if (request.requestId !== undefined) {
    extras.requestId = request.requestId;
    extras.requestHash = hashText(canonical(request.ops));
  }
  return extras;
}

function oldestBase(request: EditRequest): number | undefined {
  const bases = [request.base, ...request.ops.map((op) => (op as { base?: unknown } | null)?.base)]
    .filter((base): base is number => typeof base === "number");
  return bases.length > 0 ? Math.min(...bases) : undefined;
}

const noHistory = (base: number): CanvasError => ({
  code: "history_unavailable", field: "base", message: `版本 ${base} 之后的历史不完整，无法判断有没有冲突，请重新读取画布`,
});

function versionErrors(document: CanvasDocument): CanvasError[] {
  try {
    assertVersion(document);
    return [];
  } catch (error) {
    if (error instanceof DocumentError && error.code === "unsupported_version") {
      return [{ code: "unsupported_version", message: error.message }];
    }
    throw error;
  }
}

const invalid = (field: string, message: string): CanvasError => ({ code: "invalid_request", field, message });

function stepErrors({ actor, reason, requestId }: StepRequest): CanvasError[] {
  const errors: CanvasError[] = [];
  const named = isObject(actor) && (actor.kind === "user" || actor.kind === "agent") && typeof actor.id === "string" && actor.id !== "";
  if (!named) errors.push(invalid("actor", "actor 需要 kind（user 或 agent）和 id"));
  if (reason !== undefined && (typeof reason !== "string" || reason.length > 1000)) {
    errors.push(invalid("reason", "reason 必须是不超过 1000 个字符的文字"));
  }
  if (requestId !== undefined && (typeof requestId !== "string" || requestId === "" || requestId.length > 200)) {
    errors.push(invalid("requestId", "requestId 必须是 1 到 200 个字符的文字"));
  }
  return errors;
}

function requestErrors(request: EditRequest): CanvasError[] {
  const errors = stepErrors(request);
  const { base, ops, actor } = request;
  if (!Array.isArray(ops) || ops.length === 0) errors.push(invalid("ops", "ops 至少要有一条操作"));
  if (base !== undefined && (!Number.isInteger(base) || base < 0)) errors.push(invalid("base", "base 必须是读到的版本号"));
  if (base === undefined && isObject(actor) && actor.kind === "agent") {
    errors.push({ code: "base_required", field: "base", message: "请带上 base：最近一次读取或写入结果里的 base" });
  }
  return errors;
}

function revertErrors({ change, items, resolve }: RevertRequest): CanvasError[] {
  const errors: CanvasError[] = [];
  if (typeof change !== "string") errors.push(invalid("change", "change 必须是改动的标识，如 c12"));
  if (items !== undefined && (!Array.isArray(items) || items.length === 0 || !items.every((item) => typeof item === "string"))) {
    errors.push(invalid("items", "items 必须是标识或 标识:路径 的列表，不能为空"));
  }
  if (resolve !== undefined && (!isObject(resolve) || !Object.values(resolve).every((v) => v === "keep" || v === "revert"))) {
    errors.push(invalid("resolve", "resolve 的值只能是 keep 或 revert"));
  }
  return errors;
}

const ACTION = { create: "新建", update: "修改", move: "移动", resize: "改大小", delete: "删除" } as const;

function refusal(ask: PermissionRequest, answer: Decision): CanvasError | undefined {
  const { allow, reason } = decide(answer);
  if (allow) return undefined;
  const error: CanvasError = {
    code: "denied", id: ask.id,
    message: `不允许${ACTION[ask.action]}${KIND_NAME[ask.kind]} ${ask.id}：${reason ?? "使用方没有说明原因"}`,
  };
  if (ask.op !== undefined) error.op = ask.op;
  return error;
}

/** Works on a canvas kept by `source`: the library's own, or one the host implements. */
export function createCanvas(options: CanvasConfig & { source: CanvasSource }): Canvas {
  return new Canvas(options.source, options);
}

/** Lets other work on this thread go first, where the surroundings have timers. */
function pause(): Promise<void> {
  const { setTimeout } = globalThis as { setTimeout?: (work: () => void, ms: number) => unknown };
  return new Promise((done) => {
    if (setTimeout) setTimeout(done, 0);
    else done();
  });
}
