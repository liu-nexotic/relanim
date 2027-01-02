# 分镜脚本、时间轴与语音轴规范（Storyboard · Timeline · Voice）

> **核心原则**：先定「分镜轴 + 语音轴 + 时间轴」三轴契约，再画关键帧 SVG / 写 DSL；禁止跳过规划直接盲写代码。
> 本规范覆盖：结构化分镜脚手架（`storyboard.json`）、时间轴调度、`retime` 音画对齐与门禁闭环。
> 配套规范：素材与审美质量见 [art-direction.md](art-direction.md)；构图原型与素材丰富度见 [layout-and-assets.md](layout-and-assets.md)；动效编排与节拍见 [choreography.md](choreography.md)；视频类别路由与分阶段提示词卡见 [creative-prompts.md](creative-prompts.md)；双轨文案、TTS 合成护栏、混流字幕与标准提示词模板见 [voice-and-sync.md](voice-and-sync.md)。

---

## 1. 全局工程契约（动笔前锁定）

在制作第一镜前，分镜文档必须先锁定以下 5 项全局约束：

| 维度 | 规范要求 |
|:---|:---|
| **画布与模式** | 统一 `16:9`（`1920×1080`）；长动画/多镜优先 `keyframe`（`svg2scene --mode keyframe`），单帧概念图用 `declarative`。 |
| **字幕安全区** | 含配音/字幕的视频，内容下边界默认预留底部 `130px`（`y ≤ 950`），或声明 `canvas.safe_area_bottom: 130`。 |
| **实体红线** | 单镜实体总数 **≤ 24**（含 `connects` 连线，ADR-0033）；`id` 严格匹配 `^[a-z][a-z0-9_-]*$`。超限必须拆镜（总览镜 + 拆解镜）。 |
| **全片色彩语义表** | 全片锁定单一主题（如 `datasheet-light` / `relanim-dark`），并在分镜开篇定义 Token 语义映射（如 `primary`=核心、`accent`=高速链路、`success`=正常/启用、`danger`=否定/告警、`muted`=未启用），跨镜不得混用。 |
| **素材与透传策略** | 实拍图在 SVG 中只放 `<image>` 占位，摄取后注入 `data:image/...;base64`；精细插画/芯片封装标 `data-preserve="true"` 透传原生矢量；装饰元素标 `data-decor="true"`。画质、图标清单、留白与审美验收见 [art-direction.md](art-direction.md)。 |

---

## 2. 分镜脚本标准结构（每镜 6 要素）

每镜在分镜脚本中必须写清以下 6 项：

1. **叙事目标**：本镜只讲清哪 1 个核心结论（避免跨镜剧透或复读）。
2. **旁白双轨文案（如有配音）**：`narration`（规范书面/字幕用）与 `tts_text`（TTS 读法与停顿标记，规则见 [voice-and-sync.md](voice-and-sync.md)）。
3. **构图与实体清单**（≤24e）：列出实体 `id`、`type`、`variant`、`tone`、`icon`、`align`、`data-preserve`；每镜 `data-focus="true"` 至多 1 个；标明开启 `flow: true` 的连线。
4. **关系约束**：主体对齐、分布、嵌套与 `connects` 起止端口。
5. **时间轴锚点表（Cue Sheet）**：每个动作与口播关键词句/节拍的对应关系。
6. **运镜计划（可选）**：是否使用 `camera` 推近局部（`target` + `zoom`）及何时回拉 `canvas`。

---

## 3. 结构化分镜脚手架规范（`storyboard.json`）

当需要多镜协同、自动化检查或生成骨架时，分镜可结构化为 `storyboard.json`（使用 `relanim plan <storyboard.json> --out <dir>` 校验并派生各镜 `keyframe.svg` 与初始 `timeline.json`）。

### 3.1 数据结构（v0.1）

```json
{
  "version": "0.1",
  "title": "全片标题",
  "theme": "datasheet-light",
  "canvas": { "aspect": "16:9", "safe_area": "md", "safe_area_bottom": 130 },
  "palette_semantics": {
    "primary": "主控与核心模块",
    "accent": "高速链路与亮点",
    "success": "正常/启用/确认",
    "warning": "次级节点/压测",
    "danger": "否定/警告/缺失",
    "muted": "未启用/背景注释"
  },
  "scenes": [
    {
      "id": "sc03a-cpu",
      "layout": "dashboard",
      "goal": "说明 CPU 核心工艺、核数与算力三项 KPI",
      "narration": "核心规格方面，CPU 采用 6nm 制程工艺……",
      "tts_text": "核心规格方面，CPU 采用 6 纳米制程工艺……",
      "entities": [
        { "id": "title", "type": "text", "text": "核心规格 · CPU", "style": { "font_size": "3xl", "weight": "bold" } },
        { "id": "c1", "type": "badge", "text": "6 nm", "tone": "primary", "icon": "chip", "style": { "variant": "card", "align": "left" } },
        { "id": "c2", "type": "badge", "text": "4× A73", "tone": "accent", "focus": true, "style": { "variant": "card" } }
      ],
      "relations": [
        { "primitive": "distributed", "subjects": ["c1", "c2"], "params": { "axis": "x", "gap": "xl" } }
      ],
      "cues": [
        { "at": "0.0", "subject": "title", "action": "enter", "params": { "from": "above" } },
        { "at": "0.25", "subject": "c1", "action": "enter", "params": { "from": "below" }, "anchor_text": "6 纳米" },
        { "at": "0.55", "subject": "c2", "action": "enter", "params": { "from": "below" }, "anchor_text": "A73" },
        { "at": "0.80", "subject": "c2", "action": "emphasize", "params": { "kind": "pulse" } }
      ],
      "camera": [
        { "at": "0.55", "duration": 0.8, "target": "c2", "zoom": 1.35 },
        { "at": "0.88", "duration": 0.6, "target": "canvas", "zoom": 1.0 }
      ]
    }
  ]
}
```

