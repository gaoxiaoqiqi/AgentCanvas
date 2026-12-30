// What lies above the canvas and belongs to the library: menu, renaming, messages, and the list for keyboard and screen reader.
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode, RefObject } from "react";
import type { CanvasDocument, Point } from "../core/types.ts";
import { lookOf } from "./boxes.ts";
import type { Looks } from "./boxes.ts";
import type { Commands } from "./commands.ts";
import type { Hit } from "./hit.ts";
import { Input } from "./input.ts";
import { contextOf, menuItems } from "./menu.ts";
import type { MenuContext, MenuItem } from "./menu.ts";
import { pointOn } from "./hit.ts";
import { rectOf } from "./scene.ts";

export interface LayerHandle {
  notify(message: string): void;
  rename(id: string): void;
  openMenu(button: HTMLElement, items: MenuItem[]): void;
}

interface Props {
  root: RefObject<HTMLDivElement | null>;
  commands: Commands;
  document: CanvasDocument;
  looks: Looks;
  menu: ((items: MenuItem[], context: MenuContext) => MenuItem[]) | undefined;
  handle: RefObject<LayerHandle | null>;
}

const SHOWN_FOR = 5000;

export function Layer({ root, commands, document, looks, menu, handle }: Props): ReactNode {
  const [opened, setOpened] = useState<{ at: Point; items: MenuItem[]; button?: HTMLElement }>();
  const [renaming, setRenaming] = useState<string>();
  const [messages, setMessages] = useState<{ key: number; text: string }[]>([]);
  const tip = useRef<HTMLDivElement>(null);
  const customize = useRef(menu);
  useLayoutEffect(() => { customize.current = menu; });

  const notify = useCallback((text: string) => {
    const key = Math.random();
    setMessages((old) => [...old.filter((m) => m.text !== text), { key, text }].slice(-3));
    setTimeout(() => setMessages((old) => old.filter((m) => m.key !== key)), SHOWN_FOR);
  }, []);
  const rename = useCallback((id: string) => {
    if (!commands.can("rename")) return;
    if (commands.locked(id)) notify("这里是只读的");
    else if (commands.nameOf(id) !== undefined) setRenaming(id);
  }, [commands, notify]);
  const openMenu = useCallback((button: HTMLElement, items: MenuItem[]) => {
    const [place, frame] = [button.getBoundingClientRect(), (root.current as HTMLElement).getBoundingClientRect()];
    setOpened((old) => (old?.button === button ? undefined : { at: { x: place.left - frame.left, y: place.bottom - frame.top + 6 }, items, button }));
  }, [root]);
  useLayoutEffect(() => {
    handle.current = { notify, rename, openMenu };
    return () => { handle.current = null; };
  }, [handle, notify, openMenu, rename]);

  useEffect(() => {
    const element = root.current;
    if (!element) return undefined;
    return new Input(commands, {
      root: element, rename,
      openMenu(at, hit: Hit | undefined) {
        const context = contextOf(commands, commands.engine.toCanvas(at), hit);
        const items = menuItems(commands, context, rename);
        const shown = customize.current?.(items, context) ?? items;
        setOpened(shown.length > 0 ? { at, items: shown } : undefined);
      },
      tip(text, at) {
        const label = tip.current;
        if (!label) return;
        label.hidden = text === undefined;
        label.textContent = text ?? "";
        if (at) label.style.transform = `translate(${at.x + 16}px, ${at.y + 16}px)`;
      },
    }).attach();
  }, [commands, rename, root]);

  const close = useCallback((refocus: boolean) => {
    setOpened(undefined);
    if (refocus) root.current?.focus({ preventScroll: true });
  }, [root]);
  const finish = useCallback((id: string, text: string | undefined) => {
    setRenaming(undefined);
    root.current?.focus({ preventScroll: true });
    if (text !== undefined) void commands.rename(id, text);
  }, [commands, root]);

  return (
    <>
      <ObjectList commands={commands} document={document} looks={looks} />
      <div className="ac-layer">
        <div ref={tip} className="ac-tip" hidden />
        {renaming !== undefined && <Rename key={renaming} id={renaming} commands={commands} done={finish} />}
        {opened && <Menu key={`${opened.at.x} ${opened.at.y}`} {...opened} commands={commands} close={close} />}
        <div className="ac-messages" role="status">{messages.map(({ key, text }) => <div key={key}>{text}</div>)}</div>
      </div>
    </>
  );
}

