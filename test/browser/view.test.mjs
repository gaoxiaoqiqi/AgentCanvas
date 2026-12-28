// Behaviour in a real browser. Run: npm run test:browser
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, launch, openPage } from "../../bench/render/browser.mjs";

let browser, script, page;
before(async () => {
  script = await bundle(fileURLToPath(new URL("page.tsx", import.meta.url)));
  browser = await launch({ headless: true });
  page = await openPage(browser, script);
});
after(() => browser?.close());
beforeEach(() => page.evaluate(() => { document.activeElement?.blur?.(); window.t.close(); }));
const run = (work, arg) => page.evaluate(work, arg);

test("R-1、R-2 每个节点只有一种形态，低于切换倍率全部是摘要", async () => {
  const seen = await run(async () => {
    const { t } = window;
    await t.open(40);
    const full = t.forms();
    t.state.handle.setCamera({ x: 0, y: 0, zoom: 0.4 });
    await t.still();
    const small = t.forms();
    return { full, small };
  });
  assert.ok(seen.full.cards.length >= 6);
  assert.deepEqual([seen.full.wrong, seen.small.cards, seen.small.wrong], [[], [], []]);
});

test("R-1、R-3 平移和缩放的每一帧都没有两种形态并存，也没有空白", async () => {
  const bad = await run(async () => {
    const { t } = window;
    await t.open(100);
    const { engine } = t.state.handle;
    const problems = [];
    for (let i = 0; i < 150; i++) {
      if (i % 50 < 30) engine.panBy({ x: 40, y: 15 * Math.sin(i) });
      else engine.zoomAt({ x: 700, y: 400 }, 0.55 + 0.1 * Math.sin(i / 3));
      await t.frame(); // runs before the engine's frame of the same turn
      await new Promise((done) => setTimeout(done)); // and this after it
      const { wrong } = t.forms();
      if (wrong.length > 0) problems.push([i, wrong]);
      // Every node in view that is no card has its summary on the canvas: its background is card white.
      const { x, y, zoom } = engine.camera;
      for (const [id, node] of Object.entries(t.document.nodes)) {
        const at = { x: (node.at.x + 150 - x) * zoom, y: (node.at.y + 190 - y) * zoom };
        if (at.x < 2 || at.y < 2 || at.x > 1420 || at.y > 818 || engine.showsCard(id)) continue;
        if (t.pixel(at.x, at.y).join() !== "255,255,255") problems.push([i, id, "blank"]);
      }
    }
    return problems;
  });
  assert.deepEqual(bad, []);
});

test("R-4 编辑中的节点缩小后仍是完整内容，焦点、光标和 DOM 顺序不变", async () => {
  await run(() => window.t.open(40));
  await page.click('textarea[aria-label="k1"]');
  await page.keyboard.type("abc");
  const seen = await run(async () => {
    const { t } = window;
    const field = document.activeElement;
    const card = field.closest(".ac-card");
    let moved = 0;
    const watch = new MutationObserver((records) => {
      for (const { addedNodes, removedNodes } of records) if ([...addedNodes, ...removedNodes].includes(card)) moved++;
    });
    watch.observe(card.parentElement, { childList: true });
    t.state.handle.setCamera({ x: 300, y: 0, zoom: 0.4 });
    await t.still();
    t.edit("k1", { title: "别人改了标题" });
    await t.still();
    const small = t.forms();
    t.state.handle.setCamera({ x: 5000, y: 5000, zoom: 1 }); // far away
    await t.still();
    t.state.handle.setCamera({ x: 0, y: 0, zoom: 1 });
    await t.still();
    return { small, same: document.activeElement === field, moved, others: t.order().length, title: field.closest(".ac-card").firstChild.textContent };
  });
  await page.keyboard.type("def");
  assert.deepEqual(seen.small, { cards: ["k1"], wrong: [] });
  assert.equal(seen.same, true);
  assert.equal(seen.title, "别人改了标题");
  assert.equal(seen.moved, 0, "never taken out or put elsewhere");
  assert.ok(seen.others > 1, "others came back around it");
  assert.equal(await run(() => window.t.state.texts.k1), "abcdef");
  const left = await run(async () => {
    document.activeElement.blur();
    window.t.state.handle.setCamera({ x: 300, y: 0, zoom: 0.4 });
    await window.t.still();
    return window.t.forms().cards;
  });
  assert.deepEqual(left, [], "after losing the focus it becomes a summary");
});

test("R-4 编辑中的节点被别人删除时不出错", async () => {
  await run(() => window.t.open(10));
  await page.click('textarea[aria-label="k1"]');
  const forms = await run(async () => {
    const { k1: _, ...nodes } = window.t.document.nodes;
    window.t.set({ ...window.t.document, nodes });
    await window.t.still();
    return window.t.forms();
  });
  assert.ok(!forms.cards.includes("k1") && forms.wrong.length === 0);
});

