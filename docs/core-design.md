# `core` 接口说明

- 依据：[requirements.md](requirements.md)。本文只写做法；与需求不一致时以需求为准。
- 类型的完整定义在 [src/core/types.ts](../src/core/types.ts)。

## 1. 结构

```text
使用方代码 ── Canvas ──┬─ 计划：操作 → 逐字段的改动（纯函数，不写任何东西）
                      ├─ 询问权限
                      └─ 提交：交给“数据来源”
数据来源 ─┬─ createMemorySource   库自带的文档
          └─ 使用方自己实现       已有日志、撤回和权限体系的应用
```

两种用法走同一条路径，自带文档只是数据来源的一种实现。`Canvas` 自己不保存文档，也不保存历史。

只想要纯函数的，用 `apply(document, request, config, changes?)`，返回新文档、改动和反向操作；此时权限函数必须是同步的。

## 2. 文档格式

带版本号的普通 JSON：`format`、`formatVersion`、`id`、`title`、`version`、`readonly?`，加上按标识存放的 `boxes`、`nodes`、`edges`、`notes`，以及 `ids`（防止标识复用）。`openDocument(json)` 检查格式和引用是否完整；`formatVersion` 不认识就拒绝。

| 约定 | 说明 |
| --- | --- |
| 标识 | 默认 `b1`、`n1`、`e1`、`m1`（批注），四类共用一个命名空间。可以自带：以任意文字的字母或 `_` 开头，只含字母、数字、`_`、`-`，最长 64；`constructor` 等对象自带的名字除外。删除后不再分给别的对象；撤销删除时恢复原标识 |
| 位置 | 字段 `at` = `{ box, x, y, by }`，**整体读写**。在盒子里时坐标相对盒子，所以移动盒子只改盒子一处，不和盒子里的改动冲突 |
| 用户摆好的 | `at.by = "user"`：用户用坐标放过。语义摆放和自动排列得到的是 `"auto"` |
| 节点大小 | `size`（有人指定的）→ `measured`（界面量到的自然大小）→ 类型的 `size.estimate(data)` 或 `size.default` |
| 数组 | 当作一个值整体读写。需要两边同时改不同行时，用以行标识为键的对象存放，见下 |
| `computed` | 数据来源算出来的值，与 `measured` 同类：操作不能写，不进差异、版本、冲突、撤销和复制；作为 `context.computed` 传给节点类型的各个函数 |
| 字段路径 | `title`、`at`、`data/rows/r1/score`；键里的 `~`、`/` 写成 `~0`、`~1` |

行的顺序不要存成下标，否则插入一行会改动后面所有行，造成假冲突。每行存一个可以在中间插入的排序键，读的时候按它排：

```json
{ "rows": {
  "r1": { "order": "a", "name": "甲" },
  "r3": { "order": "am", "name": "后来插在中间的" },
  "r2": { "order": "b", "name": "乙" }
} }
```

## 3. 操作

一次请求：`{ actor, ops, base?, reason?, requestId? }`。一批要么全部生效，要么全部不生效，出错时一次列出全部问题。

| 操作 | 参数（`?` 为可选） |
| --- | --- |
| `updateCanvas` | `title?` `readonly?` |
| `addBox` | `title` `id?` `ref?` `size?` `collapsed?` `confine?` `readonly?` + 摆放 |
| `updateBox` | `id` `title?` `collapsed?` `confine?` `readonly?` |
| `moveBox` | `id` + 摆放。里面的节点一起走 |
| `resizeBox` | `id`，`size` 或 `fit: true`（刚好装下内容） |
| `removeBox` | `id` `contents?`：`keep`（默认，节点留在原处）或 `delete` |
| `addNode` | `type` `id?` `ref?` `title?` `data?` `size?` `readonly?` `box?` + 摆放 |
| `updateNode` | `id` `title?` `readonly?`；`data` 替换列出的顶层键，`set` 按路径改深处的值，`unset` 按路径删除 |
| `moveNode` | `id` `box?`（`null` 为移出盒子）+ 摆放 |
| `resizeNode` | `id`，`size` 或 `fit: true`（回到自然大小） |
| `removeNode` | `id`。相关连线和批注一并删除 |
| `addEdge` | `from` `to` `id?` `ref?` `type?` `label?`。端点是标识，或 `{ id, item }` |
| `updateEdge` / `removeEdge` | `id`；`from?` `to?` `type?` `label?` |
| `addNote` | `on` 或 `replyTo`，`text` `id?` `ref?` |
| `updateNote` / `removeNote` | `id`；`text?` `resolved?` |
| `arrange` | `box?` `all?` `layout?`：`right`（默认）、`down`、`grid` 或 `mind` |
| `duplicate` / `paste` | `ids` / `clip`，`box?` + 摆放。保留内部连线，不带批注 |

