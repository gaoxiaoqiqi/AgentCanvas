import type { Point, Rect } from "../core/types.ts";

/** `x`, `y`: the canvas point at the top-left corner of the view. */
export interface Camera extends Point {
  zoom: number;
}

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;

export const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

export const toCanvas = (camera: Camera, point: Point): Point =>
  ({ x: camera.x + point.x / camera.zoom, y: camera.y + point.y / camera.zoom });

/** Zooms so that the canvas point under `at` (in view pixels) stays where it is. */
export function zoomAt(camera: Camera, at: Point, zoom: number): Camera {
  const next = clampZoom(zoom);
  const fixed = toCanvas(camera, at);
  return { x: fixed.x - at.x / next, y: fixed.y - at.y / next, zoom: next };
}

/** Shows all of `rect`, centred, never larger than `maxZoom`. */
export function fitRect(rect: Rect, view: { w: number; h: number }, padding = 40, maxZoom = 1): Camera {
  const zoom = clampZoom(Math.min(maxZoom, (view.w - 2 * padding) / Math.max(1, rect.w), (view.h - 2 * padding) / Math.max(1, rect.h)));
  return { x: rect.x + rect.w / 2 - view.w / zoom / 2, y: rect.y + rect.h / 2 - view.h / zoom / 2, zoom };
}

/**
 * Where canvas and DOM put the origin, in CSS pixels. Rounded to whole device pixels and used by
 * both layers, so that they cannot differ by a fraction.
 */
export function originOnScreen(camera: Camera, dpr: number): Point {
  return { x: Math.round(-camera.x * camera.zoom * dpr) / dpr, y: Math.round(-camera.y * camera.zoom * dpr) / dpr };
}

/** The canvas area in view, widened by `margin` view pixels. */
export function viewRect(camera: Camera, view: { w: number; h: number }, margin = 0): Rect {
  return {
    x: camera.x - margin / camera.zoom, y: camera.y - margin / camera.zoom,
    w: (view.w + 2 * margin) / camera.zoom, h: (view.h + 2 * margin) / camera.zoom,
  };
}
