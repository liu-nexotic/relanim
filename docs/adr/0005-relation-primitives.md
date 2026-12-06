# ADR-0005: 关系原语收敛为 9 个参数化原语

- 状态：accepted
- 日期：2026-10-16
- 会话：ranim-01
- 模型：deepseek/deepseek-v4-flash
- 取代：—

## 背景

布局层要回答"**在哪里**"，但模型不能有坐标（`docs/design.md` §3）。它能给的只有
**实体之间的关系**。问题在于：关系原语要多细？

- 太细：`left_of / right_of / above / below / centered_on / centered_in / align_left /
  align_center / evenly_spaced / between / inside / contains / overlaps / radial / …`
  一二十个动词，模型每次都要"选一个"，选择和 token 成本都上去了。
- 太粗：只给一个"通用线性约束"，等于把求解器语法暴露给模型，违背"模型只出关系"。

约束：**原语总数 ≤ 10**（`docs/roadmap.md` 阶段 1），且必须覆盖
水平/垂直相对、包含、居中、对齐、分布、重叠六类语义。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A. 每个语义一个原语（~20 个） | 名字直白 | 超上限；同义泛滥；模型选择空间大、token 高 |
| **B. 少数原语 + 参数化（9 个）** | 覆盖全部六类语义；选择空间小；翻译到 Kiwi 可机械化 | 参数语义要记；个别原语承担多重职责 |
| C. 直接输出线性约束 | 表达力无限 | 暴露求解器；破坏"模型只出关系"；token 高 |

## 决定

采用 **B**：冻结 **9 个参数化原语** —— `relative_to` · `inside` · `centered` ·
`aligned` · `distributed` · `overlaps` · `sized_like` · `radial` · `on_path`。

**合并了哪些（同义项收敛）**：

| 被合并 | 归入 | 方式 |
|:---|:---|:---|
| `left_of` `right_of` `above` `below` | `relative_to` | `params.direction` |
| `contains` | `inside` | 交换主客 |
| `centered_on` `centered_in` | `centered` | 有 `target` / 用 `region` |
| `align_left` `align_center` `align_top` … | `aligned` | `params.edge` |
| `evenly_spaced` `between` | `distributed` | `params.mode = even / between` |
| 极坐标/环绕（新语义） | `radial` | `angle` + `distance` |
| 沿路径 | `on_path` | `at` ∈ [0,1] |
| 尺寸比照 | `sized_like` | `dimension` + `scale` |

## 理由

1. **覆盖完整**：六类语义逐一对上（见 `references/relation-primitives.md` 清单）。
2. **9 ≤ 10**：留 1 个空位给阶段 2 实测后可能需要补的语义，不一次性占满。
3. **参数化优于同名**：`relative_to(direction: left|right|above|below)` 让模型学
   "一个动词 + 一个方向枚举"，比记四个动词更省 token、更少歧义。
4. **可机械化翻译**：每个原语都能确定性地展开为若干线性约束（Cassowary/Kiwi 形式），
   不依赖启发式——这是布局层"字节级确定性"（`AGENTS.md` §2.4）的前提。
5. **强度分层挂在原语上**：`required/strong/medium/weak` 是原语字段而非新原语，
   冲突可解（`design.md` §3.1）不需要增加动词数量。

> `radial` 与 `on_path` 是**新增**的：前者支撑"环绕/极坐标"布局（bench-02），
> 后者支撑"沿曲线/两点之间"（连线、轨迹）。二者若不合并进来，
> 就得用多条 `relative_to` 拼近似，既啰嗦又不精确。

## 后果

- 正面：模型的选择空间被压到 9 个动词；Schema 枚举固定；冲突诊断只看 `required`。
- 负面 / 需要接受的代价：`centered` / `distributed` 各自承担两种语义（靠参数区分），
  文档与报错信息必须把参数讲清；`sized_like` 是尺寸关系而非位置关系，
  语义纯度略降但实用性强。
- 后续需要做的事：阶段 2 实测"表达力是否够"（风险 R1）。若发现某类布局无法表达，
  **新增原语走新 ADR**，而不是偷偷扩参数。

## 回滚

原语集合一旦被基准场景与 Schema 依赖，改动即有成本。回滚方式：
新增 ADR 声明 `supersedes ADR-0005`，同步改
`docs/schema/scene.schema.json` 的 `relation.primitive` 枚举、
三份 `references/*.md`、以及 `scripts/verify-dsl.mjs` 的同步检查。
由于原语是**译前 IR**，不涉及渲染代码，回滚成本可控。
