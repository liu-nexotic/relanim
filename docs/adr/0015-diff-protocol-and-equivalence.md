# ADR-0015: 差异协议 —— JSON Patch 增量 + 可执行的等价性判据

- 状态：**accepted**
- 日期：2026-10-17
- 会话：`ranim-04`（父 `ui-01`）
- 模型：`deepseek/deepseek-flash`
- 细化：ADR-0004（DSL 用 JSON + JSON Patch 迭代）
- 相关：`docs/design.md` §5.3、§5.1（差异协议 ≤30 / ≤50 tok）

## 背景

`design.md` §5.3 要求「迭代时只输出 **JSON Patch（RFC 6902）**，不重写完整 DSL」，
`AGENTS.md` §2.5 给它定的预算是 **正常 ≤30 tok / 异常 ≤50 tok**。到 T-020 为止**完全未实现**。

增量补丁只有在满足一条硬性质时才敢用：

> **补丁应用后重编译 == 把整套 DSL 重写一遍后重编译。**

如果这条不成立，模型拿到的"省 token 的增量"就是**不可复现**的，等于埋雷。
所以本决策的核心不是"怎么写 diff"，而是**"怎么证明 diff 是对的"**。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| A. 让模型自己吐 JSON Patch，引擎只应用 | 省事 | 模型可能吐错；无法证明等价；不定位失败点 |
| B. 引擎侧生成补丁（`jsonPatch`）+ 引擎侧应用（`applyPatch`）+ **等价性签名**验证 | 可证明、可回归、可定位 | 需要实现 RFC 6902 子集与签名 |
| C. 用第三方 jsonpatch 库 | 少写代码 | 破坏"零依赖优先"（ADR-0007 起只加了一个 `kiwi.js`） |

## 决定

**选 B，零依赖自实现。** 具体：

### 1. 生成与应用都自实现（RFC 6902 / 6901 子集）

`packages/feedback/src/diff.mjs`：

- `jsonPatch(a, b)` —— 递归 diff，产出 `add / remove / replace`；
  对象键顺序稳定、数组按「公共前缀逐元素 + 尾部增删」处理 → **确定性**。
- `applyPatch(doc, ops)` —— 支持 `add / remove / replace / move / copy / test`，
  原地修改 `doc` 的深拷贝后返回；失败抛错并**带上出错的 op 下标**。

### 2. 等价性判据 = 五关

`scripts/diff-verify.mjs` 对每个用例断言：

| # | 判据 | 含义 |
|:--|:---|:---|
| ① | 产出 RFC 6902 补丁数组 | 格式正确 |
| ② | `applyPatch(old, patch)` **深等于** `new` | 补丁可逆 |
| ③ | `JSON.stringify(应用结果) === JSON.stringify(new)` | 序列化逐字节 |
| ④ | `signature(应用后) === signature(new)` | **重编译逐字节** |
| ⑤ | 差异通道 token ≤ 异常预算 | 预算内 |

`signature()`（`packages/feedback/src/equivalence.mjs`）把
**坐标 + 关系矩阵 + 时间轴通道段** 一起串成 JSON 字符串再做逐字节比较。
依据：布局层与时间轴层均为**确定性纯函数**（ADR-0007 / ADR-0012），
故"输入 JSON 相等 ⇒ 编译产物逐字节相等"——本判据把它做成可执行断言。

### 3. 必须带负向对照

闸门里固定三个负向对照：**篡改补丁值 / 换对比场景 / 删实体**。
它们**必须让闸门变红**，否则闸门是假的（跑得绿不等于测得准）。

### 4. 补丁过大 = 异常

差异通道的正常预算是 30 tok。若补丁本身超过 30 tok，判为**异常**并输出摘要
（`补丁过大(NNtok): K ops: op path, …`，≤50 tok）。这是**刻意的**：
它在告诉模型"这次改动太大，应该拆成几次增量"，而不是纵容一次性大改。

## 理由

- **等价性必须可执行**。写一句"结果应该一致"是没用的；逐字节比较能在 CI 里挡住任何
  "悄悄让两条路径分叉"的改动。
- **零依赖**。RFC 6902 子集约 120 行，不值得为它引入依赖树（也避免供应链与版本漂移）。
- **失败必须定位**。`applyPatch` 的报错带 op 下标 + JSON Pointer，模型据此就知道哪条改动错了。

## 后果

- 正面：
  - 差异协议落地并有可执行证明：`scripts/diff-verify.mjs` → `DIFF OK 14/14`（含 3 个负向对照）。
  - 覆盖 scene 增量（9 个）与 timeline 增量（2 个）两类。
  - `packages/cli/bin/compile.mjs --feedback --prev <prev.json>` 直接把补丁交给模型。
- 负面 / 需接受的代价：
  - `jsonPatch` 对数组用"公共前缀 + 尾部增删"，**不是最小编辑**：在数组中间插入会导致其后
    元素逐个 replace。对本项目的 DSL（relations/entities/tracks 多是尾部追加）影响很小；
    若将来出现大量中间插入，需要引入 LCS/Myers 算法（另开 ADR）。
  - `move/copy` 只在 `applyPatch` 支持，`jsonPatch` 只产出 add/remove/replace。
- 后续需要做的事：
  - 阶段 5（Skill）应把"用 `--prev` 出补丁"写成模型的标准迭代流程。

## 回滚

删除 `packages/feedback/src/diff.mjs`、`equivalence.mjs` 的导出与
`scripts/diff-verify.mjs`，从 `check` 去掉该闸门即可。上游各层零改动。
