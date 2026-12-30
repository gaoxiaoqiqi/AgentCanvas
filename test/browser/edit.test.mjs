// What users do with pointer and keyboard, in a real browser. Run: npm run test:browser
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, launch, openPage } from "../../bench/render/browser.mjs";

let browser, page;
before(async () => {
  const script = await bundle(fileURLToPath(new URL("edit-page.tsx", import.meta.url)));
  browser = await launch({ headless: true });
  page = await openPage(browser, script);
  page.setDefaultTimeout(5000);
});
after(() => browser?.close());
beforeEach(() => page.evaluate(() => window.e.open()));
const run = (work, arg) => page.evaluate(work, arg);
const still = () => run(() => window.e.still());
const doc = () => run(() => window.e.doc);
const place = async (id) => { const d = await doc(); const { box, x, y } = (d.nodes[id] ?? d.boxes[id]).at; const at = box ? d.boxes[box].at : { x: 0, y: 0 }; return [box, at.x + x, at.y + y]; };
const { drag, press } = {
  /** With zoom 1 and the camera at the origin, canvas points are view points. */
  async drag(from, to, { hold = false, keys = [] } = {}) {
    for (const key of keys) await page.keyboard.down(key);
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 3 });
    await page.mouse.move(...to, { steps: 3 });
    if (!hold) await page.mouse.up();
    for (const key of keys) await page.keyboard.up(key);
    await still();
  },
  async press(...keys) {
    for (const key of keys) await page.keyboard.press(key);
    await still();
  },
};
const choose = async (label) => { await page.getByRole("menuitem", { name: label, exact: true }).click(); await still(); };
const TITLE1 = [150, 185];
const TITLE3 = [780, 185];

test("F-1 拖空白平移，松手前后内容都跟着指针；中键和空格也行", async () => {
  await drag([700, 600], [650, 560]);
  assert.deepEqual(await run(() => window.e.handle.camera), { x: 50, y: 40, zoom: 1 });
  await page.keyboard.down(" ");
  await drag(TITLE3, [TITLE3[0] + 50, TITLE3[1] + 40]);
  await page.keyboard.up(" ");
  assert.deepEqual(await run(() => window.e.handle.camera), { x: 0, y: 0, zoom: 1 });
  assert.equal(await run(() => window.e.changes.length), 1, "nothing was moved");
});

test("F-2 指针在能滚动的内容上时滚内容，到底了也不带着画布走；别处移动画布", async () => {
  await run(() => window.e.open({ extra: [{ op: "addNode", type: "card", id: "long", data: { long: true }, position: { x: 760, y: 400 }, size: { w: 240, h: 200 } }] }));
  const at = await page.locator(".long").boundingBox();
  await page.mouse.move(at.x + 20, at.y + 20);
  await page.mouse.wheel(0, 1000);
  await page.waitForTimeout(150);
  await page.mouse.wheel(0, 100);
  await still();
  const state = () => run(() => [Math.round(document.querySelector(".long").scrollTop), window.e.handle.camera.y]);
  assert.deepEqual(await state(), [350, 0]);
  // Far away and back again: the card was gone meanwhile, its scroll position was not.
  await run(async () => { const { handle, still } = window.e; handle.setCamera({ x: 9000, y: 9000, zoom: 1 }); await still(); });
  assert.equal(await page.locator(".long").count(), 0);
  await run(async () => { const { handle, still } = window.e; handle.setCamera({ x: 0, y: 0, zoom: 1 }); await still(); });
  assert.deepEqual(await state(), [350, 0]);
  await page.mouse.move(1200, 700);
  await page.mouse.wheel(0, 100);
  await still();
  assert.equal((await state())[1], 100);
});

test("F-3 单选、加选、框选、点空白取消", async () => {
  const selected = () => run(() => [...window.e.selected].sort());
  await page.mouse.click(...TITLE1);
  assert.deepEqual(await selected(), ["k1"]);
  await page.keyboard.down("Shift");
  await page.mouse.click(...TITLE3);
  assert.deepEqual(await selected(), ["k1", "k3"]);
  await page.mouse.click(...TITLE1);
  await page.keyboard.up("Shift");
  assert.deepEqual(await selected(), ["k3"]);
  await page.mouse.click(700, 600);
  assert.deepEqual(await selected(), []);
  await drag([350, 420], [800, 150], { keys: ["Shift"] });
  assert.deepEqual(await selected(), ["k2", "k3"]);
  await page.mouse.click(200, 120); // the title of the box
  assert.deepEqual(await selected(), ["b"]);
});

