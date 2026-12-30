# 用户操作说明

- 依据：[requirements.md](requirements.md) 第 7、8 节。本文只写做法；与需求不一致时以需求为准。
- 渲染见 [render-design.md](render-design.md)，数据和操作见 [core-design.md](core-design.md)。
- 示例：`npm run example`，然后打开 `http://127.0.0.1:5180/`。有三个：节点大全（18 种节点各至少一个）、一个复杂的（社区图书节，9 个盒子）和一个简单的。源码在 [examples/demo](../examples/demo)。

## 1. 用法

```tsx
<CanvasView
  document={document} canvas={canvas} actor={{ kind: "user", id: "u1" }} types={types}
  views={{ note: { Body: NoteBody } }}
>
  <div className="top"><Toolbar /></div>
  <div className="corner"><ZoomBar /></div>
</CanvasView>
```

- `document` 由使用方给出最新的一份。自带数据来源时用 `useSyncExternalStore(source.subscribe, () => source.snapshot().document)`。
- 给了 `canvas` 才能修改；不给就只能看。界面不直接改文档，所有修改都是提交给 `canvas` 的操作，和 Agent 走同一条路，权限和只读也在那里判断。

| 属性 | 用途 |
| --- | --- |
| `features` | 关掉单项能力，如 `{ connect: false }`：`select` `move` `resize` `create` `remove` `connect` `rename` `collapse`（收起、展开盒子） `lock`（设为只读） `undo` `copy` `arrange` `menu` `keyboard` |
| `menu(items, context)` | 增删右键菜单项。菜单项的 `heading` 是写在它上面的小标题 |
| `boxView(box, info)` | 盒子上除标题以外显示什么，见下面“盒子” |
| `edgeType` | 用户手动连线的类型 |
| `hiddenEdgeTypes` | 不显示的连线类型 |
| `inset` | 四边被使用方的控件盖住多少像素，如 `{ top: 64 }`；“看全图”会避开 |
| `onSelect(ids)` | 选中的对象变了 |
| `onMeasure(sizes)` | 默认交给 `canvas.measure`；给了就由使用方处理 |

通过 `ref` 可以调用 `select`、`notify`、`fit`，以及 `commands`（菜单和键盘用的同一组命令）。

### 工具栏

`Toolbar` 和 `ZoomBar` 是现成的控件，放在 `CanvasView` 里面，位置由使用方的样式决定。

| 按钮 | 结果 |
| --- | --- |
| 撤销、重做 | 只管自己的历史；没有可撤的就变灰 |
| 每种节点一个 | 点一下：放在视野中间最近的空处；选中了一个盒子就加进那个盒子。拖到画布上：放在松手的地方，Esc 取消 |
| 盒子 | 选中了节点就用新盒子装起来，否则新建一个空盒子 |
| 布局 | 从左到右、从上到下、网格、思维导图，会重排整张画布并看全图，可以撤销；另有“只整理没有手动摆过的”和收起、展开所有盒子 |
| 副本、删除 | 作用于选中的对象 |

- `types` 选择提供哪些节点类型；类型多时，把不常用的放进 `more={[{ title: "资料", types: ["link", "map"] }]}`，它们会出现在“更多节点”菜单里，按组列出。`children` 加自己的按钮。`features` 里关掉的能力没有按钮，画布只读时按钮变灰。
- 自己做控件时用 `useControls()` 取得 `commands` 和 `document`；`commands.openMenu(按钮, 菜单项)` 打开和库里一样的菜单；`commands.createNode(类型, 位置, 盒子, { title, data })` 新建带内容的节点，盒子写 `undefined` 就按位置判断，例如把文件从桌面拖进来时。

### 节点的 `Body`

| 属性 | 用途 |
| --- | --- |
| `data` `node` `computed` | 要显示的内容 |
| `readonly` | 节点、盒子或画布只读，或者没有给 `canvas` |
| `update({ data, set, unset, title })` | 代用户修改。返回是否成功；失败时库已经提示过原因 |