for (const dpr of [1, 1.5, 2]) {
  test(`R-5、R-8 像素比 ${dpr}：卡片与画布上的位置相差不到一个设备像素`, async () => {
    const own = await openPage(browser, script, { dpr });
    const off = await own.evaluate(async () => {
      const { t } = window;
      await t.open(40, { x: 0, y: 0, zoom: 1 });
      const canvas = document.querySelector("canvas");
      let [still, moving] = [0, 0];
      for (const camera of [{ x: 13.37, y: 7.77, zoom: 1 }, { x: -20.2, y: 31.4, zoom: 0.77 }, { x: 101.1, y: 3.3, zoom: 1.63 }]) {
        const from = t.state.handle.camera;
        for (let i = 1; i <= 8; i++) {
          const part = (key) => from[key] + ((camera[key] - from[key]) * i) / 8;
          t.state.handle.setCamera({ x: part("x"), y: part("y"), zoom: part("zoom") });
          await t.frame();
          await new Promise((done) => setTimeout(done));
          moving = Math.max(moving, t.offset());
        }
        await t.still();
        still = t.forms().cards.length > 0 ? Math.max(still, t.offset()) : Infinity;
      }
      return { still, moving, size: [canvas.width, canvas.height] };
    });
    assert.ok(off.still < 0.5 && off.moving < 1, JSON.stringify(off));
    assert.deepEqual(off.size, [Math.round((1424 + 640) * dpr), Math.round((821 + 640) * dpr)]);
    await own.context().close();
  });
}

test("R-8 像素比变了以后，下一次画就跟上", async () => {
  await run(() => window.t.open(10));
  const cdp = await page.context().newCDPSession(page);
  const set = (deviceScaleFactor) => cdp.send("Emulation.setDeviceMetricsOverride", { width: 1424, height: 821, deviceScaleFactor, mobile: false });
  const widths = [];
  for (const ratio of [2, 1.5, 1]) {
    await set(ratio);
    widths.push(await run(async () => { window.t.state.handle.engine.panBy({ x: 10, y: 0 }); await window.t.still(); return document.querySelector("canvas").width; }));
  }
  assert.deepEqual(widths, [4128, 3096, 2064]);
});

test("R-6 没有变化就不画；只改选择时不重画底层", async () => {
  const counts = await run(async () => {
    const { t } = window;
    await t.open(40);
    const { engine } = t.state.handle;
    const first = { ...engine.stats };
    await new Promise((done) => setTimeout(done, 800));
    const idle = { ...engine.stats };
    engine.select(["k1"]);
    await t.still();
    const selected = { ...engine.stats };
    t.set(t.document);
    await t.still();
    return { first, idle, selected, last: { ...engine.stats } };
  });
  assert.deepEqual(counts.idle, counts.first);
  assert.equal(counts.selected.basePaints, counts.first.basePaints);
  assert.equal(counts.selected.overlayPaints, counts.first.overlayPaints + 1);
  assert.deepEqual(counts.last, counts.selected);
});

test("R-7 手势期间不重画也不挂载，移出预留范围才补画底层", async () => {
  const seen = await run(async () => {
    const { t } = window;
    await t.open(40);
    const { engine } = t.state.handle;
    const step = async (work) => {
      const before = { ...engine.stats };
      for (let i = 0; i < 10; i++) {
        work(i);
        await t.frame();
        await new Promise((done) => setTimeout(done));
      }
      return [engine.stats.basePaints - before.basePaints, engine.stats.commits - before.commits];
    };
    const small = await step(() => engine.panBy({ x: 20, y: 10 }));
    const zoom = await step(() => engine.zoomAt({ x: 700, y: 400 }, engine.camera.zoom * 1.03));
    const far = await step(() => engine.panBy({ x: 100, y: 0 }));
    return { small, zoom, far };
  });
  assert.deepEqual([seen.small, seen.zoom], [[0, 0], [0, 0]]);
  assert.ok(seen.far[0] >= 2 && seen.far[0] <= 4 && seen.far[1] === 0, JSON.stringify(seen.far));
});

for (const zoom of [0.7, 1.6]) {
  test(`R-7 缩放到 ${zoom} 停手后，与直接以这个倍率打开一样清晰`, async () => {
    const camera = { x: 20, y: 10, zoom };
    await run((c) => window.t.open(40, c), camera);
    const fresh = await page.screenshot();
    await run(() => window.t.open(40, { x: 20, y: 10, zoom: 1 }));
    await run(async (c) => {
      for (let i = 1; i <= 10; i++) {
        window.t.state.handle.setCamera({ ...c, zoom: 1 + ((c.zoom - 1) * i) / 10 });
        await window.t.frame();
      }
      await window.t.still();
    }, camera);
    const settled = await page.screenshot();
    const differing = await run(async ([one, two]) => {
      const read = async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const ctx = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, image.width, image.height).data;
      };
      const [p, q] = [await read(one), await read(two)];
      let count = 0;
      for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) > 40) count++;
      return count;
    }, [fresh.toString("base64"), settled.toString("base64")]);
    assert.ok(differing < 200, `${differing} pixels differ`);
  });
}