test("F-5 拖动节点：过程中不写入，松手写一次；进出盒子；多选一起走；盒子带着里面的节点", async () => {
  await drag(TITLE3, [TITLE3[0] + 40, TITLE3[1] + 200], { hold: true });
  assert.equal(await run(() => window.e.changes.length), 1);
  const shown = await page.locator('.ac-card[data-node-id="k3"]').boundingBox();
  assert.deepEqual([Math.round(shown.x), Math.round(shown.y)], [800, 370]);
  await page.mouse.up();
  await still();
  assert.deepEqual(await place("k3"), [null, 800, 370]);
  assert.equal(await run(() => window.e.changes.length), 2);
  assert.equal(await run(() => document.querySelector('.ac-card[data-node-id="k3"]').style.left), "800px");

  await drag([820, 385], [470, 325]);
  assert.deepEqual(await place("k3"), ["b", 450, 310]);
  await drag(TITLE1, [150, 555]);
  assert.deepEqual(await place("k1"), [null, 130, 540]);

  await page.keyboard.down("Shift");
  await page.mouse.click(410, 185);
  await page.keyboard.up("Shift");
  await drag([150, 555], [170, 565]);
  assert.deepEqual([await place("k1"), await place("k2")], [[null, 150, 550], ["b", 410, 180]]);

  await drag([200, 120], [230, 130]);
  assert.deepEqual([await place("b"), await place("k2"), await place("k1")], [[null, 130, 110], ["b", 440, 190], [null, 150, 550]]);
});

test("放大后拖动，松手后的卡片和重新画过的一样清晰", async () => {
  await run(async () => { window.e.handle.setCamera({ x: 500, y: 50, zoom: 1.6 }); await window.e.still(); });
  await drag([450, 215], [610, 455]); // the title of k3
  assert.deepEqual(await place("k3"), [null, 860, 320]);
  const at = await page.locator('.ac-card[data-node-id="k3"]').boundingBox();
  await page.mouse.move(5, 5);
  const shot = async () => { await still(); return page.screenshot({ clip: { x: at.x + 8, y: at.y + 8, width: at.width - 30, height: at.height - 30 } }); };
  const dropped = await shot();
  await run(async () => { const { handle, still } = window.e; const { camera } = handle; handle.setCamera({ ...camera, zoom: 0.8 }); await still(); handle.setCamera(camera); await still(); });
  assert.ok(dropped.equals(await shot()));
});

test("F-5 取消拖动：Esc、窗口失去焦点、指针中断、没收到松手，都回到原位，不写入", async () => {
  const ways = {
    escape: () => page.keyboard.press("Escape"),
    blur: () => run(() => window.dispatchEvent(new Event("blur"))),
    interrupted: () => run(() => document.querySelector(".agentcanvas").dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }))),
    "lost release": () => run(() => document.querySelector(".agentcanvas").dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 0, pointerId: 1 }))),
  };
  for (const [name, stop] of Object.entries(ways)) {
    await drag(TITLE3, [900, 400], { hold: true });
    assert.ok(await run(() => window.e.handle.engine.draft !== undefined), name);
    await run(() => window.e.agent([{ op: "updateNode", id: "k3", title: `改过` }, { op: "updateNode", id: "k1", data: { text: "新内容" } }]));
    await stop();
    await still();
    assert.equal(await run(() => window.e.handle.engine.draft), undefined, name);
    const at = await page.locator('.ac-card[data-node-id="k3"]').boundingBox();
    assert.deepEqual([at.x, at.y], [760, 170], name);
    await page.mouse.up();
    await still();
    assert.deepEqual(await place("k3"), [null, 760, 170], name);
    assert.equal((await doc()).nodes.k3.title, "改过", "what others did meanwhile stays");
    await run(() => window.e.open());
  }
});

test("C-9 拖动期间对方移动或删除同一个节点：以放下的位置为准；删了就算了，不出错", async () => {
  await drag(TITLE3, [800, 385], { hold: true });
  await run(() => window.e.agent([{ op: "moveNode", id: "k3", place: { below: "b" } }]));
  await still();
  const at = await page.locator('.ac-card[data-node-id="k3"]').boundingBox();
  assert.deepEqual([at.x, at.y], [780, 370], "stays under the pointer");
  await page.mouse.up();
  await still();
  assert.deepEqual(await place("k3"), [null, 780, 370]);

  await drag([800, 385], [820, 500], { hold: true });
  await run(() => window.e.agent([{ op: "removeNode", id: "k3" }]));
  await still();
  await page.mouse.up();
  await still();
  assert.equal((await doc()).nodes.k3, undefined);
  assert.deepEqual(await run(() => [window.e.selected, window.e.handle.engine.draft]), [[], undefined]);
});

test("F-5 改大小：节点不小于类型的下限，盒子也能改", async () => {
  await page.mouse.click(...TITLE3);
  await drag([960, 290], [1010, 350]);
  assert.deepEqual((await doc()).nodes.k3.size, { w: 250, h: 180 });
  await drag([1010, 350], [770, 180]);
  assert.deepEqual((await doc()).nodes.k3.size, { w: 100, h: 60 });
  await page.mouse.click(200, 120);
  await drag([620, 400], [680, 450]);
  assert.deepEqual((await doc()).boxes.b.size, { w: 580, h: 350, by: "user" });
});

test("F-4 从菜单新建到指定位置和盒子；删除时连线一起删，可撤销", async () => {
  await page.mouse.click(800, 500, { button: "right" });
  await choose("新建卡片");
  const [added] = await run(() => window.e.selected);
  assert.deepEqual(await place(added), [null, 800, 500]);
  await page.mouse.click(200, 320, { button: "right" });
  await choose("新建卡片");
  assert.equal((await doc()).nodes[(await run(() => window.e.selected))[0]].at.box, "b");
  await page.mouse.click(410, 185);
  await press("Delete");
  let now = await doc();
  assert.deepEqual([now.nodes.k2, now.edges.e1, now.edges.e2], [undefined, undefined, undefined]);
  await press("Control+z");
  now = await doc();
  assert.ok(now.nodes.k2 && now.edges.e1 && now.edges.e2);
  await page.mouse.click(200, 120, { button: "right" });
  await choose("连同里面的节点一起删除");
  assert.deepEqual(Object.keys((await doc()).nodes).includes("k1"), false);
});

