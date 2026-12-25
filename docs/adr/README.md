# 架构决策记录 (ADR)

> **一条 ADR 被接受后即默认生效，后续会话不得默默推翻。**
> 要改就新开一条，并在新 ADR 里写明 `supersedes ADR-NNNN`，同时把旧的那条
> 状态改成 `superseded by ADR-XXXX`。

## 为什么

同一份代码会被不同模型、不同对话接手。**没有文字记录的决定等于没做决定** ——
下一个模型会凭直觉重新选一次，然后两套方案在代码里打架。

## 什么时候必须写

| 必须写 | 不用写 |
|:---|:---|
| 库/工具选型（Kiwi vs cassowary） | 变量命名 |
| 数据格式（JSON vs YAML） | 局部的实现细节 |
| 分层边界（什么放布局层，什么放时间轴层） | 一次性的调试代码 |
| 引入随机性 / 破坏确定性 | 纯样式调整 |
| 破坏向后兼容的改动 | 加测试 |
| 推翻已有 ADR | |

## 状态

`proposed` · `accepted` · `rejected` · `superseded by ADR-XXXX`

## 编号

`NNNN-短横线小写标题.md`，四位补零，只增不改。

## 模板

```markdown
# ADR-NNNN: <决策标题>

- 状态：proposed | accepted | rejected
- 日期：YYYY-MM-DD
- 会话：<conv-id>
- 模型：<provider>/<model-id>
- 取代：ADR-XXXX（如有）

## 背景
是什么问题逼迫我们必须做这个决定？不要写泛泛而谈的"为了更好的架构"。

## 候选方案
| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A | | |
| B | | |

## 决定
选哪个，一句话说清。

## 理由
为什么是它而不是别的。要能被后来者用来判断"这个决定在今天还成立吗"。

## 后果
- 正面：
- 负面 / 需要接受的代价：
- 后续需要做的事：

## 回滚
如果这个决定错了，怎么退回去？成本多大？
```

---

## 索引

| 编号 | 标题 | 状态 | 日期 |
|:---|:---|:---|:---|
| [0001](0001-project-name-and-storage.md) | 项目命名、存储位置与协作规范 | accepted | 2026-10-16 |
| [0002](0002-local-model-strategy.md) | 本地模型策略：用现成模型，放弃自训练 | accepted | 2026-10-16 |
| [0003](0003-dsl-and-animtoon.md) | DSL 自研，AnimTOON 作为导出后端 | accepted | 2026-10-16 |
| [0004](0004-dsl-json-format.md) | DSL 数据格式选用 JSON（+ JSON Patch 迭代） | accepted | 2026-10-16 |
| [0005](0005-relation-primitives.md) | 关系原语收敛为 9 个参数化原语 | accepted | 2026-10-16 |
| [0006](0006-timeline-representation.md) | 时间轴：动作 + 关键帧 + 缓动 → 纯函数 `sample(t)` | accepted | 2026-10-16 |
| [0007](0007-constraint-solver.md) | 约束求解器选型 —— kiwi.js（Cassowary 增量单纯形） | accepted | 2026-10-16 |
| [0008](0008-render-backend.md) | 渲染主后端 —— SVG + 单文件 HTML 内联打包 | accepted | 2026-10-17 |
| [0009](0009-language-and-module-format.md) | 语言与模块格式 —— 纯 ESM JavaScript（零构建） | accepted | 2026-10-16 |
| [0010](0010-spec-tensions-resolution.md) | 规格张力澄清（原语析取性 / 检查口径 / 规模上限） | accepted | 2026-10-16 |
| [0011](0011-crowding-policy.md) | 拥挤控制只保留 `scale`，`wrap`/`drop` 明确不做 | accepted | 2026-10-16 |
| [0012](0012-timeline-semantics.md) | 时间轴分段表示、通道合并与动作语义细则 | accepted | 2026-10-16 |
| [0013](0013-hidden-semantics.md) | `hidden` 语义收窄为「锚点实体」，可见性归时间轴 | accepted | 2026-10-16 |
| [0014](0014-five-channel-feedback-protocol.md) | 五通道反馈协议 —— 统一出口、token 估算器与硬上限强制 | accepted | 2026-10-17 |
| [0015](0015-diff-protocol-and-equivalence.md) | 差异协议 —— JSON Patch 增量 + 可执行的等价性判据 | accepted | 2026-10-17 |
| [0017](0017-diff-channel-must-stay-usable.md) | D 通道超预算时不得退化为叙述（改为指针形式） | accepted | 2026-10-17 |
| [0016](0016-agent-skill-packaging.md) | Agent Skill 封装 —— 渐进式披露、模板起步、软链部署与端到端 token 口径 | accepted | 2026-10-17 |
| [0018](0018-local-model-adapter-and-fallback.md) | 本地模型适配层 —— 片段化提示、后处理与无感回退 | accepted | 2026-10-17 |
| [0019](0019-export-backend-ffmpeg-svg.md) | 导出后端 = 系统 ffmpeg 直吃 SVG（不引入浏览器截图链路） | accepted | 2026-10-17 |
| [0020](0020-scene-regression-snapshots.md) | 场景级回归快照 —— 一个 digest 守整条链，基准是只读的 | accepted | 2026-10-17 |

