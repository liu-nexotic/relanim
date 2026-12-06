# 关系原语词典 v0

> **布局层**的输入语言：模型只说"谁相对谁怎样"，不说方向量的像素。
> 每个原语在实现层会被翻译成若干线性约束（Cassowary/Kiwi 形式），
> 但**那是阶段 2 的事**；本文件只冻结"说什么"。
>
> 硬约束：原语 **≤ 10 个**（`docs/roadmap.md` 阶段 1）。
> 对应 Schema：`docs/schema/scene.schema.json`（`$defs.relation`）。
> 设计取舍记于 `docs/adr/0005-relation-primitives.md`。

---

## 通用结构

```json
{
  "id": "r1",                 // 场景内唯一（可选，缺省由数组下标生成）
  "primitive": "relative_to",  // 见下方清单
  "subject": "item1",          // 主实体 id（或被约束的一侧）
  "target": "title",           // 参照实体 id（可选，取决于原语）
  "strength": "strong",        // required | strong | medium | weak
  "params": { }                // 原语专属参数，见各条
}
```

| 字段 | 必填 | 说明 |
|:---|:---|:---|
| `primitive` | ✅ | 闭集，见下 |
| `subject` | ✅ | 实体 id（`group` 亦可；`distributed` 例外，用 `subjects`） |
| `target` | ➖ | 参照实体 id；部分原语用 `region` 或 `anchors` 替代 |
| `region` | ➖ | 区域槽位名（替代 `target` 的锚定对象），须在 `regions` 里定义 |
| `strength` | ➖ | `required` / `strong`（缺省）/ `medium` / `weak` |
| `params` | ➖ | 原语参数对象；每个原语有自己的闭集 |

**约束强度**（对应 `docs/design.md` §3.1，必须实现）：

| 强度 | 语义 | 违反时 |
|:---|:---|:---|
| `required` | 硬性不变量 | 无解 → 报**最小冲突集** |
| `strong` | 关系原语本身（缺省） | 尽量满足，可让步 |
| `medium` | 美学偏好（对齐、等距） | 可让步 |
| `weak` | 建议（留白倾向） | 几乎总让步 |

> **任一 `required` 原语都必须能被诊断为最小冲突集**：无解时输出**最少的、互相打架的
> 原语 id 列表**（如 `["r-conflict-1","r-conflict-2"]`），而不是一句 `unsatisfiable`。
> `demos/bench-03` 就是为此准备的回归用例。

---

## 清单

| `primitive` | 语义 | 关键参数 | 翻译为约束（示意） |
|:---|:---|:---|:---|
| `relative_to` | 左/右/上/下相对 | `direction` `gap` | `A.right + gap == B.left` 等 |
| `inside` | 容纳于另一实体/区域 | `margin` | `A ⊆ B`（四边内含） |
| `centered` | 与目标/区域在轴上对齐中线 | `axis` | `A.cx == B.cx` / `A.cy == B.cy` |
| `aligned` | 边缘/中线对齐 | `edge` `offset` | `A.left == B.left` 等 |
| `distributed` | 一组实体等距 / 首尾之间铺开 | `axis` `mode` `gap` `anchors` | 相邻间隙相等 |
| `overlaps` | 允许/要求重叠 | `mode` | 区间相交 |
| `sized_like` | 尺寸比照另一实体 | `dimension` `scale` | `A.w == B.w * s` |
| `radial` | 以目标为圆心的极坐标放置 | `angle` `distance` | `A.cx - B.cx == d·cosθ` … |
| `on_path` | 沿一条路径（或两点之间）定位 | `at` `path` | 曲线参数化取点 |
| `connects` | 跨实体连线（端点由布局盒派生） | `from` `to` | `via`（`elbow`/`straight`） |

> **10 个封顶（≤10）。** 合并说明见 `docs/adr/0005-relation-primitives.md`：
> `left_of`+`right_of`+`above`+`below` → **`relative_to`**；
> `centered_on`+`centered_in` → **`centered`**；
> `align_*` 系列 → **`aligned`**；
> `evenly_spaced`+`between` → **`distributed`**；
> 极坐标/环绕 → **`radial`**。

> ⚠️ **分层归属（重要，见 ADR-0010 §1）**：
> `inside` / `centered` / `aligned` / `distributed` / `sized_like` / `radial` / `on_path`
> / `relative_to` 是**合取**约束，由求解器直接处理。
>
> 而 **`overlaps` 与 `check.no_overlap` 是析取约束**（"不重叠" = 四种不等式取其一），
> 线性求解器**原理上表达不了**。它们由**流水线第 5 步「碰撞分离」**这个
> **确定性后处理**保证 —— 这是设计的一部分，不是绕过。
>
> 硬要求：分离之后**必须重新校验**；若后处理破坏了 `required` 关系，
> 必须**显式报告**，不得静默让步。

---

## 逐条说明

### `relative_to` —— 水平/垂直相对（最常用）
```json
{ "id":"r1", "primitive":"relative_to", "subject":"item1", "target":"title",
  "strength":"strong", "params": { "direction":"below", "gap": 24 } }
```
- `direction`：`left` `right` `above` `below`。
- `gap`：数值（**关系增量，非坐标**）或命名刻度 `xs` `sm` `md` `lg` `xl`；缺省 `md`。
- 语义：`subject` 整体位于 `target` 指定方向、间距 `gap`。

