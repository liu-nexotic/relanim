# 实体词典 v0

> **场景层**的唯一定义来源：实体 = **类型 + 内容 + 风格**。
> 本文件**不含任何坐标**，坐标属于布局层（见 `relation-primitives.md`）。
>
> 硬约束：实体类型 **≤ 12 种**（`docs/roadmap.md` 阶段 1）。
> 对应 Schema：`docs/schema/scene.schema.json`（`$defs.entity`）。

---

## 通用结构

每个实体是 `entities[]` 里的一项：

```json
{
  "id": "title",              // 场景内唯一，[a-z][a-z0-9_-]*
  "type": "text",             // 见下方清单
  "content": { "text": "Hello" },
  "style": { "font_size": "xl", "color": "primary", "weight": "bold" },
  "region": "top",            // 可选：区域槽位提示（top/center/bottom/…），不给像素
  "tags": ["heading"],        // 可选：语义标签，供动作/检查按组选中
  "hidden": false             // 可选：初始不可见（由 enter 动作显示）
}
```

| 字段 | 必填 | 说明 |
|:---|:---|:---|
| `id` | ✅ | 场景内唯一；`^[a-z][a-z0-9_-]*$` |
| `type` | ✅ | 见下方清单，闭集 |
| `content` | ✅ | 按 `type` 定形，见每种实体的 `content` |
| `style` | ➖ | 风格 token，**只允许命名刻度，不允许 px** |
| `region` | ➖ | 区域槽位名，须在 `regions` 里定义；不含像素 |
| `tags` | ➖ | 语义标签数组 |
| `hidden` | ➖ | 布尔，默认 `false` |

**风格 token（`style` 的闭集）** —— 全部是命名刻度，禁止裸数值尺寸：

| 键 | 取值 | 缺省 |
|:---|:---|:---|
| `font_size` | `xs` `sm` `md` `lg` `xl` `2xl` `3xl` `4xl` | `md` |
| `weight` | `light` `regular` `medium` `bold` | `regular` |
| `align` | `left` `center` `right` | `left` |
| `valign` | `top` `middle` `bottom` | `middle` |
| `variant` | `solid` `tinted` `outline` `dashed` `card` | `solid` |
| `color` | `primary` `secondary` `accent` `muted` `success` `warning` `danger` `bg` `fg` | `fg` |
| `fill` | 同上（形状用） | **按实体类型**：`badge`/`rect`/`polygon`/`icon`/`image`/`chart` → `muted`；`circle` → `primary`；`text`/`line` → 无 |
| `stroke` | 同上（形状描边） | **按实体类型**：`line`/`arrow` → `fg`；其余 → 无（**只在你显式声明时**才出属性） |
| `radius` | `none`(0px) `sm`(6px) `md`(12px) `lg`(24px) `full`(=短边/2) | `none` = 0px，即**直角**（与 `scene.md` 一致） |
| `elevation` | `none` `sm` `md` `lg` | `none` |
| `opacity` | `0`–`1` 数值（**比例，非像素**） | `1` |

> 数值型 `opacity` / `ratio` / `progress.value` 是**比例**，不是坐标，允许出现。
> 任何 `x` / `y` / `px` / `width` / `height` 键一律禁止（由 `scripts/verify-dsl.mjs` 扫描）。

---

## 清单

| `type` | 类别 | 内容键（`content`） | 典型用途 |
|:---|:---|:---|:---|
| `text` | 原子 | `text` `format?` | 标题、正文、标签文字 |
| `rect` | 原子 | `rounding?` | 卡片、面板、色块、背景 |
| `circle` | 原子 | `ratio?` | 圆/椭圆、数据点、头像底 |
| `polygon` | 原子 | `sides` `rotation?` | 三角/菱形/星形装饰 |
| `line` | 原子 | `orientation?` `thickness?` `dashed?` | 分隔线、连线、下划线 |
| `arrow` | 原子 | `head?` `style?` | 关系指示、流程箭头 |
| `image` | 原子 | `src`（**只收 `data:image/…;base64,…`**）`fit?` `ratio?`（内容宽高比，照片必填，ADR-0035）`alt?` | 内联位图（单文件 HTML 不能外链） |
| `icon` | 原子 | `name` `set?` | 矢量图标（按名引用） |
| `badge` | 复合 | `text` `tone?` | 徽标、标签、角标（**默认直角**，`radius:"full"` 才是胶囊） |
| `progress` | 复合 | `value` `show_label?` | 进度条、计量条 |
| `chart` | 复合 | `kind` `data` `labels?` | 迷你图（bar/line/pie） |
| `group` | 容器 | `children` | 逻辑分组（本身无内容，可整体参与关系） |

> **12 种封顶。** `badge` / `progress` / `chart` 是复合体，可以退化成
> `rect + text` 的组合；保留它们是为了让模型**少写节点**、少产 token。
> `group` 不是"另一个坐标系"，它只是一个可被关系原语引用的 id 集合。

