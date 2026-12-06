# ADR-0016: Agent Skill 封装 —— 渐进式披露、模板起步、软链部署与端到端 token 口径

- 状态：**accepted**
- 日期：2026-10-17
- 会话：`ranim-05`（父 `ui-01`）
- 模型：`deepseek/deepseek-flash`
- 相关：`docs/roadmap.md` 阶段 5、`docs/design.md` §1/§5、ADR-0014（五通道反馈）、ADR-0015（差异协议）

## 背景

阶段 0–4 的成果（DSL / 布局 / 时间轴 / 渲染 / 五通道反馈）此前只对本仓库的会话可用：
要读懂它得先读 `AGENTS.md` + `docs/design.md` + 三份词典 + schema，**没有任何"外部 Agent 直接可用"的入口**。
`roadmap.md` 阶段 5 的验收是：**陌生 Agent 仅凭 `SKILL.md` 完成 3 场景动画，端到端总 token 落在 80–200**。

要解决的问题：

1. **上下文成本**：把规格全塞进一个文件 → 每次对话都付一遍；且很容易变成"第二份会漂移的规格"。
2. **生成成本**：让模型手写完整 `scene.json`（含 `version`/`canvas`/`id`/`easing` 等机械字段）≈ 200 tok/场景。
3. **代际腐化**：技能文档与 `docs/schema/*.json` 的枚举会各自漂移（历史教训：`left_of`/`evenly_spaced` 这类已被合并的名字回流）。
4. **口径可争议**："端到端总 token 80–200"没定义计量口径 → 谁都能挑一个好看的数。

## 决定

### 1. 渐进式披露：`SKILL.md` 只放工作流与路由，细节一律推 `references/`

| 层 | 内容 | 硬上限 |
|:---|:---|:---|
| 元数据（frontmatter） | `name` + `description`（TRIGGER / DO-NOT-TRIGGER） | **≤100 tok**（实测 79） |
| `SKILL.md` 主体 | 六步工作流 / 三条硬规则 / 命令速查 / 反模式 / 路由表 | **≤500 行 且 ≤5000 tok**（实测 97 行 / 1445 tok） |
| `references/*.md` | 场景 / 关系 / 动作 / 反馈排错 / 资产与省 token 改法 | 按需读，**不进 SKILL.md** |
| `scripts/relanim.mjs` | 统一 CLI | 零依赖 |
| `assets/` | 4 模板 + 3 转场 + 3 主题 | 全部可编译 |
| `demos/` | 5 个能力各一个最小可跑示例 + `expect.txt` | 逐字断言 |

**判据**：宿主默认只加载元数据；模型只在需要时读某一份 reference。SKILL.md 里**不得**出现
references 已有的词表、参数表、示例块（`scripts/skill-verify.mjs` 用"行数/token/词表完备**双向**"把它钉住）。

### 2. 起步靠模板，不靠手写：把"机械字段"下沉到引擎

`relanim new <dir> --template stack|compare|flow|stat [--theme N] [--transition X]`
生成**开箱可编译**的场景目录；模型只写**内容差异**（文字、关系、动作）。

理由：这正是本项目的立项目的（`design.md` §1「把海量重复的代码合成下沉到确定性计算」）。
模型的成本必须落在**决策**上，不能落在 `"version": "0.1"` 上。

### 3. 反馈不另起一套：CLI 直接打印 `verify()`

`relanim verify` 的 stdout 就是 `packages/feedback.verify().text`（ADR-0014）。
技能**没有**自己的反馈格式、没有自己的 token 估算器 —— 复用是硬要求，否则两份口径必然漂移。

### 4. 迭代走 JSON Patch

给了 `--prev` 就只回补丁；`relanim patch <dir> --patch p.json` 落盘（复用 ADR-0015 的 RFC 6902 子集）。
技能文档明确禁止"报错就重写整个文件"。

### 5. 部署用**软链**（有实测依据）

```bash
skill/sync.sh          # ln -s <repo>/skill ~/.config/opencode/skills/relanim
                       # + 写一个 ~/.local/bin/relanim 转发命令
```

**实测**（`ranim-05`，2026-10-17）：删掉软链 → 新会话的技能列表里 `relanim` 消失；
重新 `ln -s` → 新会话的技能列表里 `relanim` 回来。

> 与 ADR 之前的经验**相反**：OpenCode **插件**发现不跟随符号链接
> （`私有交接记录` §4 坑 ⑧，`quota-guard/sync.sh` 因此必须复制）。
> **技能跟随**。所以本技能不需要复制、不需要同步脚本的 `copy` 模式
> （仍保留 `./sync.sh copy` 作为"若某宿主不跟随"的退路）。

