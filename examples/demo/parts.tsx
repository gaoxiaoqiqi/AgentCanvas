// What several of the cards use.
import { createContext, useRef } from "react";
import type { ReactNode } from "react";
import { useField } from "../../src/react/index.ts";
import type { BodyProps } from "../../src/react/index.ts";

/** What a card may ask of the page around the canvas. */
export const Page = createContext<{ locate(id: string): void; notify(message: string): void }>({ locate() {}, notify() {} });

export const newKey = (): string => `i${Math.random().toString(36).slice(2, 8)}`;
/** Sorts after everything there is. */
export const last = (rows: [string, { order: string }][]): string => `${rows.at(-1)?.[1].order ?? ""}m`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Props = Pick<BodyProps<any>, "readonly" | "update">;

/** A text at a path of the data. */
export function TextField({ path, label, value, placeholder, className, props: { readonly, update } }: { path: string; label: string; value: string; placeholder?: string; className?: string; props: Props }) {
  const field = useField(path, value, (text) => update({ set: { [path]: text } }));
  return <input {...field} readOnly={readonly} aria-label={label} placeholder={placeholder} className={className} />;
}

/** `optional`: may be left empty. */
export function NumberField({ path, label, value, optional, className = "amount", props: { readonly, update } }: { path: string; label: string; value: number | undefined; optional?: boolean; className?: string; props: Props }) {
  // What is no number is sent as it is: the check says so, and the field keeps it.
  const field = useField(path, value === undefined ? "" : String(value), (text) => (optional && text.trim() === ""
    ? update({ unset: [path] })
    : update({ set: { [path]: text.trim() === "" || Number.isNaN(Number(text)) ? text : Number(text) } })));
  return <input {...field} inputMode="decimal" readOnly={readonly} aria-label={label} placeholder={optional ? "未定" : undefined} className={className} />;
}

export function Drop({ what, paths, props: { readonly, update } }: { what: string; paths: string[]; props: Props }) {
  return readonly ? null : <button type="button" className="drop" aria-label={`删除：${what}`} title="删除" onClick={() => void update({ unset: paths })}>×</button>;
}

/** A button that opens the browser's dialog for files. */
export function Pick({ accept, children, onPick }: { accept?: string; children: ReactNode; onPick(file: File): void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input} type="file" accept={accept} hidden
        onChange={(event) => {
          const [file] = event.target.files ?? [];
          event.target.value = ""; // or the same file could not be chosen again
          if (file) onPick(file);
        }}
      />
      <button type="button" onClick={() => input.current?.click()}>{children}</button>
    </>
  );
}
