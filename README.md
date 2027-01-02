<div align="center">

<img src="docs/assets/hero-banner.png" alt="relanim — 关系代数驱动的 2D HTML 动画引擎" width="100%" />

# relanim

**关系代数驱动的 2D HTML / SVG / MP4 动画引擎**

> 模型只声明「谁相对谁怎样、何时发生」；<br/>
> 坐标由确定性求解器算出，产物是可离线播放的**单文件 HTML**、**GIF / MP4** 与 **SRT 字幕成片**。

<p>
  <a href="https://github.com/liu-nexotic/relanim/actions/workflows/check.yml"><img src="https://img.shields.io/github/actions/workflow/status/liu-nexotic/relanim/check.yml?branch=main&label=CI%20%E9%97%B8%E9%97%A8&style=flat-square&logo=github" alt="CI" /></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 22" />
  <img src="https://img.shields.io/badge/%E9%97%B8%E9%97%A8-21%20%E9%81%93%E5%85%A8%E7%BB%BF-0ea5e9?style=flat-square" alt="21 Gates" />
  <img src="https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E4%BE%9D%E8%B5%96-kiwi.js%20(%E5%94%AF%E4%B8%80)-6366f1?style=flat-square" alt="Single Runtime Dep" />
  <img src="https://img.shields.io/badge/ADRs-37-f59e0b?style=flat-square" alt="37 ADRs" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#实时渲染效果">效果预览</a> ·
  <a href="#核心架构">核心架构</a> ·
  <a href="#视觉与编排能力">视觉能力</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#工程验证">工程验证</a> ·
  <a href="#ai-agent-skill">Agent Skill</a> ·
  <a href="WINDOWS.md">Windows 指南</a>
</p>

</div>

---

## 为什么做 relanim

| 常见痛点 | relanim 的解法 |
|:---|:---|
| 大模型缺少空间几何直觉，手写坐标易重叠溢出 | **关系代数 DSL**：用 `relative_to` / `inside` / `distributed` / `connects` 表达位置，禁绝对坐标 |
| 整页生成 HTML/JS 动画代码成本高、易漂移 | **声明式词表 + 确定性引擎**：模型专注分镜与叙事，求解/渲染/导出全由引擎完成 |
| 生成长视频节奏僵硬、前 3 秒放完干晾十几秒 | **三轴规范 + 音画对齐**：`plan` 构图校验 + 双轨文案 `manifest.json` + `retime` 句界卡点 |
| 模型“看不见”画面且反复全量重写 | **五通道紧凑反馈（≈10 tok）+ JSON Patch 补丁**；可选 VLM 视觉感知复核 |

> 一句话：**把昂贵的语言推理集中在创意、分镜与审美，把重复的几何求解与渲染合成下沉到确定性计算。**

---

## 实时渲染效果

以下动图由 **relanim 引擎自身** 直接从 SVG 关键帧编译并离线导出（`datasheet-light` 主题 · `card` 图标与 `Key: Value` 排版 · `flow` 动态虚线连线 · `emphasize` 脉冲光环）：

<p align="center">
  <img src="docs/assets/demo-showcase.gif" alt="relanim 引擎实时渲染演示" width="90%" />
</p>

---

## 核心架构

<p align="center">
  <img src="docs/assets/architecture.svg" alt="relanim 全链路架构图" width="100%" />
</p>

