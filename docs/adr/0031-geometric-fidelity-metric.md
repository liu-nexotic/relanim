# ADR-0031：几何级保真度口径（fidelity）

- 状态：**accepted**
- 日期：2026-12-07
- 会话：ranim-18
- 模型：amr-link/qwen4-max
- 相关：ADR-0030（storyboard 摄取）、ADR-0020（回归快照）、ADR-0023（VLM 验收）

## 1. 背景

L4-A 要求"最终动画与手绘分镜几何一致"，需要一个**可机械验收**的保真度指标。
像素/SSIM 阈值（L4-B）被 ADR-0030 否决：它度量的是渲染细节而非几何关系，
且引入浏览器链路。需要一个与"关系代数"同口径的几何指标。

## 2. 决定

`packages/layout/src/fidelity.mjs` 的 `fidelity(scene, layout)` 纯函数，四个量：

| 量 | 口径 | 缺省阈值 |
|:---|:---|:---|
| `align` | **声明关系满足率**：`expectedMatrix(scene)` 的每个非 `*` 格，用 `acceptedCodes` 判 `matrixFromBoxes(layout.boxes)` 是否满足；satisfied/asserted | ≥ 0.95 |
| `order` | **实体对方位一致率**：每对实体在 pinned 与源几何上的水平/垂直分离方向（左/右/上/下）一致的比例；源无方向（重叠/内含）的对不计 | = 1.0 |
| `centerDelta` | 归一化中心偏移最大值：`max‖center_pinned − center_source‖ / 画布对角线` | ≤ 0.03 |
| `sizeDelta` | 归一化尺寸偏移最大值：`max‖(w,h)_pinned − (w,h)_source‖ / 画布对角线` | ≤ 0.03（同 centerDelta） |

- 阈值来自 `scene.meta.layout.fidelity`（可覆盖）；缺省 align 0.95 / order 1 / centerDelta 0.03。
- `align` 复用 `matrix.mjs` 的离散码与 `acceptedCodes` —— **与布局断言同口径**，不另造一套。
- `order` 用分离方向序数（`axisSign`），对"恰好相切"与源一致即算通过。
- 源几何由 `sourceBoxes(scene, layout)` 从 `meta.source.geometry` 按 canvas/viewBox 缩放得到，
  与 `compileStoryboard` 同一映射。

### 2.1 为什么 align 用关系满足率而非逐盒坐标差

逐盒坐标差（centerDelta）已覆盖"位置偏了多少"；align 覆盖"声明的语义关系是否还成立"。
两者互补：centerDelta 小但关系翻转（如左右互换）仍会被 align/order 抓住。
这正是"几何级"而非"像素级"的含义 —— 关心关系与序数，不关心抗锯齿/字体渲染。

### 2.2 反馈与退出码

- `fidelitySummary(r)`：正常态一行 `fidelity ok · align 1 · order 1`（沉默即正确）；
  异常态点名（≤150 tok 量级，符合 AGENTS.md §2.5 异常预算）。
- CLI `packages/cli/bin/fidelity.mjs <dir> [--json] [--final]`：0 通过 / 1 未达标 / 2 非 storyboard 或用法错误。
- 技能包 `relanim fidelity <dir> [--final]` 同口径。

### 2.3 闸门

第 20 道 `scripts/storyboard-verify.mjs`（接进 `npm run check`）：
样例全绿 + 三条负向对照（序数分歧 → order 红 / 中心偏移 → centerDelta 红 / 关系矛盾 → align 红）。
**负向对照通过扰动 layout 盒构造**（pinned 与源同源时 delta 恒 0，必须扰动一侧才能检验度量本身）。

### 2.4 最终帧口径（`--final`）

L4-A 的目标是"**最终动画**与分镜几何一致"，静态布局只是必要条件：
时间轴若用 `move`/`exit`/`scale` 等把实体在结尾移走、隐藏或缩小，静态 fidelity 全绿也不达标。

- `frameFidelity(scene, layout, frame)`：纯函数，接收调用方已采样的帧
  （布局层保持零上游依赖，不 import 时间轴层）。CLI/技能包负责
  `compileTimeline → createSampler → sample(duration)` 后调用。
- **有效盒** = `state.x/y/w/h` 叠加 `scale` 与 `rotate`（绕中心，取 AABB）；
  align/order/centerDelta/sizeDelta 四量与静态口径完全同一套实现。
- **可见性契约**：源里有 bbox 的实体在最终帧必须可见
  （口径与渲染层 `entityElement` 一致：opacity≤1e-4 且无 flash → 不可见），
  否则逐条点名 `<id> 最终帧不可见`。
- **画完契约**：`connects` 连线最终帧 `stroke_progress` 必须 ≈1（draw 必须画完），
  否则点名 `<id> 连线未画完`。
- 起步时间轴（svg2scene 生成：enter/draw 终态中性）天然通过；
  负向对照覆盖 move 漂移 / exit 隐藏 / draw 半程三条路径。

## 3. 后果

- **正面**：保真度可机械验收、与关系代数同口径、零浏览器依赖；漂移逐条点名。
- **负面 / 代价**：align 依赖 `expectedMatrix` 的声明覆盖度 —— 声明稀疏时 asserted 少，
  align 易满分（这是"声明驱动"的固有语义，不是缺陷；centerDelta/order 兜底几何）。
- **不做**：像素/SSIM 阈值（L4-B）；VLM 感知判定（ADR-0023 是另一条探索线，不进保真度）。

## 4. 回滚

删除 `fidelity.mjs` / `fidelity` CLI / 第 20 道闸门的 D、F 组；`meta.layout.fidelity` 为可选字段，
pinned 布局（ADR-0030）不依赖它。`frameFidelity` 是独立函数，可单独移除而不影响静态口径。