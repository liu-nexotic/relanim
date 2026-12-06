# ADR-0028：`connects` —— 跨实体连线（端口级布线）

- 状态：**accepted**
- 日期：2026-12-07
- 相关：ADR-0005（关系原语）、ADR-0007（约束求解）、ADR-0010（分层归属）、ADR-0029（svg2scene）

## 1. 背景

`arrow` / `line` 是固定尺寸的**方向字形**：`svg.mjs` 画一条 `w-12` 的水平线加三角头。
它表达"方向上相邻"，但无法表达"从 A 的右侧连到 B 的左侧"——手写 SVG 概念图里的
折线走线（拓扑框图）在 DSL 里没有对应语义，只能靠"箭头贴在目标旁边"近似。

实测（RG-EG310XS-E 拓扑场景）：`sc09-topo` 用 4 个箭头 + 3 个 badge 重建后，
语义是对的，但"哪条线连到哪个口"只能靠颜色和文字注释，与手写框图差距明显。

## 2. 决定

新增第 10 个关系原语 `connects`。它**不产生求解约束**：端点是布局结果的**派生量**。

```json
{ "primitive": "connects", "subject": "w1",
  "params": { "from": "soc:right", "to": "sfp1:left", "via": "elbow" } }
```

| 键 | 语义 |
|:---|:---|
| `subject` | 承载连线的实体（`arrow` / `line`）；它的盒子被重定义为折线包围盒 |
| `from` / `to` | 端点：`<实体id>` 或 `<实体id>:<left\|right\|top\|bottom>`；省略侧 → 按中心相对方位自动选 |
| `via` | `elbow`（缺省，正交折线：水平进 → 中点竖移 → 水平出）或 `straight`（两点直连） |

**管线位置**：`pipeline.mjs` 步骤 11c —— 在碰撞分离、安全区钳制、group 盒推导**之后**：

1. 解析端点两侧实体盒（用最终坐标，不是求解中间值）。
2. 端点 = 指定边中点（或自动侧）。
3. `elbow` 生成 3–4 点折线（同向水平/同向垂直/混合各一种走法），共线点去重。
4. `subject` 盒 = 折线包围盒；`points` 存**局部坐标**（相对盒原点）。
5. 结果写入 `layout.edges[subject] = { from, to, via, length, points }`。

**渲染**：`skeleton.mjs` 把 `layout.edges[id]` 挂到实体上；`svg.mjs` 的 `arrow`/`line`
分支若发现 `edge` 则改画 `<polyline>`（arrow 额外在最后一个非零段末端画三角头），
并复用既有的 `dashAttrs(length, stroke_progress)` —— 因此 **`draw` 动作零改动**
就能让连线沿长度生长。

**约束**：
- 连线 subject 不参与碰撞分离（它的盒由端点决定，不是自由实体）。
- 端点悬空 / from==to / 零长度 → 写诊断 note（`connects:<id>: …`），不静默。
- 同一 `from`/`to` 的实体对在分离阶段被标记为"已声明相关"，避免被推开。

## 3. 后果

- **正面**：拓扑、流程图、架构图可以表达"口到口"的真实布线；`draw` 让连线生长
  成为原生能力；手写 SVG 的折线语义有了确定性的 DSL 对应（配合 ADR-0029 直接导入）。
- **代价 / 边界**：
  - 折线走线是启发式（中点分叉），不做障碍物避让；复杂图仍需要人工用 `via:"straight"`
    或拆场景。
  - 端点吸附在边中点，不支持任意锚点比例（如 1/3 处）。
  - subject 盒是派生量，不能再用 `sized_like`/拥挤缩放改它。
- **默认值**：`relation.via = "elbow"` 进 `DEFAULTS` 并绑定 schema（第 17 道闸门）。
- **闸门**：
  - `layout-primitives.mjs` 新增 2 条语义断言（elbow 端点贴边 + straight 两点）。
  - `schema-consumed.mjs` 的 `CONSUMED.connects = ["from","to","via"]`。
  - `references/relation-primitives.md` 词表 9 → 10（`verify-dsl` 与 schema 枚举双向校验）。

## 4. 备选方案

| 方案 | 为什么没选 |
|:---|:---|
| 用 `on_path` + 多段 line 拼折线 | 每段都要自己声明，且无法从"两端实体"派生端点 |
| 新增 `wire` 实体类型（12 → 13） | 实体与关系职责混淆；`arrow` 已有视觉语义，缺的只是"端点从哪来" |
| 只做 `straight` | 正交折线是架构图的主要形态；`elbow` 是 4 行纯函数，成本极低 |
| 在渲染层做走后处理 | 端点必须来自最终布局盒（碰撞分离后），渲染层拿不到 |

## 5. 回滚

删掉 schema 的 `connects` 枚举/`params_connects`/`endpoint`、`CONSUMED.connects`、
`DEFAULTS.relation.via` 与绑定、`pipeline.mjs` 步骤 11c、`skeleton.mjs` 的 `edge` 字段、
`svg.mjs` 的 `edgeElement` 分支与两处 `if (ent.edge…)`，并移除两条原语测试即可。
既有场景不使用 `connects`，产物不受影响。