---

## 逐条说明

### `text`
```json
{ "id": "t1", "type": "text", "content": { "text": "关系代数", "format": "plain" },
  "style": { "font_size": "2xl", "weight": "bold", "align": "center" } }
```
- `format`：`plain`（缺省）| `markdown`（后续可支持行内强调）。
- 文本**不换行的宽度**由布局层决定；这里只给内容与风格。

### `rect`
```json
{ "id": "card1", "type": "rect", "content": { "rounding": "lg" },
  "style": { "fill": "bg", "stroke": "muted", "elevation": "sm", "radius": "lg" } }
```
- 无内容语义；尺寸由关系原语（`sized_like` / `inside`）决定。

### `circle`
```json
{ "id": "hub", "type": "circle", "content": { "ratio": 1 },
  "style": { "fill": "accent" } }
```
- `ratio`：宽高比（`1` = 正圆），**比例非像素**。

### `polygon`
```json
{ "id": "tri", "type": "polygon", "content": { "sides": 3, "rotation": 180 },
  "style": { "fill": "warning" } }
```
- `sides` ≥ 3；`rotation` 为角度（0–360，**角度不是坐标**）。

### `line`
```json
{ "id": "rule", "type": "line", "content": { "orientation": "horizontal", "thickness": "thin", "dashed": false },
  "style": { "stroke": "muted" } }
```
- `orientation`：`horizontal`（缺省）| `vertical`。
- `thickness`：`thin` `md` `thick`（命名刻度，不给 px）。**粗细 token，不是像素。**

### `arrow`
```json
{ "id": "a1", "type": "arrow", "content": { "head": "end", "style": "straight" } }
```
- `head`：`end`（缺省）| `both` | `none`。
- 端点**不在这里写**：用关系原语（`on_path` / `relative_to`）把首尾接上。

### `image`
```json
{ "id": "hero", "type": "image", "content": { "src": "data:image/png;base64,iVBORw0KGgo…", "fit": "cover", "ratio": 1.5, "alt": "封面" } }
```
- `src`：**只接受内联 `data:image/<type>;base64,<payload>`**（单文件 HTML 不能外链，ADR-0008 / ADR-0025）。
  文件路径与 http(s) URL 会被 schema 判错；程序化绕过 schema 时按占位图渲染并写诊断。
- `fit`：`cover`（缺省，`preserveAspectRatio="xMidYMid slice"`）| `contain`（`meet`）| `fill`（`none`）。
- `ratio`：**内容真实宽高比**（0 < ratio ≤ 5，ADR-0035）。声明后固有盒按 `h=180、w=180×ratio`
  求解；`sized_like` 缩放时保比（按 width 缩则 h=w/ratio，按 height 缩则 w=h×ratio）。
  **照片类素材必填**——横幅/竖图不声明 `ratio` 会被压成 240×180 默认盒。
  未声明时维持旧行为（`contain` → 240×180，其余 320×180）。
- `alt`：非空时输出 `role="img"` + `aria-label`。

### `icon`
```json
{ "id": "i-star", "type": "icon", "content": { "name": "star", "set": "outline" },
  "style": { "color": "warning" } }
```

### `badge`
```json
{ "id": "b1", "type": "badge", "content": { "text": "NEW", "tone": "accent" } }
```
- 等价于 `rect + text`；`tone` 取 `color` 词表，**缺省 `muted`**（不是 `accent`）。
- **默认直角**：未声明 `style.radius` → `rx=0`；只有显式 `style.radius:"full"` 才是胶囊
  （`rx = 短边/2`）。`rect` 是原子类型且**不含 `text`**，所以"默认直角的带字方块"
  是 `badge` 唯一能提供的形态。

### `progress`
```json
{ "id": "p1", "type": "progress", "content": { "value": 0.62, "show_label": true } }
```
- `value` ∈ [0,1]（**比例非像素**）；`show_label` 选中时附带百分比文字。

### `chart`
```json
{ "id": "c1", "type": "chart",
  "content": { "kind": "bar", "data": [3, 7, 5, 9], "labels": ["Q1","Q2","Q3","Q4"] } }
```
- `kind`：`bar` `line` `pie`。`data` 为纯数值序列（**数据非坐标**）。

### `group`
```json
{ "id": "g-labels", "type": "group", "content": { "children": ["l1","l2","l3","l4"] } }
```
- 子实体必须在 `entities[]` 里单独声明；`group` 只建立引用（供 `distributed` 一次选中）。

---

## 与其它层的契约

- 实体**只有名与义**，布局层才能给它坐标。
- 时间轴层按 `id`（或 `tags`）引用实体，不改内容。
- 关系原语按 `id` / `group.children` 引用实体，见 `relation-primitives.md`。

## 版本

- `v0` · 2026-10-16 · 12 种封顶 · 决策见 `docs/adr/0004-dsl-json-format.md`
