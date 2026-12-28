import { createContext, useContext, useState } from "react";
import type { ChangeEvent } from "react";
import type { Engine } from "./engine.ts";

export const CardContext = createContext<{ engine: Engine; id: string } | null>(null);

export interface Field {
  /** What to show: the user's text while there is one, else the value of the document. */
  value: string;
  onChange(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void;
  onBlur(): void;
}

/**
 * A text field in a card. What is being typed is kept by the canvas, also when the card goes away
 * meanwhile, and is handed to `commit` when the field loses the focus.
 */
export function useField(name: string, value: string, commit: (text: string) => unknown): Field {
  const card = useContext(CardContext);
  if (!card) throw new Error("useField 只能用在节点的 Body 里");
  const { engine, id } = card;
  const key = `${id} ${name}`;
  const [text, setText] = useState<string | undefined>(() => engine.typed.get(key));
  const drop = () => {
    engine.typed.delete(key);
    setText(undefined);
  };
  return {
    value: text ?? value,
    onChange(event) {
      engine.typed.set(key, event.target.value);
      setText(event.target.value);
    },
    onBlur() {
      const typed = engine.typed.get(key);
      if (typed === undefined) return;
      if (typed === value) {
        drop();
        return;
      }
      // Refused, or not sent at all: what the user has written stays.
      void Promise.resolve(commit(typed)).then((done) => { if (done !== false && engine.typed.get(key) === typed) drop(); });
    },
  };
}
