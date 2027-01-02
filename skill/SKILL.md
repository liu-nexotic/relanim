---
name: relanim
description: "Build 2D HTML/SVG animations by declaring relations instead of coordinates. TRIGGER when the user asks for an animation, motion graphic, title card, animated scene, or timeline, or names relanim. DO NOT TRIGGER for figurative illustration or character drawing (use a vector tool instead), static images, plain code, or engine internals."
---

# relanim — 关系代数动画

**你只写"谁相对谁怎样"与"何时发生"**：坐标由确定性求解器算，产物是可播放的**单文件 HTML**。

- 场景 = `scene.json`（实体 + 关系）· 时间 = `timeline.json`（动作 + 时长 + 缓动）
- 反馈 = `relanim verify` 的**五通道文本**：正常态一行 `ok 4e`，只有异常才展开
- DSL 里出现 `x` / `y` / `px` / `width` 的**数值**即 bug（`C:` 通道会顶回来）—— 写关系，不写坐标

## 先决条件

```bash
relanim doctor     # node ≥22 · 引擎根 · kiwi.js
```

命令不在 PATH 时用：`node "$HOME/.config/opencode/skills/relanim/scripts/relanim.mjs" <命令>`。
引擎根解析：`$RELANIM_ROOT` → 本技能向上找仓库 → `~/relanim`。`doctor` 不给 `ok` 就先修它。

## 工作流（七步，别跳）

0. **规划 —— 多镜/长动画/配音视频先锁三轴标准**（读 `references/creative-prompts.md`、`references/storyboard-spec.md`、`references/voice-and-sync.md`、`references/art-direction.md`）
   **判类套模板**：先按请求识别视频类别（硬件测评/原理科普/数据汇报/发布宣传/文档指南），匹配默认主题、构图轮换序列与动效签名（详见 `references/creative-prompts.md`）；
   **分镜轴**：锁定主题、`palette_semantics`、`layout` 构图原型、异构素材配额、字幕安全区（`safe_area_bottom: 130`）、每镜 ≤24 实体与唯一 `focus`，经 `relanim plan` 校验与审美 Lint；
   **语音轴**：拆分 `narration`（字幕用）与 `tts_text`（TTS 读法用），串行防跑飞合成并产出 `audio/manifest.json`；
   **时间轴**：按 `cue` / 句界锚点与实测时长执行 `relanim retime`（`audio + 0.25 + 0.8`），按五段节拍编排并守住因果序、字幕安全带（`y ≤ 930` / 底部 `130px` 留空）与尾帧完整构图。
   **封面交付**：成片同步出 `16:9` 与 `4:3` 独立构图封面（反重力中优先调用纳米香蕉 `image-generator`，详见 `references/cover-and-delivery.md`）。
1. **起步 —— 拿模板，不要写空白文件**
   ```bash
   relanim new <dir> --template stack|compare|flow|stat [--theme <名>] [--transition <名>]
   ```
2. **改 —— 只改要改的行**：文字 → `content.text`；顺序 → `relations` 里 `subjects` 的顺序；
   大小 → `style` 的命名刻度；配色 → 换主题（不要改 DSL 里的颜色值）
3. **验证** —— `relanim verify <dir>`，期望 `ok Ne`
4. **修** —— 出现 `C/L/T/K/D` 前缀时按前缀定位（读 `references/feedback.md`），**只改声明**
5. **交付** —— `relanim compile <dir> -o <dir>/out.html`（自包含、离线可播、退出码 0）
6. **迭代** —— `relanim verify <dir> --prev <旧scene.json>` 只回 **JSON Patch**：
   ≤30 tok 内联补丁；超预算则回一行指针 `D: 4 ops → <dir>/patch.json`（**补丁在该文件里**，
   读它）。两种形式都用 `relanim patch <dir> --patch p.json` 落盘，**不要重写整份 scene**

「N 场景动画」= N 个目录：`new` N 次，各自 verify + compile。场景之间不共享状态。

**预算**：3 场景任务的模型侧目标是 **E2E ≤200 tok**。做法：每场景内容改动 ≈40 tok
（约 4–6 处短编辑），`verify` / `compile` **各跑一轮就够** —— 同一个场景不要反复 verify。
`relanim new` 的模板由引擎产出，**不计**你的成本；从空白手写才贵。

## 三条硬规则

| 规则 | 说明 |
|:---|:---|
| **零绝对坐标** | 只有关系原语与区域槽位；尺寸只能来自 `type` / `style` 刻度 / `sized_like` |
| **闭集** | 实体 12 种、关系原语 10 个、动作 11 个、缓动 10 个 —— **不要发明名字** |
| **沉默即正确** | 正常态只回 `ok Ne`，不要索取坐标；要看矩阵用 `relanim layout <dir> --matrix` |

## 最小骨架

```json
{ "version": "0.1", "canvas": { "aspect": "16:9" },
  "entities": [ { "id": "t", "type": "text", "content": { "text": "标题" }, "style": { "font_size": "3xl", "weight": "bold" } } ],
  "relations": [] }
```

