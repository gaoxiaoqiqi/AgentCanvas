// Bundles a page and opens it in an installed Chrome.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));

export async function bundle(entry = join(here, "page.tsx")) {
  const { outputFiles } = await build({
    entryPoints: [entry], bundle: true, write: false, format: "iife", jsx: "automatic", target: "chrome120", minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return outputFiles[0].text;
}

/** A real window (so that the GPU is used), outside the screen, that is never slowed for being hidden. */
export function launch({ headless = false } = {}) {
  return chromium.launch({
    channel: process.env.CANVAS_BROWSER ?? "chrome", headless,
    args: [
      "--window-position=-4000,0", "--window-size=1460,960", "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-features=CalculateNativeWinOcclusion",
      "--enable-precise-memory-info", "--js-flags=--expose-gc",
    ],
  });
}

export async function openPage(browser, script, { dpr = 1, width = 1424, height = 821 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("page error:", error.message));
  await page.setContent('<!doctype html><meta charset="utf-8"><style>html,body,#app{margin:0;height:100%}</style><div id="app"></div>');
  await page.addScriptTag({ content: script });
  return page;
}

export const text = (path) => readFileSync(path, "utf8");