### `inside` —— 容纳
```json
{ "id":"r2", "primitive":"inside", "subject":"chip1",
  "region":"compact", "params": { "margin": "sm" } }
```
- `target` 或 `region` 二选一（目标为实体或区域槽）。
- `margin`：四周内边距，数值或刻度；缺省 `sm`。
- 反向语义（`contains`）用 `inside` 换主客表达即可，**不另设原语**。

### `centered` —— 居中
```json
{ "id":"r3", "primitive":"centered", "subject":"hub",
  "region":"center", "params": { "axis":"both" } }
```
- `axis`：`x` `y` `both`（缺省 `both`）。
- 有 `target` 即"相对某实体居中"（原 `centered_on`）；用 `region` 即"在区域内居中"（原 `centered_in`）。

### `aligned` —— 对齐
```json
{ "id":"r4", "primitive":"aligned", "subject":"l2", "target":"hub",
  "strength":"medium", "params": { "edge":"center_x", "offset": 0 } }
```
- `edge`：`left` `right` `top` `bottom` `center_x` `center_y` `baseline`。
- `offset`：可选的带符号偏移（默认为 0）。

### `distributed` —— 分布
```json
{ "id":"r5", "primitive":"distributed", "subjects":["l1","l2","l3","l4"],
  "strength":"strong", "params": { "axis":"x", "mode":"even", "gap": 32 } }
```
- `subjects`：≥2 个实体 id（有序，主轴上的先后顺序）。
- `axis`：`x` `y`。
- `mode`：
  | 值 | 语义（**规范，非实现细节**，见 ADR-0010 §4） |
  |:---|:---|
  | `even` | **等间隙**分布；整体在容器内居中，**不含外侧留白**（外侧间隙 ≠ 相邻间隙） |
  | `between` | `subjects` 在 `anchors` 两实体之间铺开；**首尾贴锚点**，且**首尾间距 == 相邻间距** |
- `mode=between` 时必须给 `anchors`：`["nodeA","nodeB"]`（端锚点，不属于 `subjects`）。
- `gap`：仅 `even` 用；数值或刻度。

### `overlaps` —— 重叠
```json
{ "id":"r6", "primitive":"overlaps", "subject":"badge1", "target":"img1",
  "strength":"medium", "params": { "mode":"edge", "min_overlap": 0 } }
```
- `mode`：`any`（缺省，任意相交）| `center`（中心落在对方内）| `edge`（至少一边交叠）。
- `min_overlap`：可选，**最小交叠量**（主轴方向交叠长度）；数值或刻度。
  **缺省 `0` = 相切即满足**（向后兼容）；`> 0` = 至少交叠这么多。见 ADR-0010 §2 / ADR-0025 §2.1。
  主轴：`mode:"edge"` 固定 x；否则取首次求解后**交叠更短**的一轴（并列取 x）。
  实现是一对线性不等式（`a.right ≥ b.x + m` 且 `b.right ≥ a.x + m`；垂直同理）——精确等价，
  不是近似。`m` 超过实体自身宽/高时不可能满足，会回退并在布局诊断里如实报告。

### `sized_like` —— 尺寸比照
```json
{ "id":"r7", "primitive":"sized_like", "subject":"card2", "target":"card1",
  "strength":"medium", "params": { "dimension":"width", "scale": 1.0 } }
```
- `dimension`：`width` `height` `both` `area`（缺省 `both`）。
- `scale`：倍率（比例，非像素），缺省 `1.0`。

### `radial` —— 极坐标/环绕
```json
{ "id":"r8", "primitive":"radial", "subject":"label-n", "target":"hub",
  "strength":"strong", "params": { "angle":"N", "distance": 200 } }
```
- `angle`：角度数（0=右，逆时针为正）或方位词 `N` `NE` `E` `SE` `S` `SW` `W` `NW`。
- `distance`：圆心到 `subject` 中心的距离（**关系量，非坐标**）；数值或刻度。

### `on_path` —— 沿路径定位
```json
{ "id":"r9", "primitive":"on_path", "subject":"dot", "target":"trail",
  "strength":"strong", "params": { "at": 0.35 } }
```
- `target`：一个 `line`/`arrow`/`polygon` 实体，或 `params.path`（点列 `[[0,0],[1,1]]` 的相对坐标，0–1 归一化）。
- `at` ∈ [0,1]：路径参数（**归一化比例，不是像素**）。
- 两点之间放单个实体也可用它（`path` 给两点）。

---

## 与其它层的契约

- 关系**只引用 id**，不复制实体内容；删实体要同时清理引用（校验脚本会查悬空引用）。
- 一个实体可被多条原语约束；**强度决定谁让步**，不是"后写的覆盖先写的"。
- 无坐标输出：本层是"关系 → 约束"的翻译入口，**输出的是约束，不是数**。
- 冲突诊断只对 `required` 生效；`strong`/`medium`/`weak` 互相打架由求解器按序让步。

## 版本

- `v0` · 2026-10-16 · 9 个原语 · 决策见 `docs/adr/0005-relation-primitives.md`
