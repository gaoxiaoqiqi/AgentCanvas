import {
  Component, Suspense, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef,
  useState, useSyncExternalStore,
} from "react";
import type { ComponentType, ReactNode, Ref, RefObject } from "react";
import { flushSync } from "react-dom";
import type { Canvas } from "../core/canvas.ts";
import { NodeTypes } from "../core/nodes.ts";
import type { Actor, CanvasDocument, CanvasNode, JsonObject, NodeType, Operation, Size } from "../core/types.ts";
import type { Camera } from "./camera.ts";
import { Commands } from "./commands.ts";
import type { Feature } from "./commands.ts";
import { Engine } from "./engine.ts";
import type { Inset } from "./engine.ts";
import { ControlsContext, useControls } from "./context.ts";
import { CardContext } from "./field.ts";
import type { FormOptions } from "./forms.ts";
import { Layer } from "./layer.tsx";
import type { LayerHandle } from "./layer.tsx";
import type { MenuContext, MenuItem } from "./menu.ts";
import type { EdgeStyle } from "./painter.ts";
import { TINT, tintOf } from "./painter.ts";
import type { Tint } from "./painter.ts";
import type { DrawShape } from "./shape.ts";
import { STYLE } from "./theme.ts";

export interface BodyProps<Data extends object = JsonObject> {
  node: CanvasNode;
  data: Data;
  computed: JsonObject | undefined;
  /** Nothing in this node can be changed: it, its box or the canvas is read-only, or the canvas is only being shown. */
  readonly: boolean;
  /** Changes the node on behalf of the user. Resolves to whether it was accepted; the user is told if not. */
  update(change: NodeUpdate): Promise<boolean>;
}

/** The fields of the `updateNode` operation. */
export type NodeUpdate = Omit<Extract<Operation, { op: "updateNode" }>, "op" | "id">;

/** Either a component inside a card, or a shape of its own, drawn on the canvas, for nodes that nobody types into. */
// Each type's view knows its own data.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NodeView = { Body: ComponentType<BodyProps<any>>; tint?: Tint; draw?: never } | { draw: DrawShape<any>; Body?: never; tint?: never };

const registered = new Map<string, NodeView>();

const viewOf = (views: Record<string, NodeView> | undefined, type: string): NodeView | undefined =>
  (views && Object.hasOwn(views, type) ? views[type] : registered.get(type));

/** Gives a node type its React component, or its shape. Only for the interface; `core` knows nothing of it. */
export function registerView(type: string, view: NodeView): void {
  registered.set(type, view);
}

export interface CanvasHandle {
  readonly camera: Camera;
  setCamera(camera: Camera): void;
  /** Shows the given objects, or everything. */
  fit(ids?: readonly string[]): void;
  refreshTheme(): void;
  select(ids: readonly string[]): void;
  /** Shows the user a short message for a few seconds. */
  notify(message: string): void;
  /** What menu and keyboard do, for buttons of your own. */
  readonly commands: Commands;
  /** For tests and measurements. */
  readonly engine: Engine;
}

export interface CanvasViewProps {
  document: CanvasDocument;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  types: NodeType<any>[];
  /** Where changes go. Without it the canvas can be looked at, but not changed. */
  canvas?: Canvas;
  /** Who changes things here. Default: the user "user". */
  actor?: Actor;
  /** Turns single abilities off: `{ connect: false }`. */
  features?: Partial<Record<Feature, boolean>>;
  /** The type of the edges users draw. */
  edgeType?: string;
  /** Edges of these types are not shown. */
  hiddenEdgeTypes?: readonly string[];
  /** Adds to the menu or leaves things out. */
  menu?(items: MenuItem[], context: MenuContext): MenuItem[];
  onSelect?(ids: readonly string[]): void;
  /** Views for this canvas alone; others come from `registerView`. */
  views?: Record<string, NodeView>;
  /** Selects these when the list changes. Users can still select something else. */
  selected?: readonly string[];
  /** Pixels along the borders that your controls cover. "Show everything" keeps clear of them. */
  inset?: Partial<Inset>;
  /** Read once, like `types` and `forms`. */
  edgeStyles?: Record<string, EdgeStyle>;
  forms?: Partial<FormOptions>;
  initialCamera?: Camera | "fit";
  theme?: "light" | "dark";
  /** Natural sizes of cards. Default: they are passed on to `canvas.measure`. */
  onMeasure?(sizes: Record<string, Size>): void;
  /** After the camera has come to rest. */
  onCamera?(camera: Camera): void;
  /** Controls on top of the canvas. */
  children?: ReactNode;
  ref?: Ref<CanvasHandle>;
}

const NONE: readonly string[] = [];
const SOMEBODY: Actor = { kind: "user", id: "user" };

