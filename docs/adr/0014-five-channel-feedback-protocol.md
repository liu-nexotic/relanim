# ADR-0014: 五通道反馈协议 —— 统一出口、token 估算器与硬上限强制

- 状态：**accepted**
- 日期：2026-10-17
- 会话：`ranim-04`（父 `ui-01`）
- 模型：`deepseek/deepseek-flash`
- 相关：`docs/design.md` §5.1（五通道 + Token 预算）、`AGENTS.md` §2.5、`docs/roadmap.md` 阶段 4

## 背景

`design.md` §5.1 定了五个反馈通道与各自的 token 上限，`AGENTS.md` §2.5 把它列为**硬约束**，
但到 T-018 为止：

1. 只有「布局快照」(`layout.summary()`) 与「时间轴审计」(`timeline.audit()`) 两个通道有实现，
   且**各自为政**——调用方要自己拼、自己判断正常/异常，没有统一出口。
2. 另外三个通道（编译诊断 / 断言验证 / 差异协议）**完全空缺**。
3. **没有任何地方真正测过 token**。预算写在文档里却无法验收 ——「没有计量，预算就是空话」。
4. 已有的 `scripts/*-verify.mjs` 面向**开发者/CI**，输出可以啰嗦（`timeline-verify` ~248 tok）。
   把它们当"通道"交付是**类别错误**：通道面向**模型**，必须极简。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A. 各层各自输出，模型自己拼 | 改动小 | 没有统一出口，预算无法集中强制；五通道口径不一致 |
| B. 统一出口 `packages/feedback`，复用上游不重造 | 集中预算强制 + 计量可测 | 需要新建一层 |
| C. 直接改 `scripts/*-verify.mjs` 让它们变简 | 少写代码 | **破坏 CI 闸门的信息量**；且面向对象错位（开发者 ≠ 模型） |

## 决定

**选 B。** 新建 `packages/feedback/**` 作为**唯一**反馈出口，并落下四条纪律：

### 1. 统一出口 `verify(scene, timeline, opts)` → 五通道

```js
const r = verify(scene, timeline);                          // 汇总，正常态一行
const r = verify(scene, timeline, { previousScene: prev }); // 附加差异协议
const r = verify(scene, timeline, { verbose: true });       // 逃生口：不受预算约束
```

`r.channels[]` 每项 = `{ id, ok, text, tokens, budget, capped }`。**沉默即正确**：
正常态整体输出 `ok Ne`（实测 ≈3 tok）；只有异常通道才展开，前缀 `C/L/T/K/D`。

### 2. token 估算器（零依赖、可复现）

不引入 tiktoken/BPE。`packages/feedback/src/tokens.mjs` 用确定性字符类估算：

| 字符类 | token |
|:---|:---|
| CJK / 全角（含 ①②③） | 1 / 字 |
| 每段非空白 ASCII 连续串 | `max(1, ceil(len/4))` |
| 空白 | 0（仅分隔） |

依据：主流 BPE 对英文 ≈4 字符/token、对 CJK ≈1 字/token。**有意偏保守（宁可高估）**，
以免通道悄悄超预算。实测值由 `scripts/feedback-meter.mjs` 打印，任何人可复核。

### 3. 硬上限强制 + `--verbose` 逃生口

每通道按 `BUDGET`（= `design.md` §5.1）截断：超限**自动摘要**（逐字符剪到预算内 + `…`），
`capped` 标记为真。`verbose: true` 时**完全绕过**截断（逃生口不受预算约束，供人调试）。

### 4. 复用，不重造

| 通道 | 实现来源（**只读复用**） |
|:---|:---|
| 编译诊断 | `docs/schema/*.json` 的枚举（与 `verify-dsl.mjs` 同源）+ `timeline` 的 `EASING_NAMES` |
| 布局快照 | `layout.summary()` + `matrixFromBoxes` / `expectedMatrix` / `acceptedCodes` |
| 时间轴审计 | `timeline.audit()`（薄封装） |
| 断言验证 | `layout.diagnostics.checks`（布局层已评估，本层只做**实体定位**） |
| 差异协议 | 见 ADR-0015 |

### 5. 诊断必须点名实体

异常态**一律**定位到具体实体 / 实体对（如 `chip-1/chip-2 期望 L 实际 O`），
不出现泛泛的 `error`。关系 id 在编译诊断里降为**附注**，主键是实体 id。

## 理由

- **预算必须可执行**。测不到的约束等于没有约束；计量仪表让"正常态 < 100 tok"成为 CI 断言。
- **面向对象不同就应分文件**。verify 脚本的啰嗦是**故意的**（回归闸门要尽可能多信息），
  通道的极简也是**故意的**（模型上下文是稀缺资源）。二者混在一起会同时破坏两边。
- **逃生口是必需的安全阀**。硬截断可能切掉关键信息；调试时用 `--verbose`，
  但**默认路径永远受预算约束**，避免"顺手放宽预算"这种慢性腐化。

## 后果

- 正面：五通道齐全、口径统一、预算实测（正常态合计 **10 tok** < 100）；
  20 个注入故障全部定位到实体（`scripts/feedback-faults.mjs` → `FAULTS OK 20/20`）。
- 负面 / 需接受的代价：
  - token 估算是**近似值**，与真实 tokenizer 有偏差（已选择偏保守方向）。
  - 「差异协议」是唯一正常态也带 payload 的通道 —— **这不是例外处理，是该通道的功能本身**：
    它的产出就是补丁。无差异时仍遵守「沉默即正确」（实测 **1 tok**）；
    有差异时输出补丁（实测 **19 tok** / 上限 30）。
    （`ui-01` 澄清 2026-10-16：**不改决策**，只把措辞写准，避免后来者误读成 hack。）
- 后续需要做的事：
  - 若将来接入真实 tokenizer，只需替换 `countTokens`，其余不变。
  - 阶段 5（Agent Skill 封装）应直接消费 `verify()` 的输出，不要另起一套。

## 回滚

删除 `packages/feedback/**` 与两个 `scripts/feedback-*.mjs`，从 `package.json` 的 `check`
去掉对应两道闸门即可；上游 `layout` / `timeline` / `render` **零改动**，回滚成本极小。
