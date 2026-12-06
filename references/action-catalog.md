# 动作库 v0

> **时间轴层**的动词表。每个动作是若干**视觉属性**在时长内的确定性变化，
> 最终被编译成关键帧 + 缓动，再由 `sample(t)` 纯函数采样（见 `docs/design.md` §4）。
>
> 硬约束：动作 **≤ 12 个**（`docs/roadmap.md` 阶段 1）。
> 对应 Schema：`docs/schema/timeline.schema.json`（`$defs.track`）。
> 设计取舍记于 `docs/adr/0006-timeline-representation.md`。

---

## 通用结构

```json
{
  "id": "tr1",              // 轨道 id（可选）
  "subject": "title",        // 作用的实体 id，或 tags 选中一组
  "tags": ["heading"],       // 与 subject 二选一
  "action": "enter",         // 见下方清单
  "start": 0.0,              // 起始时刻（秒）
  "duration": 0.6,           // 时长（秒）
  "easing": "ease_out_cubic",// 缺省由动作决定，见各条
  "params": { },             // 动作参数
  "delay": 0.0,              // 组内依次延迟（仅对 tags 选中多个实体时生效；非状态机）
  "repeat": 0                // 重复次数（0=不重复），每次独立展开，不依赖上一帧
}
```

**无状态保证**：轨道之间**不排序依赖**、**无"上一帧"**、**无 on_complete / 链式触发**。
`repeat` 只是把同一条解析式**展开 N 份**（`start + k*duration`），仍是纯函数。
"依次入场"这类错峰由**每实体一条独立轨道 + 各自的 `start`** 表达，而不是靠状态机。

---

## 清单

| `action` | 作用属性 | 缺省缓动 | 典型时长 | 关键参数 |
|:---|:---|:---|:---|:---|
| `enter` | `opacity` `position` `scale` | `ease_out_cubic` | 0.5s | `from` `distance` |
| `exit` | `opacity` `position` `scale` | `ease_in_cubic` | 0.4s | `to` `distance` |
| `fade` | `opacity` | `ease_in_out_quad` | 0.4s | `from` `to` |
| `move` | `position` | `ease_in_out_cubic` | 0.6s | `target` `offset` |
| `scale` | `scale` | `ease_out_back` | 0.4s | `from` `to` |
| `rotate` | `rotate` | `ease_in_out_cubic` | 0.6s | `from` `to` `turns` |
| `color` | `fill` `color` `stroke` | `ease_in_out_quad` | 0.4s | `from` `to` |
| `emphasize` | `scale` `color` | `ease_out_back` | 0.5s | `kind` |
| `morph` | `shape`（圆角插值） | `ease_in_out_cubic` | 0.8s | `from` `to`（0–1） |
| `draw` | `stroke_dash` `stroke_progress` | `ease_out_quad` | 0.8s | `from` `to` |
| `typewrite` | `text_reveal` | `linear` | 1.0s | `from` `to` `cursor` |

> **11 个动作（≤12）。** 合并说明：
> `pulse`/`flash`/`bounce` → **`emphasize.kind`**；
> `slide_in`/`pop_in`/`zoom_in` → **`enter.from`**；
> `slide_out`/`pop_out` → **`exit.to`**；
> `translate` → **`move`**；`resize` → **`scale`**（`morph` 只做圆角插值，不再承担尺寸）。
> 只保留"作用属性集合互不包含"的动作，其余全部参数化。

---

## 属性词表（`sample(t)` 的输出面）

`sample(t)` 是纯函数，输出下列**视觉属性**的当前值（坐标由布局层先算好、再叠加时间偏移）：

| 属性 | 含义 | 单位 |
|:---|:---|:---|
| `opacity` | 不透明度 | 0–1 |
| `position` | 相对布局位的位置偏移 | 关系量（`move` 用目标 id/方向，不给像素） |
| `scale` | 整体缩放（`transform: scale()`，**边框跟着变粗**、文字一起放大） | 倍率 |
| `size` | 绘制盒尺寸（改 `w/h`，**边框宽度不变**、`rx` 按新尺寸重算） | 倍率 |
| `rotate` | 旋转 | 度 |
| `fill` / `color` / `stroke` | 着色 | 风格 token |
| `shape` | 圆角插值参数（morph）：0 = 实体自声明圆角，1 = 胶囊 | 0–1 |
| `stroke_dash` / `stroke_progress` | 描边显现进度 | 0–1 |
| `text_reveal` | 文本已显现比例 | 0–1 |

> `size` 与 `scale` **不是同义词**（ADR-0025 §2.5）：
> `size` 让**盒子本身长大**（`rx` 重算、边框不粗）；`scale` 是整体变换（边框与文字一起放大）。

