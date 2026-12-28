import { createContext, useContext } from "react";
import type { CanvasDocument } from "../core/types.ts";
import type { Commands } from "./commands.ts";

/** What controls inside a `CanvasView` work with. */
export const ControlsContext = createContext<{ commands: Commands; document: CanvasDocument } | null>(null);

/** For controls of your own: the commands of the canvas they lie on, and its document. */
export function useControls(): { commands: Commands; document: CanvasDocument } {
  const controls = useContext(ControlsContext);
  if (!controls) throw new Error("工具栏和缩放按钮只能放在 CanvasView 里");
  return controls;
}
