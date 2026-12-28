// Can the page turn itself into a picture without help from outside? Draws the lowest canvas and the
// mounted cards through an SVG image. Run: node bench/render/screenshot.mjs <folder for the pictures>
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundle, launch, openPage } from "./browser.mjs";

const folder = process.argv[2];
if (!folder) throw new Error("name a folder for the pictures");
const browser = await launch();
try {
  const page = await openPage(browser, await bundle());
  const result = await page.evaluate(async () => {
    const { bench } = window;
    await bench.open(await bench.build(60), { initial: { x: 0, y: 0, zoom: 1 } });
    document.querySelector("input").value = "用户刚输入的字";
    const start = performance.now();
    const content = document.querySelector(".ac-content");
    const copy = content.cloneNode(true);
    const from = [content, ...content.querySelectorAll("*")];
    const to = [copy, ...copy.querySelectorAll("*")];
    from.forEach((element, i) => {
      const style = getComputedStyle(element);
      to[i].style.cssText = [...style].map((name) => `${name}:${style.getPropertyValue(name)}`).join(";");
      // What was typed is not part of the markup.
      if (element instanceof HTMLInputElement) {
        to[i].setAttribute("value", element.value);
        to[i].toggleAttribute("checked", element.checked);
      }
    });
    const styled = performance.now();
    const markup = new XMLSerializer().serializeToString(copy);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${innerWidth}" height="${innerHeight}"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`;
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    const ctx = canvas.getContext("2d");
    const base = document.querySelector("canvas");
    const at = base.getBoundingClientRect(); // it reaches beyond the view
    ctx.drawImage(base, at.x, at.y, at.width, at.height);
    ctx.drawImage(image, 0, 0);
    return {
      cards: content.children.length, elements: from.length, styles: Math.round(styled - start), all: Math.round(performance.now() - start),
      megabytes: svg.length / 1e6, url: canvas.toDataURL("image/png"), // throws if the canvas were tainted
    };
  });
  writeFileSync(join(folder, "own.png"), Buffer.from(result.url.split(",")[1], "base64"));
  await page.screenshot({ path: join(folder, "browser.png") });
  console.log({ ...result, url: undefined });
} finally {
  await browser.close();
}