test("F-6 盒子：改名（含中文组字时的回车）、收起成摘要、限制拖出、把几个节点放进新盒子", async () => {
  await page.mouse.dblclick(200, 128);
  const field = page.locator(".ac-rename");
  await field.fill("新名字");
  await field.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(await field.count(), 1, "Enter belongs to the input method");
  await press("Enter");
  assert.equal((await doc()).boxes.b.title, "新名字");

  await page.mouse.click(200, 128, { button: "right" });
  await choose("收起");
  assert.deepEqual(await run(() => [...document.querySelectorAll(".ac-card")].map((c) => c.dataset.nodeId)), ["k3"]);
  assert.deepEqual(await run(() => window.e.handle.engine.scene.edges.map((x) => [x.from, x.to])), [["b", "k3"]]);
  await page.mouse.click(200, 128, { button: "right" });
  await choose("展开");
  await page.mouse.click(200, 128, { button: "right" });
  await choose("不许把节点拖出去");
  await drag(TITLE1, [800, 600]);
  assert.deepEqual(await place("k1"), ["b", 420, 280]);
  await page.mouse.click(700, 700);
  await run(() => window.e.open({ extra: [{ op: "addNode", type: "card", id: "k4", title: "四", position: { x: 760, y: 400 } }] }));
  await run(() => window.e.handle.select(["k3", "k4"]));
  await page.mouse.click(...TITLE3, { button: "right" });
  await choose("放进一个新盒子");
  const boxed = await doc();
  assert.equal(boxed.nodes.k3.at.box, boxed.nodes.k4.at.box);
  assert.deepEqual((await place("k3")).slice(1), [760, 170], "stays where it was");
});

test("F-7 从边上的圆点拖出连线，可连到节点里的一项；改接；删除；不能连时说明原因", async () => {
  await page.mouse.move(850, 230);
  await drag([860, 304], [200, 185]); // the lower port of k3 to k1
  let edges = Object.values((await doc()).edges);
  assert.deepEqual(edges.at(-1).from, { id: "k3" });
  assert.deepEqual(edges.at(-1).to, { id: "k1" });
  await page.mouse.move(850, 230);
  const item = await page.locator('.ac-card[data-node-id="k2"] [data-item-id]').boundingBox();
  await drag([860, 304], [item.x + 10, item.y + 5]);
  edges = Object.values((await doc()).edges);
  assert.deepEqual(edges.at(-1).to, { id: "k2", item: "row" });

  await run(() => window.e.open());
  await page.mouse.click(675, 230); // e2
  assert.deepEqual(await run(() => window.e.selected), ["e2"]);
  await drag([590, 230], [200, 185]); // its beginning, from k2 to k1
  assert.deepEqual((await doc()).edges.e2.from, { id: "k1" });
  await run(() => window.e.handle.select(["e2"]));
  await run(() => document.querySelector(".agentcanvas").focus());
  await press("Delete");
  assert.equal((await doc()).edges.e2, undefined);
});

test("F-7 使用方拒绝的连线：拖到目标上就说明原因，松手也不会写入", async () => {
  await run(() => window.e.open({}, { canConnect: ({ to }) => (to.id === "k1" ? { allow: false, reason: "一号不收" } : true) }));
  await page.mouse.move(850, 230);
  await drag([860, 304], [200, 185], { hold: true });
  assert.match(await page.locator(".ac-tip").textContent(), /一号不收/);
  await page.mouse.up();
  await still();
  assert.equal(Object.keys((await doc()).edges).length, 2);
  assert.match(await page.locator(".ac-messages").textContent(), /一号不收/);
});

test("F-8 选中后点亮上下游；同一对节点间的多条合成一条并写明数量；按类型隐藏", async () => {
  await run(() => window.e.open({ extra: [{ op: "addEdge", from: "k1", to: "k2" }, { op: "addEdge", from: "k3", to: "k1", type: "back" }] }));
  const labels = () => run(() => window.e.handle.engine.scene.edges.map((x) => x.label));
  assert.deepEqual(await labels(), ["2 条", "然后", ""]);
  const blue = () => run(() => {
    const c = document.querySelector("canvas");
    const at = c.getBoundingClientRect();
    const { data } = c.getContext("2d").getImageData(640 - at.x, 200 - at.y, 10, 60); // across e2
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 2] - data[i] > 120) count++;
    return count;
  });
  assert.equal(await blue(), 0);
  await page.mouse.click(...TITLE1);
  await still();
  assert.ok((await blue()) > 5, "e2 leads away from k1 by way of k2");
  await run(() => window.e.open({ hiddenEdgeTypes: ["back"], extra: [{ op: "addEdge", from: "k3", to: "k1", type: "back" }] }));
  assert.equal((await labels()).length, 2);
});

