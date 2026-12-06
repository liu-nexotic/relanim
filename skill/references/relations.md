# 布局层：关系原语（scene.json 的 relations[]）

> 权威来源：`docs/schema/scene.schema.json` + `references/relation-primitives.md`。
> 模型说"谁相对谁怎样"，坐标由 Kiwi 求解器算。**只有一个原语封顶 10 个**。

```json
{ "id": "r1", "primitive": "relative_to", "subject": "item1", "target": "title",
  "strength": "strong", "params": { "direction": "below", "gap": "xl" } }
```

| 字段 | 必填 | 说明 |
|:---|:---|:---|
| `primitive` | ✅ | 闭集 10 种，见下 |
| `subject` | 多数✅ | 实体 id（`distributed` 用 `subjects` 数组 ≥2） |
| `target` | ➖ | 参照实体 id；可用 `region` 代替 |
| `region` | ➖ | 区域槽位名 |
| `strength` | ➖ | `required` `strong`(缺省) `medium` `weak` |
| `params` | 部分✅ | 各原语自己的闭集 |

## 强度（谁让步）

| 强度 | 语义 | 违反时 |
|:---|:---|:---|
| `required` | 硬不变量 | 无解 → 报**最小冲突集**（原语 id 列表） |
| `strong` | 关系本身（缺省） | 尽量满足，可让步 |
| `medium` | 美学偏好（对齐、等间距） | 可让步 |
| `weak` | 建议（留白倾向） | 几乎总让步 |

> **默认用 `strong`**。只在"绝不能破"时才写 `required` —— 两个互相矛盾的 `required` 会让整场无解。

## 10 个原语

| 原语 | 语义 | `params` 必填 | 可选 |
|:---|:---|:---|:---|
| `relative_to` | 左/右/上/下相对 | `direction` | `gap` |
| `inside` | 容纳于实体或区域 | — | `margin` |
| `centered` | 轴上中线对齐 | — | `axis` |
| `aligned` | 边/中线对齐 | — | `edge` `offset` |
| `distributed` | 一组实体等距铺开 | `axis`（+`subjects`） | `mode` `gap` `anchors` |
| `overlaps` | 允许/要求重叠 | — | `mode` `min_overlap` |
| `sized_like` | 尺寸比照另一实体 | — | `dimension` `scale` |
| `radial` | 极坐标环绕 | `distance` | `angle` |
| `on_path` | 沿路径定位 | `at` | `path` |
| `connects` | 跨实体连线（arrow/line 作 subject） | `from` `to` | `via` |

### 参数闭集

| 参数 | 取值 | 缺省 |
|:---|:---|:---|
| `direction` | `left` `right` `above` `below` | **必填**（缺了实现会当 `left`，但不要依赖） |
| `gap` | 数值或 `xs` `sm` `md` `lg` `xl` | `md`（`relative_to`） |
| `margin` | 数值或刻度 | `sm`（`inside`） |
| `axis` | `x` `y` `both`（`distributed` 只用 `x`/`y`） | `both`（`centered`）；`x` 是 `distributed` 的兜底，但 schema 必填 |
| `edge` | `left` `right` `top` `bottom` `center_x` `center_y` `baseline` | `center_x`（`aligned`） |
| `offset` | 带符号数（相对增量） | `0`（`aligned`） |
| `mode`（distributed） | `even`（等间隙） `between`（在两锚点之间铺开，首尾贴锚点） | `even` |
| `mode`（overlaps） | `any` `center` `edge` | `any` |
| `dimension` | `width` `height` `both` `area` | `both`（`sized_like`） |
| `scale` | 倍率（比例） | `1`（`sized_like`） |
| `angle` | 0–360 或 `N` `NE` `E` `SE` `S` `SW` `W` `NW`（0=右，逆时针为正） | `E`（`radial`） |
| `anchors` | 仅 `mode: "between"` 用，`["nodeA","nodeB"]` 两个端锚点 | 无 |
| `from` / `to` | `<id>` 或 `<id>:left\|right\|top\|bottom` | 必填（connects） |
| `via` | `elbow` `straight` | `elbow`（connects） |

> 缺省值由 `npm run schema:defaults` 与 `packages/core/src/defaults.mjs` 双向锁定。
> `direction` / `distance` / `at` / `distributed.axis` 在 schema 里是**必填**——
> 实现虽然能兜底，但省掉它们会让关系变得不可读。