### 6. 端到端 token 口径**预注册**（这才是 80–200 的定义）

```
E2E = Σ countTokens(模型写出的内容载荷)  +  Σ countTokens(引擎五通道反馈)
```

| 计入 | 定义 |
|:---|:---|
| **内容载荷** | `write` / `edit` 工具里模型**真正写出的新字节**（scene.json / timeline.json 的增量）。用 `relanim new` 拿到的模板内容**不计**（引擎产物） |
| **五通道反馈** | 引擎回答里的**协议行**：`ok Ne` · `C:` · `L:` · `T:` · `K:` · `D:` · `html …` |

| 不计入（但**如实打印**） | 为什么 |
|:---|:---|
| 模型自己的叙述、命令行字符串、`doctor/templates/ls` 等操作性输出 | 由宿主与模型风格决定，与引擎协议无关 |
| 模型读 SKILL.md / references 的上下文 | 渐进式披露的固定成本（一次性），与场景数无关；且它是**输入**不是产出 |

计量工具：`node scripts/skill-e2e.mjs`（真起陌生会话；`--replay` 可对历史 transcript 复算口径）。
估算器复用 `packages/feedback/src/tokens.mjs`（ADR-0014），**不新写一个**。

## 理由

- **上限必须有门禁**：`SKILL.md` 的 500 行 / 5000 tok 与元数据 100 tok 由 `npm run skill:verify` 强制，
  超了直接红 —— 否则"渐进式披露"会在几次改动后悄悄退化成"把规格抄一遍"。
- **词表必须双向绑定**：闸门断言 `docs/schema/*.json` 的**每个枚举值**都出现在技能文档里（不许漏词），
  同时禁止 ADR-0005/0006 已合并掉的名字回流。这是"规格只有一个真源"的唯一机械保证。
- **口径必须先说死再生效**：`ranim-05` 先写下口径，再去跑陌生会话；两次独立运行分别得
  **157 tok**（`opencode/deepseek-v4.1-flash-free`）与 **175 tok**（`opencode/mimo-v2.6-flash-free`），
  都在区间内。若先跑再挑口径，这个数字就没有证明力。

## 后果

- 正面：
  - 陌生会话**自主**走完 `skill → doctor → templates → new×3 → edit → verify → compile → 自检`，
    3/3 场景 `verify=ok` 且编译出 30.8–33.1KB 单文件 HTML，**全程无人工干预**（证据见
    `私有会话记录/ranim-05-e2e-evidence.md`）。
  - 技能包自身有 31 条机械断言（`SKILL OK 31/31`），已进 `npm run check`（第 13 道闸门）。
  - 仓库即唯一真源，无"部署目录漂移"问题。
- 负面 / 需接受的代价：
  - **E2E 口径排除了叙述与命令**。这是刻意的：那些量随模型话多话少而变，不随引擎协议变；
    但因此 **157 tok ≠ 这次会话的真实账单**（真实 API output 约 1.8k tok，含叙述与格式开销）。
    两者都在脚本输出里**同时打印**，不藏。
  - **模板起步**意味着"从零手写"更贵（≈700–950 tok / 3 场景）。技能文档把模板路径写死为默认做法；
    真正需要全新构图时才手写。
  - 免费模型可用性会影响这条验收：本次实测 `opencode/glm-5.3-flash-free` 与
    `opencode/nemotron-3.5-lightning-free` **返回空输出**（provider 侧问题，与技能无关），
    故换 `mimo-v2.6-flash-free` 才拿到第二次独立复现。这条验收**依赖外部 provider**，
    不能进 `npm run check`（所以 `skill:e2e` 单列，`skill:verify` 才进 check）。
  - `D:`（差异协议）的 30 tok 预算对**中文文本编辑**偏紧 —— 两处中文 `replace` 就可能判"补丁过大"
    （实测 37 tok）。这是 ADR-0015/`AGENTS.md` §2.5 的既有预算，本次**只报告不改**：
    技能文档给的绕法是"只想看几何/断言健康度时不要给 `--prev`"。
  - 渲染层的 `<style>` 里 `color-scheme` 固定写死 `dark`（`packages/render/src/html.mjs`）。
    浅色主题（`paper-light` / `mono-print`）下只影响浏览器原生控件配色，不影响 SVG 画面。
    上游只读，**只报告**。

## 回滚

`rm -rf skill/ scripts/skill-verify.mjs scripts/skill-e2e.mjs`，从 `package.json` 的 `check`
去掉 `skill:verify`，`./skill/sync.sh remove` 撤掉软链与命令。
上游 `packages/**`（除只读 import）**零改动**，回滚成本极小。