export function CanvasView(props: CanvasViewProps): ReactNode {
  const { document, views, selected, hiddenEdgeTypes = NONE, theme, children, ref } = props;
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const [types] = useState(() => new NodeTypes(props.types));
  const [engine] = useState(() => new Engine({
    types, document,
    ...(props.edgeStyles && { edgeStyles: props.edgeStyles }), ...(props.forms && { forms: props.forms }),
    shapeOf: (type) => viewOf(latest.current.views, type)?.draw,
    tintOf: (type) => viewOf(latest.current.views, type)?.tint,
    commit: (change) => flushSync(change),
    onMeasure(sizes) {
      if (latest.current.onMeasure) latest.current.onMeasure(sizes);
      else void latest.current.canvas?.measure(sizes);
    },
    onCamera: (camera) => latest.current.onCamera?.(camera),
  }));
  const layer = useRef<LayerHandle>(null);
  const [commands] = useState(() => new Commands(engine, types, () => {
    const { canvas, actor = SOMEBODY, features = {}, edgeType } = latest.current;
    return { canvas, actor, features, edgeType, notify: (message) => layer.current?.notify(message), openMenu: (button, items) => layer.current?.openMenu(button, items) };
  }));
  const root = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);

  const { top = 0, right = 0, bottom = 0, left = 0 } = props.inset ?? {};
  useLayoutEffect(() => { engine.inset = { top, right, bottom, left }; }, [engine, top, right, bottom, left]);
  const controls = useMemo(() => ({ commands, document }), [commands, document]);

  useEffect(() => {
    if (!root.current || !sheet.current || !base.current || !content.current || !overlay.current) return undefined;
    const detach = engine.attach({ root: root.current, sheet: sheet.current, base: base.current, content: content.current, overlay: overlay.current });
    const { initialCamera = "fit" } = latest.current;
    if (engine.camera.zoom === 1 && engine.camera.x === 0 && engine.camera.y === 0) {
      if (initialCamera === "fit") engine.fit();
      else engine.setCamera(initialCamera);
    }
    return detach;
  }, [engine]);
  useEffect(() => engine.setDocument(document), [engine, document]);
  useEffect(() => engine.hideEdges(hiddenEdgeTypes), [engine, hiddenEdgeTypes]);
  useEffect(() => { if (selected) engine.select(selected); }, [engine, selected]);
  useEffect(() => engine.subscribeSelection(() => latest.current.onSelect?.(engine.selected)), [engine]);

  useImperativeHandle(ref, () => ({
    get camera() { return engine.camera; },
    setCamera: (camera) => engine.setCamera(camera),
    fit: (ids) => engine.fit(ids),
    refreshTheme: () => engine.refreshTheme(),
    select: (ids) => engine.select(ids),
    notify: (message) => layer.current?.notify(message),
    commands,
    engine,
  }), [commands, engine]);

  return (
    <div ref={root} className="agentcanvas" data-theme={theme} tabIndex={-1}>
      <style href="agentcanvas" precedence="low">{STYLE}</style>
      <div ref={sheet} className="ac-sheet">
        <canvas ref={base} />
        <div ref={content} className="ac-content" data-form="full"><Cards engine={engine} commands={commands} views={views} editable={props.canvas !== undefined} /></div>
        <canvas ref={overlay} />
      </div>
      <ControlsContext value={controls}><div className="ac-controls">{children}</div></ControlsContext>
      <Layer root={root as RefObject<HTMLDivElement | null>} commands={commands} document={document} menu={props.menu} handle={layer} />
    </div>
  );
}

interface CardsProps { engine: Engine; commands: Commands; views: Record<string, NodeView> | undefined; editable: boolean }

const Cards = memo(function Cards(props: CardsProps) {
  const { engine } = props;
  const ids = useSyncExternalStore(engine.subscribeCards, engine.cards, engine.cards);
  return ids.map((id) => <Card key={id} id={id} {...props} />);
});

const Card = memo(function Card({ id, engine, commands, views, editable }: CardsProps & { id: string }) {
  const subscribe = useCallback((listener: () => void) => engine.subscribeCard(id, listener), [engine, id]);
  const read = () => engine.card(id);
  const item = useSyncExternalStore(subscribe, read, read);
  const observe = useCallback((element: HTMLDivElement | null) => (element ? engine.observe(id, element) : undefined), [engine, id]);
  const context = useMemo(() => ({ engine, id }), [engine, id]);
  const update = useCallback(async (change: NodeUpdate) => {
    const result = await commands.submit([{ op: "updateNode", id, ...change }]);
    return result?.ok === true;
  }, [commands, id]);
  if (!item) return null;
  const { node, rect, locked } = item;
  const { Body, tint } = viewOf(views, node.type) ?? {};
  const color = tint && tintOf(tint, node);
  return (
    <div
      ref={observe} className="ac-card" data-node-id={id} data-sized={node.size ? "" : undefined}
      style={{ left: rect.x, top: rect.y, width: rect.w, ...(node.size && { height: rect.h }), ...(color && { background: `color-mix(in srgb, ${color} ${TINT * 100}%, var(--ac-card))` }) }}
    >
      <div className="ac-card-title">{node.title}</div>
      <div className="ac-card-body">
        {Body && (
          <Contained key={node.type}>
            <CardContext value={context}>
              <Suspense fallback={null}><Body node={node} data={node.data} computed={node.computed} readonly={locked || !editable} update={update} /></Suspense>
            </CardContext>
          </Contained>
        )}
      </div>
    </div>
  );
});

/** Buttons for the zoom, to be placed among the children of `CanvasView`. */
export function ZoomBar(): ReactNode {
  const { commands } = useControls();
  const { engine } = commands;
  const percent = useSyncExternalStore(engine.subscribeCamera, () => Math.round(engine.camera.zoom * 100), () => 100);
  return (
    <div className="ac-zoom" role="group" aria-label="缩放">
      <button type="button" aria-label="缩小" onClick={() => commands.zoom(engine.camera.zoom / 1.25)}>−</button>
      <button type="button" title="恢复 100%" onClick={() => commands.zoom(1)}>{percent}%</button>
      <button type="button" aria-label="放大" onClick={() => commands.zoom(engine.camera.zoom * 1.25)}>+</button>
      <button type="button" onClick={() => engine.fit()}>看全图</button>
    </div>
  );
}

/** Keeps an error in one card from taking the others down. */
class Contained extends Component<{ children: ReactNode }, { message: string | undefined }> {
  override state = { message: undefined };

  static getDerivedStateFromError(error: unknown): { message: string } {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  override render(): ReactNode {
    return this.state.message === undefined ? this.props.children : <div role="alert">这张卡片出错了：{this.state.message}</div>;
  }
}