| 层级 | 职责 | 核心目录 / 规范 |
|:---|:---|:---|
| **规划与三轴层** | 判类套模板（P0–P5）、`storyboard.json` 校验与审美 Lint、双轨文案 `manifest`、音画对齐 | `skill/references/` · `packages/cli/bin/{plan,retime}.mjs` |
| **场景层** | 声明有什么（12 种实体 · 10 个关系原语 · 区域槽位 · 静态断言 · `safe_area_bottom`） | `docs/schema/scene.schema.json` |
| **布局层** | 关系原语 → Cassowary 约束求解 → 防重叠/防穿框折线/安全区钳制（`Kiwi.js`） | `packages/layout/` |
| **时间轴层** | 11 种动作 · 10 种缓动 · 关键帧轨 · 全局 `camera` 运镜 → 无状态纯函数 `sample(t)` | `packages/timeline/` |
| **渲染与导出层** | SVG 纯函数渲染 · 单文件离线 HTML · 32 项内置图标 · `data-preserve` 原生矢量 · GIF/MP4 | `packages/render/` · `packages/export/` |
| **反馈与门禁层** | 五通道预算反馈（`C/L/T/K/D`）· JSON Patch 增量补丁 · 几何/文字/字幕安全区保真检查 | `packages/feedback/` · `scripts/` |

---

## 视觉与编排能力

### 1. 6 大构图原型 + 审美/节奏 Lint

告别千篇一律的“三等分卡片”。在 `storyboard.json` 中为每镜指定 `layout`，`relanim plan` 自动生成对应空间骨架并检查**相邻镜构图重复、纯同类型堆砌、长镜死帧风险、缓动性格单一**（加 `--strict-lint` 可作为硬门禁）：

<p align="center">
  <img src="docs/assets/archetypes-preview.svg" alt="relanim 6 大构图原型" width="100%" />
</p>

### 2. 内置 32 项圆角单线矢量图标（零外链）

全部内嵌于 `packages/render/src/svg.mjs`，随主题自动换色，搭配 `variant: "card"`、`align: "left"` 与 `Key: Value` 自动 `<tspan>` 轻重对比排版，开箱即有工程规格书质感：

<p align="center">
  <img src="docs/assets/icons-grid.svg" alt="relanim 内置 32 项矢量图标库" width="100%" />
</p>

### 3. 更多渲染与动画亮点

- **原生矢量透传**：`<g data-preserve="true">` 清洗脚本/事件后直通渲染复杂芯片封装、面板示意图与数据图表。
- **精确源折线 & 防穿框路由**：支持 `data-wire` 显式对齐子端口；`elbowPoints()` 自动检测混合边法线并外引 `stub` 绕开边框。
- **动态连线与运镜**：虚线 `draw` 走白色生长 `<mask>`（零撕裂）；`content.flow: true` 驱动纯时间函数流动光点；顶层 `timeline.camera` 支持平滑推拉运镜。
- **主题系统**：内置 `relanim-dark`、`datasheet-light`、`paper-light`、`neon-night`、`mono-print`（`color-scheme` 随背景亮度自动派生）。
- **字幕安全区 & 封面规范**：统一锁死 `1920×1080` 底部 `130px`（`y > 950`）为字幕带，配合 `fidelity --final --fit --subtitle-safe` 机械验收，并提供 `16:9` / `4:3` 独立构图封面提示词规范。

---

## 快速开始

要求 **Node ≥ 22**；导出 GIF/MP4 需系统安装带 `librsvg` 的 `ffmpeg`（Windows 详见 [WINDOWS.md](WINDOWS.md)，请用 `npm.cmd` 替代 `npm`）。

```bash
npm ci

# 1) 跑通全部 21 道离线确定性闸门（无需任何模型或网络）
npm run check

# 2) 单场景编译为自包含离线 HTML / 导出 GIF 或 MP4
npm run compile -- demos/bench-01 -o var/bench-01.html
npm run export  -- demos/bench-01 -o var/bench-01.gif
npm run export  -- --doctor   # 自检 ffmpeg / librsvg / Node

# 3) 多镜长动画全链路（分镜校验 → keyframe 摄取 → 音画对齐 → 门禁验收）
node skill/scripts/relanim.mjs plan storyboard.json --out proj/ --strict-lint
node skill/scripts/relanim.mjs svg2scene proj/svg/sc01.svg --mode keyframe --out proj/scenes/sc01
node skill/scripts/relanim.mjs retime proj/ --manifest proj/audio/manifest.json --adelay 0.25 --tail 0.8
node skill/scripts/relanim.mjs verify proj/scenes/sc01
node skill/scripts/relanim.mjs fidelity proj/scenes/sc01 --final --fit --subtitle-safe
```

