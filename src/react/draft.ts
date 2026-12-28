import type { Point, Rect } from "../core/types.ts";
import { rectOf } from "./scene.ts";
import type { Scene } from "./scene.ts";

/** What a gesture shows before anything is written. The document knows nothing of it. */
export interface Draft {
  /** Where the dragged objects were when the drag began, and how far they are from there. */
  move?: { from: ReadonlyMap<string, Point>; by: Point };
  resize?: { id: string; rect: Rect };
  /** An edge being drawn. */
  line?: { from: Rect; to: Rect };
  /** An edge that is left out meanwhile, because one of its ends is being moved. */
  without?: string;
  marquee?: Rect;
  /** The object something would land on. */
  target?: string;
}

/**
 * Where an object is during a gesture, or undefined if the gesture does not touch it. Counted from
 * where the drag began, so that it stays under the pointer when somebody else moves it meanwhile.
 */
export function draftRect(scene: Scene, draft: Draft | undefined, id: string): Rect | undefined {
  if (!draft) return undefined;
  if (draft.resize?.id === id) return draft.resize.rect;
  if (!draft.move) return undefined;
  const { from, by } = draft.move;
  const rect = rectOf(scene, id);
  const start = from.get(id);
  if (!rect) return undefined;
  if (start) return { ...rect, x: start.x + by.x, y: start.y + by.y };
  const home = scene.nodes.get(id)?.node.at.box ?? "";
  const [box, boxStart] = [scene.boxes.get(home)?.rect, from.get(home)];
  return box && boxStart ? { ...rect, x: rect.x - box.x + boxStart.x + by.x, y: rect.y - box.y + boxStart.y + by.y } : undefined;
}

/** Everything a gesture lifts off the lowest canvas: the objects it moves and the edges between them. */
export function liftedBy(scene: Scene, draft: Draft | undefined): Set<string> {
  const lifted = new Set<string>();
  if (!draft) return lifted;
  if (draft.without !== undefined) lifted.add(draft.without);
  if (!draft.move && !draft.resize) return lifted;
  for (const id of [...scene.boxes.keys(), ...scene.nodes.keys()]) if (draftRect(scene, draft, id)) lifted.add(id);
  for (const { edge, from, to } of scene.edges) if (lifted.has(from) || lifted.has(to)) lifted.add(edge.id);
  return lifted;
}
