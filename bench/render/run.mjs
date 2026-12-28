// Measures frames in Chrome. A laptop that is hot or busy can be several times slower, so every line
// begins with a control: the prototype of requirement 6.1 with solid lines, which was at 1.4% then.
// Each recording waits until other programs are quiet, and is repeated while the control is bad;
// "UNRELIABLE" marks those that never got a good one. Run: npm run bench:render [-- --dpr=1,2 --only=平移 --ms=4000 --rounds=2]
import { cpus } from "node:os";
import { bundle, launch, openPage } from "./browser.mjs";

const times = () => cpus().reduce(([idle, all], { times: t }) => [idle + t.idle, all + t.idle + t.user + t.sys + t.nice + t.irq], [0, 0]);
/** Waits until all processors together are less than a quarter busy, or for `limit` ms. */
async function quiet(limit) {
  for (const end = Date.now() + limit; Date.now() < end;) {
    const [idle, all] = times();
    await new Promise((done) => setTimeout(done, 700));
    const [idle2, all2] = times();
    if ((idle2 - idle) / (all2 - all) > 0.75) return;
  }
}

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
const ms = Number(args.ms ?? 3000);
const browser = await launch();
try {
  const script = await bundle();
  for (const dpr of (args.dpr ?? "1").split(",").map(Number)) {
    const page = await openPage(browser, script, { dpr });
    const names = await page.evaluate(() => Object.keys(window.bench.scenarios));
    if (dpr === 1 || args.gpu) {
      console.log(browser.version(), await page.evaluate(() => {
        const gl = document.createElement("canvas").getContext("webgl");
        return gl?.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL);
      }));
    }
    for (const name of names.filter((n) => !args.only || new RegExp(args.only).test(n))) {
      for (let round = 0; round < Number(args.rounds ?? 1); round++) {
        let control, r;
        const good = Number(args.control ?? 10);
        for (let attempt = 0; attempt < Number(args.tries ?? 4); attempt++) {
          await quiet(15_000);
          const before = await page.evaluate(() => window.bench.scenarios["原型 500 个，实线"](1000));
          const result = await page.evaluate(([n, t]) => window.bench.scenarios[n](t), [name, ms]);
          const after = await page.evaluate(() => window.bench.scenarios["原型 500 个，实线"](1000));
          const slow = Math.max(before.slow, after.slow);
          if (!control || slow < control.slow) [control, r] = [{ slow }, result];
          if (slow <= good) break;
        }
        const { hand, rest, mounted } = r.work ?? {};
        const parts = [...(control.slow > good ? ["UNRELIABLE"] : []), `dpr ${dpr}`, `control ${control.slow}%`, name, `p50 ${r.p50} max ${Math.round(r.max)}`, `slow ${r.slow}%`, `long tasks ${r.long}, longest ${r.longest}`];
        if (hand) parts.push(`in gestures ${hand}`, `at rest ${rest}`, `mounted ${mounted}, at most ${r.work.most} at once`);
        console.log(parts.join(" | "));
      }
    }
    await page.context().close();
  }
} finally {
  await browser.close();
}
