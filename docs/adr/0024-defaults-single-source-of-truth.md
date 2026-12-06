# ADR-0024：默认值的单一事实源与双向闸门

- 状态：accepted
- 日期：2026-12-06
- 会话：`ranim-13`（父 `ui-02`，任务 T-034）
- 相关：ADR-0010（`strength` 分层）、ADR-0022（`badge` 默认圆角）、ADR-0007（确定性）

## 1. 问题

T-033 收尾时发现：`references/entity-catalog.md` 写 `badge.tone` 缺省 `accent`，
实现是 `muted`（`skeleton.mjs` 的 `content.tone ?? "muted"`）。**16 道闸门全绿，没有一道报警**。

原因不是某条断言写错，而是**闸门校验的维度里没有"默认值"**：

- `verify-dsl` 校验枚举成员 / 必填 / 引用；
- `render-types` 校验实体类型是否被渲染；
- `regression` 校验产物字节是否变化；
- 没有任何一道断言问：**"作者省略这个可选键时，引擎实际用了什么值？schema 写的是同一个值吗？"**

同一个缺口在本轮又抓到 3 处（`style.radius` / `style.fill` / `style.stroke`，见
`私有研究记录/2026-12-06-defaults-inventory.md` §2）。默认值散在 6 个模块的 `??` 里，
文档是第二份手抄件，两边没有任何机械对账。

## 2. 决定

### 2.1 代码是事实源，schema 是镜像

新增 `packages/core/src/defaults.mjs`（零依赖）：

```js
export const DEFAULTS = { canvas, region, relation, style, content, timeline };
export const DEFAULT_BINDINGS = { "relation.gap": [["scene", "/$defs/..."]], ... };
```

- **实现读 `DEFAULTS`**：6 个模块的语义默认值从 `?? "left"` 改为 `?? DEFAULTS.relation.x`。
- **schema 的 `default` 是镜像**：只描述"引擎真的会用的值"，不反过来驱动实现。

为什么不是"schema 是事实源、代码读 schema"：

1. schema 是 JSON，运行时要读文件 / 解析 / 处理 `$ref`，给确定性核心加了一条 I/O 依赖；
2. schema 描述的是**契约**，不是**执行**——同一个默认在 schema 里可能有 `oneOf`/`$ref`，
   代码需要的是具体常量；
3. 事实源必须能被实现直接 import 并参与类型/单元测试；JSON 做不到。

代价：schema 改 `default` 必须同步改 `DEFAULTS`。这个代价由闸门强制（否则就是 A/B 漂移）。

### 2.2 双向闸门（第 17 道）

`scripts/schema-defaults.mjs`，四条断言：

| # | 断言 | 防的漂移 |
|:--|:---|:---|
| A | `DEFAULTS` 每个叶子 → schema 对应节点有 `default` 且值相等 | **实现有、schema 没写**（`tone` 那次） |
| B | schema 每个 `default` → `DEFAULTS` 有登记 | **schema 写了、实现不读**（假契约） |
| C | 每个 `default` 在 enum 内或类型匹配（含 `$ref` / `oneOf`） | 写了不存在的枚举值 |
| D | 内置负向对照：改一个默认值 / 注入未登记 default 必须判红 | 证明闸门有牙齿，不是空跑 |

`DEFAULT_BINDINGS` 是"叶子路径 → schema 指针"的唯一映射：A/B 两边用同一个坐标系，
不会出现"值对了但位置错了"。

### 2.3 哪些默认值**故意不进表**

| 类别 | 例子 | 理由 |
|:---|:---|:---|
| 防御性兜底（schema 必填） | `canvas.aspect=16:9`、`relative_to.direction=left`、`distributed.axis=x`、`radial.distance=xl`、`on_path.at=0`、`rotate.to=360` | 合法 DSL 不会走到；给必填字段加 `default` 等于**放宽契约** |
| 动态派生 | `region.capacity=实体数`、`region.flow` 由 anchor 决定、`style.fill`/`stroke` 由 type 决定、`progress` 圆角 `h/2` | `default` 只能是常量，硬写会制造新的假契约 |
| 缺省 = 没有约束 | `distributed.gap`、`on_path.path` | 缺省不是值，是换语义分支 |
| 实现内部常数 | `morph.from/to`、通道基线 `BASE_SCALAR` | DSL 不可表达，不是"作者省略字段" |
| 行为尚未实现 | `overlaps.min_overlap`、`morph.shape` | **不补 default**——补了就是假契约；已在 research 记录，另案处理 |

规则一句话：**只有"合法 DSL 省略该键、引擎用一个常量替他决定"的条目才进表。**

## 3. 后果

- `npm run schema:defaults` → `SCHEMA-DEFAULTS OK 57/57 · schema default 59/59 · 双向一致 · 负向对照 4/4`；
  已接进 `npm run check`（16 → **17 道**）。
- 行为零变化：`scripts/snapshots/scenes.json` 的 sha 与开工点逐字节相同
  （`1d0e0384…3389e3`），`REGRESSION OK 307/307`、`RENDER-TYPES OK 37/37` 照旧。
- 新增依赖 **0**（仍只有 `kiwi.js`）；闸门纯本地、不联网。
- 以后改默认值 = 改两处（`DEFAULTS` + schema `default`），漏一处闸门红。
- 本轮顺带发现、但**不在本 ADR 范围**的缺口：
  - `overlaps.min_overlap` 文档承诺 + schema 允许，实现从未读取（假契约）；
  - `morph.shape` 四种形状没有区别（实现只驱动通用 `shape` 0→1）；
  - `style.fill` / `style.stroke` 的文档缺省写成统一 `none`，实际按 type 派生；
  - `image.fit` 只在布局层参与尺寸，渲染层不读（占位图固定几何）；
  - `references/entity-catalog.md` 的 style 表仍写 `radius` 缺省 `md`，与实现（`none`）和
    `skill/references/scene.md`（T-033 已改对）都不一致。该文件不在本任务写边界内，交由前台决定。

## 4. 备选方案

| 方案 | 为什么没选 |
|:---|:---|
| 只做 schema → 代码生成 | 引入构建步骤；与 ADR-0009「零构建 ESM」冲突 |
| 只做单向断言（代码 → schema） | 抓不到"schema 写了默认、实现不读"的假契约 |
| 把默认值写进每个模块的导出常量 | 6 份事实源，对账成本回到原点 |
| 用注释约定"改默认值要同步" | 人/模型都会漏；`tone` 就是这么漏的 |
