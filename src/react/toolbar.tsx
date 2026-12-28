import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type { Point } from "../core/types.ts";
import { useControls } from "./context.ts";
import { boxAt } from "./hit.ts";
import { layoutItems } from "./menu.ts";

export interface ToolbarProps {
  /** The node types offered, in this order. Default: all. */
  types?: readonly string[];
  /** Node types in a menu instead, in groups with a name. For canvases with many types. */
  more?: readonly { title: string; types: readonly string[] }[];
  /** Buttons of your own, after the others. */
  children?: ReactNode;
}

/**
 * Undo, new nodes and boxes, layouts, and what can be done with the selection. To be placed among
 * the children of `CanvasView`. Abilities that are turned off have no button.
 */
export function Toolbar({ types: wanted, more = [], children }: ToolbarProps): ReactNode {
  const { commands, document } = useControls();
  const { engine } = commands;
  const selected = useSyncExternalStore(engine.subscribeSelection, () => engine.selected, () => engine.selected);
  const steps = useSteps();
  const locked = document.readonly === true;
  const objects = selected.filter((id) => Object.hasOwn(document.nodes, id) || Object.hasOwn(document.boxes, id));
  const types = wanted ? wanted.flatMap((name) => commands.types.get(name) ?? []) : commands.types.list();
  const sections = [
    commands.can("undo") && (
      <>
        <Tool label="撤销" title="撤销我的上一步（Ctrl Z）" off={!steps.undo} run={() => commands.undo()}><Arrow /></Tool>
        <Tool label="重做" title="重做（Ctrl Shift Z）" off={!steps.redo} run={() => commands.redo()}><Arrow flipped /></Tool>
      </>
    ),
    commands.can("create") && (
      <>
        {types.map(({ type, title, description }) => (
          <NewNode key={type} type={type} title={title} description={description} off={locked} />
        ))}
        {more.length > 0 && (
          <Tool
            label="更多节点" title="所有能添加的节点" off={locked} menu
            run={(button) => commands.openMenu(button, more.flatMap((group) => group.types.flatMap((name) => commands.types.get(name) ?? [])
              .map(({ type, title }, i) => ({ id: `new:${type}`, label: title, ...(i === 0 && { heading: group.title }), run: () => commands.addNode(type) }))))}
          />
        )}
        <Tool
          label="盒子" title={objects.length > 0 ? "把选中的节点放进一个新盒子" : "新建一个空盒子"} off={locked}
          run={() => commands.addBox()}
        />
      </>
    ),
    commands.can("arrange") && (
      <Tool label="布局" title="切换布局，收起或展开盒子" off={locked} menu run={(button) => commands.openMenu(button, layoutItems(commands))} />
    ),
    (commands.can("copy") || commands.can("remove")) && (
      <>
        {commands.can("copy") && <Tool label="副本" title="给选中的做一份副本（Ctrl D）" off={locked || objects.length === 0} run={() => commands.duplicate(selected)} />}
        {commands.can("remove") && (
          <Tool label="删除" title="删除选中的（Del）" off={selected.length === 0 || selected.every((id) => commands.locked(id))} run={() => commands.remove(selected)} />
        )}
      </>
    ),
    children,
  ].filter((section) => section !== false && section !== undefined && section !== null);
  return (
    <div
      className="ac-bar" role="toolbar" aria-label="工具栏"
      onKeyDown={(event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
        const now = buttons.indexOf(event.target as HTMLElement);
        if (step === undefined || now < 0) return;
        buttons[(now + step + buttons.length) % buttons.length]?.focus();
        event.preventDefault();
      }}
    >
      {sections.map((section, i) => <Fragment key={i}>{i > 0 && <span className="ac-bar-gap" />}{section}</Fragment>)}
    </div>
  );
}

interface ToolProps {
  label: string;
  title: string;
  off: boolean;
  menu?: boolean;
  /** Instead of the label. */
  children?: ReactNode;
  run(button: HTMLElement): unknown;
}

/** Not `disabled`: a button that has just been used would lose the keyboard focus. */
function Tool({ label, title, off, menu, children, run }: ToolProps): ReactNode {
  return (
    <button
      type="button" title={title} aria-label={label} aria-disabled={off || undefined} aria-haspopup={menu ? "menu" : undefined}
      onClick={(event) => {
        if (off) return;
        if (event.detail > 0) giveBack(event.currentTarget);
        void run(event.currentTarget);
      }}
    >
      {children ?? label}{menu && " ▾"}
    </button>
  );
}

