# ADR-0022: 渲染层两处缺陷修复 —— 竖直 `line` 的几何、形状实体的 `stroke` 透传

- 状态：**accepted**
- 日期：2026-10-17
- 会话：`ranim-09`（父 `ui-01`）
- 模型：`deepseek/deepseek-flash`
- 来源：**真实使用测试**「鹈鹕骑自行车」的发现记录
  `私有会话记录/e2e-pelican-findings.md`（BUG-1 / BUG-2 / GAP-1 / GAP-2）
- 相关：ADR-0008（渲染主后端 = SVG）、ADR-0020（场景级回归快照 = 只读基准）、
  `references/entity-catalog.md` 的 `style` 闭集、`packages/render/src/skeleton.mjs`

## 背景

`ui-01` 以陌生 Agent 身份做「鹈鹕骑自行车」，**没能画出自行车** —— 两个轮子是
`style.fill:"none"` + `style.stroke:"fg"` 的空心圆，而渲染层把它们画成了**完全不可见**。
排查后确认是两个渲染 bug + 两个系统性覆盖缺口：

| # | 现象 | 代码位置 |
|:--|:---|:---|
| BUG-1 | `line` 声明 `orientation:"vertical"`（布局盒 `w=2, h=240`）被画成 `x1=0 y1=120 x2=2 y2=120` —— **2px 的水平小点** | `svg.mjs` 的 `case "line"`：`len` 只喂给了 `dashAttrs`，坐标写死水平 |
| BUG-2 | `circle` / `polygon` / `badge` **只传 `fill`，不透传 `stroke`** → `fill:"none"` 时无任何可见像素 | 同上三个 `case`；只有 `line`/`arrow` 有 stroke |
| GAP-1 | 12 个场景里 `line.orientation="vertical"` **0 处** | —— |
| GAP-2 | 几何单测 `scripts/layout-primitives.mjs` 只压到 **2/12** 种实体（`rect`/`text`） | —— |

两条 bug 能活下来的原因是同一个：**渲染层的样式分支从未被执行过**
（15 道闸门 + 307 条回归快照 + 118 条 local/export 断言全绿）。
而 `stroke` 在 `references/entity-catalog.md` 里被列为**通用 style 键** ——
这是"**规格说支持、实现不认**"，属缺陷，不是偏好问题。

## 候选方案（BUG-2 的修法才有取舍）

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A 无条件注入默认 stroke（`fg`/`muted`），与 `line` 口径完全一致 | 一致性最好 | 所有既有 `circle`/`polygon`/`badge` 的产物字节**全部变化** → 307 条回归快照全红；且这是**视觉变更**而非修 bug，违反"修 bug 不该改产物"的判据 |
| **B 仅在场景真的声明了 `stroke` 时透传（选中）** | 修掉"规格说支持、实现不认"；**既有产物字节不变**；`fill` 与 `stroke` 可同时存在 | 形状的"未声明"与"显式 `none`"都表现为无描边（对形状而言语义相同） |
| C 改 `skeleton.mjs` 给形状默认 stroke | 同 A | 同 A（且把取舍藏进骨架层，更难追溯） |

## 决定

### 1. `line` 按方向出几何（BUG-1）

```
vertical   → x1=0 y1=0 x2=0 y2=h     （沿 y 走满，水平位置不动）
horizontal → x1=0 y1=h/2 x2=w y2=h/2 （**原样不动**，既有产物字节不变）
```

`dashAttrs` 的长度口径不变（竖直用 `h`、水平用 `w`）。

### 2. `circle` / `polygon` / `badge` 透传 `stroke`（BUG-2，方案 B）

- 与 `line` 同样的解析链：`resolveColor(style.stroke, theme)` → `stroke="<色>" stroke-width="2"`。
- **只在场景声明了 `stroke` 时出属性**：未声明（`null`）或显式 `"none"` 一律不出。
- `fill` 行为**完全不动**；`fill` 与 `stroke` 可以同时存在（实心带描边）。

> 与 `line` 的差别要记住：`skeleton.mjs` 给 `line`/`arrow` 的默认 stroke 是 `"fg"`
> （线无描边即无意义），形状没有这个默认值。**这个不一致是刻意的**（见"回滚/后续"）。

### 3. 覆盖维度补上"实体类型"（GAP-1 / GAP-2）