```json
{ "version": "0.1", "duration": 2.5, "tracks": [
  { "subject": "t", "action": "enter", "start": 0, "duration": 0.5, "params": { "from": "below" } } ] }
```

## 路由 —— 需要细节时才读，不要一次全读

| 你要做的事 | 读这个 |
|:---|:---|
| 加/改实体，配色、`regions`、`checks` | `references/scene.md` |
| 摆位置（"在左边""等距""居中""环绕"） | `references/relations.md` |
| 加入场/退场/强调/绘制，改时长与缓动 | `references/actions.md` |
| `C/L/T/K/D` 报错怎么修 · 看片/截图 | `references/feedback.md` |
| 五通道全绿但"看起来不对" · 用 **VLM** 看渲染帧 | `references/feedback.md` §VLM 渲染验收 |
| 模板与转场清单、主题、省 token 改法、**出片（gif/mp4）** | `references/templates.md` |
| 手写 SVG 概念图 → 场景（`data-ent`/`data-rel` 注解） | `references/svg2scene.md` |
| **长动画**（先出关键单帧定构图，起步自动带动效） | `references/svg2scene.md` §keyframe 模式 |
| **分镜脚本与时间轴规范**（`storyboard.json` / `plan` / `retime`） | `references/storyboard-spec.md` |
| **语音轴、字幕轴与标准提示词**（双轨文案 / `manifest` / 混流对齐） | `references/voice-and-sync.md` |
| **美术素材收集与整体审美规范**（实拍/图标/配色/留白/动效验收） | `references/art-direction.md` |
| **构图原型与素材丰富度**（6 大 `layout` / 异构配额 / 定制矢量） | `references/layout-and-assets.md` |
| **动效编排与叙事节奏**（5 段节拍 / 配方 / 缓动性格 / 防死帧） | `references/choreography.md` |
| **视频类别路由与提示词卡**（先判类套模板 / P0–P5 提示词卡） | `references/creative-prompts.md` |
| **字幕安全区规避与双比例封面**（`y≤930` / `16:9` & `4:3` / 纳米香蕉优先） | `references/cover-and-delivery.md` |

## 命令速查

```bash
relanim doctor                                   # 环境自检
relanim templates · relanim themes               # 资产清单
relanim new <dir> [--template T] [--theme N] [--transition X] [--force]
relanim verify <dir> [--prev <旧scene.json>] [--patch-out <path>] [--verbose]
relanim layout <dir> [--matrix]                  # 求解状态 + 实际/期望关系矩阵
relanim diff <旧.json> <新.json> · relanim patch <dir> --patch p.json [--target scene|timeline]
relanim compile <dir> -o out.html [--theme N] [--no-autoplay]
relanim export <dir> --format svg --at 1.2 -o f.svg        # 单帧
relanim export <dir> --format times --times 0,1,2 -o frames/  # 多帧
relanim export <dir> --format gif|mp4 -o out.gif|out.mp4      # 成片（系统 ffmpeg，离线）
relanim plan <storyboard.json> --out <dir> [--strict-lint]    # 分镜校验、原型脚手架与审美/节奏 Lint
relanim retime <dir> --manifest manifest.json                 # 按配音时长自动对齐时间轴
relanim vlm <dir> [--frames N] [--all] [--json]  # VLM 验收；本地端点按需拉起，闲置自动退出
```

## 反模式

- ❌ 手写完整 `scene.json`（≈200 tok）→ ✅ `new` 起步 + 改两行（≈10 tok）
- ❌ 一次改五处再验 → ✅ 一次一改，每次 `verify`（≈3 tok）
- ❌ 把 `--verbose` 的输出当上下文 → ✅ 默认五通道输出就够；verbose 只给人看
- ❌ 「更好看」就加坐标/绝对数值 → ✅ 改关系、改命名刻度、换主题
- ❌ 带占位图、水印低清图、彩虹撞色或超高空框出片 → ✅ 按 `references/art-direction.md` 规范收集素材与留白
- ❌ 报错就重写整个文件 → ✅ 按前缀改一处，或用 `--prev` 出补丁

## 交付自检

- [ ] 每个场景 `relanim verify <dir>` 都是 `ok Ne`，没有任何 `C/L/T/K/D` 前缀
- [ ] 每个场景都有 `out.html`（`relanim compile` 退出码 0）
- [ ] `scene.json` 里搜不到带数值的 `"x"` / `"y"` / `"px"` / `"width"` / `"height"`
- [ ] 多镜/配音视频已锁三轴：`relanim plan` 校验通过、双轨文案分离、经 `relanim retime` 对齐且 `relanim fidelity --final --fit --subtitle-safe` 全绿
- [ ] 关键帧/成片已按 `references/art-direction.md` 完成抽帧审美验收（素材清晰、比例正确、无空洞/溢出、底部 `130px` 字幕带干净无压画）
- [ ] 需要成片封面时已产出 `16:9` 与 `4:3` 双比例独立封面（反重力优先纳米香蕉），并目检文字准确性与边缘安全区
