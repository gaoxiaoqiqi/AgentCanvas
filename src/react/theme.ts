/** Colours and fonts come from CSS variables, with light and dark defaults (R-9). */
export const STYLE = `
.agentcanvas {
  --ac-background: #f6f7f9; --ac-grid: #dfe2e8; --ac-box: #ffffff99; --ac-box-border: #c9ced8;
  --ac-card: #ffffff; --ac-card-border: #d3d8e1; --ac-text: #1d2330; --ac-muted: #69748a;
  --ac-edge: #8d98ac; --ac-accent: #2f6feb; --ac-status: #e3ebfb; --ac-danger: #c0362c; --ac-shadow: 0 1px 2px #1d233014, 0 4px 12px #1d23301a;
  --ac-font: system-ui, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  position: relative; width: 100%; height: 100%; overflow: clip; touch-action: none; isolation: isolate; outline: none; user-select: none;
  background: var(--ac-background); color: var(--ac-text); font: 14px/20px var(--ac-font);
}
@media (prefers-color-scheme: dark) {
  .agentcanvas:not([data-theme="light"]) {
    --ac-background: #14171d; --ac-grid: #262b35; --ac-box: #1b1f2799; --ac-box-border: #39404d;
    --ac-card: #20252e; --ac-card-border: #3a4250; --ac-text: #e4e8f0; --ac-muted: #96a1b5;
    --ac-edge: #6d788c; --ac-accent: #6b9bff; --ac-status: #2a3a5c; --ac-danger: #ff8a80; --ac-shadow: 0 1px 2px #0006, 0 4px 12px #0006;
  }
}
.agentcanvas[data-theme="dark"] {
  --ac-background: #14171d; --ac-grid: #262b35; --ac-box: #1b1f2799; --ac-box-border: #39404d;
  --ac-card: #20252e; --ac-card-border: #3a4250; --ac-text: #e4e8f0; --ac-muted: #96a1b5;
  --ac-edge: #6d788c; --ac-accent: #6b9bff; --ac-status: #2a3a5c; --ac-danger: #ff8a80; --ac-shadow: 0 1px 2px #0006, 0 4px 12px #0006;
}
.ac-sheet { position: absolute; left: 0; top: 0; width: 0; height: 0; transform-origin: 0 0; will-change: transform; }
.ac-sheet > canvas { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none; }
.ac-content { position: absolute; left: 0; top: 0; width: 0; height: 0; transform-origin: 0 0; }
.ac-card {
  position: absolute; box-sizing: border-box; contain: layout style; transform: translateZ(0); will-change: transform; background: var(--ac-card);
  border: 1px solid var(--ac-card-border); border-radius: 8px; box-shadow: var(--ac-shadow);
}
/* Hidden by moving them away, which costs next to nothing. Properties that children inherit, such as
   pointer-events, would have the style of every element in every card worked out anew. */
.ac-content[data-form="summary"] > :is(.ac-card:not([data-editing]), .ac-box-bar), .ac-card[data-waiting] { translate: 0 -9999999px; }
/* Nor drawn yet: that would be for a zoom of 1. */
.ac-card[data-waiting] { opacity: 0; }
/* With the hint the browser moves and scales the pictures it has, and would never draw them sharp again. */
.ac-sheet[data-fresh], .ac-card[data-fresh], .ac-box-bar[data-fresh] { will-change: auto; }
.ac-card-title { cursor: grab; padding: 8px 12px 4px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ac-card-bar { display: flex; align-items: center; flex: none; }
.ac-card-bar > .ac-card-title { flex: 1; min-width: 0; }
.ac-card-head { display: flex; align-items: center; gap: 4px; flex: none; max-width: calc(100% - 56px); box-sizing: border-box; padding: 4px 8px 0 0; overflow: hidden; cursor: auto; }
.ac-box-bar { position: absolute; contain: layout style; transform: translateZ(0); will-change: transform; pointer-events: none; }
.ac-box-bar > div { position: absolute; right: 12px; top: 15px; display: flex; gap: 4px; }
.ac-box-bar > div + div { top: auto; bottom: 11px; }
.ac-box-bar button {
  box-sizing: border-box; height: 28px; padding: 0 4px; border: 1px solid transparent; border-radius: 6px; background: none; color: var(--ac-text);
  font: 13px/18px var(--ac-font); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; pointer-events: auto;
}
.ac-box-bar svg { display: block; width: 16px; margin: auto; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.ac-box-bar button:not([aria-expanded]) { border-color: var(--ac-card-border); background: var(--ac-card); }
.ac-box-bar button:is(:hover, :focus-visible):not(:disabled) { background: var(--ac-status); }
.ac-box-bar button:disabled { opacity: 0.45; cursor: default; }
.ac-card-body { padding: 0 12px 10px; user-select: text; cursor: auto; }
.agentcanvas[data-cursor="pointer"] { cursor: pointer; }
.agentcanvas[data-cursor="grab"] { cursor: grab; }
.agentcanvas[data-cursor="grabbing"], .agentcanvas[data-cursor="grabbing"] * { cursor: grabbing; }
.agentcanvas[data-cursor="connect"], .agentcanvas[data-cursor="connect"] * { cursor: crosshair; }
.agentcanvas[data-cursor="resize"], .agentcanvas[data-cursor="resize"] * { cursor: nwse-resize; }
.agentcanvas:has(> .ac-list:focus-visible)::after { content: ""; position: absolute; inset: 0; border: 2px solid var(--ac-accent); pointer-events: none; }
.ac-list { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; contain: strict; }
.ac-layer { position: absolute; inset: 0; pointer-events: none; }
.ac-layer > * { position: absolute; left: 0; top: 0; }
.ac-tip, .ac-messages > div {
  max-width: 320px; padding: 6px 10px; border-radius: 6px; background: var(--ac-text); color: var(--ac-card); font-size: 13px; overflow-wrap: anywhere;
}
.ac-layer > .ac-messages { left: 50%; top: auto; bottom: 20px; translate: -50% 0; display: grid; gap: 6px; justify-items: center; }
.ac-menu {
  min-width: 180px; max-height: calc(100% - 8px); box-sizing: border-box; overflow: auto; padding: 4px; pointer-events: auto;
  background: var(--ac-card); border: 1px solid var(--ac-card-border); border-radius: 8px; box-shadow: var(--ac-shadow);
}
.ac-layer > .ac-menu, .ac-layer > .ac-rename { inset: 0 auto auto 0; }
.ac-menu > button {
  display: flex; justify-content: space-between; gap: 24px; width: 100%; padding: 6px 10px; border: 0; border-radius: 5px;
  background: none; color: inherit; font: inherit; text-align: start; cursor: pointer;
}
.ac-menu > button:is(:hover, :focus-visible):not(:disabled) { background: var(--ac-status); outline: none; }
.ac-menu > button:disabled { opacity: 0.45; cursor: default; }
.ac-menu > button[data-danger] { color: var(--ac-danger); }
.ac-menu > button[data-divided] { margin-top: 9px; }
.ac-menu > button[data-divided]::before { content: ""; position: absolute; left: 4px; right: 4px; margin-top: -11px; border-top: 1px solid var(--ac-card-border); }
.ac-menu-head { padding: 6px 10px 2px; font-size: 12px; color: var(--ac-muted); }
.ac-menu kbd { font: inherit; color: var(--ac-muted); }
.ac-rename {
  box-sizing: border-box; height: 32px; padding: 4px 8px; pointer-events: auto; user-select: text; font: 600 14px/20px var(--ac-font);
  color: var(--ac-text); background: var(--ac-card); border: 2px solid var(--ac-accent); border-radius: 6px; outline: none;
}
.ac-zoom { display: flex; gap: 2px; padding: 3px; background: var(--ac-card); border: 1px solid var(--ac-card-border); border-radius: 8px; box-shadow: var(--ac-shadow); }
.ac-zoom > button { min-width: 30px; height: 28px; padding: 0 8px; border: 0; border-radius: 5px; background: none; color: inherit; font: inherit; cursor: pointer; }
.ac-zoom > button:is(:hover, :focus-visible) { background: var(--ac-status); }
.ac-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; padding: 3px; background: var(--ac-card); border: 1px solid var(--ac-card-border); border-radius: 8px; box-shadow: var(--ac-shadow); }
.ac-bar button { display: inline-flex; align-items: center; min-width: 30px; height: 28px; padding: 0 8px; border: 0; border-radius: 5px; background: none; color: inherit; font: inherit; white-space: nowrap; cursor: pointer; }
.ac-bar button:is(:hover, :focus-visible):not([aria-disabled="true"]) { background: var(--ac-status); }
.ac-bar button[aria-disabled="true"] { opacity: 0.4; cursor: default; }
.ac-bar button[data-new]:not([aria-disabled="true"]) { cursor: grab; touch-action: none; }
.ac-bar-gap { align-self: stretch; width: 1px; margin: 4px 3px; background: var(--ac-card-border); }
.ac-card[data-sized] { display: flex; flex-direction: column; }
.ac-card[data-sized] > .ac-card-body { flex: 1; min-height: 0; overflow: auto; }
.ac-controls { position: absolute; inset: 0; pointer-events: none; }
.ac-controls > * { pointer-events: auto; }
`;

export interface Theme {
  background: string;
  grid: string;
  box: string;
  boxBorder: string;
  card: string;
  cardBorder: string;
  text: string;
  muted: string;
  edge: string;
  accent: string;
  status: string;
  font: string;
}

export function readTheme(element: Element): Theme {
  const style = getComputedStyle(element);
  const read = (name: string) => style.getPropertyValue(`--ac-${name}`).trim();
  return {
    background: read("background"), grid: read("grid"), box: read("box"), boxBorder: read("box-border"),
    card: read("card"), cardBorder: read("card-border"), text: read("text"), muted: read("muted"),
    edge: read("edge"), accent: read("accent"), status: read("status"), font: read("font") || "sans-serif",
  };
}