- `useField(名称, 当前值, 提交)`：文字输入框用。没提交的文字由库保存，离开输入框时才提交；被拒绝时保留用户写的内容。
- 卡片内容的滚动位置由库保存。内部还有别的滚动区时，给它加 `data-keep-scroll`。
- 给元素加 `data-item-id="…"`，连线就能落在节点里的这一项上。

### 标题栏、边框和底色

```tsx
{ Body, Header: MyButtons, border: (data) => data.bad ? "#d0613a" : undefined, tint: (data) => data.done ? "#3f9d63" : undefined }
```

- `Header` 是标题右边的一小块，放几个小按钮或标记，得到的属性和 `Body` 一样。它不随正文滚动；标题太长时先截标题。在这里按下、双击，不会拖动节点，也不会改名。
- `border` 是边框颜色，`tint` 是一层很淡的底色。卡片和缩小后的摘要都有。要写成具体的颜色，不能是 CSS 变量，因为画布不认识变量。
- 缩小成摘要后没有 `Header`，需要一直看得见的状态请用 `border`、`tint` 或类型的 `summary`。

### 盒子

```tsx
const boxView = useCallback<BoxView>((box, { nodes, count, document }) => ({
  status: { text: "2 个问题", color: "#d0613a" },
  border: { color: "#d0613a", dashed: true },
  actions: [{ id: "run", label: "重算", title: "重新计算这一组", run: () => recalculate(box.id) }],
  collapsed: { lines: ["3 项完成", "1 项待定"], action: { id: "open", label: "查看", run: () => show(box.id) } },
}), [results]);
```

- 每一项都可以不写。返回的内容只用来显示：不写入文档，没有改动记录，也不能撤销。
- 文档变了，或者 `boxView` 换成另一个函数时重新调用。结果取决于文档以外的数据时，像上面那样把数据写进 `useCallback` 的依赖。内容没变就不重画，所以每次传新函数也可以。
- `status`：标题后面的几个字。缩小时至少和标题一样大；连标题都看不清时，留下一个色块。`border` 在任何倍率下都不细于两个像素。颜色可以写主题里的名字，也可以写具体的 CSS 颜色，不能是 CSS 变量。
- `actions`：标题栏右边的按钮，也会列在盒子的右键菜单里。盒子太窄时放不下的只在菜单里；缩小到摘要时按钮不显示。`disabled` 让它变灰。
- `collapsed`：收起时显示的内容，最多四行，代替“已收起，N 个节点”；`action` 是最后一行右边的按钮。行数决定收起后的高度，但不超过盒子原来的高度；缩小时字变大，放不下的行不显示。
- 收起、展开的按钮由库提供，`features={{ collapse: false }}` 去掉它。盒子只读时没有这个按钮。
- 一个盒子出错时，它按普通盒子显示，错误写到控制台。

### 特殊图形

不需要在里面输入、点按钮的节点，可以不写 `Body`，改用库的绘图接口：

```tsx
registerView("gate", { draw(pen, { node, data, w, h }) {
  pen.polygon({ points: [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], fill: "card", stroke: "accent" });
  pen.text({ text: node.title, x: w / 4, y: h / 4, w: w / 2, h: h / 2 });
} });
```

- 笔只有五种：`rect` `ellipse` `polygon` `line` `text`。坐标从节点左上角算起，拿不到 canvas 本身。
- 颜色可以写主题里的名字（`background` `grid` `box` `boxBorder` `card` `cardBorder` `text` `muted` `edge` `accent` `status`），会跟着深浅色变；也可以写任何 CSS 颜色。
- 文字自动断行，放不下时末尾加省略号。超出节点 4 个单位以上的部分会裁掉。
- `draw` 只在节点内容或大小变了时调用，不是每帧调用。最多 300 笔，一条线最多 200 个点。
- 出错只影响这一个节点：它显示成普通方框，并写明原因。
- 这种节点没有卡片，所有倍率下都是同一个图形；整个节点都能拖，双击改名。点击、连线和选框按外接矩形算。

## 2. 鼠标

