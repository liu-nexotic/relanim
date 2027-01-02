# 资产：模板 / 转场 / 主题，以及省 token 的改法

> 资产层在 `skill/assets/`。**先拿模板，再改差异** —— 这是本技能最主要的省 token 手段
> （全量手写一份 4 实体场景 ≈ 200 tok，改模板一处 ≈ 5–15 tok）。

## 模板（`assets/templates/`）—— 每个都开箱可编译、`verify` = `ok`

| 模板 | 实体 | 适合 | 主要可改点 |
|:---|:---|:---|:---|
| `stack` | `title` `item1..3`(tags: `item`) | 标题 + 要点列表 | 各 `content.text`；要更多条就复制一个 item 并加进 `r-stack.subjects` |
| `compare` | `title` `cardA/cardB` `labelA/labelB` | 左右对比 | `label*.content.text`、`card*.style.fill` |
| `flow` | `title` `n1..n3` `a1 a2` | 三步流程 | `n*.content.text`；顺序 = `r-row.subjects` 顺序 |
| `stat` | `title` `tag`(badge) `bar`(progress) `chart` | 指标面板 | `bar.content.value`、`chart.content.data` |

用法：

```bash
relanim new /tmp/scene1 --template stack                 # 生成 scene.json + timeline.json
relanim new /tmp/scene1 --template stack --theme neon-night --transition stagger-in
relanim verify /tmp/scene1 && relanim compile /tmp/scene1 -o /tmp/scene1/out.html
```

## 转场（`assets/transitions/*.json`）—— 可叠加的轨道片段

| 名称 | 效果 | 需要模板里有 |
|:---|:---|:---|
| `stagger-in` | `item` 组依次从下方入（`delay 0.18`） | `tags: ["item"]` |
| `fade-in` | `item` 组整体淡入 | `tags: ["item"]` |
| `outro` | 结尾 `item` 与 `heading` 依次退场 | `item` / `heading` |

`--transition` 只是把这几个 track **追加**到 timeline 并把 `duration` 抬到 `minDuration`；
事后照样能手改。**自己写错峰也可以**：给同组实体各写一条 `enter` 轨，用不同 `start`。

## 主题（`assets/themes/*.json`）

| 名称 | 观感 |
|:---|:---|
| `relanim-dark`（内置） | 深色蓝紫，默认 |
| `datasheet-light`（内置） | 浅色工程规格书底，点阵光晕 + 白卡片（实拍测评推荐） |
| `paper-light` | 米白纸感，衬线 |
| `neon-night` | 近黑 + 霓虹紫青，投影更重 |
| `mono-print` | 纯白黑白，零圆角零阴影（打印/论文风） |

主题 = 颜色 token 到具体值的映射。**场景里只写 token 名**（`color: "accent"`），
换主题只需 `relanim compile <dir> -o x.html --theme <名>`，**DSL 一个字都不用改**。

自定义主题：往 `skill/assets/themes/<名>.json` 放一份**局部覆盖**
（`{ "name": "...", "colors": { "bg": "#fff" } }`），未给的键继承内置值。

## 省 token 的改法（照做）

1. **`new` 起步，不要从空白手写。** 骨架、`version`、`canvas`、`fps`、`id`、`easing` 全都不用你写。
2. **只改要改的行**（用最小编辑，不要重写整份文件）。改成"两句不同的话"就只改两个 `content.text`。
3. **`tags` 是批量开关**：给一组实体打同一个 `tags`，就能一条轨/一条转场控制全部。
4. **一次一改，改完立刻 `verify`**（正常态 3 tok），不要攒一堆改动再验。
5. **需要看相对上一版改了什么** → `relanim verify <dir> --prev <旧scene.json>` 出 JSON Patch，
   再用 `relanim diff <旧> <新>` / `relanim patch <dir> --patch p.json` 落盘。
6. **删掉 `meta.description` 之类不必要字段**：它们在 DSL 里合法，但会让文件更大、diff 更吵。

## 从零手写时的最小骨架（12 行，够用了）

```json
{ "version": "0.1", "canvas": { "aspect": "16:9" },
  "entities": [
    { "id": "t", "type": "text", "content": { "text": "标题" }, "style": { "font_size": "3xl", "weight": "bold" } },
    { "id": "b", "type": "rect", "content": { "rounding": "md" }, "style": { "fill": "accent" } }
  ],
  "relations": [
    { "primitive": "centered", "subject": "t", "target": "b", "params": { "axis": "x" } },
    { "primitive": "relative_to", "subject": "t", "target": "b", "params": { "direction": "above", "gap": "lg" } }
  ] }
```

