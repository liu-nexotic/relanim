# ADR-0036：keyframe-first 分镜流水线 —— 关键帧起草模式与量出回填豁免

- 状态：**accepted**
- 日期：2026-12-07
- 会话：ranim-20
- 模型：amr-link/glm-5.3-flash
- 相关：ADR-0030（storyboard 摄取与 pinned 布局）、ADR-0031（保真度口径）、ADR-0032（源覆盖率）、ADR-0029（svg2scene）、ADR-0014（五通道反馈协议）
- 任务：T-050（keyframe-first 流水线计划书，ui 裁定见其 §9.1；内部文档，不在本仓）

## 1. 背景

ADR-0030 打通了"逐帧分镜 → 动画"（storyboard：源几何是长期契约，文字必须精确）。
但长动画（讲解片、流程演示）的实际工作流不是逐帧分镜，而是：

1. Agent 早期先出**一张关键单帧 SVG**，表达构图意图（谁在哪、谁连谁）；
2. 构图定稿（目检或 fidelity）；
3. 从这一帧**机械派生** scene + 一条起步时间轴；
4. Agent 只做**调度**：配音对齐、叙事顺序、局部加动效；
5. `fidelity --final` 闭环验收。

storyboard 模式不适合第 1 步：它要求每个文字都给精确 `data-bbox`（§2.3 不做近似），
而起草期的 Agent 恰恰还没有字体度量能力——**起草几何 ≠ 长期契约**，需要第三种姿态。

## 2. 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A. 新增独立第四条导入路径（keyframe 解析器） | 概念独立 | 与 storyboard 摄取规则 95% 重复，两套解析器会漂移 |
| B. storyboard 的定时态：共用摄取，差异化输出姿态 | 零重复；模式语义 = "同一几何，不同契约阶段" | 需要 schema/闸门区分两模式 |
| C. 放宽 storyboard 文字契约（全局近似） | 无新模式 | 破坏 ADR-0030 的精确契约，307 快照红线必红 |

## 3. 决定

选 **B**：`svg2scene --mode keyframe`，定位为 **storyboard 的"定时态"（起草几何）**，
非第四条独立路径。

### 3.1 与 storyboard 的三点差异

1. **量出回填（measured）**——对 ADR-0030 §2.3 的**模式内豁免**：text/badge/image 缺
   `data-bbox` 时不报错，引擎按实体固有尺寸（`units.mjs` 的 `entitySize`，FONT_TOKENS
   按内容估宽）量出近似 bbox 回填，标 `bboxSource:"measured"` + `measured:true`。
   位置线索（确定性，依次取第一个命中）：① 子形状顶边（g 容器内 rect 给出真实位置）；
   ② 子文字锚点（`text-anchor:middle` 按中心换算左缘，基线 y 按 `0.8h` 折算顶边）；
   ③ 都没有 → viewBox 原点。**storyboard 模式契约不变**（缺 bbox 仍报错，307 快照红线）。
2. **meta.layout**：`{"mode":"keyframe","seed":"keyframe","fidelity":{…}}`。
   `seed:"keyframe"` 标记几何来自关键帧起草，布局同走 pinned 分支（pipeline 只认
   `mode ∈ {storyboard, keyframe}`）——派生动画的结束态必须回到该构图。
3. **起步时间轴**：带丰富默认动效（ui 裁定 ①），见 §3.2。

### 3.2 起步时间轴（五层，确定性）

| 层 | 动作 | 时机 |
|:---|:---|:---|
| title（id=title 或 tags 含 heading） | `enter from:above` | t=0.0 · 0.6s |
| 锚点实体 | `enter from:scale` | t=0.4 起 · stagger 0.3 |
| 其余实体 | `enter from:below`（拓扑序） | 锚点后接续 · stagger 0.25 |
| connects 主体 | `draw` 0→1 · 0.9s | 两端实体入场完成后 +0.3 |
| 强调实体 | `emphasize pulse` · 0.5s | 全部入场后 +0.5 |