function Menu({ at, items, button, commands, close }: { at: Point; items: MenuItem[]; button?: HTMLElement; commands: Commands; close(refocus: boolean): void }): ReactNode {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = list.current as HTMLDivElement;
    const { view } = commands.engine;
    const x = Math.max(4, Math.min(at.x, view.w - element.offsetWidth - 4));
    // Above the button if there is no room below it: it has to stay in reach.
    const above = button && at.y + element.offsetHeight + 4 > view.h ? at.y - button.offsetHeight - 12 - element.offsetHeight : at.y;
    const y = Math.max(4, Math.min(above, view.h - element.offsetHeight - 4));
    element.style.transform = `translate(${x}px, ${y}px)`;
    element.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [at, button, commands]);
  useEffect(() => {
    const outside = (event: Event) => {
      const target = event.target as Node;
      // The button that has opened the menu closes it itself, when it is clicked.
      if (!list.current?.contains(target) && !button?.contains(target)) close(false);
    };
    window.addEventListener("pointerdown", outside, true);
    const stop = commands.engine.subscribeCamera(() => close(true));
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      stop();
    };
  }, [button, close, commands]);
  return (
    <div
      ref={list} className="ac-menu ac-controls" role="menu" onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
        const now = buttons.indexOf(document.activeElement as HTMLElement);
        const next = { ArrowDown: now + 1, ArrowUp: now - 1, Home: 0, End: buttons.length - 1 }[event.key];
        if (next !== undefined) buttons[(next + buttons.length) % buttons.length]?.focus();
        else if (event.key === "Escape" || event.key === "Tab") close(true);
        else return;
        event.preventDefault();
      }}
    >
      {items.map((item) => (
        <Fragment key={item.id}>
          {item.heading && <div className="ac-menu-head" role="presentation">{item.heading}</div>}
          <button
            type="button" role="menuitem" disabled={item.disabled} data-danger={item.danger ? "" : undefined} data-divided={item.divided ? "" : undefined}
            onClick={() => { close(true); item.run(); }}
          >
            <span>{item.label}</span>{item.keys && <kbd>{item.keys}</kbd>}
          </button>
        </Fragment>
      ))}
    </div>
  );
}

function Rename({ id, commands, done }: { id: string; commands: Commands; done(id: string, text: string | undefined): void }): ReactNode {
  const field = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  const { engine } = commands;
  useLayoutEffect(() => {
    const place = () => {
      const { scene, camera: { x, y, zoom } } = engine;
      const rect = rectOf(scene, id);
      const curve = scene.edges.find(({ edge }) => edge.id === id)?.curve;
      const at = rect ?? (curve ? { ...pointOn(curve, 0.5), w: 0, h: 0 } : undefined);
      if (!at || !field.current) return;
      const width = Math.max(140, Math.min(360, at.w * zoom - 12));
      const left = (at.x - x) * zoom + (rect ? 6 : -width / 2);
      field.current.style.width = `${width}px`;
      field.current.style.transform = `translate(${left}px, ${(at.y - y) * zoom + (rect ? 4 : -16)}px)`;
    };
    place();
    field.current?.focus({ preventScroll: true });
    field.current?.select();
    return engine.subscribeCamera(place);
  }, [engine, id]);
  const finish = (text?: string) => {
    if (over.current) return; // leaving the field after Enter or Escape
    over.current = true;
    done(id, text);
  };
  return (
    <input
      ref={field} className="ac-rename ac-controls" defaultValue={commands.nameOf(id)} aria-label="名称"
      onBlur={(event) => finish(event.currentTarget.value.trim())}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return; // Enter and Escape belong to the input method
        if (event.key === "Enter") finish(event.currentTarget.value.trim());
        else if (event.key === "Escape") finish();
      }}
    />
  );
}

/** The canvas is a picture to a screen reader. This list says what is on it, and takes the keyboard focus. */
const ObjectList = memo(function ObjectList({ commands, document, looks }: { commands: Commands; document: CanvasDocument; looks: Looks }) {
  const { engine } = commands;
  const selected = useSyncExternalStore(engine.subscribeSelection, () => engine.selected, () => engine.selected);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const name = (id: string) => `ac-${document.id}-${id}`;
  const [first] = selected;
  const { nodes, boxes } = document;
  const known = first !== undefined && (Object.hasOwn(nodes, first) || Object.hasOwn(boxes, first));
  return (
    <div
      className="ac-list" role="listbox" tabIndex={0} aria-multiselectable aria-label={document.title || "画布"}
      aria-activedescendant={known ? name(first) : undefined}
    >
      {Object.values(boxes).map(({ id, title, collapsed }) => (
        <div key={id} id={name(id)} role="option" aria-selected={chosen.has(id)}>
          盒子：{[title, lookOf(looks, id).status?.text, collapsed && "已收起"].filter(Boolean).join("，")}
        </div>
      ))}
      {Object.values(nodes).map(({ id, title, type, at }) => (
        <div key={id} id={name(id)} role="option" aria-selected={chosen.has(id)}>
          {commands.types.get(type)?.title ?? type}：{title}{at.box !== null && `，在“${boxes[at.box]?.title}”里`}
        </div>
      ))}
    </div>
  );
});
