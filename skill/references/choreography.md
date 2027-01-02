# 动效编排与叙事节奏规范（Motion Choreography）

> **职责**：解决产物「只有机械五层入场、前 3 秒放完干晾十几秒、全片缓动千篇一律」问题。
> 所有配方均严格落在引擎闭集 **11 动作 + 10 缓动 + `flow` + `camera`** 内，禁止发明新动作名。

---

## 1. 五段叙事节拍模型（Narrative Beats）

编排单镜 `timeline.json` 时，不再把轨道看成“一堆入场”，而是按 **5 个叙事节拍**组织：

| 节拍 | 作用 | 典型时间占比 | 常用引擎原语 |
|:---|:---|:---|:---|
| ① **Establish（建立舞台）** | 给出标题与主骨架，确立空间坐标感 | `0%–15%` | `enter`（`above`/`scale`）· `typewrite` |
| ② **Reveal（渐次展开）** | 随口播分批揭晓关键节点、指标或对比项 | `15%–45%` | 错峰 `enter`（`below`/`left`/`right`）· `size` |
| ③ **Connect / Flow（链路活化）** | 画出因果/数据通路并让信号动起来 | `40%–65%` | `draw`（虚线自动 `<mask>`）· `content.flow: true` |
| ④ **Spotlight（聚光对比/特写）** | 引导观众视线到本镜唯一反转或亮点 | `55%–85%` | `emphasize` · 配角 `fade` `0.35` · `color` · `camera` `1.2–1.35x` |
| ⑤ **Resolve（归位定格）** | 恢复全局可见性、镜头平滑回拉、停稳尾帧 | `85%–100%` | 配角 `fade` 回 `1` · `camera` 回 `canvas (zoom: 1)` · 留 `≥0.4s` 静帧 |

> 硬约束不变：最终帧（`sample(duration)`）必须回到完整、清晰、无遮挡的构图，以通过 `relanim fidelity --final`。

---

## 2. 五套可复用动效配方

### 配方 A：聚光灯切换（Spotlight Switch）
- **适用**：`hub` / `annotated` / `dashboard` 长镜讲解多个要点时，逐一突出当前讲到的部件。
- **编排**：
  1. 讲到目标实体 `target` 时：目标做 `emphasize`（`kind: "pulse"`，时长 `0.6–0.8s`）；
  2. 同层其余实体做 `fade`（`from: 1, to: 0.35`，时长 `0.35s`）；
  3. 可选叠加 `camera` 推近 `target`（`zoom: 1.2–1.35`，过渡 `0.7s`）；
  4. 切到下一点前（或收尾节拍）把上一组 `fade` 回 `1.0`，切镜前 `camera` 回拉 `canvas`（`zoom: 1.0`）。

### 配方 B：信号流叙事（Data Flow Narrative）
- **适用**：总线、转发路径、网络拓扑、请求链路。
- **编排**：
  1. 两端节点依次 `enter`；
  2. 两端入场结束 `+0.15s` 后连线 `draw`（`0 → 1`，`duration: 0.7–1.0s`，`easing: "ease_out_quad"`）；
  3. 链路静态配置 `"flow": true`，绘制完成后持续呈现数据流动方向；
  4. 口播提到瓶颈/切换路径时，对目标链路或节点做 `color` 切换高亮（如 `primary → accent` 或 `warning`）。

### 配方 C：分层揭幕与错峰（Layered Stagger）
- **适用**：`hero`、`stack`、开场总览。
- **编排**：
  1. 标题 `t=0` 用 `enter`（`from: "above"`，或短标题 `typewrite`）；
  2. 主底框/主图用稳重 `enter`（`from: "scale"`，`ease_out_cubic`）；
  3. 同组子项错峰间隔 `0.18–0.35s`，单次入场 `0.45–0.65s`；超过 3 项优先用 `tags` + `delay` 保持整洁。

### 配方 D：状态反转 / 纠偏（State Contrast）
- **适用**：`split` 对比、辟谣纠偏（例如“非 SoC 集成，而是外挂专用 PHY”）。
- **编排**：
  1. 先让“旧认知/对照组”正常呈现；
  2. 讲到转折词时，旧对象 `color` 过渡到 `danger` 或 `muted`，并 `fade` 至 `0.35–0.45`；
  3. 新结论/真实路径立即 `enter` + `draw` 接管重心，并给核心节点一次 `emphasize`（`kind: "pulse"` 或 `"flash"`）。

### 配方 E：仪表盘落点（Metric Ramp）
- **适用**：`dashboard` 数据展示、多档位对比。
- **编排**：
  1. KPI 卡片用 `ease_out_back` 轻弹错峰入场；
  2. 底部 `chart` / `progress` 在 KPI 完成后 `0.25s` 展开（`enter` `from: "below"` 或 `scale`）；
  3. 冠军指标/核心达标项做一次 `emphasize`（`kind: "bounce"`）并在结尾稳态定格。

---

## 3. 缓动性格分配表（禁止全片单一缓动）

| 视觉角色 | 推荐 `easing` | 观感性格 |
|:---|:---|:---|
| 标题、结构底框、大面板、泳道 | `ease_out_cubic` | 沉稳、利落、工程感 |
| KPI 徽章、结论卡片、焦点入场 | `ease_out_back` | 轻微回弹、有弹性活力 |
| 连线绘制 `draw`、进度展开 | `ease_out_quad` | 流畅匀速感、不抢戏 |
| `camera` 推拉、状态移动 `move`、`morph` | `ease_in_out_cubic` | 起停柔和、不晕镜头 |
| `fade`、`color` 语义渐变 | `ease_in_out_quad` | 丝滑过渡、自然退让 |
| 关键达标/告警 `emphasize` | `ease_out_bounce` / `ease_out_back` | 明确记忆点（每镜 ≤ 1 次） |
| `typewrite`、匀速循环节奏 | `linear` | 机械准确 |

---

## 4. 防「死帧」与防「过载」双护栏

1. **防死帧（长镜节奏）**：
   - 镜长 `> 8s` 时，每隔 **`2.5–4.0s`** 必须有至少 1 次有效视觉变化（新元素入场、`draw` 推进、聚光 `emphasize`/`fade` 切换、`color` 高亮或 `camera` 缓推），严禁开场 2 秒出完后静止不动。
   - **有配音时**：严格按 `anchor_text` 对齐 `manifest.json` 句界，保证“说到哪，动到哪”。
2. **防过载（视觉秩序）**：
   - 同一时刻只让 **1 组主焦点**承担强动效；
   - 每镜 `emphasize` 建议 `1–2` 次，`camera` 推拉 `≤ 2` 次（倍率 `1.15–1.5`，过渡 `0.6–0.9s`）；
   - 切镜前预留 `0.4–0.8s` 尾帧定格，让观众读完结论后再切下一镜。