> **2026-10-17, ranim-08（阶段 7）**：新增 **0019**（导出 = ffmpeg 直吃 SVG）与
> **0020**（场景级回归快照）。要记住的两条：① **导出不经过浏览器** —— SVG 帧是渲染层的纯函数
> 输出，`librsvg` 直接解就能出像素；浏览器只负责证明"它真的画出来了"（`render-verify`），
> 不负责给用户出片。前置条件（ffmpeg 带 librsvg）不满足时 `exportVideo()` **明确报错**，
> `relanim export --doctor` 一条命令自检。② **回归快照是场景级的**：
> 35 个场景 × 5 帧（布局坐标 + 关系矩阵 + 时间轴审计 + 每帧 SVG + 五通道反馈）
> 合成一个 digest，基准 `scripts/snapshots/scenes.json` **只读**（必须是 git 跟踪的），
> 只有 `npm run regression:verify -- --update` 能改，且必须在 `PROGRESS.md` 解释原因。

> **2026-10-17, ranim-07（阶段 6 引擎侧）**：新增 **0018**（本地模型适配层）。
> 三条要记住的结论：① 让模型**只出一个精简片段**，页面外壳由引擎给 ——
> 比"放大预算"或"强制补闭合"都便宜（119–320 tok / 1.3–2.3 s，且标签天然闭合）；
> ② `via:local` 的**任何失败都回退**，回退产物与 `via:engine`（及 `compile` CLI）**逐字节相同**，
> 退出码仍为 0 —— 这就是"模型不在确定性核心链路上"的可机械验证形式；
> ③ 闸门 `npm run local:verify` **刻意不进 `npm run check`**（`check` 保持与网络/服务解耦），
> 端到端与延迟实测数字见 `packages/local/README.md`。

> **2026-10-17, ranim-05（阶段 5）**：新增 **0016**（技能包封装 + 端到端 token 计量**口径**）。
> 三条要记住的结论：① 元数据 ≤100 tok、`SKILL.md` 主体 ≤500 行/≤5000 tok，由
> `npm run skill:verify` 强制；② **OpenCode 的技能发现跟随符号链接**（与坑 ⑧ 的插件相反），
> 所以部署用 `skill/sync.sh` 软链、无需复制；③ 端到端 token 口径**预注册**在 0016 §6
> （内容载荷 + 五通道反馈；叙述/命令/上下文读取另列），两次陌生会话实测 157 / 175 tok。

> **0008 / 0012 落地说明（2026-10-17, ranim-03）**：阶段 3（时间轴 + 渲染 + 端到端）
> 把索引里 0008 的 `proposed` 占位填成 accepted（渲染主后端 = SVG）；
> 时间轴实现中所有"ADR-0006 留白"的取舍另开 0012，**不取代 0006**。
> 同时修掉索引里重复出现的 0009 行（原先是 0009 出现两次，且第二次排序错位）。
>
> **2026-10-17, ranim-04 补修**：索引里 0012 曾被重复登记两行（第二行日期 10-17、
> 标题加了「（细化 ADR-0006）」），已删去重复行 —— ADR 正文只有一份，
> 索引只应有一行。新增 0014 / 0015（阶段 4 五通道反馈）。

> **0009 的编号来历（2026-10-16, ranim-02）**：T-007 的派单要求"若在语言与模块格式上
> 做了取舍，也落一条 ADR"，而 0008 已被「渲染主后端」占位，故顺延为 0009。
> 0008 仍为 proposed 占位，未被占用。

> **编号变动说明（2026-10-16, ranim-01）**：本表原先把 0004/0005/0006 预留给
> "约束求解器 / 渲染主后端 / 时间轴表示"三条 proposed 占位。任务要求本次
> 交付的三条 ADR 从 **0004** 起编号，故：
> - `0006` 正好就是"时间轴表示"，直接落位；
> - 尚未书写的"约束求解器选型""渲染主后端"两条占位**顺延为 0007 / 0008**（仍 proposed）；
> - 上述顺延只动占位、不动任何已写文件；若 `ui-01` 不认可此编号，请在
>   `PROGRESS.md` 提出，由前台统一改。

