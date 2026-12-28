import {
  Component, Suspense, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState,
  useSyncExternalStore,
} from "react";
import type { ComponentType, ReactNode, Ref } from "react";
import { flushSync } from "react-dom";
import { NodeTypes } from "../core/nodes.ts";
import type { CanvasDocument, CanvasNode, JsonObject, NodeType, Size } from "../core/types.ts";
import type { Camera } from "./camera.ts";
import { Engine } from "./engine.ts";
import type { FormOptions } from "./forms.ts";
import type { EdgeStyle } from "./painter.ts";
import { STYLE } from "./theme.ts";

export interface BodyProps<Data extends object = JsonObject> {
  node: CanvasNode;
  data: Data;
  computed: JsonObject | undefined;
}

export interface NodeView {
  // Each type's body knows its own data.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Body: ComponentType<BodyProps<any>>;
}

const registered = new Map<string, NodeView>();

/** Gives a node type its React component. Only for the interface; `core` knows nothing of it. */
export function registerView(type: string, view: NodeView): void {
  registered.set(type, view);
}

export interface CanvasHandle {
  readonly camera: Camera;
  setCamera(camera: Camera): void;
  /** Shows the given objects, or everything. */
  fit(ids?: readonly string[]): void;
  refreshTheme(): void;
  /** For tests and measurements. */
  readonly engine: Engine;
}

export interface CanvasViewProps {
  document: CanvasDocument;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  types: NodeType<any>[];
  /** Views for this canvas alone; others come from `registerView`. */
  views?: Record<string, NodeView>;
  selected?: readonly string[];
  /** Read once, like `types` and `forms`. */
  edgeStyles?: Record<string, EdgeStyle>;
  forms?: Partial<FormOptions>;
  initialCamera?: Camera | "fit";
  theme?: "light" | "dark";
  /** Natural sizes of cards, to be passed on to `canvas.measure`. */
  onMeasure?(sizes: Record<string, Size>): void;
  /** After the camera has come to rest. */
  onCamera?(camera: Camera): void;
  /** Controls on top of the canvas. */
  children?: ReactNode;
  ref?: Ref<CanvasHandle>;
}

const NONE: readonly string[] = [];

export function CanvasView(props: CanvasViewProps): ReactNode {
  const { document, views, selected = NONE, theme, children, ref } = props;
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const [engine] = useState(() => new Engine({
    types: new NodeTypes(props.types), document,
    ...(props.edgeStyles && { edgeStyles: props.edgeStyles }), ...(props.forms && { forms: props.forms }),
    commit: (change) => flushSync(change),
    onMeasure: (sizes) => latest.current.onMeasure?.(sizes),
    onCamera: (camera) => latest.current.onCamera?.(camera),
  }));
  const root = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);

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
  useEffect(() => engine.select(selected), [engine, selected]);

  useEffect(() => {
    const element = root.current;
    if (!element) return undefined;
    // React listens passively, which could not keep the page from zooming.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 20 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : 1;
      if (event.ctrlKey || event.metaKey) {
        const { left, top } = element.getBoundingClientRect();
        engine.zoomAt({ x: event.clientX - left, y: event.clientY - top }, engine.camera.zoom * Math.exp((-event.deltaY * unit) / 300));
      } else {
        engine.panBy({ x: event.deltaX * unit, y: event.deltaY * unit });
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [engine]);

  useImperativeHandle(ref, () => ({
    get camera() { return engine.camera; },
    setCamera: (camera) => engine.setCamera(camera),
    fit: (ids) => engine.fit(ids),
    refreshTheme: () => engine.refreshTheme(),
    engine,
  }), [engine]);

  return (
    <div ref={root} className="agentcanvas" data-theme={theme}>
      <style href="agentcanvas" precedence="low">{STYLE}</style>
      <div ref={sheet} className="ac-sheet">
        <canvas ref={base} />
        <div ref={content} className="ac-content" data-form="full"><Cards engine={engine} views={views} /></div>
        <canvas ref={overlay} />
      </div>
      <div className="ac-controls">{children}</div>
    </div>
  );
}

const Cards = memo(function Cards({ engine, views }: { engine: Engine; views: Record<string, NodeView> | undefined }) {
  const ids = useSyncExternalStore(engine.subscribeCards, engine.cards, engine.cards);
  return ids.map((id) => <Card key={id} id={id} engine={engine} views={views} />);
});

const Card = memo(function Card({ id, engine, views }: { id: string; engine: Engine; views: Record<string, NodeView> | undefined }) {
  const subscribe = useCallback((listener: () => void) => engine.subscribeCard(id, listener), [engine, id]);
  const read = () => engine.card(id);
  const item = useSyncExternalStore(subscribe, read, read);
  const observe = useCallback((element: HTMLDivElement | null) => (element ? engine.observe(id, element) : undefined), [engine, id]);
  if (!item) return null;
  const { node, rect } = item;
  const Body = (views && Object.hasOwn(views, node.type) ? views[node.type] : registered.get(node.type))?.Body;
  return (
    <div
      ref={observe} className="ac-card" data-node-id={id} data-sized={node.size ? "" : undefined}
      style={{ left: rect.x, top: rect.y, width: rect.w, ...(node.size && { height: rect.h }) }}
    >
      <div className="ac-card-title">{node.title}</div>
      <div className="ac-card-body">
        {Body && (
          <Contained key={node.type}>
            <Suspense fallback={null}><Body node={node} data={node.data} computed={node.computed} /></Suspense>
          </Contained>
        )}
      </div>
    </div>
  );
});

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