---

## 缓动词表（`easing` 闭集）

`linear` · `ease_in_quad` · `ease_out_quad` · `ease_in_out_quad` ·
`ease_in_cubic` · `ease_out_cubic` · `ease_in_out_cubic` ·
`ease_out_back` · `ease_out_elastic` · `ease_out_bounce`

> 缓动是 `sample` **内部**的事，不是渲染器的事（`docs/design.md` §4）。

---

## 逐条说明

### `enter`
```json
{ "subject":"item1", "action":"enter", "start":0.4, "duration":0.5,
  "params": { "from":"below", "distance":"md" } }
```
- `from`：`fade`（缺省，仅淡入）| `above` `below` `left` `right` | `scale`。
- 复合语义 = `fade` + 可选位移/缩放；缺省 `easing=ease_out_cubic`。

### `exit`
```json
{ "subject":"card1", "action":"exit", "start":2.6, "duration":0.4,
  "params": { "to":"below" } }
```
- `to` 取值同 `enter.from`；缺省 `easing=ease_in_cubic`。

### `fade`
```json
{ "subject":"l1", "action":"fade", "start":0.0, "duration":0.4,
  "params": { "from":0, "to":1 } }
```
- `from`/`to` ∈ [0,1]（**比例非像素**），缺省 `0 → 1`。

### `move`
```json
{ "subject":"badge1", "action":"move", "start":1.0, "duration":0.6,
  "params": { "target":"hub" } }
```
- `target`：移动到另一实体的**关系位**（如"移动到 hub 旁边"）。
- 或 `offset`：`{ "direction":"right", "gap":"md" }`（相对自身位移，仍非坐标）。

### `scale`
```json
{ "subject":"hub", "action":"scale", "start":0.6, "duration":0.4,
  "params": { "from":0.8, "to":1.0 } }
```
- `from`/`to`：倍率，缺省 `1 → 1`（无效需显式给值）。

### `rotate`
```json
{ "subject":"icon1", "action":"rotate", "start":0.0, "duration":0.6,
  "params": { "from":0, "to":360 } }
```
- `to` 可用 `turns`（圈数）替代：`{ "turns":1 }` ≡ `to:360`。

### `color`
```json
{ "subject":"chip1", "action":"color", "start":0.0, "duration":0.4,
  "params": { "from":"muted", "to":"accent" } }
```
- `from`/`to` 取风格 `color` 词表。

### `emphasize`
```json
{ "subject":"title", "action":"emphasize", "start":1.4, "duration":0.5,
  "params": { "kind":"pulse" } }
```
- `kind`：`pulse`（缩放脉冲，缺省）| `flash`（着色闪烁）| `bounce`（纵向弹跳）。
- 合并了过去的 `shake`/`flash`/`pulse` 三个动作。

### `morph`
```json
{ "subject":"blob", "action":"morph", "start":1.0, "duration":0.8,
  "params": { "from":0, "to":1 } }
```
- `from` / `to`：圆角插值两端，∈ [0,1]，缺省 `0 → 1`。
  `0` = 实体自己声明的圆角（`style.radius`），`1` = 胶囊（短边/2）。
- **只有圆角一种视觉体现**（ADR-0012 §136）。`target` / `shape` 枚举**已删除**：
  它们从未影响几何，属于假契约（ADR-0025 §2.2）。
- 需要视觉缩放（文字一起放大、边框变粗）请用 `scale` 动作或关键帧 `property:"scale"`；
  只需要**盒子变大**（边框不粗、`rx` 重算）用关键帧 `property:"size"`。

### `draw`
```json
{ "subject":"trail", "action":"draw", "start":0.0, "duration":0.8,
  "params": { "from":0, "to":1 } }
```
- 描边显现，`from`/`to` ∈ [0,1]。用于 `line`/`arrow`/`polygon`。

### `typewrite`
```json
{ "subject":"subtitle", "action":"typewrite", "start":0.4, "duration":1.0,
  "params": { "from":0, "to":1, "cursor":true } }
```
- 文本显现 `from`/`to` ∈ [0,1]；`cursor` 是否显示光标。

---

## 与其它层的契约

- 动作**不改内容、不改关系**：只驱动 `sample(t)` 的属性输出。
- 同一 `subject` 同一属性的多条轨道按 `start` **时间区间合并**；交叠部分由后开始者接管（仍无状态，纯区间裁剪）。
- 渲染器**不需要**知道缓动；它只调 `sample(t)`。

## 版本

- `v0` · 2026-10-16 · 11 个动作 · 决策见 `docs/adr/0006-timeline-representation.md`
