import { sameActor } from "./document.ts";
import { NodeTypes } from "./nodes.ts";
import type { Actor, CanvasConfig, Change, Decision, EdgeType, ObjectKind } from "./types.ts";

/** The configuration with its defaults filled in. Build once and reuse: it checks every node type. */
export interface ResolvedConfig {
  types: NodeTypes;
  edgeTypes: Map<string, EdgeType> | undefined;
  derivedEdges: string[];
  authorize: CanvasConfig["authorize"];
  canConnect: CanvasConfig["canConnect"];
  allowCoordinates(actor: Actor): boolean;
  allowRevert(actor: Actor, change: Change): Decision;
  checks: NonNullable<CanvasConfig["checks"]>;
  createId: ((kind: ObjectKind) => string) | undefined;
  now(): Date;
}

const resolved = new WeakMap<CanvasConfig, ResolvedConfig>();

export function resolveConfig(config: CanvasConfig = {}): ResolvedConfig {
  const known = resolved.get(config);
  if (known) return known;
  const result: ResolvedConfig = {
    types: new NodeTypes(config.types ?? []),
    edgeTypes: config.edgeTypes && new Map(config.edgeTypes.map((type) => [type.type, type])),
    derivedEdges: (config.edgeTypes ?? []).filter((type) => type.derived).map((type) => type.type),
    authorize: config.authorize?.bind(config),
    canConnect: config.canConnect?.bind(config),
    allowCoordinates: config.allowCoordinates?.bind(config) ?? ((actor) => actor.kind === "user"),
    allowRevert: config.allowRevert?.bind(config) ??
      ((actor, change) => actor.kind === "user" || sameActor(actor, change.actor)),
    checks: config.checks ?? [],
    createId: config.createId?.bind(config),
    now: config.now?.bind(config) ?? (() => new Date()),
  };
  resolved.set(config, result);
  return result;
}

export function decide(decision: Decision): { allow: boolean; reason: string | undefined } {
  return typeof decision === "boolean"
    ? { allow: decision, reason: undefined }
    : { allow: decision.allow, reason: decision.reason };
}
