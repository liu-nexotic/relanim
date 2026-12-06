# ADR-0025：每个声明的键要么生效，要么从 DSL 消失

- 状态：**accepted**
- 日期：2026-12-06
- 会话：`ranim-14`（父 `ui-02`，任务 T-038）
- 模型：`deepseek/deepseek-flash`
- 取代：ADR-0012 §4 的 `morph` 行（`shape` 参数与 `size` 占位）**局部**被本 ADR 取代；
  ADR-0010 §2 的 `min_overlap` 语义**保持有效**，本 ADR 只是把它实现出来。
- 相关：ADR-0008（单文件 HTML）、ADR-0010（规格张力）、ADR-0012（时间轴语义）、
  ADR-0024（默认值单一事实源 + 双向闸门）

## 1. 背景

T-034 的黑盒实测（`私有研究记录/2026-12-06-defaults-inventory.md` §2/§3）挖出一类
比"默认值写错"更严重的缺口：**schema 声明了、实现从不读取**。

| 键 | 实测 |
|:---|:---|
| `overlaps.params.min_overlap` | schema 允许、ADR-0010 §2/两份词典承诺；`relations.mjs` 的 `overlaps` 分支只读 `mode` |
| `morph.params.shape` | schema 枚举 `circle/square/pill/corner`；`expand.mjs` 只做 `ramp(0,1)`，四个值**行为完全相同** |
| `morph.params.target` | schema 允许；`expand.mjs` 只用它做一次"实体存在吗"的检查，几何从不使用 |
| `morph` 的 `size` 通道 | 恒为 `1→1`；ADR-0012 §78 自己注明是"占位" |
| `image.content.src` | schema 必填；`svg.mjs` 只画占位图标（框 + 山 + 太阳），从不读 `src` |
| `image.content.fit` | 只在布局层决定固有盒尺寸，渲染层不读 |

假契约的代价是**零反馈**：作者写了参数，引擎默默忽略，看起来"成功了"。
T-013 裁定 `min_overlap` 到本轮已过去三周，没有任何一道闸门报警——因为 17 道闸门
只校验"枚举成员/默认值/产物字节"，**没有一道问"这个键到底有没有被用"**。

## 2. 决定

### 2.1 `overlaps.min_overlap` —— 实现（保持 `0` 向后兼容）

采纳 ADR-0010 §2 的语义：

| 值 | 语义 |
|:---|:---|
| `0`（缺省） | 相切即算满足（**与当前行为逐字节一致**） |
| `> 0` | 主轴方向至少交叠这么多（数值或刻度） |

**主轴判定（写死，不留含糊）：**

1. `mode: "edge"` → **强制 x 轴**（该模式本来就只约束水平边交叠）。
2. 其它 mode → 取**首次求解后交叠更短（更紧）的那条轴**；两轴交叠相等时取 **x**。

   > 这里刻意与"取更长的一轴"相反：并排但沿 x 分离的两个盒子，y 交叠是整条高度
   > （例如 100），若选 y，`min_overlap: 40` **恒真**——又是假契约。选更紧的一轴
   > 才能让"至少交叠 m"真的约束住它们分离的那条轴。

**约束形式（精确，不是近似）：**

`min(a.right,b.right) - max(a.x,b.x) >= m` 看似含 `min/max`，但它**等价于一对线性不等式**：

- `a.right >= b.x + m` **且** `b.right >= a.x + m`（水平）
- `a.bottom >= b.y + m` **且** `b.bottom >= a.y + m`（垂直）

两条缺一不可：只加一条时，盒子越过对方后会出现"假满足"
（实测 `a.bottom >= b.y+140` 单条会让交叠从 100 **降到** 60）。两条同时成立
⇔ 较短的那段交叠 ≥ m。尺寸约束 `a.w >= m` / `b.w >= m` 由场景固有尺寸决定，
不满足时求第二遍会失败 → 回退并写诊断。

