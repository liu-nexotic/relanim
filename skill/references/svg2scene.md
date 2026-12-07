# svg2scene —— 手写 SVG 概念图的注解导入

**一句话**：在 SVG 元素上写 `data-ent` / `data-rel`，一条命令变成可 verify / compile 的场景。

三种模式（`--mode`）：

| 模式 | 几何 | 布局 | 用途 |
|:---|:---|:---|:---|
| `declarative`（缺省） | 忽略坐标 | 关系代数求解（`relational`） | 概念图 → 动画，排版交给求解器 |
| `storyboard` | **精确摄取**源 bbox | **pinned**：源几何是事实，不重排 | 逐帧分镜 → 动画，几何必须与手绘一致（L4-A） |
| `keyframe` | 摄取 + **量出回填**（measured） | **pinned**（同 storyboard） | 关键帧起草 → 定稿 → 动画（ADR-0036，长动画推荐路径） |

```bash
node packages/cli/bin/svg2scene.mjs concept.svg --out scenes/concept
# → svg2scene OK 11e 17r → scenes/concept
relanim verify scenes/concept && relanim compile scenes/concept -o scenes/concept/out.html

# storyboard：精确几何 + 保真度验收
relanim svg2scene board.svg --out scenes/board --mode storyboard
relanim fidelity scenes/board          # align/order/centerDelta（几何级，非像素）
relanim fidelity scenes/board --final  # 最终帧口径：动画结束必须呈现完整分镜
relanim svg2scene board.svg --out scenes/board --mode storyboard --check   # 源漂移检查

# keyframe：关键帧起草（长动画推荐路径，见下文专节）
relanim svg2scene kf.svg --out scenes/kf --mode keyframe
```

## 注解表

根元素：

```svg
<svg data-canvas="16:9" data-theme="neon-night" data-title="示例">
```

实体（任何带 `data-ent` 的元素；内部视觉内容随意）：

| 属性 | 作用 |
|:---|:---|
| `data-ent` | 实体 id，`^[a-z][a-z0-9_-]*$`，场景内唯一 |
| `data-type` | 12 种之一；缺省按标签推断：text/rect/circle/ellipse→circle/polygon/line/image |
| `data-text` | text / badge 必填（也用于其他类型时写入 content.text） |
| `data-tone` | badge 配色 token（primary/accent/warning/success/muted/danger） |
| `data-src` / `data-orientation` / `data-head` / `data-children` / `data-fit` | 对应 `content.*` |
| `data-style` | JSON 对象字符串 → `style`（命名刻度，不写像素） |
| `data-region` / `data-tags` / `data-hidden` | 区域槽位 / 标签组 / 锚点实体 |

关系（一个元素一条）：

```svg
<g data-rel='{"primitive":"relative_to","subject":"soc","target":"title",
              "params":{"direction":"below","gap":"xl"}}'/>
```

- 支持全部 10 个原语，含 `connects`：`{"primitive":"connects","subject":"w1","params":{"from":"soc:right","to":"sfp1:left"}}`
- 引用必须指向已声明实体；悬空、重复 id、非法 JSON、无实体、超过 24 实体（ADR-0033）→ 退出码 1，逐条报错，不产出半成品。
- 关系元素可以放在实体之前或之后（导入器最后统一校验）。

## 完整示例

`docs/svg2scene/annotated.svg` 是可直接跑的样例（11 实体 / 17 关系 / 4 条连线）。
闸门 `scripts/svg2scene-verify.mjs` 对它有 11 条断言（第 19 道）。

## storyboard 模式（精确几何，ADR-0030/0031）

分镜 SVG 是**几何事实源**。摄取规则：

- `viewBox` 必需；`min-x/min-y` 自动扣除；宽高比须与 `data-canvas` 一致。
- 嵌套 `transform`（translate/scale/rotate/matrix）累积到 bbox；skew 等不支持 → 报错。
- 形状（rect/circle/ellipse/line/polygon/polyline/image）与 `path`（M/L/H/V/C/S/Q/T/Z）精确算 bbox；
  A 弧等不支持的 path 指令 → 显式报错。
- **文字必须精确**：给 `data-bbox="x y w h"`（最终用户坐标，含全部 transform），
  或把文字转成 `<path>` 轮廓。**不做自动近似**；缺 bbox → `text-bbox-unresolved` 报错。
- 连线源折线：polyline/path 点列进 `geometry.wire`；`data-wire="x1,y1 x2,y2 …"` 显式优先。
- **源覆盖率（ADR-0032）**：源里未注解的可见图形记入 `geometry.unannotated`，fidelity 的
  `coverage` 判红并点名。装饰（边框/底纹/图例线）必须标 `data-decor="true"` 显式豁免——
  不许静默丢弃源里画的内容（"没画完"机械可查）。