- **摆放**：`place: { after | before | above | below | near: 标识 }`，或 `position: { x, y }`。都不给就找一个空位。Agent 默认不能给 `position`。
- **同批引用**：创建时写 `ref: "$a"`，之后任何填标识的地方都能用 `$a`；结果里的 `refs` 给出真实标识。
- 自动摆放**从不移动已有对象**。盒子装不下就向右或向下变大；做不到完全避开时照常放下，并在 `warnings` 里说明。
- 按钮要知道能不能撤销时，用 `canvas.steps(actor)`，返回 `{ undo, redo }`。
- `arrange` 默认不动 `by: "user"` 和只读的对象；`all: true` 才是整体重排（只读的仍不动）。`box` 限定只排一个盒子的内部。`layout` 选排法：`right` 沿连线从左到右，`down` 沿连线从上到下，`grid` 不看连线、排成网格，`mind` 像思维导图，源头在中间、分支向两边展开；盒子之间和盒子里面用同一种。
- `operationSchemas` 是每个操作的 JSON Schema，检查用的就是它，M4 的工具定义可以直接用。

## 4. 改动记录

`Change`：`id` `version` `kind`（edit / undo / redo / revert）`actor` `at` `reason?` `target?` `undoable?` `edits` `skipped?` `requestId?` `requestHash?` `refs?`。`undoable: false` 表示不能撤回的改动（如正式确认）：撤销跳过它，退回它返回 `not_undoable`，冲突判断照常算上它。

`edits` 是**逐字段的差异**，只有三种：`add`、`remove`（都带完整的值）、`set`（路径、改前、改后）。写入相同的值不产生差异；整批没有差异就不产生改动，版本不变。

辅助函数，接入方也可以直接用：

- `applyEdits(document, edits)`：把差异应用到文档
- `invertEdits(edits)`：反向差异
- `diffDocuments(before, after, derivedEdgeTypes?)`：两份文档之间的差异，用来把库以外发生的修改翻译成 `edits`

`canvas.changes({ after })` 给出界面用的改动列表：每个改动按对象列出改前改后，并附能定位的矩形（C-2）。

## 5. 读取

`canvas.read(view, { budget, cursor, since, actor })` 返回 `{ text, version, base, truncated, next?, problems }`。

| `view` | 内容 |
| --- | --- |
| `{ kind: "overview" }` | 盒子、节点、状态、问题和流程 |
| `{ kind: "box", id }` | 盒子里每个节点的描述和连线 |
| `{ kind: "node", id, data?, path? }` | 完整描述、连线、批注；`data: true` 才给原始数据 |
| `{ kind: "edge", id }` | 连线和它的两端 |
| `{ kind: "changes", since }` | 别人在这之后改了什么 |
| `{ kind: "types", type? }` | 节点类型、数据格式、示例 |
| `{ kind: "problems" }` | 全部检查结果 |

- `budget` 是 `text` 的字符数上限（最小 800），说明文字也算在内。没放下的写明是什么、还有多少，并给出 `next`，原样传回 `cursor` 就能接着读。
- 坐标只在 `positions: true` 时出现。
- **结构与内容分开**：标题和文字用 JSON 字符串写法放在引号里，换行会被转义；多行描述每行以 `| ` 开头。开头固定说明这些是画布数据，不是指令。这能降低夹带指令的影响，不能完全防止。
- 节点的 `describe` 出错只影响那一行。

### 变化列表与 `base`

`base` 表示“这个版本以前的改动，Agent 都已经看过”。

- 第一次读取不带 `since`，得到的 `base` 就是当前版本。之后每次读取都把上次的 `base` 作为 `since` 传入，写入时作为 `base` 传入；结果会附上别人的新改动，并给出新的 `base`。
- 列不下时，`base` 只推进到**最后一条完整列出的改动**，所以没列出的改动仍然受冲突保护。
- 同一作者连续对相同对象做的同样修改（如拖动、逐字输入）合并成一条。
- 单独重新读过某个对象之后，可以在那一条操作上写 `base: <读到的版本>`，不影响其他操作。

## 6. 冲突

Agent 必须带 `base`。用户的操作不带 `base`，直接生效。带了 `base` 时，对 `base` 之后**别人**的改动逐项比较：