### 最小场景示例（零绝对坐标）

```json
{
  "version": "0.1",
  "canvas": { "aspect": "16:9", "safe_area": "md" },
  "entities": [
    { "id": "title", "type": "text", "content": { "text": "关系代数动画" },
      "style": { "font_size": "3xl", "weight": "bold" }, "region": "top" },
    { "id": "a", "type": "badge", "content": { "text": "布局", "icon": "cpu" }, "style": { "variant": "card" } },
    { "id": "b", "type": "badge", "content": { "text": "时间轴", "icon": "clock" }, "style": { "variant": "card" } }
  ],
  "relations": [
    { "primitive": "centered", "subject": "title", "region": "top", "params": { "axis": "x" } },
    { "primitive": "relative_to", "subject": "a", "target": "title", "params": { "direction": "below", "gap": "xl" } },
    { "primitive": "relative_to", "subject": "b", "target": "a", "params": { "direction": "right", "gap": "lg" } }
  ]
}
```

```json
{
  "version": "0.1",
  "duration": 2.5,
  "tracks": [
    { "subject": "title", "action": "enter", "start": 0, "duration": 0.5, "params": { "from": "below" } },
    { "subject": "a", "action": "enter", "start": 0.4, "duration": 0.45, "easing": "ease_out_back" },
    { "subject": "b", "action": "enter", "start": 0.65, "duration": 0.45, "easing": "ease_out_back" }
  ]
}
```

---

## AI Agent Skill

`skill/` 是开箱即用的渐进式披露 Agent Skill（元数据 `99 tok ≤ 100`，主体 `122 行`，按需路由 **13 份参考规范**）：

| 主题 | 参考文档 |
|:---|:---|
| 场景 / 关系 / 动作 / 反馈 / 模板 | `scene.md` · `relations.md` · `actions.md` · `feedback.md` · `templates.md` |
| SVG 摄取与 Keyframe 模式 | [skill/references/svg2scene.md](skill/references/svg2scene.md) |
| 分镜脚本、时间轴与 `plan` / `retime` | [skill/references/storyboard-spec.md](skill/references/storyboard-spec.md) |
| 语音双轨文案、`manifest` 与字幕同步 | [skill/references/voice-and-sync.md](skill/references/voice-and-sync.md) |
| 美术素材红线与审美验收 | [skill/references/art-direction.md](skill/references/art-direction.md) |
| 6 大构图原型与 `data-preserve` 矢量配方 | [skill/references/layout-and-assets.md](skill/references/layout-and-assets.md) |
| 五段节拍、动效配方与缓动性格 | [skill/references/choreography.md](skill/references/choreography.md) |
| 5 类视频路由矩阵与 P0–P5 提示词卡 | [skill/references/creative-prompts.md](skill/references/creative-prompts.md) |
| 字幕安全区规避与 16:9 / 4:3 双比例封面 | [skill/references/cover-and-delivery.md](skill/references/cover-and-delivery.md) |

---

## 工程验证

| 指标 | 实测结果 |
|:---|:---|
| 全量离线闸门（`npm run check`） | **21 道闸门全绿**（含负向对照） |
| 场景级回归快照 | **36 场景 × 5 帧 = 315 条断言**（`scripts/snapshots/scenes.json`） |
| 布局确定性与性能 | 100 runs/bench 字节一致 + 跨进程 3/3；30 实体 1080p 中位数 **≈3.1 ms** |
| 五通道反馈预算 | 正常态合计 **≈10 tok < 100**（超限自动指针化落盘 `patch.json`） |
| 实体验收与导出 | 12 类型渲染 **54/54** · 导出 **48/48** · `skill:verify` **32/32** |
| 分镜/对齐与摄取 | `svg2scene:verify` **35/35** · `storyboard:verify` **48/48** · `plan-retime:verify` **14/14** |
| 架构决策与运行依赖 | **37 条 ADR**；唯一运行时 npm 依赖 **`kiwi.js`** |

