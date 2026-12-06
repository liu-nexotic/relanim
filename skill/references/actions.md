# 时间轴层（timeline.json）

> 权威来源：`docs/schema/timeline.schema.json` + `references/action-catalog.md`。
> 语义：每个视觉属性 = 时间的**纯函数** `sample(t)`。没有状态机、没有"上一帧"、没有链式触发。

```json
{ "version": "0.1", "duration": 3.2, "fps": 60, "loop": false, "tracks": [ ] }
```

必填：`version`（`"0.1"`）、`duration`（>0 秒）、`tracks`（≤128）。
`fps`（1–120，缺省 `60`）、`loop`（缺省 `false`）、`meta` 可省。

## 轨道之一：动作轨（`action`，99% 的情况用这个）

```json
{ "id": "t1", "subject": "title", "action": "enter", "start": 0, "duration": 0.5,
  "easing": "ease_out_cubic", "params": { "from": "below", "distance": "lg" } }
```

| 字段 | 必填 | 说明 |
|:---|:---|:---|
| `action` | ✅ | 闭集 11 种，见下 |
| `start` / `duration` | ✅ | 秒（≥0 / >0）。单位是**秒**，不是帧 |
| `subject` | 二选一 | 实体 id |
| `tags` | 二选一 | 选中一组实体（**批量入场/退场的最省写法**）。选了多个实体时 `delay` 才生效 |
| `easing` | ➖ | 见缓动词表；缺省由动作决定 |
| `params` | 部分✅ | 各动作自己的闭集 |
| `delay` | ➖ | 组内依次错峰（仅 `tags` 选中多个时） |
| `repeat` | ➖ | 0–20，把同一条解析式展开 N 份（不是状态机） |

## 11 个动作

| `action` | 作用属性 | 缺省缓动 | 关键 `params` |
|:---|:---|:---|:---|
| `enter` | opacity + position + scale | `ease_out_cubic` | `from` `distance` |
| `exit` | opacity + position + scale | `ease_in_cubic` | `to` `distance` |
| `fade` | opacity | `ease_in_out_quad` | `from` `to`（0–1） |
| `move` | position | `ease_in_out_cubic` | `target` 或 `offset` |
| `scale` | scale | `ease_out_back` | `from` `to`（倍率） |
| `rotate` | rotate | `ease_in_out_cubic` | `from` `to`（度）或 `turns` |
| `color` | fill/color/stroke | `ease_in_out_quad` | `from` `to`（颜色 token） |
| `emphasize` | scale + color | `ease_out_back` | `kind` |
| `morph` | shape（圆角插值） | `ease_in_out_cubic` | `from` `to`（0–1） |
| `draw` | stroke_dash / stroke_progress | `ease_out_quad` | `from` `to`（0–1） |
| `typewrite` | text_reveal | `linear` | `from` `to` `cursor` |

参数闭集：

| 参数 | 取值 |
|:---|:---|
| `enter.from` / `exit.to` | `fade`（缺省）`above` `below` `left` `right` `scale` |
| `emphasize.kind` | `pulse` `flash` `bounce` |
| `morph.from` / `morph.to` | 0–1（0 = 自声明圆角，1 = 胶囊；缺省 `0 → 1`） |
| `move.offset` | `{ "direction": "right", "gap": "md" }`（仍是关系量，不是坐标） |

> **只有 11 个动作**。"弹入"= `enter {from:"scale"}`；"抖动/闪烁"= `emphasize.kind`；
> "位移"= `move`；"放大"= `scale`。**不要发明动作名**（`C:` 通道会顶回来）。

## 轨道之二：关键帧轨（只有内置动作用不上时才写）

```json
{ "subject": "blob", "property": "scale", "start": 0, "duration": 1.0,
  "keys": [ { "t": 0, "v": 1 }, { "t": 0.5, "v": 1.4 }, { "t": 1, "v": 1 } ] }
```

`property` 闭集：`opacity` `scale` `rotate` `shape` `size` `stroke_dash` `stroke_progress` `text_reveal`。

> `size` 与 `scale` **不是同义词**：`size` 改**绘制盒尺寸**（`w/h` 变、`rx` 重算、
> **边框宽度不变**）；`scale` 是 `transform: scale()` 整体缩放（**边框跟着变粗**、文字一起放大）。
> 要面板/卡片真的长大用 `size`；要整体放大用 `scale`（ADR-0025 §2.5）。
`t` ∈ [0,1] 是**归一化时间**（相对 `start`+`duration`），`keys` ≥2 条且按 `t` 递增。

> ⚠️ **不能**用关键帧轨驱动**布局坐标**（`position`）—— 位置只由布局层给，
> 时间轴只叠加**关系量**偏移。`size` 改的是**绘制盒**，布局快照本身不变。

## 缓动词表（`easing` 闭集，10 个）

`linear` · `ease_in_quad` · `ease_out_quad` · `ease_in_out_quad` ·
`ease_in_cubic` · `ease_out_cubic` · `ease_in_out_cubic` ·
`ease_out_back` · `ease_out_elastic` · `ease_out_bounce`

## 缺省值速查（实现事实，`npm run schema:defaults` 双向锁定）

| 键 | 缺省 |
|:---|:---|
| `fps` / `loop` | `60` / `false` |
| `delay` / `repeat` | `0` / `0` |
| 关键帧轨 `easing` | `linear` |
| `enter.from` / `enter.distance` | `fade` / `lg`（24px） |
| `exit.to` / `exit.distance` | `fade` / `lg`（24px） |
| `fade.from` / `fade.to` | `0` / `1` |
| `scale.from` / `scale.to` | `1` / `1` |
| `rotate.from` | `0`（`to`/`turns` 必填其一） |
| `color.from` / `color.to` | `muted` / `accent` |
| `emphasize.kind` | `pulse` |
| `move.offset.gap` | `md`（16px） |
| `draw.from` / `draw.to` | `0` / `1` |
| `typewrite.from` / `typewrite.to` | `0` / `1` |

> 动作轨的 `easing` 缺省见上面的 11 动作表。不要依赖"省略 = 不动画"：
> `scale` 的 `1→1` 与 `rotate` 的 `0→to` 都是有意义的段。

## 写法约定（省 token 且不出错）

1. **不写 `id`** —— 位置即身份，`id` 只在你需要引用它时才写。
2. 入场错峰用**每实体一条独立轨 + 各自的 `start`**，比 `delay` 更可控；
   同一批用 `tags` + `delay` 更省 token。
3. 同一 `subject` 同一属性有多条轨时，**后开始者接管**交叠区间（确定性区间裁剪）。
4. `duration` 可以比最后一条轨的结束时间大（留尾帧）；小则尾部被切。
5. `enter` 之前实体默认为**不可见**（基线 `opacity=0`），所以不必手写 `fade`。