test("F-9、C-11 只撤销自己的上一步，对方的改动留着；可以重做", async () => {
  await drag(TITLE3, [TITLE3[0], TITLE3[1] + 100]);
  await run(() => window.e.agent([{ op: "updateNode", id: "k1", title: "对方改的" }]));
  await press("Control+z");
  assert.deepEqual([await place("k3"), (await doc()).nodes.k1.title], [[null, 760, 170], "对方改的"]);
  await press("Control+Shift+Z");
  assert.deepEqual(await place("k3"), [null, 760, 270]);
  await press("Control+z", "Control+z");
  assert.match(await page.locator(".ac-messages").textContent(), /撤销/);
});

test("F-10 复制粘贴保留内部连线，粘到指针处", async () => {
  await run(() => window.e.handle.select(["k1", "k2"]));
  await run(() => document.querySelector(".agentcanvas").focus());
  await press("Control+c");
  await page.mouse.move(700, 500);
  await press("Control+v");
  const now = await doc();
  const ids = await run(() => window.e.selected);
  assert.equal(ids.length, 2);
  assert.equal(Object.keys(now.nodes).length, 5);
  assert.ok(Object.values(now.edges).some((x) => ids.includes(x.from.id) && ids.includes(x.to.id)));
  assert.deepEqual((await place(ids[0])).slice(1), [700, 500]);
});

test("F-11、F-12 使用方增删菜单项；整理画布", async () => {
  await run(() => window.e.open({ menu: (items, { kind }) => [...items.filter((i) => i.id !== "undo"), { id: "own", label: `自己的 ${kind}`, run: () => { window.e.ran = true; } }] }));
  await page.mouse.click(700, 600, { button: "right" });
  assert.equal(await page.getByRole("menuitem", { name: "撤销" }).count(), 0);
  await choose("自己的 canvas");
  assert.equal(await run(() => window.e.ran), true);
  await page.mouse.click(700, 600, { button: "right" });
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".ac-menu").count(), 0);
  await page.mouse.click(700, 600, { button: "right" });
  await choose("整理画布，包括手动摆好的");
  assert.equal((await doc()).nodes.k3.at.by, "auto");
});

test("F-13 只读：节点、盒子、整张画布都拖不动、改不了；没有 canvas 时只能看", async () => {
  const cases = [
    { extra: [{ op: "updateNode", id: "k1", readonly: true }] }, { extra: [{ op: "updateBox", id: "b", readonly: true }] },
    { extra: [{ op: "updateCanvas", readonly: true }] }, { noCanvas: true },
  ];
  for (const props of cases) {
    await run((p) => window.e.open(p), props);
    const before = await run(() => window.e.changes.length);
    await drag(TITLE1, [300, 600]);
    await press("Delete");
    assert.equal(await page.locator('input[aria-label="k1"]').getAttribute("readonly"), "", JSON.stringify(props));
    assert.equal(await run(() => window.e.changes.length), before, JSON.stringify(props));
    assert.deepEqual(await place("k1"), ["b", 130, 170]);
  }
});

test("F-14 键盘：方向键移动并合成一步，Alt 加方向键换节点，输入框里不触发", async () => {
  await page.mouse.click(...TITLE3);
  await press("ArrowRight", "ArrowRight", "ArrowDown");
  await page.waitForTimeout(500);
  await still();
  assert.deepEqual(await place("k3"), [null, 776, 178]);
  assert.equal(await run(() => window.e.changes.length), 2);
  await press("Alt+ArrowLeft");
  assert.deepEqual(await run(() => window.e.selected), ["k2"]);
  await press("Alt+ArrowLeft");
  assert.equal(await run(() => window.e.selected.length), 1);
  await page.click('input[aria-label="k1"]');
  await page.keyboard.type("abc");
  await press("Backspace", "ArrowLeft", "Control+a", "Delete");
  assert.ok((await doc()).nodes.k1);
  await page.keyboard.type("留下");
  await press("Escape");
  assert.equal((await doc()).nodes.k1.data.text, "留下", "written when the field is left");
  await press("Control+0", "Shift+Digit1");
  assert.notEqual(await run(() => window.e.handle.camera.x), 0);
});

test("画布出现在静止的指针下面：不用先移出去，边上的圆点就能用", async () => {
  await page.mouse.move(850, 230);
  await run(() => window.e.open());
  await page.waitForTimeout(200);
  await page.mouse.move(851, 230);
  await still();
  assert.equal(await run(() => window.e.handle.engine.handles.ports), "k3");
});

test("使用方可以关掉单项能力", async () => {
  await run(() => window.e.open({ features: { move: false, connect: false, remove: false, menu: false } }));
  await drag(TITLE3, [800, 600]);
  await press("Delete");
  await page.mouse.click(700, 600, { button: "right" });
  assert.equal(await run(() => window.e.changes.length), 1);
  assert.deepEqual(await run(() => [window.e.handle.engine.handles.ports, document.querySelector(".ac-menu")]), [undefined, null]);
});