<details>
<summary>展开查看全部 21 道闸门清单</summary>

1. `verify-dsl`（DSL Schema 校验）
2. `layout-verify`（期望关系矩阵）
3. `gen-expected --check`（期望矩阵漂移反查）
4. `layout-primitives`（10 原语语义 + 混合边防穿框）
5. `layout-hardening`（安全区 / 拥挤缩放 / 碰撞分离）
6. `layout-determinism`（跨轮次 / 跨进程字节一致）
7. `layout-bench`（30 实体求解性能）
8. `timeline-verify`（纯函数 / 乱序可寻址）
9. `e2e-verify`（离线单文件 HTML 编译）
10. `feedback-meter`（五通道 token 计量硬上限）
11. `feedback-faults`（20 项注入故障定位）
12. `diff-verify`（JSON Patch 双向等价与指针化）
13. `skill-verify`（元数据/词表/子命令/路由/主题/模板/demo 32 项断言）
14. `export-verify`（GIF/MP4 导出与帧数不变量）
15. `regression-verify`（36 场景 × 5 帧 = 315 条回归快照）
16. `render-types`（12 种实体类型渲染断言 54/54）
17. `schema-defaults`（默认值双向锁）
18. `schema-consumed`（参数消费双向锁）
19. `svg2scene-verify`（SVG 摄取 / keyframe / `data-preserve` K12b）
20. `storyboard-verify`（精确几何 / `wire` / `fidelity --final` / 覆盖率）
21. `plan-retime-verify`（6 大构图原型 / 审美 Lint / `--strict-lint` / 句界 `retime`）

</details>

---

## 仓库结构

```text
relanim/
├── packages/
│   ├── core/       跨层共享的 DEFAULTS / CONSUMED 事实表（零依赖）
│   ├── layout/     关系原语 → Kiwi 约束求解 → 防穿框连线 → 文本/字幕适配检查
│   ├── timeline/   动作 / 关键帧 / camera 运镜 → sample(t) 纯函数
│   ├── render/     SVG 后端、32 项内置图标、flow/mask 动效、单文件 HTML 打包
│   ├── feedback/   五通道反馈（C/L/T/K/D）与 RFC 6902 JSON Patch
│   ├── export/     ffmpeg + librsvg 离线直出 GIF / MP4
│   ├── local/      可选本地模型适配层与无感回退
│   └── cli/        compile / export / synth / svg2scene / fidelity / plan / retime
├── skill/          Agent Skill（SKILL.md + 13 份 references + CLI + 模板/转场/主题/demos）
├── scripts/        21 道离线闸门 + 回归快照 + 可选 VLM 验收
├── docs/           设计文档、Schema、37 条 ADR、研究报告与 README 美术资产（docs/assets/）
└── demos/          手写基准场景（bench-01..03）
```

---

## 可选：VLM 渲染验收

`npm run vlm:check` 让视觉模型只做结构化感知（读文字 / 框），**几何判定仍留在本地确定性代码**：

```bash
export VLM_BASE_URL=http://127.0.0.1:<port>/v1
export VLM_MODEL=qwen3-vl-8b
npm run vlm:check -- demos/bench-01 --frames 1
```

配置示例见 [vlm.config.example.json](vlm.config.example.json)。API key 只放环境变量，切勿提交进仓库。

---

## 文档导航与边界

- **文档**：[INSTALL.md](INSTALL.md) · [WINDOWS.md](WINDOWS.md) · [AGENTS.md](AGENTS.md) · [docs/design.md](docs/design.md) · [docs/roadmap.md](docs/roadmap.md) · [docs/adr/](docs/adr/)
- **明确不做**：不做具象插画或角色绘制；拥挤控制仅保留 `scale`（ADR-0011）；单场景实体上限 24（ADR-0033）；`group` 不是第二套坐标系；本地/视觉模型永远不在确定性核心链路上（ADR-0018）。

---

## License

本项目采用 [MIT License](LICENSE) 开源许可。