## 逐条示例（照抄改 id 即可）

```json
// 最常用：标题下方
{ "primitive": "relative_to", "subject": "item1", "target": "title", "params": { "direction": "below", "gap": "xl" } }
// 卡片里的文字
{ "primitive": "centered", "subject": "labelA", "target": "cardA", "params": { "axis": "both" } }
// 区域内居中
{ "primitive": "centered", "subject": "title", "region": "top", "params": { "axis": "x" } }
// 横向等距排 3 个（顺序 = 数组顺序）
{ "primitive": "distributed", "subjects": ["n1", "n2", "n3"], "params": { "axis": "x", "mode": "even", "gap": "xl" } }
// 左对齐（美学偏好，用 medium）
{ "primitive": "aligned", "subject": "item2", "target": "item1", "strength": "medium", "params": { "edge": "left" } }
// 同样大小
{ "primitive": "sized_like", "subject": "cardB", "target": "cardA", "strength": "medium", "params": { "dimension": "both", "scale": 1 } }
// 环绕圆心
{ "primitive": "radial", "subject": "dot", "target": "hub", "params": { "angle": "NE", "distance": 200 } }
// 落在两锚点中段
{ "primitive": "distributed", "subjects": ["s1", "s2"], "params": { "axis": "x", "mode": "between", "anchors": ["a", "b"] } }
// 允许压边（角标）
{ "primitive": "overlaps", "subject": "badge1", "target": "img1", "strength": "medium", "params": { "mode": "edge", "min_overlap": 0 } }
// 跨实体连线（arrow/line 作 subject；端点按边中点吸附，draw 沿折线生长）
{ "primitive": "connects", "subject": "w1", "params": { "from": "soc:right", "to": "sfp1:left", "via": "elbow" } }
```

## 求解流水线（顺序固定，不必手写）

关系原语 → 约束翻译 → 区域槽位 → Kiwi 求解 → **碰撞分离** → 安全区钳制 → **拥挤控制（仅缩放）** → 坐标

两个必须知道的后果：

1. **"不重叠"不是线性约束**（析取），由第 5 步确定性后处理保证。所以
   `required` 的 `no_overlap` 与 `overlaps` 同时存在时，`overlaps` 会赢不了 —— 别声明自相矛盾的两条。
2. **尺寸不是求解变量**。实体宽高由 `type` + `style` 预解析成常量。
   所以 `distributed` 不会把盒子撑宽；想换尺寸只能改 `font_size` / `type` / `sized_like`。

## ⚠️ 未声明的轴**不会被对齐**，而且没有任何提示

关系代数只检查**你声明的东西**。写了"在 B 右边"（`relative_to direction:"right"`）
只约束 x 轴，**y 轴是自由的** —— 求解器只按安全区/碰撞/拥挤把它塞进某处，
`verify` 照样回 `ok Ne`（每条声明的**关系**确实都满足了）。

实测（「鹈鹕骑自行车」，见 `私有会话记录/e2e-pelican-findings.md`）：

| 实体 | 声明了 | 忘了声明 | 后果 |
|:---|:---|:---|:---|
| `road` | `inside ground` | 与车的 x 对齐 | 路跑到了画布左下角 |
| `beak` | `right of head, gap xs` | 与头的 y 对齐 | 喙在头**下方 200px** |

**两条对策**：

1. 摆一个东西之前先问"**它该由哪两个轴定死**"，然后**两个轴都写**：
   例如 `relative_to`（定一轴）+ `centered` / `aligned`（定另一轴）。
2. 想一次定死两轴，就用 `centered ... axis:"both"`，或 `inside` + `centered`。

> **同源问题**：整组**没有任何画布锚点**时会整体飘走。实测去掉
> `centered on region stage` 后，那一组全部塌到 `x≈0`（左上角），而同一份文件里
> 有锚点的标题是正常的。**组内关系不能替代至少一个画布锚点**（区域槽位或 `on_path`）。

排错辅助：`relanim layout <dir> --matrix` 打印实际矩阵 —— 能看到"谁实际在哪"。

## 排错口径

- `L:` 通道的 `conflict=[r-x,r-y]` = 这两条 `required` 打架（输出里会映射成实体对）。
- `L:` 的 `crowd region:assigned>capacity×factor` = 区域塞不下，引擎只缩放。
- `L:` 的 `a/b 期望 X 实际 Y` = 声明的关系没被满足 → 改**声明**，不要试图改坐标。