> **`ui-01` 批复（2026-10-16，已核准）**：编号方案**认可，无需回退**。
> 理由：`proposed` 占位本就未落文件、未被任何地方引用，顺延零成本；
> 且「0006 = 时间轴表示」与原预留**恰好一致**，语义未漂移。
> 后续 T-007 布局层请直接使用 **ADR-0007（约束求解器选型）**。
| [0021](0021-phase7-second-half.md) | 阶段 7 另一半：L0–L4 已隐式满足，缓存/失败记忆不做 | accepted | 2026-10-17 |
| [0022](0022-render-geometry-and-stroke.md) | 渲染层两处修复：竖直 `line` 的几何 + 形状实体透传 `stroke` | accepted | 2026-10-17 |
| [0023](0023-vlm-render-verification.md) | VLM 渲染验收：模型只做感知，判定留给确定性代码 | accepted | 2026-12-06 |
| [0024](0024-defaults-single-source-of-truth.md) | 默认值单一事实源（代码） + schema `default` 镜像 + 双向闸门 | accepted | 2026-12-06 |
| [0025](0025-declared-keys-must-be-consumed.md) | 每个声明的键要么生效、要么从 DSL 消失（`min_overlap` 实现 / `morph` 收窄 / `image.src` 实现 + 第 18 道闸门） | accepted | 2026-12-06 |
| [0026](0026-vlm-backend-pluggable.md) | VLM 后端可插拔：无隐式默认端点，`managed` 仅限本机，skill 与模型解耦 | accepted | 2026-12-06 |
| [0027](0027-vlm-local-lifecycle.md) | VLM 本地生命周期：显式 `localStart` + 服务端闲置 120s 退出 | accepted | 2026-12-06 |
| [0028](0028-connects-relation.md) | `connects`：跨实体端口级连线（第 10 个关系原语） | accepted | 2026-12-07 |
| [0029](0029-svg2scene-import.md) | `svg2scene`：手写 SVG 注解导入（只映射声明，不猜坐标） | accepted | 2026-12-07 |
| [0030](0030-storyboard-ingestion-pinned-layout.md) | storyboard 精确摄取与 pinned 布局（L4-A；文字精确契约；零坐标豁免） | accepted | 2026-12-07 |
| [0031](0031-geometric-fidelity-metric.md) | 几何级保真度口径（align/order/centerDelta；非像素） | accepted | 2026-12-07 |
| [0032](0032-source-coverage.md) | 源覆盖率：未注解可见图形必须显式豁免（coverage；data-decor） | accepted | 2026-12-07 |
| [0033](0033-entity-limit-24.md) | 实体上限 12→24（手绘导入实体数由源图决定；类型词典 ≤12 种不变） | accepted | 2026-12-07 |
| [0034](0034-design-system-upgrade.md) | 视觉设计系统升级（Route A：主题直通、1080p 字号、表面变体与工程图元） | accepted | 2026-12-07 |
| [0035](0035-image-ratio.md) | image 实体声明式宽高比 `content.ratio` | accepted | 2026-12-07 |
| [0036](0036-keyframe-first-pipeline.md) | keyframe-first 分镜流水线：关键帧起草模式 + 量出回填豁免（对 ADR-0030 模式内豁免） | accepted | 2026-12-07 |
| [0037](0037-text-width-weight-estimation.md) | 纯文字与 badge 估宽按字符类别与字重分档（T-053） | accepted | 2026-12-25 |

> **2026-10-17, ranim-09（真实使用测试的缺陷修复）**：新增 **0022**。
> 三条要记住的：① `line` 的几何**由 `content.orientation` 决定**（竖直 = 沿 y 走满 h）；
> ② `stroke` 是 `references/entity-catalog.md` 的**通用 style 键**，
> `circle`/`polygon`/`badge` 必须透传 —— 但**只在场景声明时才出属性**，
> 这样"修 bug"不会改动任何既有产物（方案 A 会让 307 条回归快照全红，那就不是修 bug 了）；
> ③ 覆盖维度从"关系原语"补到"**实体类型**"：`scripts/render-types.mjs` 把 12 种类型逐一断言
> （含 `circle`/`polygon`/`badge`/`line` 的"只有 stroke、无 fill"用例 + 2 条负向对照），
> 并且**从 schema 枚举反查漏测**——闭集扩容会让闸门先红。
> 起因是「鹈鹕骑自行车」实测：两个 bug 的代码路径在 15 道闸门 + 307 条快照里 **0 覆盖**，
> 证据见 `docs/sessions/e2e-pelican-findings.md`。