```json
{ "version": "0.1", "duration": 2.5, "tracks": [
  { "subject": "b", "action": "enter", "start": 0, "duration": 0.5, "params": { "from": "scale" } },
  { "subject": "t", "action": "enter", "start": 0.3, "duration": 0.5, "params": { "from": "above" } }
] }
```

## keyframe 起步轨（`--mode keyframe` 自动生成，ADR-0036）

`svg2scene --mode keyframe` 派生的时间轴**自带丰富默认动效**——起步即可渲染出有节奏的
完整动画，你只需要在其上调整时机（配音对齐/叙事顺序）或替换个别动作，不必从零补料。

形态（五层，全部机械派生、确定性）：

| 层 | 动作 | 时机 |
|:---|:---|:---|
| title（`id:"title"` 或 tags 含 heading） | `enter from:above` | t=0.0 · 0.6s |
| 锚点实体（纯被依赖者：不出现在任何非 connects 关系的 subject 位） | `enter from:scale` | t=0.4 起 · stagger 0.3 |
| 其余实体（拓扑序：被依赖者先入场；同层按声明序） | `enter from:below` | 锚点后接续 · stagger 0.25 |
| connects 主体 | `draw`（0→1 · 0.9s） | 两端实体入场完成后 +0.3 |
| 强调实体（`data-focus="true"`，至多 1 个） | `emphasize pulse` | 全部入场后 +0.5 |

硬不变量：**结束态 = 构图**（enter/draw/emphasize 终态中性，`fidelity --final` 强制）；
**enter 前不可见**（opacity 0 起点）；连线未 draw 前不出现（stroke_progress 0）。
未声明 `data-focus` 则没有 emphasize 轨。拓扑出现循环依赖时按声明序兜底（不报错、不引入随机性）。

调度建议：在派生轨之上做**加法编辑**——改 `start` 对齐配音、插入 `move`/`exit`/`morph`，
不要删掉 enter/draw 的终态中性结构（否则最终帧验收会点名）。

## ⚠️ 文字叠在形状上时，必须加 `contains` 断言

`rect` / `circle` 的尺寸是**固定的**（`rect` = 160×100），而 `text` 的宽度按内容算。
把二者居中叠放时，**文字一变长就会溢出卡片**，而且**引擎不会主动报错** ——
各实体都是按自己的规则算尺寸的，都对。

**约定**：凡"文字叠在形状上"的模板，必须

1. 让形状尺寸**跟随文字**（`sized_like` 卡片→标签）
2. **加 `contains` 断言**兜底（这是唯一能机械抓到溢出的机制）

```jsonc
{ "id":"r-size-a", "primitive":"sized_like", "subject":"cardA", "target":"labelA",
  "strength":"required", "params": { "dimension":"both", "scale": 1.35 } },
{ "id":"label-a-fits", "type":"contains", "subject":"cardA", "subjects":["labelA"] }
```

> 教训来源：`compare` 模板原来把固定 160px 的卡片和文字叠加，
> 模板自带短文字（"方案 A"）看不出问题，**换成"绿茶 · 80°C"就溢出了**，
> 且当时**没有任何 check 能发现**。现在已修 + 已加断言。

## 出片：`export --format gif|mp4`

单帧/多帧（SVG）与成片（GIF/MP4）是**同一个 `export` 命令**，差别只在 `--format`：

```bash
relanim export <dir> --format svg   --at 1.2 -o f.svg          # 某一时刻的一帧
relanim export <dir> --format times --times 0,1,2 -o frames/   # 若干个时刻的多帧
relanim export <dir> --format gif   -o out.gif  [--fps 25] [--width 640] [--frames 60]
relanim export <dir> --format mp4   -o out.mp4  [--fps 30] [--crf 18]
relanim export --format doctor                                  # ffmpeg/librsvg 自检
```

- 成片**离线**、**零 npm 依赖**：系统 `ffmpeg` 直接解 SVG 帧（ADR-0019），**不起浏览器**
- `--width` 等比缩放（高度取偶）；`--frames N` 是**重采样**：N 帧铺满时间轴，时长变 `N/fps`
- 没装带 `librsvg` 的 ffmpeg 时，命令**直接报错并给出替代路径**（用 `--format times` 拿帧）
- 产物默认落在场景目录（`out.gif` / `out.mp4`）—— 注意别把生成物提交进版本库
