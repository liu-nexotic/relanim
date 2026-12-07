# 场景层 DSL（scene.json）

> 权威来源：`docs/schema/scene.schema.json`（本文件是给模型用的速查，不是第二份规格）。
> 铁律：**场景里不出现坐标**。任何 `x` / `y` / `px` / `width` / `height` 键 = bug。

```json
{
  "version": "0.1",
  "meta": { "title": "标题", "description": "可选" },
  "canvas": { "aspect": "16:9", "background": "bg", "safe_area": "lg" },
  "regions": { },
  "entities": [ ],
  "relations": [ ],
  "checks": [ ]
}
```

必填：`version`（只能是 `"0.1"`）、`canvas`、`entities`。其余可省。
`entities` ≤ 24（ADR-0033），`relations` ≤ 64。**省略可选字段是省 token 的正途**，CLI 会补默认值。

## canvas

| 键 | 取值 | 缺省 |
|:---|:---|:---|
| `aspect` | `16:9` `9:16` `4:3` `3:2` `1:1` `21:9` | 必填 |
| `background` | 颜色 token | 主题自己的 `bg` |
| `safe_area` | 长度（`none` `xs` `sm` `md` `lg` `xl` 或数） | `md` |

## regions —— 区域槽位（给"这一块归谁"的粗定位）

```json
{ "top": { "anchor": "top", "coverage": 0.2, "capacity": 1, "pad": "lg" } }
```

| 键 | 取值 | 缺省 | 说明 |
|:---|:---|:---|:---|
| `anchor` | `top` `bottom` `left` `right` `center` `top-left` `top-right` `bottom-left` `bottom-right` | 必填 | 贴哪条边/哪个角 |
| `coverage` | 0–1 比例 | `1`（整幅画布） | 占画布的比例 |
| `capacity` | 整数 ≥1 | **= 入槽实体数**（不设上限） | 容量；超出走**拥挤控制（仅缩放）** |
| `pad` | 长度 | `md`（16px） | 区域内边距 |
| `flow` | `row` `column` `grid` | `left`/`right` → `column`，其余 → `row` | 区域内自动排布 |
| `cols` / `rows` | 整数 | `flow: grid` 时 `ceil(√capacity)` | 网格行列 |

实体用 `"region": "<名字>"` 入槽；关系可用 `"region": "<名字>"` 代替 `target`。

## entities[]

```json
{ "id": "title", "type": "text", "content": { "text": "主标题" },
  "style": { "font_size": "3xl", "weight": "bold", "color": "fg" },
  "region": "top", "tags": ["heading"], "hidden": false }
```

| 字段 | 必填 | 说明 |
|:---|:---|:---|
| `id` | ✅ | `^[a-z][a-z0-9_-]*$`，场景内唯一 |
| `type` | ✅ | 闭集 12 种，见下 |
| `content` | ✅ | 形状由 `type` 决定 |
| `style` | ➖ | **只有命名刻度**，不给像素 |
| `region` | ➖ | 区域槽位名 |
| `tags` | ➖ | 供时间轴/转场按组选中；**加 tags 是最小代价的批量控制手段** |
| `hidden` | ➖ | **锚点实体**：退出布局与关系断言（只作 `target` 参考）。**不是"暂时不显示"** —— 显隐归时间轴 `enter`/`exit` |

### 12 种 type 与 content

