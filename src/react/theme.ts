/** Colours and fonts come from CSS variables, with light and dark defaults (R-9). */
export const STYLE = `
.agentcanvas {
  --ac-background: #f6f7f9; --ac-grid: #dfe2e8; --ac-box: #ffffff99; --ac-box-border: #c9ced8;
  --ac-card: #ffffff; --ac-card-border: #d3d8e1; --ac-text: #1d2330; --ac-muted: #69748a;
  --ac-edge: #8d98ac; --ac-accent: #2f6feb; --ac-status: #e3ebfb; --ac-shadow: 0 1px 2px #1d233014, 0 4px 12px #1d23301a;
  --ac-font: system-ui, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  position: relative; width: 100%; height: 100%; overflow: clip; touch-action: none; isolation: isolate;
  background: var(--ac-background); color: var(--ac-text); font: 14px/20px var(--ac-font);
}
@media (prefers-color-scheme: dark) {
  .agentcanvas:not([data-theme="light"]) {
    --ac-background: #14171d; --ac-grid: #262b35; --ac-box: #1b1f2799; --ac-box-border: #39404d;
    --ac-card: #20252e; --ac-card-border: #3a4250; --ac-text: #e4e8f0; --ac-muted: #96a1b5;
    --ac-edge: #6d788c; --ac-accent: #6b9bff; --ac-status: #2a3a5c; --ac-shadow: 0 1px 2px #0006, 0 4px 12px #0006;
  }
}
.agentcanvas[data-theme="dark"] {
  --ac-background: #14171d; --ac-grid: #262b35; --ac-box: #1b1f2799; --ac-box-border: #39404d;
  --ac-card: #20252e; --ac-card-border: #3a4250; --ac-text: #e4e8f0; --ac-muted: #96a1b5;
  --ac-edge: #6d788c; --ac-accent: #6b9bff; --ac-status: #2a3a5c; --ac-shadow: 0 1px 2px #0006, 0 4px 12px #0006;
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
.ac-content[data-form="summary"] > .ac-card:not([data-editing]), .ac-card[data-waiting] { translate: 0 -9999999px; }
/* Nor drawn yet: that would be for a zoom of 1. */
.ac-card[data-waiting] { opacity: 0; }
/* With the hint the browser moves and scales the pictures it has, and would never draw them sharp again. */
.ac-sheet[data-fresh], .ac-card[data-fresh] { will-change: auto; }
.ac-card-title { padding: 8px 12px 4px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ac-card-body { padding: 0 12px 10px; }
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