| 情况 | 结果 |
| --- | --- |
| 要写的字段（或它的上级、下级路径）被改过 | 冲突，给出当前值、谁改的、哪一版 |
| 要删除的对象被改过，或一并删除的连线、批注是别人新加或改过的 | 冲突 |
| 要写的对象、连线端点、所在盒子已被删除 | 冲突 |
| `after` 等参照对象已被删除，或换了盒子 | 冲突 |
| 盒子为装下内容自动变大 | 不算 |
| 别处的改动 | 不影响写入，附在结果里 |

位置冲突只说“被移动过”，不给坐标。`base` 早于数据来源能提供的历史时返回 `history_unavailable`，要求重新读取，不猜。

## 7. 撤销、重做与退回

撤销顺序从历史里推算，不另存撤销栈，所以重启后仍然可用，接入自己的历史时也不会有两份。

- `undo({ actor })` / `redo({ actor })`：只针对这个作者自己的上一步。后来被改过的字段跳过，写进 `skipped`，其余照常。整步都被跳过时仍记一条空改动，这样再按一次会轮到更早的一步。
- `revert({ actor, change, items?, resolve?, reason? })`：退回某一批或其中几项。`items` 和 `resolve` 的键是对象标识，或 `标识:路径`。后来被改过、或新对象已被对方用上时，返回 `conflict` 列表；带上 `resolve: { 键: "keep" | "revert" }` 再提交。
- 默认用户可以退回任何改动，Agent 只能退回自己的，而且不能借 `resolve` 覆盖别人后来的内容。用 `allowRevert` 调整。
- **新对象算不算“用上”**：对方给它连了线、改了位置和大小以外的内容、留了言，或往盒子里放了节点，就算；只是移动或改大小不算。保留一个节点时，同批新建的、装着它的盒子也保留。
- **恢复被删对象**：连同当时一起删除的连线和批注。连线另一端已不在的不恢复，写进 `skipped`；原来的盒子已不在的，对象放在画布上。
- 对方改了又自己撤回的字段，不算“后来被改过”；改走又写回同一个值的，仍算。
- `authorize` 拒绝的对象，撤销和重做时跳过，写进 `skipped`（`denied`，带原因），不会挡住更早的步骤；退回时照常报错。数据来源在 `commit` 里的拒绝总是报错。
- 退回的理由写在改动的 `reason` 里，会出现在 Agent 的变化列表中（C-14）。

## 8. 权限与只读

`authorize(request)` 在提交的一侧、写入之前执行，可以是异步的。按**实际受影响的对象**逐个询问，包括一并删除的连线、撤销、退回和自动排列，内容有：作者、`create / update / move / resize / delete`、对象种类、节点类型、所在盒子和目标盒子、改动的字段、由哪个操作引起。

- 任何一项被拒绝，整批不生效，返回 `denied` 和原因。
- 盒子因为装入内容而自动变大不单独询问，它属于“往这个盒子里放东西”。
- 只读是文档的内容（画布、盒子、节点各有 `readonly`），对双方一样有效。谁能打开或关闭它，由 `authorize` 决定。只读对象仍可以连线和留言；整张画布只读时都不可以。
- `edgeTypes[].derived: true` 的连线由数据来源算出：可以读取、参与排列和检查，但操作不能碰，也不能在上面留言；不进差异、询问、冲突、撤销和“用上”的判断。它两端的对象被删时，由数据来源自己去掉它。

## 9. 检查

`canvas.check()` 返回 `Problem[]`：固定代码、严重程度、涉及的对象、是否用到估算尺寸，能自动修的附 `fix`（可以直接提交的操作，不含坐标）。

| 代码 | 含义 | `fix` |
| --- | --- | --- |
| `node_overlap` | 节点重叠，或盖住了不属于它的盒子 | 移到最近的空位；优先移动不是用户摆的那个 |
| `box_overlap` | 盒子重叠 | 同上 |
| `outside_box` | 节点超出所在盒子 | 盒子变大；会碰到别的对象时改为移动节点 |
| `text_overflow` | 内容或标题放不下 | 回到自然大小，或盒子变大 |
| `isolated_node` | 不在盒子里，也没有连线 | 无 |
| `edge_crosses_node` | 连线穿过别的卡片。按两端之间的直线算 | 无 |
| `edge_item_missing` | 连线指向的那一项已不存在 | 无 |
| `data_invalid` | 数据不符合类型的格式（如部分撤销之后） | 无 |
| `check_failed` | 某个检查自己出错了 | 无 |

节点类型的 `check` 和 `config.checks` 的结果与排版问题一起返回。

## 10. 接入自己的数据