**为什么仍要两遍求解**：只有"选哪条轴"需要看解出来的几何。流程是
第一遍求解释放约束 → 按主轴追加上述一对约束 → 第二遍求解。这是确定性的
（同输入 → 同主轴 → 同输出）。

- 只在 `min_overlap > 0` 时才加第二遍；`=0` 时**不增加任何约束、不多求解一次**。
- 第二遍若与 `required` 冲突而失败 → 回退第一遍结果并写诊断，不把整个布局判 `unsat`。
- 最终坐标（含碰撞分离/安全区钳制）算完后**复核**交叠量；不足则写
  `overlaps:<id>: min_overlap <m> 未满足（主轴 x 交叠 <n>）` 到布局诊断通道。

### 2.2 `morph` —— 收窄（B）（`morph` 的 `size` 占位见 §2.5）

**删掉 `params.target` 与 `params.shape`**：

- `shape` 的四个枚举值在现有渲染模型里只能产生两种结果（`rx=rr` 或 `rx=min(w,h)/2`，
  见 `svg.mjs` 的圆角插值），`square≡corner`、`circle≡pill`——留着就是四个名字两种行为。
- `target` 从未参与几何（只查存在性），兑现它需要"读目标实体形状并做路径级插值"，
  超出当前渲染模型（ADR-0012 §136 已承认）。
- 选项 A（再扩展枚举到绝对圆角）需要改渲染层的通道语义与基线，**不是小增量**。

**保留 `morph` 的真实效果**：把 `shape` 通道从"实现内部常数"提升为 DSL 参数：

```json
{ "subject": "a", "action": "morph", "start": 0.3, "duration": 0.6,
  "params": { "from": 0, "to": 1 } }
```

- `from`/`to` ∈ [0,1]，缺省 `0 → 1`；`0` = 实体自己声明的圆角，`1` = 胶囊（短边/2）。
- 这两个键**实现本来就在读**（`expand.mjs` 的 `P(p.from, 0)` / `P(p.to, 1)`），
  现在只是把它们写进 schema，让 DSL 真能表达。
- **不再输出恒为 `1→1` 的 `size` 通道**（占位没有语义）。

**`size` 不删，因为它是真的**：关键帧轨 `property:"size"` 经
`runtime.mjs` 的 `w = base.w × size` **真的改盒尺寸**。实测：

| 输入 | t=0 | t=0.5 | t=1 |
|:---|:---|:---|:---|
| 无轨 | 160×100 | 160×100 | 160×100 |
| `property:"size"` keys `1→1.5` | 160×100 | 200×125 | 240×150 |
| `morph.shape:"pill"` | 160×100（shape 0） | 160×100（shape 0.5） | 160×100（shape 1） |
| `morph.target:"b"` | 同上 —— **与无参数完全相同** | | |

所以幽灵是 `morph` 的 `target`/`shape` 参数与 `size` 占位段，**不是** `scalarProperty.size`。
删掉后者会删掉一个能用的功能（与"每个键要么生效要么消失"的原则相反）。

> **⚠️ T-039 曾删除 `scalarProperty.size`，T-040 已恢复** —— 那一步的前提
> （"`size` 只是视觉缩放、与 `scale` 同义"）是错的，见 §2.5。

### 2.3 `image` —— 实现（A），但只接受内联 `data:` URI

单文件 HTML 不能外链（ADR-0008），所以：

- `content.src` 收紧为 **`data:image/<type>;base64,<payload>`**；
  文件路径 / http(s) 一律在 schema 层判错。
- 渲染层：`<image href="data:…" width height preserveAspectRatio>`，
  `fit` 映射 `cover → xMidYMid slice`、`contain → xMidYMid meet`、`fill → none`。
- `alt` 非空时输出 `role="img"` + `aria-label`（无障碍，不改变几何）。
- 防御性兜底：程序化场景绕过 schema 传入非 `data:` 的 `src` 时，**保留占位图标**并在
  布局诊断通道写一条 `image:<id>: content.src 必须是 data: URI…`，不静默。