/** After a click the keys should work on the canvas again. */
const giveBack = (button: HTMLElement) => button.closest<HTMLElement>(".agentcanvas")?.focus({ preventScroll: true });

const SLACK = 4;

/** Click: the node goes where there is room. Drag: it goes where it is dropped. */
function NewNode({ type, title, description, off }: { type: string; title: string; description: string | undefined; off: boolean }): ReactNode {
  const { commands } = useControls();
  const press = useRef<{ start: Point; stop: AbortController; dragging: boolean } | undefined>(undefined);
  const dragged = useRef(false);
  const end = () => {
    const { stop, dragging } = press.current ?? {};
    press.current = undefined;
    stop?.abort();
    if (dragging) commands.engine.setDraft(undefined);
  };
  useEffect(() => end, []);

  /** Where the node would go, if the pointer is over free canvas. */
  const spot = (button: HTMLElement, x: number, y: number) => {
    const root = button.closest(".agentcanvas") as HTMLElement;
    const under = window.document.elementFromPoint(x, y);
    if (!under || !root.contains(under) || under.closest(".ac-controls")) return undefined;
    const { left, top } = root.getBoundingClientRect();
    const at = commands.engine.toCanvas({ x: x - left, y: y - top });
    const size = commands.sizeOfNew(type);
    return { rect: { x: at.x - size.w / 2, y: at.y - 16, ...size }, box: boxAt(commands.engine.scene, at) };
  };

  return (
    <button
      type="button" aria-label={`添加${title}`} aria-disabled={off || undefined} data-new={type}
      title={`${description ? `${description}。` : ""}点一下添加，或拖到画布上`}
      onPointerDown={(event) => {
        dragged.current = false;
        if (off || event.button !== 0) return;
        end();
        const stop = new AbortController();
        press.current = { start: { x: event.clientX, y: event.clientY }, stop, dragging: false };
        event.currentTarget.setPointerCapture(event.pointerId);
        window.addEventListener("blur", end, { signal: stop.signal });
        window.addEventListener("keydown", (key) => {
          if (key.key !== "Escape" || !press.current?.dragging) return;
          key.preventDefault();
          key.stopPropagation();
          end();
        }, { signal: stop.signal, capture: true });
      }}
      onPointerMove={(event) => {
        const now = press.current;
        if (!now) return;
        if (event.buttons === 0) {
          end();
          return;
        }
        if (!now.dragging && Math.hypot(event.clientX - now.start.x, event.clientY - now.start.y) < SLACK) return;
        now.dragging = dragged.current = true;
        const to = spot(event.currentTarget, event.clientX, event.clientY);
        commands.engine.setDraft(to ? { marquee: to.rect, ...(to.box !== undefined && { target: to.box }) } : undefined);
      }}
      onPointerUp={(event) => {
        const to = press.current?.dragging ? spot(event.currentTarget, event.clientX, event.clientY) : undefined;
        end();
        if (to) {
          giveBack(event.currentTarget);
          void commands.createNode(type, to.rect, to.box ?? null);
        }
      }}
      onLostPointerCapture={end}
      onClick={(event) => {
        if (off || (event.detail > 0 && dragged.current)) return; // the click that ends a drag, also one that was called off
        if (event.detail > 0) giveBack(event.currentTarget);
        void commands.addNode(type);
      }}
    >
      {title}
    </button>
  );
}

/** Whether there is something to undo and to redo; asked again after every change of the document. */
function useSteps(): { undo: boolean; redo: boolean } {
  const { commands, document } = useControls();
  const [steps, setSteps] = useState({ undo: false, redo: false });
  const { version } = document;
  useEffect(() => {
    let current = true;
    void commands.steps().then((next) => { if (current) setSteps(next); });
    return () => { current = false; };
  }, [commands, version]);
  return steps;
}

function Arrow({ flipped }: { flipped?: boolean }): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={flipped ? { scale: "-1 1" } : undefined}>
      <path d="M6 3 2.5 6.5 6 10M3 6.5h6.5a3.5 3.5 0 0 1 0 7H7" />
    </svg>
  );
}
