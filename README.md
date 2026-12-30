# AgentCanvas

A canvas library that people and agents use together. Both work on the same canvas with the same
operations: they create, edit, connect, move and delete, see what the other side just did, and undo
their own steps without losing the other's work.

**Status: early.** `core` is complete for a first version: documents, operations, placement, reading,
checks, conflicts, undo and revert. It is plain TypeScript, runs in Node without a browser, and has no
runtime dependencies. `react` shows a canvas and lets people edit it: select, drag, resize,
connect, group in boxes, copy, undo, change the layout, with a toolbar that hosts can extend, and with
states and buttons of their own on boxes and cards. Seeing what the other side is doing (`C-1` to `C-8` in the
requirements) and tool definitions for agents (`agent`) are still missing. The package is not
published yet, and interfaces may still change.

- [Requirements](docs/requirements.md) (Chinese)
- [`core` interfaces](docs/core-design.md) (Chinese)
- [Rendering](docs/render-design.md) (Chinese)
- [Using and extending the view](docs/edit-design.md) (Chinese)

Messages and texts for agents are currently in Chinese; error codes and structured fields do not
depend on the language.

## A short example

```ts
import { createCanvas, createDocument, createMemorySource, defineNode } from "agentcanvas/core";

const card = defineNode<{ text?: string }>({
  type: "card",
  title: "Card",
  schema: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false },
  describe: (data) => data.text ?? "", // what an agent reads
  summary: (data) => ({ lines: [data.text ?? ""] }), // what people see when zoomed out
  size: { default: { w: 220, h: 120 } },
});

const source = createMemorySource({ document: createDocument({ id: "plan", title: "Plan" }) });
const canvas = createCanvas({ source, types: [card] });

const agent = { kind: "agent", id: "helper" } as const;
const { base } = await canvas.read({ kind: "overview" }, { actor: agent });

const result = await canvas.submit({
  actor: agent,
  base, // what the agent has seen; anything others wrote since is protected
  reason: "Collect the facts first",
  ops: [
    { op: "addBox", title: "Facts", ref: "$facts" },
    { op: "addNode", type: "card", ref: "$a", box: "$facts", data: { text: "Budget: 40" } },
    { op: "addNode", type: "card", place: { after: "$a" }, data: { text: "Deadline: May" } },
  ],
});

await canvas.undo({ actor: agent }); // only ever the agent's own step
const saved = source.snapshot(); // plain JSON: { document, changes }
```

To keep documents and history in a system of your own, implement `CanvasSource` instead of using
`createMemorySource`. See section 10 of the interface description.

## Development

Needs Node 22.18 or later, which runs the TypeScript tests directly.

```sh
npm install
npm run example     # three canvases to try out, at http://127.0.0.1:5180/
npm run typecheck
npm test
npm run test:browser # needs an installed Chrome
npm run test:pack   # packs, installs into an empty project and uses it there
npm run bench
npm run bench:render # frame times in a real Chrome window
```

The random collaboration test prints its seed when it fails. Repeat one run with
`CANVAS_SEED=1009 node --test test/random-1.test.ts`.

## License

[Apache-2.0](LICENSE)
