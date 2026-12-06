# ADR-0009: 语言与模块格式 —— 纯 ESM JavaScript（零构建）

- 状态：accepted
- 日期：2026-10-16
- 会话：ranim-02
- 模型：deepseek/deepseek-flash
- 取代：无
- 编号说明：`0008` 已被 `docs/adr/README.md` 预留给「渲染主后端」，故本条顺延为 0009。

## 背景

阶段 2（布局层）要开始往 `packages/**` 写真正的代码，而仓库此前**没有任何构建链**
（只有两个零依赖 `.mjs` 脚本：`scripts/verify-dsl.mjs`）。第一行业务代码落下去之前
必须定死：用什么语言写、产物是什么、怎么跑、谁来保证类型正确。

这个决定会被后面四层（布局 / 时间轴 / 渲染 / CLI）全部继承，改起来是全局的，
所以必须落 ADR。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| **纯 ESM JavaScript（`.mjs`）** | 零构建、零工具链；`node v22.16` 直接跑；与既有 `scripts/verify-dsl.mjs` 完全一致；调试栈不经过 sourcemap；CI/验收只要 `node xxx.mjs` | 没有静态类型；重构靠测试闸门（本项目恰好有：`layout-verify` + `determinism`） |
| TypeScript + `tsc` 构建 | 类型安全；IDE 友好 | 引入构建链：`tsconfig` + `dist/` + sourcemap + 构建顺序；验收多一步「先 build 再跑」；构建产物进 `.gitignore` 后，接手者拿到的是"源码但没产物"，热停止性变差（半成品 `dist/` 与新源码不一致） |
| TypeScript 直接用 `bun` 跑 | 免构建、TS 直跑 | **产物依赖 bun**：验收/CI/渲染后端只要没有 bun 就跑不起来；把"能否接手"绑到一个非必需运行时上，与 `AGENTS.md`「运行时 Node 22 / bun 已定」中 Node 优先的取向不符 |
| TS + JSDoc 二选一不定（即现状） | — | 第一行代码就分叉，属于没做决定 |

## 决定

**`packages/**` 与 `scripts/**` 一律用纯 ESM JavaScript（`.mjs`），不设构建步骤、
不生成 `dist/`、提交的就是运行的。** 运行时以 **Node 22** 为准，bun 只是"顺便能跑"。

配套约定：

- 仓库根一个 `package.json`（`"type": "module"`，唯一依赖 `kiwi.js`，见 ADR-0007）。
  `packages/*` 是**目录约定**，不是 npm workspace —— 跨包引用走相对路径。
- 每个包一个 `index.mjs` 作为**唯一公开出口**；其余文件是内部实现（换实现不动调用方）。
- 类型安全由**契约层**承担：`docs/schema/*.schema.json` 是权威契约，
  `scripts/verify-dsl.mjs` 是运行时看门人。局部需要类型提示时用 **JSDoc**
  （`@typedef` / `@param`），不引入 `.d.ts` 生成流程。
- 确定性测试与关系矩阵断言是**回归闸门**：`scripts/layout-verify.mjs`（退出码 0/1）
  + `scripts/layout-determinism.mjs`（100 次字节级哈希）。任何改动都必须先过这两关。

## 理由

- 本阶段的目标是**验证"关系代数是否够表达力"**（`docs/roadmap.md` R1），不是
  建立工程流水线。构建链会把风险从"设计对不对"扩散到"构建配得对不对"。
- **可热停止性**（`私有协作规范` §8）要求"任意时刻强杀都不留下无人能接手的状态"。
  无构建 ⇒ 提交的源码就是可运行产物 ⇒ 接手者 `node scripts/layout-verify.mjs` 立刻
  知道真假。有构建 ⇒ 必然出现"源码已改、产物未出"的中间态。
- 验收成本：`ui-01` 在 `私有看板` 里被要求"只读四处文件 + git log"来验收。
  零构建让验收命令就是**一条** `node scripts/layout-verify.mjs`。

## 后果

- 正面：零依赖（除 Kiwi 本体）、零构建、验收一条命令、热停止性天然满足。
- 负面 / 需接受的代价：
  - 无编译期类型检查 → 靠 JSON Schema + 断言脚本 + JSDoc 兜。若发现某类 bug 反复
    逃过测试闸门，再新开 ADR 升级到 TS（回滚路径见下）。
  - 没有 `dist/` ⇒ 渲染后端将来若要求"打包产物"，需要在渲染层单独决定（属于 ADR-0008）。
- 后续需要做的事：新增包时必须提供 `index.mjs` + 至少一个可执行断言脚本。

## 回滚

渐进式、可分段：
1. 先开 `tsconfig.json` 的 `allowJs` + `checkJs`，对现有 `.mjs` 做**纯检查**（不产出）。
2. 需要类型时就地把 `.mjs` 改名 `.ts`，逐文件迁移，`kiwi.js` 自带 `es/kiwi.d.ts`。
3. 跨包相对路径引用是显式的（不用路径别名），迁移不需要改解析规则。

成本：每个文件约 5–15 分钟机械工作，且不改变任何运行期行为 —— 因为 `.mjs` 的
语法是 TS 的子集。