产物：`scene.json`（`meta.source` 溯源 + `meta.layout.mode:"storyboard"`）+ `timeline.json`
+ `source.geometry.json`。`meta.source.sha256` 记录源哈希，`--check` 比对漂移（退出码 1）。

**实体层仍零坐标**：源 bbox 只存在 `meta.source.geometry`（溯源数据），不进 `entities[]`。

保真度 `relanim fidelity`（几何级，非像素）：

| 量 | 含义 | 缺省阈值 |
|:---|:---|:---|
| `align` | 声明关系在 pinned 几何上的满足率 | ≥ 0.95 |
| `order` | 实体对左右/上下方位与源一致率 | = 1.0 |
| `centerDelta` / `sizeDelta` | 归一化中心/尺寸偏移最大值（画布对角线） | ≤ 0.03 |
| `coverage` | 源里未注解可见图形数 = 0（装饰标 `data-decor="true"`） | = 1（硬契约） |

阈值可在 `meta.layout.fidelity` 覆盖。pinned 布局跳过求解/分离/钳制/拥挤——分镜已排好，引擎不移动它。

**最终帧验收**：`relanim fidelity <dir> --final` 采样 `sample(duration)` 而非静态布局——
时间轴若把实体移走（move）/隐藏（exit）/连线没画完（draw to<1），逐条点名。
分镜契约：动画结束必须呈现完整分镜。起步时间轴（enter/draw 终态中性）天然通过。

## keyframe 模式（关键帧起草，ADR-0036）

**定位**：storyboard 的"定时态"——摄取规则与 storyboard 完全相同（viewBox/transform/形状
bbox/connects wire/unannotated 全套），差异在**输出姿态**。适合长动画：Agent 先出一张
关键单帧 SVG 表达构图意图 → 摄取定稿 → 引擎机械派生 scene + **带丰富默认动效**的起步
时间轴 → Agent 只调度时机（配音对齐/叙事顺序），不补动效料。

与 storyboard 的三点差异：

1. **量出回填（measured）**：文字/badge/image 缺 `data-bbox` 时**不报错**——引擎按实体
   固有尺寸量出近似 bbox 回填，`bboxSource:"measured"` + `measured:true`。位置线索：
   子形状顶边 > 子文字锚点（middle 锚点按中心换算，基线按 0.8h 折算）> viewBox 原点。
   这是对 storyboard"文字不做近似"契约的**模式内豁免**：几何是起草不是长期契约，
   fidelity 报告在行尾点名 `measured:N` 提示近似值数量，定稿后可回填精确 `data-bbox`。
2. **meta.layout**：`{"mode":"keyframe","seed":"keyframe",fidelity:{…}}`——`seed:"keyframe"`
   标记几何来自关键帧起草。
3. **起步时间轴**：带丰富默认动效（分层入场 + stagger + 强调点），形态见
   `references/templates.md` 的"keyframe 起步轨"。

强调目标：实体元素标 `data-focus="true"`（**至多 1 个**；多个取声明序第一个）→ 起步轨
在该实体上追加 `emphasize pulse`（全体入场后 +0.5s）。未声明则无 emphasize。

成功行会多一段量出计数：`svg2scene OK 7e 8r · bbox 7e · measured 5e · keyframe → <dir>`。

```bash
relanim svg2scene kf.svg --out scenes/kf --mode keyframe
relanim fidelity scenes/kf --final     # 定稿期契约：结束态=构图（同 storyboard 口径）
# 构图不理想 → 改 SVG（或回填 data-bbox）重跑；定稿后照常 compile/export
```

**何时用哪个**：单帧概念图 → `declarative`；逐帧分镜且几何是硬契约 → `storyboard`；
长动画先定构图、动效交给引擎起步轨 → `keyframe`。

## 注意

- **declarative：图上画在哪不算数**——导入后布局由求解器重排，可能和手绘排版不同（关系代数语义）。
- **storyboard：图上画在哪就是哪**——pinned 布局原样采用源几何，保真度逐条验收。
- **keyframe：图上画在哪是起草**——pinned 采用（量出值是近似），定稿以目检为准，之后可转 declarative 微调。
- 纯装饰图形（没有 `data-ent`）被忽略，不会进入场景。
- declarative 的连线折线端点来自 `connects`；storyboard/keyframe 优先用源 `wire`，无则按端点派生。
