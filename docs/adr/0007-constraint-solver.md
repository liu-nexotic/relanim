# ADR-0007: 约束求解器选型 —— kiwi.js（Cassowary 增量单纯形）

- 状态：accepted
- 日期：2026-10-16
- 会话：ranim-02
- 模型：deepseek/deepseek-flash
- 取代：无（本 ADR 落位 `docs/adr/README.md` 中预留的 0007 proposed 占位）

## 背景

布局层的核心是「关系原语 → 线性约束 → 坐标」（`docs/design.md` §3）。
约束系统必须同时满足四个**硬要求**，选型不是口味问题：

1. **四档强度**：`required` / `strong` / `medium` / `weak`，且强度决定"谁让步"，
   而不是"后写的覆盖先写的"（`references/relation-primitives.md`）。
2. **无解时要能取到「哪几条约束在打架」**（最小冲突集），不能只抛 `unsatisfiable`。
   `demos/bench-03` 的 `r-conflict-1` / `r-conflict-2` 就是这条的回归用例。
3. **字节级确定性**：同输入同输出（`AGENTS.md` §2.4）。求解器内部不得有
   随机化、时间戳、哈希序依赖。
4. **零构建、Node 22 直接跑**：仓库无构建链（见 ADR-0009），求解器必须能被
   `.mjs` 直接 `import`。

## 候选方案

| 方案 | 优点 | 缺点 |
|:---|:---|:---|
| **`kiwi.js` 1.1.3**（IjzerenHein 对 evanw/kiwi 的 TS 移植，npm，BSD-3） | 增量 Cassowary（增删约束不重建）；四档强度是**原生**的数值力度（`required=1001001000` / `strong=1e6` / `medium=1e3` / `weak=1`），还能派生中间档；`required` 无解时 `addConstraint` 抛异常 → 可直接做 IIS；纯 JS 无 WASM、零依赖、90KB；`main` 是 CJS，ESM `import` 默认导入即可用 | 上游是个人 fork（2019 后无 commit）；`es/` 目录是**无扩展名 import** 的 ESM，Node 里不能直接深导入（必须走 `lib/` CJS 入口） |
| `cassowary` 0.0.2（slightlyoff 重构版，npm） | 作者是 Cassowary 原论文的 JS 实现者；API 直白 | 2013 年后无维护；内部用自定义哈希表 + 弱类型，数值更脆；无强度派生工具；同版本号 0.0.2 说明从未稳定 |
| **自研单纯形** | 无外部依赖，可完全掌控 | 我们要的是"可验证的关系代数是否够用"（roadmap R1），不是"实现一个 LP 求解器"。自研会把风险从"表达力"扩散到"数值稳定性"，且没有测试基线。**不推荐** |
| 浏览器端 WASM kiwi（evanw 官方） | 与 C++/Rust 侧完全同构 | 需要 WASM 加载与构建步骤，与「零构建」冲突；Node 侧收益为零 |

## 决定

**用 `kiwi.js@1.1.3`（npm 官方 registry，`lib/kiwi.js` CJS 入口，ESM 默认导入）。**

## 理由

- 四条硬要求它一次满足：强度分档原生、`required` 无解可捕获、无随机性、零构建可导入。
- **最小冲突集可以直接做**：把候选必要的 `required` 约束逐条重建求解、看是否仍然
  无解，就是标准的**删除过滤（deletion filter）求 IIS**。这比自研 Benders/对偶法便宜
  得多，且完全确定性。
- 增量求解对我们意义不大（每帧不重解），但**批量增删**（IIS 搜索要反复重建）它很快：
  实测 30 实体 1080p 场景 median ≈ 3.1ms（见 `scripts/layout-bench.mjs`，50 次取中位数）。
- cassowary 0.0.2 的年龄和数值质量都不足以承担"整个引擎最关键的一层"。

## 后果

