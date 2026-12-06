# ADR-0012: 时间轴的分段表示、通道合并与动作语义细则（细化 ADR-0006）

- 状态：accepted
- 日期：2026-10-17
- 会话：ranim-03
- 模型：deepseek/deepseek-flash
- 取代：—（**不取代 ADR-0006**，只把它的"待定细节"钉死）
- 相关：ADR-0006（时间轴表示）、ADR-0008（渲染主后端）、ADR-0007（尺寸不是求解变量）

## 背景

ADR-0006 定了**表示**（动作 + 关键帧 + 缓动）与**语义**（纯函数 `sample(t)`、帧级可寻址），
但把最容易被不同实现做出分歧的部分留成了"编译期定义清楚"：

- 动作的**精确**语义（`enter` 到底是哪几个属性在变？`emphasize.pulse` 的曲线是什么？）
- **同一实体同一属性**被多条轨道作用时怎么办（`references/action-catalog.md` 只说
  "交叠部分由后开始者接管"，没说"谁算后"、没说平局怎么办）
- 缓动窗口与显示域的关系（这决定"裁剪一段会不会改变取值"，**这是纯函数的命门**）
- token 类属性（`color` 动作）怎么做插值 —— 颜色不是数字，不能进数值通道
- "进入之前"实体是什么状态（否则 `t < start` 会漏出静态帧）

不把这些钉死，第二个实现者一定会做出不同的结果，而"帧级可寻址"的验证又会因为
两边对同一份 DSL 的解释不同而变成空话。

## 决定

### 1. 通道段：缓动窗口与显示域**分离**（核心）

每个实体的每个视觉属性 = 一条**通道** = 一串**段**：

```js
{ a, b,     // 显示域（绝对时间，段之间首尾相接、互不重叠）
  s, d,     // 缓动窗口（绝对时间，通常 == (a, b-a)，但被别的轨道裁剪后会不同）
  v0, v1,   // 端点值
  e }       // 缓动名（10 个闭集之一）
值(t) = v0 + (v1 − v0)·ease(e, (t − s)/d)
```

**被裁剪时保留原来的 `s,d`**：把一段从中间切开，两半在各自时间点上取值与切开前**逐字节相同**。
这是"通道合并"不会偷偷改变动画曲线的根本原因，也是纯函数性质在实现层面的落点。

值按通道类型处理：数值通道直接给数值；`tint` 通道额外携带 `{from, to}` 两个颜色 token，
求值得到的是 **mix ∈ [0,1]**（颜色插值留给渲染层，见 §7）。
所有输出保留 6 位小数（`round(v*1e6)/1e6`），保证逐字节可比较。

### 2. 通道合并 = 按"生效起点"覆盖式绘制

- 每条轨道展开成对 `[t0, duration]` 的**全覆盖**段序列（`seal()` 补洞）。
- 所有"绘制操作"先收集，再按 `(t0, 轨道声明顺序, repeat 序号, tags 组内序号)` **升序**排序，
  逐个覆盖上去；相交处**后画者接管**，被覆盖方的段被切开但保留 `s,d,e`。
- 因此"谁接管"只取决于**谁开始得更晚**，与轨道在数组里的先后**无关**
  （数组顺序只在起点相同时作平局判定）。这让"调换 tracks 顺序不改变结果"成为可测试的性质。
- 轨道的生效区从 `t0` 起算，**不向前伸手**。`t < t0` 的区域回退到实体基线值。

### 3. `enter` / `exit` 与"入场前不可见"

- 动作轨道一律**带自己的尾巴**：`[t0, t0+dur]` 做渐变，`[t0+dur, duration]` 保持终值。
  这样"动作做完之后的状态"是显式写在数据里的，不需要任何状态机。
- **有 `enter` 轨的实体，基线 `opacity = 0`**。否则 `t < start` 会漏出静态帧
  （实测：不加这条，t=0 的截图里所有元素都在布局位置上"提前站好了"）。
- 同理 `exit` 的终值是 `opacity = 0` 并保持到 `duration`。
- 入场/出场同时存在时：`enter`（起点早）先画，`exit`（起点晚）覆盖其尾部 —— 结果正确且无特例代码。

### 4. 动作语义表（逐条钉死）

| 动作 | 通道与曲线 |
|:---|:---|
| `enter` | `opacity 0→1`；`from∈{above,below,left,right}` 时另加 `dy/dx = ±distance → 0`；`from:"scale"` 时 `scale 0.6→1`；`from:"fade"`（缺省）只淡入 |
| `exit` | `opacity 1→0`；`to` 同上取反（终值保持到位移侧）；`to:"scale"` → `scale 1→0.6` |
| `fade` | `opacity from→to`（缺省 0→1） |
| `move` | `params.offset{direction,gap}` → `dx/dy = 0→±gap`；`params.target` → **常量位移**（见 §5） |
| `scale` | `scale from→to`（缺省 1→1） |
| `rotate` | `rotate from→to`；`to` 可由 `turns` 给（`turns:1 ≡ to:360`） |
| `color` | `tint` 通道 `mix 0→1`，携带 `{from,to}` token |
| `emphasize.pulse` | `scale 1→1.12`（前半，ease_out_quad）+ `1.12→1`（后半，ease_in_out_quad） |
| `emphasize.flash` | `flash 0→1→0`（前半 ease_out_quad / 后半 ease_in_out_quad），渲染层画一层白罩 |
| `emphasize.bounce` | `dy 0→−distance→0`（回落用 ease_out_bounce） |
| `morph` | `shape 0→1`（+ `size 1→1` 占位）；渲染层把 `shape` 解释为"圆角→胶囊" |
| `draw` | `stroke_progress from→to`（缺省 0→1） |
| `typewrite` | `text_reveal from→to`；`cursor:true` 时 `cursor=1` |