test("R-9 深浅色跟随系统，也能用 CSS 变量改", async () => {
  await run(() => window.t.open(3));
  const corner = () => run(async () => { await window.t.still(); return window.t.pixel(1400, 5).join(); });
  const light = await corner();
  await page.emulateMedia({ colorScheme: "dark" });
  const dark = await corner();
  await page.emulateMedia({ colorScheme: "light" });
  await run(() => document.querySelector(".agentcanvas").style.setProperty("--ac-background", "rgb(1, 2, 3)"));
  const own = await corner();
  assert.deepEqual([light, dark, own], ["246,247,249", "20,23,29", "1,2,3"]);
});

test("卡片报告自然尺寸；一张卡片出错不影响其他", async () => {
  const seen = await run(async () => {
    const { t } = window;
    await t.open(4);
    await new Promise((done) => setTimeout(done, 300));
    const sizes = { ...t.state.measured };
    t.edit("k0", { data: { text: "坏" } });
    await t.still();
    return { sizes, alert: document.querySelector('[role="alert"]')?.textContent, others: document.querySelectorAll("textarea").length };
  });
  assert.equal(Object.keys(seen.sizes).length, 4);
  assert.equal(seen.sizes.k0.w, 300);
  assert.ok(seen.sizes.k0.h > 60);
  assert.match(seen.alert, /故意出错/);
  assert.equal(seen.others, 3);
});

test("焦点移到视野外的输入框时，画布不会被浏览器滚动", async () => {
  const scroll = await run(async () => {
    const { t } = window;
    await t.open(40, { x: 0, y: 0, zoom: 1 });
    t.state.handle.setCamera({ x: 330, y: 100, zoom: 1 });
    await t.still();
    document.querySelector('textarea[aria-label="k0"]').focus();
    const root = document.querySelector(".agentcanvas");
    return [root.scrollLeft, root.scrollTop, document.documentElement.scrollTop, document.querySelector(".ac-content").scrollLeft];
  });
  assert.deepEqual(scroll, [0, 0, 0, 0]);
});

test("滚轮平移，按住 Ctrl 缩放且光标下的点不动", async () => {
  await run(() => window.t.open(10));
  await page.mouse.move(400, 300);
  await page.mouse.wheel(30, 50);
  const moved = await run(async () => { await window.t.still(); return window.t.state.handle.camera; });
  assert.deepEqual(moved, { x: 30, y: 50, zoom: 1 });
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 100);
  await page.keyboard.up("Control");
  const zoomed = await run(async () => { await window.t.still(); return window.t.state.handle.camera; });
  assert.ok(zoomed.zoom < 0.8);
  assert.ok(Math.abs(zoomed.x + 400 / zoomed.zoom - 430) < 1e-6);
});

test("中文输入：各倍率下组字不被重画、别人的改动和缩放打断", async () => {
  const cdp = await page.context().newCDPSession(page);
  for (const zoom of [0.6, 1, 1.7]) {
    await run((z) => window.t.open(10, { x: 0, y: 0, zoom: z }), zoom);
    await page.click('textarea[aria-label="k0"]');
    await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
    await run(async (z) => {
      const { t } = window;
      t.edit("k0", { title: "改了" });
      t.edit("k1", { title: "也改了" });
      await t.still();
      t.state.handle.setCamera({ x: 5, y: 5, zoom: z * 0.7 });
      await t.still();
    }, zoom);
    await cdp.send("Input.imeSetComposition", { text: "你好", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.insertText", { text: "你好" });
    assert.equal(await run(() => window.t.state.texts.k0), "你好", `zoom ${zoom}`);
  }
});

test("反复打开和关闭后，监听器、节点和内存不增长", async () => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const cycle = (times) => run(async (n) => {
    for (let i = 0; i < n; i++) {
      await window.t.open(30);
      window.t.state.handle.engine.panBy({ x: 100, y: 50 });
      await window.t.frame();
      window.t.close();
    }
  }, times);
  const count = async () => {
    await run(() => new Promise((done) => setTimeout(done, 300)));
    for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const read = (name) => metrics.find((m) => m.name === name).value;
    return { listeners: read("JSEventListeners"), nodes: read("Nodes"), heap: read("JSHeapUsedSize") };
  };
  await cycle(3);
  const first = await count();
  await cycle(10);
  const last = await count();
  assert.ok(last.listeners <= first.listeners, `listeners ${first.listeners} → ${last.listeners}`);
  assert.ok(last.nodes <= first.nodes + 20, `nodes ${first.nodes} → ${last.nodes}`);
  assert.ok(last.heap < first.heap + 500_000, `heap ${first.heap} → ${last.heap}`);
});