不选"B 删掉 src"的理由：实现量就是一次 `<image>` 属性映射 + 一个枚举表；
删掉 `src` 会把 `image` 退化成"带山形图标的 rect"，同样要改文档，却少一种能力。

### 2.4 第 18 道闸门：`CONSUMED` + `schema-consumed`

新增 `packages/core/src/consumed.mjs`：**每个关系原语 / 动作消费哪些 params 键**的显式清单。
新增 `scripts/schema-consumed.mjs`（接进 `npm run check`），四条断言：

| # | 断言 | 防的漂移 |
|:--|:---|:---|
| A | schema 的 `params_<primitive>` / `params_<action>` 每个键必须在 `CONSUMED` 里出现 | **schema 加了键、没人声明消费**（新的假契约） |
| B | `CONSUMED` 的每个键必须在 schema 里声明 | 声明了一个不存在的键 |
| C | `CONSUMED` 的每个键在 `packages/**` 里至少出现一次（grep 级） | 声明了消费、代码里根本没读 |
| D | 内置负向对照：删一项 / 加假项 / 加一个 packages 里不存在的键 → 必须判红 | 证明闸门有牙齿 |

**范围**：只覆盖 `params_*`（原语/动作参数）。`content_*`（`image.src` 等）本轮由
2.3 的实现 + `render-types` 断言覆盖，未来需要时再扩表——先把"动作/原语参数"这条
最容易漂的路径锁死。

> **T-039 起扩到通道维度**：新增 E/F 两条断言（`scalarProperty` 与消费点之间的
> 通道绑定），**T-040 修正 E 的判据范围**（不只扫 `svg.mjs`），理由与做法见 §2.5。

### 2.5 `size` 通道的最终处置：**保留**（T-040 推翻 T-039）

**本节取代 T-039 的删除决定；§2.2 末段"`size` 不删"重新成立。**

- **T-039 错在哪**：当时只量了 `transform scale`（恒为 1），没量盒宽高，于是把
  `size` 判成"视觉缩放、与 `scale` 同义"。实测关键帧 `property:"size"` keys `1→1.5`：
  `st.w` 160 → 240、`st.h` 160 → 240，渲染出的 `<ellipse rx>` 80 → 120 ——
  **真的改绘制盒尺寸**。
- **`size` 与 `scale` 是两种语义，不构成同义**：

  | | `size` | `scale` |
  |:---|:---|:---|
  | 机制 | 改 `state.w/h`（盒尺寸） | `transform: scale()` |
  | 边框宽度 | **不变**（`stroke-width` 仍是 2） | **跟着变粗**（视觉 2×1.5 = 3） |
  | 圆角 `rx` | 按新尺寸重算（80 → 120） | 固定 80，随整体放大 |
  | 语义 | 面板/卡片**长大** | 整体**放大** |

  ADR-0012 本来就写了 `morph` = `shape + size`。
- **结论：保留** `scalarProperty."size"` 与整条 `size` 通道（5 处）：schema 的
  `$defs/scalarProperty.enum`、`compile.mjs` 的 `BASE_SCALAR`、`expand.mjs` 的
  `PROPERTY_CHANNEL`、`runtime.mjs` 的 `SCALAR_KEYS` 与 `st.w/st.h = r6(base.* × st.size)`。
  `morph` 仍然只驱动 `shape`，不再附带恒 `1→1` 的占位段。
- **真正的错误在闸门**：T-039 删 `size` 的直接动机是第 18 道闸门 **E** 判红 ——
  而 E 当时只扫 `packages/render/src/svg.mjs`。`size` 的消费点在
  `packages/timeline/src/runtime.mjs`（几何消费），所以那次"红"是**判据范围错**，
  不是被测对象错。
  **教训：闸门判红时，先问"是不是闸门的判据范围错了"，不要默认"是被测对象错了"；
  更不要为了让闸门变绿而删功能。先修工具，再谈数据。**