test("卡片里的文字能选中，按钮和输入照常；写入被拒绝时保留用户的输入并说明", async () => {
  await run(() => window.e.open({}, { authorize: ({ action, id }) => (action === "update" && id === "k3" ? { allow: false, reason: "三号不能改" } : true) }));
  const text = await page.locator('.ac-card[data-node-id="k1"] p').boundingBox();
  await drag([text.x + 2, text.y + 8], [text.x + 90, text.y + 8]);
  assert.ok((await run(() => String(getSelection()))).length > 2);
  assert.deepEqual(await place("k1"), ["b", 130, 170]);
  await page.click('input[aria-label="k3"]');
  await page.keyboard.type("我写的");
  await page.mouse.click(700, 600);
  await still();
  assert.equal(await page.inputValue('input[aria-label="k3"]'), "我写的");
  assert.match(await page.locator(".ac-messages").textContent(), /三号不能改/);
});

test("读屏列表：说出每个对象，选中的有标记，Tab 能走到", async () => {
  await page.mouse.click(...TITLE1);
  await still();
  const list = await run(() => {
    const l = document.querySelector(".ac-list");
    const active = document.getElementById(l.getAttribute("aria-activedescendant"));
    l.focus();
    return { options: [...l.children].map((o) => o.textContent), active: active.textContent, selected: active.getAttribute("aria-selected"), focus: document.activeElement === l };
  });
  assert.deepEqual(list, { options: ["盒子：盒子", "卡片：一，在“盒子”里", "卡片：二，在“盒子”里", "卡片：三"], active: "卡片：一，在“盒子”里", selected: "true", focus: true });
});

/** What the lower canvas shows at a point of the view. */
const color = (x, y) => run(([left, top]) => {
  const c = document.querySelector("canvas");
  const at = c.getBoundingClientRect();
  return [...c.getContext("2d").getImageData(left - at.x, top - at.y, 1, 1).data.slice(0, 3)];
}, [x, y]);