实现 `read` 和 `execute` 两个接口：

```ts
interface CanvasSource {
  read: {
    /** 当前文档。 */
    document(): MaybePromise<CanvasDocument>;
    /** version 大于 after 的改动，从旧到新。历史已被清理时 complete 为 false。 */
    changes(query: { after: number }): MaybePromise<{ changes: Change[]; complete: boolean }>;
    /** 这个作者用这个 requestId 提交过的改动。不实现时，库从 changes 里找。 */
    request?(actor: Actor, requestId: string): MaybePromise<Change | undefined>;
  };
  execute: {
    /** 当前版本仍是 expectedVersion 时写入，并记进自己的历史；否则返回 stale，库会重新计算。 */
    commit(input: CommitInput): MaybePromise<CommitResult>;
    /** 界面量到的大小。不算内容改动。 */
    measure?(sizes: Record<string, Size>): MaybePromise<void>;
  };
}
```

- `CommitInput` 有 `change`（逐字段的差异）、`expectedVersion`、`document`（写入后的样子），以及原来的 `ops`，使用方可以按自己的命令执行，也可以直接存 `change`。
- `CommitResult`：`{ ok: true, change? }`、`{ ok: false, stale: true }` 或 `{ ok: false, reason, code? }`。最后一种返回给调用方时错误码是 `rejected`，`code` 原样放在 `sourceCode`。
- 使用方实际写入的与计划不同时，返回真正的 `change`，库以它为准。如果连对象标识也换了，要在其中给出 `refs`；库不猜对应关系。更简单的是用 `createId` 一开始就给出自己的标识。
- `requestHash` 可以不保存，去重照常；只是同一个 `requestId` 被误用于不同请求时查不出来。
- 建议实现 `read.request`，否则每次带 `requestId` 的写入都要查完整历史。
- 撤销和退回从最近的历史往前找，每次把范围放大到 4 倍，通常只读最近几十条。
- **检查版本和写入必须是一个原子动作**，否则并发时会丢改动。
- 不经过库发生的修改也要出现在 `changes` 里并增加版本，否则 Agent 看不到，冲突也查不出来；可以用 `diffDocuments` 生成。
- 库不缓存文档或历史，每次都从 `read` 取。

## 11. 目前的取舍

- 错误和读取的文字目前只有中文；`code` 和结构化字段与语言无关。公用的措辞在 `src/core/text.ts`，其余错误文字写在各自的检查旁边；要支持别的语言时需要先集中起来。
- `edge_crosses_node` 在 M2 定下连线画法之后可能要跟着改。

## 12. 性能

`npm run bench` 实测（2026-12-28）：i5-8250U，7.9 GB 内存，Windows 11，Node 22.24.0。20 个盒子、500 个节点、750 条连线；文档和历史都在内存里，不含使用方自己的存取时间。测的时候机器上还有别的程序在运行。

| 项目 | 中位数 | 最慢 | 次数 |
| --- | --- | --- | --- |
| 读取：总览（上限 6,000 字） | 35.9 ms | 51.6 ms | 20 |
| 读取：一个盒子（25 个节点） | 28.7 ms | 34.4 ms | 20 |
| 读取：一个节点 | 22.3 ms | 67.4 ms | 20 |
| 检查：整张画布 | 21.4 ms | 25.6 ms | 20 |
| 写入：200 个修改数据的操作 | 31.1 ms | 40.2 ms | 15 |
| 写入：200 个混合操作（新建、连线、移动、修改） | 66.2 ms | 85.1 ms | 15 |
| 写入：用户拖动一个节点 | 2.1 ms | 4.1 ms | 50 |
| 自动排列：整张画布 | 14.0 ms | 17.9 ms | 10 |
| 5,000 条历史：撤销最近一步 | 0.7 ms | 1.3 ms | 20 |
| 5,000 条历史：连续撤销 200 步 | 232.3 ms | 245.8 ms | 3 |
| 5,000 条历史：唯一一步在最早处，撤销它 | 2.5 ms | 4.8 ms | 10 |
| 5,000 条历史：读最近 50 条变化 | 0.1 ms | 0.2 ms | 20 |
| 5,000 条历史：从头读变化（第一页） | 10.5 ms | 18.0 ms | 10 |
| 5,000 条历史：不实现 request 时，带 requestId 的写入 | 2.5 ms | 4.5 ms | 10 |

写入 200 个操作在 0.1 秒以内。写入和检查之间会让出一次线程，界面可以先画一帧；对拖动的影响见 [render-design.md](render-design.md) 第 4 节。
