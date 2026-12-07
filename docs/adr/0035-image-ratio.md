# ADR-0035: image 实体声明式宽高比 `content.ratio`

日期：2026-12-07 · 状态：accepted · supersedes：无

## 背景与事故

RG-EG310XS-E 配音长动画（var/rg-long，11 场景）暴露三类渲染缺陷之一：
`image` 实体照片比例错乱、被压成小方块居中。

根因在**布局层不感知图片真实宽高比**：

- `packages/layout/src/units.mjs` 的 `entitySize()` 对 `image` 返回**写死的**
  `{ w: 240, h: 180 }`（contain）或 `{ w: 320, h: 180 }`（其它）；
- `sized_like dimension:"width"`（pipeline.mjs 4a）只缩宽度，高度保持 180；
- 渲染层 `preserveAspectRatio="xMidYMid meet"`（contain）不裁剪不拉伸，
  于是 1:1 方图被解成 `824×180` 的扁盒（比例 4.58:1），照片缩小居中、
  盒子剩余大片空白；3:4 竖图同样被压进 180px 高的小盒。

实测：前面板/后面板照片 480×480（1:1）解成 824×180；拆机主板图
1280×1706（3:4）同样压扁。观感即"比例错 + 错位"。

## 决策

给 `image` 实体增加**可选声明** `content.ratio`（数值宽/高比）：

1. **DSL**：`content.ratio` 是数值型比例值（与 `circle.ratio`、
   `progress.value` 同类，实体的"比例"允许数值，不违反零坐标硬规则 §2.3——
   禁止的是 `x/y/px/width/height` 这类**绝对坐标与绝对尺寸**键）。
2. **布局层**：`entitySize()` 对 `image` 在声明了 `ratio` 时返回
   `{ w: round(180·ratio), h: 180 }`，并夹取 ratio ∈ [0.2, 5] 防退化；
   `sized_like dimension:"width"` 仍只缩宽度（作者可用 `dimension:"both"`
   或 `area` 表达等比意图）。
3. **Schema**：`content_image.ratio` = number，`exclusiveMinimum: 0`，
   `maximum: 5`（与布局层夹取一致）。
4. **渲染层零改动**：`preserveAspectRatio` 语义不变；ratio 声明只是让
   bbox 比例接近真实照片，contain 留白自然减小。

## 备选方案

| 方案 | 结论 |
|:---|:---|
| 布局层解析 data URI 头取真实像素尺寸 | 拒绝：布局层解析位图字节流破坏分层（布局只读声明）；且 `entitySize` 必须是纯声明函数（docs/design.md §尺寸解析） |
| 渲染层改 `preserveAspectRatio="none"` 强填 | 拒绝：照片被拉伸变形，比留白更糟 |
| 新增实体类型 `photo` | 拒绝：实体类型 12 种封顶（ADR-0033 重申），且与 `image` 职责重叠 |
| 场景作者手填 `sized_like` 高度 | 不可行：`sized_like` 没有 height 来源（target 也是写死尺寸），DSL 层无真实比例可引用 |

## 后果

- **既有场景零回归**：未声明 `ratio` 的 image 走原路径（240×180 / 320×180），
  307 条回归快照应逐字节不变（`npm run check` 20 道验证）。
- 声明了 `ratio` 的场景，图片 bbox 比例正确，contain 留白仅为对齐余差。
- 极端比例（>5:1 或 <1:5）被夹取——此类素材本就不该整幅上屏。
- 文档同步：`references/entity-catalog.md`、`skill/references/scene.md`
  的 image 行补 `ratio?` 键。

## 验收

- `npm run check` 20 道闸门全绿、`git diff scripts/snapshots/` 为空；
- RG 长动画重渲后 sc01/sc06/sc07 照片比例正确（1:1 与 3:4）。