test("使用方给的底色：卡片和摘要一样，内容变了跟着变", async () => {
  await run(() => window.e.open({ theme: "light", extra: [{ op: "updateNode", id: "k3", data: { text: "红" } }] }));
  const card = () => page.locator('.ac-card[data-node-id="k3"]').evaluate((element) => {
    const c = new OffscreenCanvas(1, 1).getContext("2d");
    c.fillStyle = getComputedStyle(element).backgroundColor;
    c.fillRect(0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  });
  const [red, green, blue] = await card();
  assert.ok(red === 255 && Math.abs(green - 214) <= 2 && Math.abs(blue - 214) <= 2, `lightly red, ${[red, green, blue]}`);
  const zoom = (to) => run(async (z) => { const { handle, still } = window.e; handle.setCamera({ x: 0, y: 0, zoom: z }); await still(); }, to);
  await zoom(0.4);
  const small = await color(940 * 0.4, 280 * 0.4);
  assert.ok(small[0] === 255 && Math.abs(small[1] - green) <= 2 && Math.abs(small[2] - blue) <= 2, `the same in the summary, ${small}`);
  await run(() => window.e.agent([{ op: "updateNode", id: "k3", data: { text: "白" } }]));
  await still();
  assert.deepEqual(await color(940 * 0.4, 280 * 0.4), [255, 255, 255]);
  await zoom(1);
  assert.deepEqual(await card(), [255, 255, 255]);
});

test("特殊图形：画在画布上，没有卡片；照样能拖、改大小、改名、连线；一个出错不影响别的", async () => {
  await run(() => window.e.open({ extra: [{ op: "addNode", type: "gate", id: "g", title: "去吗", position: { x: 760, y: 400 }, size: { w: 160, h: 100 } }] }));
  assert.equal(await page.locator('.ac-card[data-node-id="g"]').count(), 0);
  assert.deepEqual(await color(800, 450), [255, 0, 0]);
  assert.notDeepEqual(await color(765, 405), [255, 0, 0], "outside the diamond");

  const before = await run(() => window.e.drawn);
  await run(async () => { const { handle, still } = window.e; for (let i = 1; i <= 20; i++) { handle.setCamera({ x: i * 30, y: 0, zoom: 1 }); await new Promise(requestAnimationFrame); } handle.setCamera({ x: 0, y: 0, zoom: 1 }); await still(); });
  assert.equal(await run(() => window.e.drawn), before, "asked again only when the node changes");

  await drag([840, 450], [860, 520]);
  assert.deepEqual(await place("g"), [null, 780, 470]);
  await drag([940, 570], [980, 590]);
  assert.deepEqual((await doc()).nodes.g.size, { w: 200, h: 120 });
  await page.mouse.dblclick(880, 530);
  await page.locator(".ac-rename").fill("不去");
  await press("Enter");
  assert.equal((await doc()).nodes.g.title, "不去");
  await page.mouse.move(850, 230);
  await drag([860, 304], [880, 530]);
  assert.deepEqual(Object.values((await doc()).edges).at(-1).to, { id: "g" });

  await run(() => window.e.agent([{ op: "updateNode", id: "g", data: { bad: true } }]));
  await still();
  assert.notDeepEqual(await color(800, 530), [255, 0, 0]);
  assert.equal(await page.locator(".ac-card").count(), 3);
});

const tool = (name) => page.getByRole("toolbar").getByRole("button", { name, exact: true });
const use = async (name) => { await tool(name).click(); await still(); };
const off = (name) => tool(name).getAttribute("aria-disabled");
const middle = async (locator) => { const b = await locator.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

test("工具栏：撤销和重做按钮跟着自己的历史走，点完按钮快捷键照常用", async () => {
  await run(() => window.e.open({ bar: true }));
  assert.deepEqual([await off("撤销"), await off("重做"), await off("删除")], ["true", "true", "true"]);
  await run(() => window.e.agent([{ op: "updateNode", id: "k1", title: "对方改的" }]));
  await still();
  assert.equal(await off("撤销"), "true", "only one's own steps count");
  await drag(TITLE3, [TITLE3[0], TITLE3[1] + 100]);
  assert.equal(await off("撤销"), null);
  await use("撤销");
  assert.deepEqual([await place("k3"), await off("撤销"), await off("重做")], [[null, 760, 170], "true", null]);
  await use("重做");
  assert.deepEqual(await place("k3"), [null, 760, 270]);
  await press("Control+z");
  assert.deepEqual(await place("k3"), [null, 760, 170]);
});

test("工具栏：点一下添加到视野里的空处；选中盒子就加进盒子", async () => {
  await run(() => window.e.open({ bar: true }));
  for (let i = 0; i < 3; i++) await use("添加卡片");
  const added = Object.values((await doc()).nodes).filter(({ id }) => !["k1", "k2", "k3"].includes(id));
  assert.deepEqual(added.map((n) => n.at.box), [null, null, null]);
  const { nodes, boxes } = await run(() => { const { scene } = window.e.handle.engine; return { nodes: [...scene.nodes.values()].map(({ id, rect }) => ({ id, ...rect })), boxes: [...scene.boxes.values()].map(({ rect }) => rect) }; });
  const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  for (const { id } of added) {
    const mine = nodes.find((n) => n.id === id);
    for (const other of [...nodes.filter((n) => n.id !== id), ...boxes]) assert.ok(apart(mine, other), `${id} overlaps`);
  }
  assert.deepEqual(await run(() => window.e.selected), [added[2].id]);
  const card = await page.locator(`.ac-card[data-node-id="${added[2].id}"]`).boundingBox();
  const view = page.viewportSize();
  assert.ok(card.x >= 0 && card.y >= 0 && card.x + card.width <= view.width && card.y + card.height <= view.height, "in view");
  await run(() => window.e.handle.select(["b"]));
  await use("添加判断");
  assert.equal(Object.values((await doc()).nodes).find((n) => n.type === "gate").at.box, "b");
});

test("工具栏：类型多时放进分组菜单；使用方的命令能带着内容新建节点", async () => {
  await run(() => window.e.open({ bar: { types: ["card"], more: [{ title: "文字", types: ["card", "missing"] }, { title: "决定", types: ["gate"] }] } }));
  assert.deepEqual([await tool("添加卡片").count(), await tool("添加判断").count()], [1, 0]);
  await use("更多节点");
  assert.deepEqual(await page.locator(".ac-menu > *").allTextContents(), ["文字", "卡片", "决定", "判断"]);
  await page.keyboard.press("ArrowDown");
  await press("Enter");
  const [made, ...others] = Object.values((await doc()).nodes).filter(({ id }) => !["k1", "k2", "k3"].includes(id));
  assert.deepEqual([made.type, others], ["gate", []], "arrow keys pass over the headings");
  const [id] = await run(() => window.e.handle.commands.createNode("card", { x: 300, y: 320 }, undefined, { title: "拖进来的", data: { text: "内容" } }));
  const { title, data, at } = (await doc()).nodes[id];
  assert.deepEqual([title, data, at.box], ["拖进来的", { text: "内容" }, "b"]);
});

test("工具栏：把节点拖到画布上，放在哪就在哪；Esc 和放回工具栏都不添加", async () => {
  await run(() => window.e.open({ bar: true }));
  const from = await middle(tool("添加判断"));
  await drag(from, [800, 500], { hold: true });
  assert.ok(await run(() => window.e.handle.engine.draft?.marquee));
  await page.mouse.up();
  await still();
  const gates = async () => Object.values((await doc()).nodes).filter((n) => n.type === "gate");
  assert.deepEqual((await gates()).map((n) => [n.at.box, n.at.x, n.at.y]), [[null, 720, 484]]);
  await drag(from, [350, 330]);
  assert.equal((await gates())[1].at.box, "b");
  await drag(from, [900, 300], { hold: true });
  await press("Escape");
  await page.mouse.up();
  await still();
  await drag(from, [from[0] + 60, from[1]]);
  assert.deepEqual([(await gates()).length, await run(() => window.e.handle.engine.draft)], [2, undefined]);
  await use("添加判断");
  assert.equal((await gates()).length, 3, "a click works again afterwards");
});

test("工具栏：切换布局后看全图，可以撤销；再点一次按钮收起菜单；收起和展开所有盒子", async () => {
  await run(() => window.e.open({ bar: true, inset: { top: 200 }, extra: [{ op: "addBox", id: "b2", title: "另一个", position: { x: 100, y: 600 } }] }));
  const before = await doc();
  await use("布局");
  assert.equal(await page.locator(".ac-menu").count(), 1);
  await use("布局");
  assert.equal(await page.locator(".ac-menu").count(), 0);
  await use("布局");
  await choose("从上到下");
  const [one, two, three] = [await place("k1"), await place("k2"), await place("k3")];
  assert.ok(one[2] < two[2] && two[2] < three[2]);
  const top = await run(() => { const { camera, scene } = window.e.handle.engine; return Math.min(...[...scene.boxes.values(), ...scene.nodes.values()].map(({ rect }) => (rect.y - camera.y) * camera.zoom)); });
  assert.ok(top >= 200, `clear of the covered part, ${top}`);
  await use("布局");
  await choose("网格");
  assert.notDeepEqual(await place("k3"), three);
  await use("布局");
  await choose("思维导图");
  const [left, right] = [await place("b"), await place("k3")];
  assert.ok(left[1] < right[1], "the branch beside the centre");
  for (let i = 0; i < 3; i++) await use("撤销");
  assert.deepEqual((await doc()).nodes, before.nodes);
  await use("布局");
  await choose("收起所有盒子");
  assert.deepEqual(Object.values((await doc()).boxes).map((b) => b.collapsed), [true, true]);
  await use("布局");
  await choose("展开所有盒子");
  assert.ok(Object.values((await doc()).boxes).every((b) => !b.collapsed));
});

test("工具栏：副本、删除、放进新盒子；只读时不能用，关掉的能力没有按钮", async () => {
  await run(() => window.e.open({ bar: true }));
  await page.mouse.click(...TITLE3);
  await use("副本");
  assert.equal(Object.keys((await doc()).nodes).length, 4);
  await use("删除");
  assert.equal(Object.keys((await doc()).nodes).length, 3);
  await page.mouse.click(...TITLE3);
  await use("盒子");
  const boxed = await doc();
  assert.notEqual(boxed.nodes.k3.at.box, null);
  assert.deepEqual((await place("k3")).slice(1), [760, 170]);
  await run(() => window.e.open({ bar: true, extra: [{ op: "updateCanvas", readonly: true }] }));
  const changes = await run(() => window.e.changes.length);
  await page.mouse.click(...(await middle(tool("添加卡片")))); // the locator would wait for it to become available
  await drag(await middle(tool("添加卡片")), [800, 500]);
  assert.deepEqual([await off("添加卡片"), await off("布局"), await run(() => window.e.changes.length)], ["true", "true", changes]);
  await run(() => window.e.open({ bar: true, features: { undo: false, create: false, arrange: false, copy: false, remove: false } }));
  assert.equal(await page.getByRole("toolbar").getByRole("button").count(), 0);
});

/** How many points of an area of the lower canvas are of a bright red. */
const red = (x, y, w, h) => run(([left, top, width, height]) => {
  const c = document.querySelector("canvas");
  const at = c.getBoundingClientRect();
  const { data } = c.getContext("2d").getImageData(left - at.x, top - at.y, width, height);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] < 90 && data[i + 2] < 90) count++;
  return count;
}, [x, y, w, h]);
const boxButton = (name) => page.locator(".ac-box-bar").getByRole("button", { name, exact: true });