新增 `scripts/render-types.mjs`，并接进 `npm run check`（纯本地、不起浏览器、零依赖）：

- **12 种实体类型逐一**做渲染属性断言（`text` `rect` `circle` `polygon` `line`
  `arrow` `image` `icon` `badge` `progress` `chart` `group`）；
- `circle` / `polygon` / `badge` / `line` 各有**只有 stroke、无 fill** 的用例（本次两个 bug 的靶心）；
- **闭集完备性守卫**：从 `docs/schema/scene.schema.json` 读实体类型枚举，
  漏测一种就**直接判红**（防"新类型没人测"）；
- **2 条负向对照**：把断言喂给"修前口径"的渲染结果（竖直 line 的旧坐标、无 stroke 的 ellipse），
  必须判红 —— 证明这些断言真的能抓住本次这两个 bug。

## 理由

判据来自派单：**"修 bug 不应改动任何现有产物"**。
`ui-01` 已探明这两个 bug 的代码路径在现有场景里 **0 覆盖**（`line.orientation=vertical` 0 处、
给这三种形状写 `stroke` 0 处）。因此修复后
`scripts/snapshots/scenes.json` 的 digest 必须**一字不改**（`git diff` 该文件为空）——
方案 A/C 会让它整片变红，说明那不是"修 bug"，而是"改设计"，应当另开 ADR 并显式重生成基准。

方案 B 同时满足两件事：**声明了 stroke 的场景（新能力）现在能画出来**，
**没声明的场景（既有产物）字节不变**。

## 后果

- **正面**：空心圆/圆环/描边三角/空心胶囊可见（自行车轮子能画了）；
  渲染层 12 种类型都有回归面；实体类型闭集扩容会让闸门**先红**而不是悄悄漏测。
- **负面 / 代价**：
  - `line` 与形状的**默认描边口径仍不一致**（前者骨架默认 `"fg"`，后者默认无描边）。
    统一它 = 改变既有产物 → 必须另开 ADR 并重生成 307 条基准。
  - 描边宽度目前写死 `2`（`line` 亦然）；`content.thickness` 仍未接到渲染层。
- **`badge` 默认圆角：已裁定（T-033 · `ranim-10`）—— 保持直角默认，只把文档写精确。**
  未声明 `style.radius` 时 `rx=0`（`skeleton.mjs`：`RADIUS_PX[null] ?? 0`），
  只有显式 `radius:"full"` → `rx=短边/2`（`svg.mjs` 的 `rr`）才是胶囊。**行为零改动**，理由三条：
  ① `rect` 是**原子**类型且**不含 `text`**，`badge` 是**复合**类型（自带 `text`）——
  所以"默认直角的带字方块"是 `badge` **唯一能提供的形态**，不是冗余；
  ② schema **从未声明** `radius` 的 `default`（`$defs.style` 只列 enum）——
  因此这不是"规格说支持、实现不认"（与 BUG-2 的 `stroke` **功能失效**性质不同），属**审美取向**；
  ③ 改默认值会让既有 `badge` 产物变化 → **307 条回归基准随之变红**，属"改设计"，收益不抵风险。
  文档侧已写明默认值（`skill/references/scene.md` 的 `badge` 行 + `radius` 行；
  `references/entity-catalog.md` 的 `badge` 行 + 逐条说明）；`scripts/render-types.mjs`
  另加 **2 条断言**（未声明 → `<rect rx="0">`；`radius:"full"` → `rx=短边/2`）把当前行为钉住。
- **已知的不一致（本轮只记录，未改）**：`svg.mjs` 的 `progress` 轨道**硬编码 `rx = h/2`**
  （默认就是胶囊），与 `badge` 的直角口径不同；统一它同样改产物 → 需单独决策。
- **后续需要做的事**：`skill/references/relations.md` / `feedback.md` 补两条作者化教训
  （未声明的轴不会被对齐；截图前必须 `pause()`）—— 已在 `ranim-09` 同批完成。

## 回滚

- 代码：`git revert` 两个 fix commit 即可（`packages/render/src/svg.mjs` 单文件；
  水平 line 分支与 `fill` 路径从未被动过）。
- 闸门：从 `package.json` 的 `check` 链里去掉 `node scripts/render-types.mjs`
  （`render:types` 独立脚本可保留）。
- 基准：本次**没有**改 `scripts/snapshots/scenes.json`，因此无基准需要回滚。