| 动作 | 结果 |
| --- | --- |
| 拖空白、按住中键、空格加拖动 | 平移 |
| Shift 加拖空白 | 框选：碰到的节点，加上整个在框内的盒子 |
| 点标题栏、摘要、盒子标题、连线 | 选中；加 Shift 或 Ctrl 为加选 |
| 拖标题栏或摘要 | 移动。放进或拖出盒子按节点上部的中点判断 |
| 拖右下角的方块 | 改大小 |
| 拖边上的圆点 | 新连线；选中一条连线后，拖它的端点是改接 |
| 点盒子右上角的箭头 | 收起、展开 |
| 双击 | 标题、盒子、连线：改名。摘要：放大到这里。空白：打开菜单 |
| 滚轮 | 指针下的卡片内容能滚动时滚内容，否则移动画布；加 Ctrl 缩放 |

卡片内容区不能拖动卡片，因为里面的文字要能选中。标题栏里使用方的内容和盒子上的按钮也一样，点了只会选中。

## 3. 键盘

| 键 | 结果 |
| --- | --- |
| 方向键 | 移动选中的对象 8，加 Shift 移动 32；没有选中时移动画布 |
| Alt 加方向键 | 选中那个方向的下一个对象 |
| PageDown、PageUp | 按列表顺序选下一个、上一个 |
| Enter、F2 | 改名 |
| Delete、Backspace | 删除。删盒子时留下里面的节点 |
| Ctrl Z、Ctrl Shift Z、Ctrl Y | 撤销、重做自己的上一步 |
| Ctrl C、V、D、A | 复制、粘贴到指针处、做副本、全选 |
| Ctrl 0、+、−，Shift 1 | 100%、放大、缩小、看全图 |
| Esc | 取消正在进行的拖动；否则取消选中 |

macOS 上 Ctrl 换成 Command。焦点在输入框里时，这些键都归输入框。

## 4. 做法

- **拖动不写文档**。拖动中的样子叫草稿，只在界面里；松手才提交一次。提交后草稿留到文档更新为止，所以不会先跳回去再跳过来。
- **草稿从起点算**，不从文档里的当前位置算。对方在拖动期间移动同一个节点，它仍留在指针下，以放下的位置为准（C-9）。对方删掉它，拖动就作废。
- **取消**有五条路：Esc、窗口失去焦点、指针中断、失去指针捕获、移动时发现按键已经松开。取消只是丢掉草稿，对方的改动本来就在文档里。
- **被拖的东西离开底层**，画在操作层上，底层只在开始和结束时各画一次。卡片直接改 DOM 的 `left` 和 `top`，不经过 React。不要换成 `transform` 或 `translate`：卡片里只要有下拉框（`select`），Chrome 159 就会每帧把整张卡片重新排版、重画，拖一盒 25 张重卡片时慢帧约 90%。被拖的盒子只画边框，因为操作层在卡片上面，画底色会盖住卡片。
- **能不能连**由使用方的 `canConnect` 判断。拖到目标上时先试算一次，不行就在指针旁说明原因。
- **方向键**连续按时合成一次修改，停下 0.5 秒后提交。
- **盒子的按钮**是卡片那一层里的真按钮，键盘和读屏都能用；盒子的其余部分都画在底层。按钮多大由库按文字估算，画布才知道标题该在哪里截断。用指针点过以后，焦点回到画布，快捷键照常可用。
- **收起的盒子**在文档里仍占原来的大小，所以展开时不会压到别的东西。连到里面节点的线改接到盒子上，同类的合并成一条并写明数量。
- **读屏**：画布旁有一份看不见的列表，说明有哪些对象、哪个选中了；Tab 能走到它，走到时画布显示边框。

## 5. 性能

2026-12-28 实测，像素比 1，机器很忙（对照慢帧 82–94%），倍率 60%，每张卡片约 130 个元素。慢帧指超过 33 ms 的帧。

| 场景 | 慢帧 | 最长间隔 |
| --- | --- | --- |
| 拖一张卡片，画面内外共挂载 70 张 | 0.9%（2 次） | 34 ms |
| 拖一个装着 25 张卡片的盒子，其中 15 张已挂载 | 0%（3 次） | 18 ms |

像素比 1.5 和 2 没有测。