test("盒子上由使用方给的状态、边框和按钮：不写入文档，数据变了跟着变，各种倍率都看得见", async () => {
  await run(() => window.e.open({
    theme: "light",
    boxView: (box, { count }) => ({
      status: { text: `${count} 个问题`, color: "#ff0000" }, border: { color: "#ff0000", dashed: true },
      actions: [{ id: "go", label: "重算", run: () => { window.e.ran = box.id; } }],
    }),
  }));
  assert.ok((await red(100, 98, 400, 5)) > 300, "the border");
  assert.ok((await red(140, 110, 200, 40)) > 50, "the frame of the status");
  await boxButton("重算：盒子").click();
  await still();
  assert.deepEqual(await run(() => [window.e.ran, window.e.changes.length, window.e.selected]), ["b", 1, ["b"]]);
  assert.equal(await run(() => document.activeElement.className), "agentcanvas", "the keys belong to the canvas again");
  await page.mouse.click(200, 128, { button: "right" });
  await run(() => { window.e.ran = undefined; });
  await choose("重算");
  assert.equal(await run(() => window.e.ran), "b");
  assert.equal(await run(() => document.querySelector(".ac-list").firstChild.textContent), "盒子：盒子，2 个问题");
  // From afar.
  for (const zoom of [0.4, 0.12]) {
    await run(async (z) => { window.e.handle.setCamera({ x: 0, y: 0, zoom: z }); await window.e.still(); }, zoom);
    assert.ok((await red(100 * zoom, 100 * zoom + 4, 520 * zoom, 60 * zoom)) > 8, `the status at ${zoom}`);
    assert.ok((await red(100 * zoom - 2, 200 * zoom, 5, 100 * zoom)) >= 8, `the border at ${zoom}`);
    const { y } = await page.locator(".ac-box-bar").boundingBox();
    assert.ok(y < -1000, "no buttons too small to hit");
  }
  // The same again is not painted again, but the buttons do what the new function says.
  await run(async () => { window.e.handle.setCamera({ x: 0, y: 0, zoom: 1 }); await window.e.still(); });
  const paints = () => run(() => window.e.handle.engine.stats.basePaints);
  const view = (text) => run(async (t) => {
    window.e.set({ boxView: () => ({ status: { text: t }, actions: [{ id: "go", label: "重算", run: () => { window.e.ran = "new"; } }] }) });
    await window.e.still();
  }, text);
  await view("好");
  const before = await paints();
  await view("好");
  assert.equal(await paints(), before);
  await boxButton("重算：盒子").click();
  assert.equal(await run(() => window.e.ran), "new");
  assert.equal(await red(90, 90, 500, 60), 0);
  assert.equal(await run(() => window.e.changes.length), 1);
});

