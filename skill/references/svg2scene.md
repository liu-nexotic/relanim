# svg2scene —— 手写 SVG 概念图的注解导入

**一句话**：在 SVG 元素上写 `data-ent` / `data-rel`，一条命令变成可 verify / compile 的场景。

两种模式（`--mode`）：

| 模式 | 几何 | 布局 | 用途 |
|:---|:---|:---|:---|
| `declarative`（缺省） | 忽略坐标 | 关系代数求解（`relational`） | 概念图 → 动画，排版交给求解器 |
| `storyboard` | **精确摄取**源 bbox | **pinned**：源几何是事实，不重排 | 逐帧分镜 → 动画，几何必须与手绘一致（L4-A） |

```bash
node packages/cli/bin/svg2scene.mjs concept.svg --out scenes/concept
# → svg2scene OK 11e 17r → scenes/concept
relanim verify scenes/concept && relanim compile scenes/concept -o scenes/concept/out.html

# storyboard：精确几何 + 保真度验收
relanim svg2scene board.svg --out scenes/board --mode storyboard
relanim fidelity scenes/board          # align/order/centerDelta（几何级，非像素）
relanim fidelity scenes/board --final  # 最终帧口径：动画结束必须呈现完整分镜
relanim svg2scene board.svg --out scenes/board --mode storyboard --check   # 源漂移检查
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

## 注意

- **declarative：图上画在哪不算数**——导入后布局由求解器重排，可能和手绘排版不同（关系代数语义）。
- **storyboard：图上画在哪就是哪**——pinned 布局原样采用源几何，保真度逐条验收。
- 纯装饰图形（没有 `data-ent`）被忽略，不会进入场景。
- declarative 的连线折线端点来自 `connects`；storyboard 优先用源 `wire`，无则按端点派生。