- **锚点** = 纯被依赖者：不出现在任何非 connects 关系的 subject 位，也不是 connects
  主体与 title。（"无 incoming"按依赖方向定义：subject 依赖 target，被依赖者先入场。）
- **拓扑序**：Kahn 分层，边 subject→target（被依赖者在前）；同层按声明顺序；
  循环依赖按声明序兜底——**不引入任何随机性**（AGENTS.md §2.4）。
- **强调**：源 SVG `data-focus="true"`（摄取至多 1 个，多个取声明序第一个）；
  未声明则无 emphasize 轨。
- **硬不变量**：结束态 = 构图（enter/draw/emphasize 终态中性，`fidelity --final` 强制）；
  enter 前不可见（opacity 0 起点，compile 的 hasEnter 语义）；draw 前 stroke_progress=0。
- declarative / storyboard 的中性起步轨提取为 `neutralTimeline()`，行为逐字节不变。

### 3.3 三模式对比

| | declarative | storyboard | keyframe |
|:---|:---|:---|:---|
| 几何 | 忽略 | 精确摄取 | 精确摄取 + 量出回填（measured） |
| 布局 | 关系代数求解 | pinned | pinned |
| 文字 bbox | 不需要 | 必须精确（缺即报错） | 可量出回填（measured:true） |
| 几何契约 | 无 | 长期契约 | 定稿期契约（起草 → 可转 declarative 微调） |
| 起步时间轴 | 中性（enter/draw 错峰） | 中性（同 declarative） | 丰富默认动效（五层 + stagger + emphasize） |
| 定位 | 概念图 → 动画 | 逐帧分镜 → 动画 | 长动画：关键帧 → 定稿 → 动画 |

## 4. 理由

- **为什么不放宽 storyboard（方案 C）**：ADR-0030 的精确契约为"几何级保真度"而设；
  近似值一旦静默进入长期契约，fidelity 的 0.03 阈值就失去意义。豁免必须**显式标记**
  （measured:true）且**限定模式**，让契约强度与工作流阶段对齐。
- **为什么起步轨带丰富动效（ui 裁定 ①）**：keyframe 的价值主张是"Agent 不补动效料"——
  派生即得一个节奏完整、可直接看的动画。默认动效是产品语义的一部分，不是锦上添花。
- **为什么强调至多 1 个**：emphasize 是叙事焦点；多个焦点等于没有焦点。机械上限
  （声明序第一个）避免 Agent 在源 SVG 上叠多个 focus 造成歧义。

## 5. 后果

- 正面：长动画起草期不再被字体度量卡死；起步轨即成品雏形；三模式覆盖
  "概念图 / 分镜 / 关键帧"三种工作流。
- 负面 / 需要接受的代价：
  - **token 预算口径**（AGENTS.md §2.5）：fidelity 正常态一行在 keyframe 场景（有量出
    回填实体时）行尾附 ` · measured:N`（约 +4 tok）。这是唯一让正常态变长的口子；
    理由：measured:N 是"这些几何是近似值"的**定稿提示**，Agent 靠它决定是否回填精确
    `data-bbox`——没有它，近似几何会静默流出到成片。仍远低于 150 tok 异常上限。
  - 量出 bbox 是近似值：构图评审若不过，Agent 需改图或回填精确 data-bbox（这正是
    起草→定稿循环的设计意图，不是缺陷）。
- 后续需要做的事：多帧关键帧插值、实体内部图形转换、Agent 自动改图循环——**均不在
  本 ADR 范围**（T-050 边界），需要时另开 ADR。

## 6. 回滚

`--mode keyframe` 是纯增量：删掉该分支、schema 枚举与 K/H 组断言，行为回到
declarative + storyboard 双模式。307+ 条既有回归快照不依赖 keyframe 路径
（唯一新增场景 `svg2scene/keyframe-sample` 一并移除即可），回滚成本一次提交。

## 7. 追注（T-051/T-052 · ranim-21 · 2026-12-07）