test("盒子上的按钮：拖不动盒子，双击不改名，跟着盒子走；收起后按使用方的几行显示", async () => {
  await run(() => window.e.open({ boxView: () => ({ actions: [{ id: "go", label: "重算", run: () => undefined }],
    collapsed: { lines: ["甲", "乙", "丙"], action: { id: "look", label: "查看", run: () => { window.e.ran = "look"; } } } }) }));
  const middle = async (name) => { const at = await boxButton(name).boundingBox(); return [at.x + at.width / 2, at.y + at.height / 2]; };
  const at = await middle("重算：盒子");
  await page.mouse.click(200, 120);
  await drag(at, [at[0] + 100, at[1] + 100]);
  await page.mouse.dblclick(...at);
  await still();
  assert.deepEqual([await place("b"), await page.locator(".ac-rename").count()], [[null, 100, 100], 0]);
  await drag([200, 120], [240, 150], { hold: true });
  assert.deepEqual(await middle("重算：盒子"), [at[0] + 40, at[1] + 30]);
  await page.mouse.up();
  await still();
  assert.deepEqual(await middle("重算：盒子"), [at[0] + 40, at[1] + 30]);

  await boxButton("收起：盒子").click();
  await still();
  assert.equal((await doc()).boxes.b.collapsed, true);
  assert.equal(await run(() => window.e.handle.engine.scene.boxes.get("b").rect.h), 136);
  assert.equal(await run(() => window.e.handle.engine.handles.corner), undefined, "no longer offers a corner to resize");
  await boxButton("查看：盒子").click();
  assert.equal(await run(() => window.e.ran), "look");
  await boxButton("展开：盒子").focus();
  await press("Enter");
  assert.ok(!(await doc()).boxes.b.collapsed);
  assert.equal(await run(() => document.activeElement.getAttribute("aria-expanded")), "true");
});

test("收起、只读和改名是三个开关；只读的盒子和只能看的画布没有收起按钮", async () => {
  const labels = async () => {
    await page.mouse.click(200, 128, { button: "right" });
    const all = await page.getByRole("menuitem").allTextContents();
    await press("Escape");
    return ["改名", "收起", "设为只读"].map((label) => all.some((text) => text.startsWith(label)));
  };
  const cases = [["rename", [false, true, true], 1], ["collapse", [true, false, true], 0], ["lock", [true, true, false], 1]];
  for (const [feature, expected, buttons] of cases) {
    await run((name) => window.e.open({ features: { [name]: false } }), feature);
    assert.deepEqual([await labels(), await page.locator(".ac-box-bar button").count()], [expected, buttons], feature);
  }
  for (const props of [{ noCanvas: true }, { extra: [{ op: "updateBox", id: "b", readonly: true }] }]) {
    await run((p) => window.e.open(p), props);
    assert.equal(await page.locator(".ac-box-bar button").count(), 0);
  }
});

test("节点标题栏里使用方的内容：不随正文滚走，点它不拖动、不改名；边框颜色在摘要里也有", async () => {
  await run(() => window.e.open({ theme: "light", extra: [
    { op: "addNode", type: "job", id: "j", title: "一个相当长的标题，长到放不下", data: { bad: true }, position: { x: 760, y: 400 }, size: { w: 200, h: 120 } },
    { op: "addNode", type: "job", id: "ok", title: "好的", position: { x: 760, y: 600 }, size: { w: 200, h: 120 } },
  ] }));
  await run(() => { window.e.marked = 0; });
  const card = page.locator('.ac-card[data-node-id="j"]');
  const mark = card.locator(".mark");
  const now = await mark.boundingBox();
  assert.ok(now.x > 880 && now.x + now.width < 960 && now.y < 430, "beside the title, inside the card");
  await page.mouse.move(800, 480);
  await page.mouse.wheel(0, 200);
  await still();
  assert.ok((await card.locator(".ac-card-body").evaluate((e) => e.scrollTop)) > 100);
  assert.deepEqual(await mark.boundingBox(), now);
  const at = [now.x + 10, now.y + 10];
  await page.mouse.click(780, 415);
  await page.mouse.dblclick(...at);
  await drag(at, [at[0] + 80, at[1] + 80]);
  assert.deepEqual([await run(() => window.e.marked), await place("j"), await page.locator(".ac-rename").count()], [2, [null, 760, 400], 0]);
  await drag([780, 415], [790, 415]);
  assert.deepEqual(await place("j"), [null, 770, 400], "the title still moves the card");
  assert.equal(await card.evaluate((e) => getComputedStyle(e).borderColor), "rgb(255, 0, 0)");
  await run(async () => { window.e.handle.setCamera({ x: 0, y: 0, zoom: 0.4 }); await window.e.still(); });
  assert.ok((await red(770 * 0.4 - 2, 410 * 0.4, 5, 100 * 0.4)) >= 30);
  assert.equal(await red(760 * 0.4 - 2, 610 * 0.4, 5, 100 * 0.4), 0);
});