缺省缓动 = `references/action-catalog.md` 的清单表（`DEFAULT_EASING`），
未知缓动名回退缺省值并**进审计通道**，不静默。
`emphasize` 忽略轨道自身的 `easing`（三段式曲线是它的语义），这一点也写进代码注释。

### 5. `move.target` 用**冻结的布局盒**算常量位移

`dx,dy = 目标中心 − 自身中心`（编译期一次算完）。**不做**"目标也在动时跟着动" ——
那需要"上一帧的位置"，直接违反 §4 无状态原则。这是本条 ADR 里**唯一有表达力损失**的取舍：
`move` 的终点不会跟着同时移动的目标跑。若将来确实需要，必须新开 ADR 并给出无状态的表述。

### 6. 距离刻度复用布局层的 `SIZE_TOKENS`

`distance: "lg"` 等刻度值直接查 `packages/layout/src/units.mjs` 的 `SIZE_TOKENS`
（`none/xs/sm/md/lg/xl`），**不复制一张表**。
理由：同一个 `lg` 在场景层、布局层、时间轴层必须含义一致，否则"gap: lg"和"distance: lg"会漂移。
这构成了时间轴层 → 布局层的一条**只读常量依赖**（不是求解依赖，不违反分层）。

### 7. 颜色插值放在渲染层

`sample(t)` 不认颜色：它输出 `tint = { from, to, mix }`。
渲染层把两个 token 解析成 hex 后线性插值（`blend()`）。
理由：主题（token → 具体色值）属于渲染层职责（`docs/design.md` §2 分层原则），
时间轴层若自带调色板，换主题就要重编译时间轴。

### 8. 其它映射与选择语义

- 关键帧轨：`property` → 通道名（`PROPERTY_CHANNEL`）；`stroke_dash` 与 `stroke_progress` **合并**为同一通道。
  相邻关键帧之间是一段独立缓动的 ramp，末键值保持到 `duration`。
- `tags` 选择 = **实体标签包含轨道 tags 的全部**（子集匹配）；命中多个实体时用**布局层 order** 排序，
  `delay` 按序累加（`t0 = start + i·delay`）。`delay` 对显式 `subject` 不生效。
- `repeat` = 把同一条轨展开 `repeat+1` 份（`t0 = start + k·duration`），仍是纯函数。
- 多个标签选择、`subject` 不存在、既无 `subject` 也无 `tags`、`duration ≤ 0`、
  `start+duration > duration`（裁剪）、未知动作/属性 —— 全部进**审计通道**，
  正常态一行 `ok 4e 5t 3.2s`（≤10 token，`AGENTS.md` §2.5），异常态才展开。
- 数值意义上的夹取：`opacity/shape/stroke_progress/text_reveal/cursor/flash` 夹到 `[0,1]`；
  `scale/rotate/dx/dy/size` 不夹（`ease_out_back` 的回弹本身就是越界值）。

## 与 ADR-0006 的关系

**没有偏离**：表示不变（动作 + 关键帧 + 缓动）、语义不变（纯函数、帧级可寻址）、
`repeat` 仍是展开而非循环。本条只是把 0006 明确留给"编译期定义"的部分写死，
并且**新增**了 0006 没写的两条：通道合并的平局规则、`tint` 的 token 语义。

## 后果

- 正面：
  - 同一 DSL 在任何实现下都会得到同一份 `program`；`npm run check` 的
    `timeline:verify` 会盯着纯函数、通道不变量、覆盖率。
  - 编译期做完全部有歧义的事，运行时（含浏览器内联的那份）只剩
    "二分定位 + 插值"，**不可能有状态**。这也是 `runtime.mjs` 能被内联进 HTML 的前提。
- 负面 / 需要接受的代价：
  - 动作语义是**穷举实现**的：新增动作要同时改 `references/action-catalog.md`、
    Schema 枚举、`expand.mjs`（三处同步由 `scripts/verify-dsl.mjs` 看守）。
  - `move.target` 不跟踪移动目标（§5）。
  - `morph` 只有圆角一种视觉体现（形状插值需要路径级插值，超出当前范围）。
  - `emphasize` 忽略轨道 `easing`（有意）。
- 后续需要做的事：若 `emphasize` 需要更多 `kind`，或需要"移动目标跟踪"，
  都必须新开 ADR —— 两者都会触碰"无状态"这条底线。

## 回滚

把 `packages/timeline/src/expand.mjs` 的动作展开表逐条改回别的语义即可，
`program` 结构与 `runtime.mjs` 不用动（它们只认段的数学定义）。
如果整条分段表示要退掉，可退回 ADR-0006 §回滚 描述的"只保留关键帧轨"方案 ——
下游契约（`sample(t)` 纯函数）不变，所以这是本项目里回滚成本最低的一类决定。

## 验证

`node scripts/timeline-verify.mjs` → `TIMELINE OK 3/3`：
纯函数（60 轮重放 + 交错调用）· 帧级可寻址（确定性洗牌乱序 vs 顺序，另起子进程再抽一遍）·
通道不变量（首尾相接无洞、覆盖到 `duration`、token 段元数据完整）·
覆盖率（11 动作 / 10 缓动 / repeat / delay+tags / 关键帧轨）。

**负向对照已实测**：往 `sample` 里注入"上一帧依赖"（把上次采样的 `t` 混进 `opacity`），
闸门立刻变红并定位到 `t=0` —— 证明这条闸门不是空转。