### 7.1 箭头头部随线体门控（T-051，render 预存 bug）

`stroke_progress` 门控此前只作用于线体（dashAttrs），箭头头部三角形（含
`head:"end"` 的起点圆点）全程固定可见 → draw 未开始时画面上漂浮箭头。
修法（`packages/render/src/svg.mjs`）：

- **语义**：头部与线体共用同一 `stroke_progress`。p=0 → 头部完全不渲染
  （负向断言：progress=0 帧无 polygon）；0<p<1 → 头部在进度 ≥ 0.8
  （即已绘线长覆盖箭头落点段）后按剩余进度线性放大出现；p≥1 → 与修前逐字节相同。
  **阈值 0.8 是确定性常数**：draw 生长方向指向头部落点，只有进度覆盖落点段后
  头部才有"着陆点"，提前出现会悬浮在未绘线段前方的空白里（按剩余进度放大
  而非突然出现，避免跳变）。`head:"both"` 的起点头部按同阈值同规则处理。
- **顺带修复（同一 bug 的表现）**：p=0 时 dashoffset 恰落在 dash/gap 边界，
  round linecap 按规范画出直径=线宽的零长度圆点（librsvg 实测，sc02 t=0 帧
  三支箭头留三个针尖）→ dashAttrs 在 p≤0 时给线体加 `opacity:0`（p>0 时不
  多出属性，产物逐字节不变）。
- **enter 前不可见**不由渲染层管：opacity 通道在 `entityElement` 顶部
  统一判 `o<=1e-4 && flash<=1e-4 → null`，头部在实体子树内，天然被乘掉。
- **产物影响**：仅当实体带 draw 轨且抽帧落在 draw 进行中/之前时头部才与修前
  不同——回归快照 3 个场景 digest 变化（`skill/02-actions` t=0 线体从
  "零长度圆点"变"完全隐藏"；`template/flow`、`svg2scene/keyframe-sample`
  t=0.9 半绘帧头部消失），全部符合本修复语义，已逐帧目检。

### 7.2 bbox 来源枚举扩展（T-052，keyframe 摄取）

`bboxSource` 从单值 `measured` 扩为 `"shape" | "measured"`：
g 容器有子形状（rect 等）时 w/h 取形状 bbox（位置语义不变），标
`bboxSource:"shape"` 且**不计入 fidelity 的 measured:N**；纯文字实体维持
entitySize 量出、`measured:true` 现状。fidelity 行尾 `· measured:N` 只在
N>0 时出现，通道文本格式不变（AGENTS.md §2.5）。

## 8. 追注（aligned+offset 期望矩阵 · 2026-12-07 · 全程 keyframe 重制实测）

**现象**：11 场景 keyframe 重制中，sc06 的 3 条 `aligned(center_*, offset)`
关系触发 fidelity align 0.6 < 0.95（期望 `["O","I","C"]` 实际 `A/B/L`）。

**根因**：`expectedMatrix`（packages/layout/src/matrix.mjs）把 aligned 一律
推为该轴 `"ov"`（重叠）期望。但 aligned+offset 的作者意图是"对齐 + 固定
偏移"——offset 大于两盒半尺寸和时盒在该轴**必然分离**，期望与几何事实
矛盾。期望矩阵只有 ov/in/out 三档，表达不了"对齐+偏移"。原版 scene.json
（手工 build）从不是 fidelity 的服务对象（缺 meta.layout.mode），所以从未
暴露；keyframe 摄取场景必跑 fidelity，缺口现形。

**裁定**：expectedMatrix 对带 `offset` 的 aligned 断言 `"*"`（不断言），
无 offset 的 aligned 维持 `ov`。几何忠实性由 fidelity 的 order/centerDelta
对源几何（pinned bbox）校验兜住——keyframe 模式下构图事实源是摄取几何，
关系声明是语义注解，两者冲突时以几何为准。bench 与 skill demos 无
aligned+offset 实例（已全量 grep），`npm run check` 46/46 闸门零影响。