- 正面：布局层有了可测的数值内核；强度分层零成本；IIS 可做。
- 负面 / 需接受的代价：
  - 引入**第一个** npm 运行时依赖，`package.json` + `package-lock.json` 必须进版本控制
    （`node_modules/` 已在 `.gitignore`）。
  - 上游 fork 不活跃 → 若将来需要升级/替换，`packages/layout/src/solver.mjs`
    是唯一接触点（已刻意收口成一个模块）。
  - Kiwi **只支持合取线性约束**。`overlaps`（析取：任一边交叠）与 `no_overlap`
    （四选一析取）**不能**直接进 Kiwi：
    - `overlaps` 被翻译成"区间相交"的合取不等式（`edge` 只能近似成水平边交叠），
      并追加两条极弱的"尽量同心"倾向（`ovHint=2`）以免结果落在可行域边界；
    - "不重叠"不进求解器，下沉为确定性的**碰撞分离后处理**（`pipeline.mjs` 第 9 步）。
    这是表达力上的真实缺口，记录在案。**注意**：因为相交是非严格的，`overlaps`
    允许"恰好相切"。若产品需要"可见交叠"，需要新增最小交叠参数（建议进 schema v1）。
  - 求解结果依赖**约束加入顺序**来决定"同等强度下的枢轴选择"，因此所有条目都按
    "声明顺序 + 固定内部顺序"构造（这正是字节级确定性的来源，见
    `scripts/layout-determinism.mjs`）。**不要**在引擎里用 `Set`/对象键序来遍历约束。
- 后续需要做的事：
  - 若要支持真正的析取约束（含"最小交叠"语义），需要引入 CP/SAT 混合求解或大 M 法 —— 属于新 ADR。

## 四档强度的落法（实现契约）

数值强度（`Strength.create(a,b,c)` 就是 `a*1e6 + b*1e3 + c`）：

| DSL 强度 | Kiwi 数值 | 引擎内部默认档（**不属于 DSL**，登记在 `packages/layout/src/strength.mjs`） |
|:---|:---|:---|
| `required` | 1001001000 | `~safe:*` 安全区（不出画布） |
| `strong` | 1e6 | — |
| `medium` | 1e3 | `slotContain` = 500（区域槽位包含） |
| `weak` | 1 | `slotCenter` = 4（槽位内居中）、`ovHint` = 2（overlaps 尽量同心）、`canvasCenter` = 1（兜底贴近画布中心） |

规则：**引擎内部默认档永远夹在相邻两档之间**，所以 DSL 作者写 `strong` 一定能压过
槽位分配，写 `weak` 一定压不过槽位。新增派生态必须在这里登记。

### §尺寸解析（实现期修正，2026-10-16）

**尺寸不进求解器。** 每个实体的 `w/h` 在流水线第 4 步一次性解析为**常量**，
求解器只解 `x/y`：

1. 内容固有尺寸（`units.mjs::entitySize`，确定性启发式，无字体度量）；
2. `sized_like` 作为**声明式尺寸覆盖**按声明顺序应用（可传递）；
3. 拥挤缩放因子（见下）。

**为什么**：最初把 `w/h` 当求解变量（固有尺寸约束 200 档）。结果 `distributed`
（strong）可以通过**把中间那个盒子撑宽**来满足"相邻间隙相等"——实测 bench-02 的
`chip-b` 被撑到 **420px**（应为 64px）。关系原语不该有"拉伸内容"这种自由度。

代价（明说）：
- `sized_like` **不参与强度让步**：它是尺寸覆盖，不是约束。若将来需要"medium 的
  sized_like 可以让步"，要新开 ADR。
- 尺寸不可被 `inside` 压缩：实体大于区域时，是 `inside` 被违反（soft），
  再由 safety/碰撞分离兜底，而不是把盒子压扁。

### §required 内部约束与冲突诊断的关系

`~safe:*` 是引擎内**唯一**的 required 内部约束，因此它会进入 IIS 搜索的候选集。
安全性：安全区约束彼此恒可满足（盒子可以缩小到 0 宽度），所以不会凭空制造冲突；
如果它们真的出现在最小冲突集里（例如某条声明的关系要求把实体放到画布外），
报告里的 `internal: ["~safe:x", ...]` 会**如实列出**，调用方看到的是"这条关系与安全区打架"。

另外：实体固有尺寸大于安全区时，该实体的安全区约束**降为 strong 并记 note**，
避免把"作者塞了个巨物"误报成"关系原语互相打架"。

## 回滚

`packages/layout/src/solver.mjs` 是唯一 import kiwi 的模块，且只用到
`Variable / Solver / Constraint / Operator / Strength` 五个符号与
`addConstraint / updateVariables / removeConstraint` 三个方法 —— 这是 Cassowary 的
最小公共 API。换实现（含自研）只需重写这个文件（约 120 行），并重跑
`scripts/layout-verify.mjs`（关系矩阵）+ `scripts/layout-determinism.mjs`（字节级哈希）
两道闸门。成本：半天以内。
