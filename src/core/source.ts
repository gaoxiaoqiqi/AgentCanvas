import { applyEdits, actorKey, assertVersion, withComputed, withMeasured } from "./document.ts";
import type { Actor, CanvasDocument, Change, JsonObject, MaybePromise, Size, SubmittedOperation } from "./types.ts";

export interface CommitInput {
  /** What to write and to record in the history. */
  change: Change;
  /** Write only if this is still the current version. */
  expectedVersion: number;
  /** The document as it would be afterwards. */
  document: CanvasDocument;
  /** The operations behind the change, `$ref` names included. Absent for undo, redo and revert. */
  ops?: readonly SubmittedOperation[];
}

export type CommitResult =
  /** `change`: what was really written, if it differs from the plan. */
  | { ok: true; change?: Change }
  /** Somebody else wrote first. The library reads again and works the change out anew. */
  | { ok: false; stale: true }
  | { ok: false; stale?: false; reason: string; code?: string };

/** Where a canvas lives. Implement it to keep documents and history in a system of your own. */
export interface CanvasSource {
  read: {
    document(): MaybePromise<CanvasDocument>;
    /** Changes with a version greater than `after`, oldest first. `complete`: none is missing. */
    changes(query: { after: number }): MaybePromise<{ changes: readonly Change[]; complete: boolean }>;
    /** The change this actor made with this request id. Without it the whole history is searched. */
    request?(actor: Actor, requestId: string): MaybePromise<Change | undefined>;
  };
  execute: {
    /** Checks the version and writes in one step that nothing else can come between. */
    commit(input: CommitInput): MaybePromise<CommitResult>;
    /** Keeps sizes measured by an interface. Not a change of content. */
    measure?(sizes: Record<string, Size>): MaybePromise<void>;
  };
}

export interface MemorySource extends CanvasSource {
  /** What to save. Both parts are never changed in place, so they can be kept as they are. */
  snapshot(): { document: CanvasDocument; changes: readonly Change[] };
  /** Supplies values worked out elsewhere; null clears them. Not a change of content. */
  setComputed(values: Record<string, JsonObject | null>): void;
  /** Calls `listener` whenever there is another document. Returns how to stop. */
  subscribe(listener: () => void): () => void;
}

/** The library's own document: kept in memory, saved by the host from `snapshot()`. */
export function createMemorySource(start: { document: CanvasDocument; changes?: readonly Change[] }): MemorySource {
  assertVersion(start.document);
  let document = start.document;
  const changes = [...(start.changes ?? [])];
  const requests = new Map<string, Change>();
  const listeners = new Set<() => void>();
  const replace = (next: CanvasDocument) => {
    if (next === document) return;
    document = next;
    for (const listener of [...listeners]) listener();
  };
  const remember = (change: Change) => {
    if (change.requestId !== undefined) requests.set(`${actorKey(change.actor)} ${change.requestId}`, change);
  };
  changes.forEach(remember);

  return {
    read: {
      document: () => document,
      changes({ after }) {
        const first = changes[0]?.version ?? document.version + 1;
        let from = changes.length;
        while (from > 0 && (changes[from - 1] as Change).version > after) from--;
        return { changes: changes.slice(from), complete: after >= first - 1 };
      },
      request: (actor, requestId) => requests.get(`${actorKey(actor)} ${requestId}`),
    },
    execute: {
      commit({ change, expectedVersion }) {
        if (document.version !== expectedVersion) return { ok: false, stale: true };
        const next = { ...applyEdits(document, change.edits), version: change.version };
        changes.push(change);
        remember(change);
        replace(next);
        return { ok: true };
      },
      measure(sizes) {
        replace(withMeasured(document, sizes));
      },
    },
    snapshot: () => ({ document, changes: [...changes] }),
    setComputed(values) {
      replace(withComputed(document, values));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