### 3.2 脚手架静态校验规则（生成前拦截）
- **结构合法**：`scenes[].id` 唯一且匹配 `^[a-z][a-z0-9_-]*$`；每镜 `goal` 非空。
- **数量红线**：单镜 `entities.length <= 24`；`focus === true` 的实体至多 1 个。
- **语义对齐**：实体声明的 `tone` 必须在 `palette_semantics` 中登记（`"none"` / `"fg"` / `"bg"` 除外）。
- **引用完备**：`relations`、`cues`、`camera.target` 引用的实体 `id` 必须全部存在于本镜 `entities` 中（`"canvas"` 除外）。
- **构图原型合法**：可选 `layout` 必须是 `hero` / `split` / `hub` / `annotated` / `dashboard` / `stack` 之一。
- **审美与节奏 Lint**（默认输出 `⚠` 提示，加 `--strict-lint` 可转硬失败）：检查相邻镜 `layout` 重复、主体 ≥3 全同类型（素材单一）、长镜 `duration > 8s` 节拍稀疏/死窗、多动作单一 `easing`。

### 3.3 脚手架派生规则
- **关键帧 SVG**：为每镜生成 `1920×1080` 骨架 SVG（含 `data-canvas`、`data-theme`、`data-ent`、`data-rel` 及基于 `safe_area_bottom` 避让的初始占位框），供人工或 Agent 精修构图。
- **时间轴占位**：`cues[].at` 若为 `[0, 1]` 归一化比例或带 `anchor_text`，按默认预计时长先生成初始 `timeline.json`，再由 `retime` 对齐真实配音时长。

---

## 4. 时间轴（`timeline.json`）与音画自动对齐规范

### 4.1 五层起步与调度顺序
1. **第 1 层（`0.0s`）**：`title` 入场（`enter` `above`）。
2. **第 2 层（`0.4s+`）**：核心锚点/容器入场（`enter` `scale` 或 `left`）。
3. **第 3 层（随口播节奏）**：子实体/卡片按叙事逻辑错峰入场（`enter` `below`/`right`）。
4. **第 4 层（两端实体就位后 `+0.3s`）**：`connects` 连线 `draw`（虚线由引擎自动走 `<mask>` 无撕裂；需持续信号感时开启 `flow: true`）。
5. **第 5 层（停顿/转折点）**：`emphasize`（`pulse`/`bounce`）、背景降权（`fade` `to: 0.35`）或 `camera` 局部特写。

### 4.2 硬不变量（门禁必检）
- `enter` 之前实体 `opacity = 0`；`draw` 之前 `stroke_progress = 0`；
- 动画结束态必须回到完整构图（禁止用 `exit` 隐藏源实体或留半绘连线）；
- `camera` 轨在切镜前建议平滑回拉至 `canvas`（`zoom: 1`）或稳态停在主焦点。

### 4.3 音画自动对齐规范（`retime` 契约）
有配音场景的时长与轨道对齐必须遵循确定性公式，禁止靠手工盲猜秒数（双轨文案、防跑飞、`manifest.json` 与字幕标准见 [voice-and-sync.md](voice-and-sync.md)）：

- **总时长公式**：
  $$\text{duration} = \text{audio\_duration} + \text{adelay}\,(0.25\text{s}) + \text{tail\_pad}\,(0.6\text{–}1.0\text{s})$$
  其中 `adelay = 0.25s` 对应 ffmpeg 混流时的配音起播延迟，`tail_pad` 为尾帧呼吸定格时间。
- **输入源**：
  - `manifest.json`：包含每镜 `id`、`duration`（实测音频秒数），可选 `segments`（句界起止时间戳与文本）。
  - 分镜 `cues` 或初始 `timeline.json`。
- **重算规则**：
  1. **锚点匹配优先**：若 `cue` 指定了 `anchor_text` 且 `manifest` 含句界时间戳，则该动作 `start = sentence_start + adelay`（偏差控制在 `±0.2s`）。
  2. **比例缩放兜底**：无句界时间戳时，按可用时间窗 `usable = duration - tail_pad - 0.25` 对相对时间做线性映射，并保持最小间隔（如相邻入场间隔 ≥ `0.25s`）。
  3. **因果守恒**：重算后若某条 `draw` 轨早于其两端实体的 `enter` 结束时间，自动后推至 `max(from_end, to_end) + 0.15s`。
  4. **尾帧锁止**：所有动作结束时间 `start + duration` 必须 `<= timeline.duration - 0.4s`，确保尾帧定格完整构图通过 `fidelity --final`。

---

## 5. 制作与门禁验收闭环

1. **规划阶段**：产出分镜文档 / `storyboard.json` → 校验实体数 ≤ 24、色彩语义表一致、无跨镜内容重复。
2. **关键帧阶段**：生成或精修 `1920×1080` keyframe SVG → `relanim svg2scene <svg> --mode keyframe --out <dir>`。
3. **时间轴阶段**：按 Cue Sheet 与 `manifest.json` 对齐 `timeline.json`。
4. **门禁验收**（缺一不可）：
   - `relanim verify <dir>`（期望 `ok Ne`）
   - `relanim fidelity <dir> --final --fit --subtitle-safe`（最终帧构图、文字不溢出、底部字幕带不侵占）
5. **导出与混流**：`relanim export` 出片（`--fps 25`）→ 关键帧目检（`t=0` / 中段 / 终帧）→ ffmpeg 混流（`adelay=250|250`）拼接。