- **E 的新判据（T-040）**：消费集合 = `render/src/svg.mjs`、`render/src/skeleton.mjs`、
  `timeline/src/runtime.mjs`、`timeline/src/expand.mjs` 的**并集**；任一文件出现
  `state.<channel>`（视觉消费）或 `st.<channel>`（几何消费）即算消费。F 仍只反向
  检查 `svg.mjs` 的 `state.<name>`。
- **产物**：现有 35 个回归场景 **0 处**使用 `size` → 恢复后快照逐字节不变。

## 3. 后果

- **正面**：`min_overlap` 与 `image.src` 从"文档承诺"变成"可运行行为"；
  `morph` 的四个名字两种行为、`target` 的空检查、`morph` 恒 1 的 `size` 占位全部消失
  （`size` 通道本身保留，见 §2.5）；
  以后 schema 加参数必须同步 `CONSUMED` 并真的去读，否则第 18 道闸门红。
- **负面 / 代价**：
  - `min_overlap` 在**选定的主轴**上是精确的，但"主轴取交叠更紧的一轴"是启发式；
    `m` 超过实体自身宽度/高度时不可能满足，求第二遍失败会回退并写诊断。
  - `morph` 失去"变成指定形状/目标形状"的 DSL 表达（本来也没实现）。
  - `image.src` 只支持 `data:` URI，作者要自己把图编码进去（体积换单文件可移植）。
- **默认值**：新增三个"合法 DSL 省略、引擎用常量"的条目进 `DEFAULTS`：
  `relation.minOverlap = 0`、`timeline.morphFrom = 0`、`timeline.morphTo = 1`，
  schema 加对应 `default`——否则第 17 道闸门 B 会判红（这次是它该抓的）。
- **产物**：`min_overlap` / `image` 现有 **0 个场景**在用 → 相关 digest 必须逐字节不变；
  `morph` 的默认行为仍是 `0→1`、`size` 恒 1，**不改变任何帧**。
- **后续**：`content_*` 尚未纳入第 18 道闸门；若要管，按同一模式加一张表。

## 4. 备选方案

| 方案 | 为什么没选 |
|:---|:---|
| `min_overlap` 只做后处理平移 | 会静默破坏 required 关系；两遍求解让 Kiwi 按强度让步，且保留诊断 |
| `min_overlap` 直接用 `max/min` 表达式 | Kiwi 不支持；改用**等价的一对线性不等式**，是精确变换（§2.1） |
| `morph` 选 A：扩展枚举 → 绝对圆角 | 要改渲染层通道语义与基线，还要接受 `circle≡pill`、`square≡corner` 的重复 |
| `morph` 选 B 的激进版：连 `scalarProperty.size` 一起删 | **T-039 试过，T-040 已回滚**：`size` 关键帧**真的改绘制盒尺寸**（`rx` 重算、边框不变），与 `scale`（transform，边框变粗）不是同一语义；删它是删功能，不是杀幽灵 |
| `image` 选 B：删 `src` | 实现 `<image>` 只要一次属性映射；删掉会让类型失去唯一用途 |
| 只靠"改文档/加注释"防幽灵 | `tone`/`radius`/`min_overlap` 已经证明：没有机械闸门就一定会漂 |

## 5. 回滚

- `min_overlap`：删掉两遍求解分支与复核诊断即可；`0` 路径不受影响。
- `morph`：把 `params_morph` 恢复成旧枚举；`from`/`to` 在 schema 里去掉即可
  （实现本来就读它们）。`size` 通道**不在回滚范围**（T-040 起保留）。
- `image`：把 `svg.mjs` 的 `image` 分支恢复成纯占位；schema 的 `pattern` 去掉。
- 第 18 道闸门：从 `package.json` 的 `check` 链里摘掉最后一段即可，其余闸门不受影响。
