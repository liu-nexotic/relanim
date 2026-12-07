# ADR-0034：视觉设计系统升级（Route A：主题直通、1080p 字号、表面变体与工程图元）

- 状态：**accepted**
- 日期：2026-12-07
- 会话：ranim-19（Route A）
- 模型：amr-link/gemini-4-neon
- 相关：ADR-0008（SVG 后端）、ADR-0020（回归快照）、ADR-0022（渲染几何与描边）、ADR-0024（默认值单一事实源）、ADR-0030（storyboard 摄取）

## 1. 背景

L4-A（ADR-0030/0031/0032/0033）把 storyboard 几何保真度与源覆盖率钉牢后，在真实工程拓扑（RG-EG310XS-E）上实测暴露出**设计系统与渲染表现层**的五处系统性缺口：

1. **`meta.theme` 断链**：`scene.schema.json` 的 `$defs/meta` 设 `additionalProperties: false` 且未声明 `theme`；`compile.mjs` 硬编码 `flag("--theme", "relanim-dark")`，忽略 `scene.meta.theme` 且无法加载 `skill/assets/themes/*.json`。
2. **1080p 字号偏小**：`FONT_TOKENS` 沿用网页 16px 基线（`md=16`），在 1920×1080 画布上等价于 810p 下的 12px，标题与框图标签严重偏小；且 `svg2scene` 未将源 SVG 的 `font-size` 量化到字号 token。
3. **容器缺乏层次**：`badge` 只有实心平铺 + 垂直居中一种画法，大尺寸芯片/模块容器会退化成一大块纯色矩形，且居中文字与内部子端口重叠。
4. **文字结构单一**：工程图节点普遍包含「标题 + 副标题 / 多行规格 + 右上角速率标签」，现有 `text`/`badge` 仅支持单行 `content.text`。
5. **连线表达偏弱**：`arrow`/`line` 固定 2px 细线，`content_line.thickness`/`dashed` 未在 `svg.mjs` 消费，`arrow` 缺少粗细档位与线上标签。

## 2. 候选方案

| 方案 | 做法 | 优点 | 缺点 |
|:---|:---|:---|:---|
| **A（选定）** | 纯设计系统升级：修主题链路 + 校准 1080p 字号刻度 + 新增声明式 `variant`/`valign`/结构化文字/粗细与连线标签 + `datasheet-light` 主题 | 保持零坐标 DSL、12 种闭集实体、单文件零依赖 SVG、字节级确定性；全部场景受益 | 1080p `FONT_TOKENS` 校准会改变既有场景字号与固有尺寸，需同步刷新回归快照 |
| B | 挂载源 SVG 皮肤片段（L4-B 混合渲染） | 可逐像素复刻源图 | 破坏主题切换与纯 DSL 统一性，且将样式锁死在外部 SVG |

## 3. 决定

采用**方案 A**，全部扩展严格遵守零坐标与命名刻度约束：

1. **主题直通与 `datasheet-light`**：
   - `scene.schema.json` `$defs/meta` 新增可选 `theme`（字符串）。
   - `packages/render/src/theme.mjs` 提供 `mergeTheme()` 并内置 `datasheet-light`（浅底工程规格书配色，含派生 `surface` 表面色）；`compile.mjs` 按 `--theme > scene.meta.theme > relanim-dark` 解析，并支持加载 `skill/assets/themes/<name>.json`。
   - 新增 `skill/assets/themes/datasheet-light.json`。
2. **1080p 字号刻度与量化**：
   - `FONT_TOKENS` 校准为 1080p 演示/工程图尺度：`xs:14, sm:18, md:22, lg:26, xl:32, 2xl:42, 3xl:54, 4xl:68`。
   - `svg2scene` 在 `storyboard` 模式下，若元素含数值 `font-size` 且未显式声明 `style.font_size`，按 `canvas.h / viewBox.h` 换算后量化到最接近的 `FONT_TOKENS` 命名刻度（仍不输出裸 px）。
3. **表面变体与垂直对齐**：
   - `style.variant` 闭集：`solid`（默认，向后兼容）| `tinted`（浅色底 + 主题色描边）| `outline`（白/表面底 + 主题色描边）| `dashed`（虚线描边）| `card`（白/表面底 + 顶部主题色标题栏 + 描边）。
   - `style.valign` 闭集：`middle`（默认）| `top` | `bottom`。
   - 两者均登记进 `packages/core/src/defaults.mjs` 与 `scene.schema.json`（守住第 17 道闸门）。
4. **结构化文字（不增加实体类型）**：
   - `content_text` 与 `content_badge` 新增可选 `subtitle`（字符串）与 `lines`（字符串数组）；`content_badge` 另增可选 `tag`（右上角小标签）。
   - 布局层 `entitySize()` 与渲染层 `svg.mjs` 均消费这些字段。
5. **连线粗细与标签**：
   - `svg.mjs` 真正消费 `thickness`（`thin:1.5` / `md:2` / `thick:3.5`）与 `dashed`（`line` 与 `arrow` 共用）。
   - `content_arrow` 新增可选 `thickness`、`dashed`、`label`（渲染在折线最长段中点上方，带柔和底衬）。
   - `svg2scene` 支持对应 `data-*` 简写（`data-variant`/`data-valign`/`data-subtitle`/`data-lines`/`data-tag`/`data-label`/`data-thickness`/`data-stroke`/`data-radius`/`data-elevation`/`data-weight`/`data-align`/`data-font-size`）。

## 4. 后果

- **正面**：`relanim` 无需挂载外部皮肤即可直接产出清晰、分层、可读性达工程框图水准的 1080p 动画；浅色主题、卡片标题栏、多行规格与彩色连线标签全由命名刻度驱动。
- **负面 / 代价**：`FONT_TOKENS` 升级会改变既有 35 个回归场景的文本固有尺寸与帧 SVG 字节，必须执行 `npm run regression:verify -- --update` 并在 `PROGRESS.md` 记录原因。
- **约束保持**：实体类型仍 12 种封顶；DSL 仍零绝对坐标；`svg.mjs` 仍零 import、零 DOM；全链路保持字节级确定性。

## 5. 回滚

还原 `FONT_TOKENS` 与新增 `style`/`content` 字段并恢复 `scripts/snapshots/scenes.json`；所有新增字段均为可选且带向后兼容默认值。