| `type` | `content` 键 | 典型用途 |
|:---|:---|:---|
| `text` | `text`(必填) `subtitle?` `lines?` `format?`(`plain`/`markdown`) | 标题、正文、说明 |
| `rect` | `rounding?`(`none` `sm` `md` `lg` `full`) | 卡片、面板、背景块 |
| `circle` | `ratio?`（宽高比，比例非像素） | 圆、数据点 |
| `polygon` | `sides`(≥3) `rotation?`(0–360) | 三角、菱形、装饰 |
| `line` | `orientation?`(`horizontal`/`vertical`) `thickness?`(`thin`/`md`/`thick`) `dashed?` | 分隔线 |
| `arrow` | `head?`(`end`/`both`/`none`) `style?`(`straight`/`curved`/`elbow`) `thickness?`(`thin`/`md`/`thick`) `dashed?` `label?` | 流程箭头 |
| `image` | `src`(必填，**只收 `data:image/…;base64,…`**) `fit?`(`cover`/`contain`/`fill`) `ratio?`(内容真实宽高比 0<r≤5，**照片必填**，ADR-0035) `alt?` | 内联位图（单文件 HTML 不能外链，ADR-0025） |
| `icon` | `name` `set?`(`outline`/`fill`/`solid`) | 矢量图标 |
| `badge` | `text` `subtitle?` `lines?` `tag?` `tone?`(颜色 token，缺省 `muted`) | 标签、卡片、模块盒（= rect+text，省节点）。**默认直角**，`radius:"full"` 才是胶囊 |
| `progress` | `value`(0–1) `show_label?` | 进度条 |
| `chart` | `kind`(`bar`/`line`/`pie`) `data`(数) `labels?` | 迷你图 |
| `group` | `children`(id 数组) | 逻辑分组，**不是一个坐标系** |

> 复合体（`badge`/`progress`/`chart`）存在的唯一理由：**让模型少写节点 = 少花 token**。

### style —— 全部是命名刻度

| 键 | 取值 | 缺省 |
|:---|:---|:---|
| `font_size` | `xs` `sm` `md` `lg` `xl` `2xl` `3xl` `4xl` | `md`（22px，1080p 基准） |
| `weight` | `light` `regular` `medium` `bold` | `regular` |
| `align` | `left` `center` `right` | `left` |
| `valign` | `top` `middle` `bottom` | `middle` |
| `variant` | `solid` `tinted` `outline` `dashed` `card` | `solid` |
| `color` | `primary` `secondary` `accent` `muted` `success` `warning` `danger` `bg` `fg` `none` | `fg` |
| `fill` | 同上 | **按实体类型**：`badge`/`rect`/`polygon`/`icon`/`image`/`chart` → `muted`；`circle` → `primary`；`text`/`line` → 无 |
| `stroke` | 同上 | **按实体类型**：`line`/`arrow` → `fg`；其余 → 无（只在你显式声明时出属性） |
| `radius` | `none`(0px) `sm`(6px) `md`(12px) `lg`(24px) `full`(=短边/2) | `none` = 0px，即**直角**（`badge` 默认直角就是这么来的） |
| `elevation` | `none` `sm` `md` `lg` | `none` |
| `opacity` | 0–1（比例，允许） | `1` |

> 这张表是**实现的事实**（`packages/core/src/defaults.mjs` + `skeleton.mjs`），
> 由 `npm run schema:defaults` 双向校验。`fill`/`stroke` 没有统一缺省——它们**按实体类型派生**，
> 不要假设"不写就是 none"。

## checks[] —— 静态断言（布局算完后校验）

```json
{ "id": "c1", "type": "no_overlap", "subjects": ["a", "b"] }
```

| `type` | 需要的字段 | 语义 |
|:---|:---|:---|
| `no_overlap` | `subjects`(≥1) | 组内两两不重叠 |
| `min_gap` | `subjects` + `min` | 两两间距 ≥ `min` |
| `within` | `subject` | 完整落在安全区内 |
| `density` | `region` + `max` | 区域内**实体数** ≤ `max`（计数口径，静态） |
| `contains` | `subject` + `region` | 实体落在区域内 |

> 断言失败走 `K:` 通道并点名实体；`density` 是**作者自定的上限**，引擎不会为它缩放。

## 长度的两种写法

`长度` = 数（相对增量，如 gap 24）或刻度 `none` `xs` `sm` `md` `lg` `xl`。
**数不是坐标**：`gap: 24` 是"两者相距 24"，不是"放在 24"。
