# relanim

**关系代数驱动的 2D HTML 动画引擎。**

> 公开分发：<https://github.com/liu-nexotic/relanim>

> 模型只说“谁在谁左边、什么时候入场”；
> 坐标由确定性求解器算，产物是可离线播放的**单文件 HTML**（也可导出 GIF / MP4）。

---

## 它解决什么

| 矛盾 | relanim 的解法 |
|:---|:---|
| 语言模型没有空间几何直觉 | **关系代数**替代绝对坐标：`relative_to` / `inside` / `distributed` … |
| 全量生成动画代码 Token 成本高 | 只写声明式 DSL，编译与布局交给确定性引擎 |
| 模型“看不见”渲染结果 | 五通道文本反馈 + 关系矩阵，**沉默即正确** |
| 反复调试反复重写 | JSON Patch 增量补丁；超预算自动落文件 + 一行指针 |

一句话：**把昂贵的语言推理集中在创意规划，把重复的代码合成下沉到确定性计算。**

## 快速开始

要求 **Node ≥ 22**；导出 GIF/MP4 需要带 `librsvg` 的 `ffmpeg`（Linux 包管理器通常已带；Windows 见 [WINDOWS.md](WINDOWS.md)）。

```bash
npm ci

# 20 道闸门，离线、不需要任何模型服务
npm run check

# 编译单文件 HTML
npm run compile -- demos/bench-01 -o var/bench-01.html

# 导出 GIF（需要 ffmpeg）
npm run export -- demos/bench-01 -o var/bench-01.gif

# 环境自检（ffmpeg / librsvg / Node）
npm run export -- --doctor
```

Windows 上请用 `npm.cmd`（PowerShell 默认禁止 `npm.ps1`），完整步骤见 [WINDOWS.md](WINDOWS.md)。

## 最小场景

`scene.json` —— 没有 `x` / `y` / `px`，只有实体与关系：

```json
{
  "version": "0.1",
  "canvas": { "aspect": "16:9", "safe_area": "md" },
  "entities": [
    { "id": "title", "type": "text", "content": { "text": "关系代数动画" },
      "style": { "font_size": "3xl", "weight": "bold" }, "region": "top" },
    { "id": "a", "type": "badge", "content": { "text": "布局" } },
    { "id": "b", "type": "badge", "content": { "text": "时间轴" } }
  ],
  "relations": [
    { "primitive": "centered", "subject": "title", "region": "top", "params": { "axis": "x" } },
    { "primitive": "relative_to", "subject": "a", "target": "title",
      "params": { "direction": "below", "gap": "xl" } },
    { "primitive": "relative_to", "subject": "b", "target": "a",
      "params": { "direction": "right", "gap": "lg" } }
  ]
}
```

`timeline.json` —— 每个视觉属性都是时间的纯函数：

```json
{
  "version": "0.1",
  "duration": 2.5,
  "fps": 60,
  "tracks": [
    { "subject": "title", "action": "enter", "start": 0, "duration": 0.5,
      "params": { "from": "below" } },
    { "subject": "a", "action": "fade", "start": 0.4, "duration": 0.4 },
    { "subject": "b", "action": "fade", "start": 0.6, "duration": 0.4 }
  ]
}
```

```bash
node skill/scripts/relanim.mjs verify <dir>          # → ok 4e（异常才展开 C/L/T/K/D）
node skill/scripts/relanim.mjs compile <dir> -o out.html
```

## 四层架构

| 层 | 负责 | 输入 → 输出 | 代码 |
|:---|:---|:---|:---|
| 场景层 | 有什么 | 实体 + 内容 + 风格 | `docs/schema/scene.schema.json` |
| 布局层 | 在哪里 | 关系原语 → 精确坐标 | `packages/layout/` |
| 时间轴层 | 何时发生 | 动作 + 关键帧 → `sample(t)` 纯函数 | `packages/timeline/` |
| 渲染层 | 编译输出 | 布局 + 时间轴 → SVG / 单文件 HTML | `packages/render/` |

- **闭集**：12 种实体、10 个关系原语、11 个动作、10 种缓动。
- **硬规则**：DSL 零绝对坐标；布局字节级确定性；五通道反馈有 token 硬上限。

详见 [docs/design.md](docs/design.md) 与 [docs/adr/](docs/adr/)。

## 已经验证到什么程度

| 证据 | 结果 |
|:---|:---|
| `npm run check` | **20 道闸门**，Linux / Windows 11 均实测全绿 |
| 场景回归 | **35 场景 × 5 帧 = 307 条断言**，基准 `scripts/snapshots/scenes.json` 只读 |
| 布局确定性 | 100 runs/bench 字节一致 + 跨进程 3/3 |
| 性能 | 30 实体 1080p 中位数 **≈3.1 ms** |
| 反馈预算 | 正常态五通道合计 **10 tok < 100** |
| 导出 | 48/48；ffprobe 逐帧复核 + 纯 JS 容器解析交叉验证 |
| 实体渲染 | 12 种类型逐一断言 42/42（闭集扩容会先红） |
| schema 契约 | 默认值 60/60 · 62/62；参数消费 20/20 groups · 41/41 keys |

闸门全部带**负向对照**：篡改快照、改关系方向、删通道、注入渲染 bug 都会判红并点名。

### 20 道闸门

```
DSL 校验 · 布局期望矩阵 · 期望矩阵反查 · 原语语义 · 硬化 · 确定性 · 性能
时间轴 · 端到端编译 · 反馈计量 · 故障定位 · 差异协议
Skill 技能包 · 导出 · 35 场景回归 · 12 类型渲染
schema 默认值 · schema 参数消费
```

## 仓库结构

```
packages/
  core/      跨层共享的 DEFAULTS / CONSUMED 事实表（零依赖）
  layout/    关系原语 → 约束 → 坐标（Kiwi.js）
  timeline/  动作 + 关键帧 → sample(t)
  render/    SVG + 单文件 HTML
  feedback/  五通道反馈 + JSON Patch
  export/    ffmpeg 直吃 SVG → GIF/MP4
  cli/       compile / export / synth
scripts/     20 道闸门 + 回归快照 + VLM 验收
skill/       Agent Skill（SKILL.md + references + CLI + assets + demos）
docs/        design / roadmap / schema / ADR / research / sessions
demos/       3 个手写基准场景
```

唯一运行时依赖：**`kiwi.js`**（Cassowary 增量单纯形）。

## 可选：本地 VLM 渲染验收

`npm run vlm:check` 用视觉模型“看”渲染帧，但**判定在确定性代码里**：
VLM 只输出文字/框，序数比较与 2px 细线/空心环检测由本地代码完成。

```bash
# 任意 OpenAI 兼容视觉端点（本地/云端皆可；没有内置默认端点）
export VLM_BASE_URL=http://127.0.0.1:<port>/v1
export VLM_MODEL=qwen3-vl-8b
npm run vlm:check -- demos/bench-01 --frames 1     # → VLM OK 1/1 · 9/9 claims

# 或走技能入口：端点没起时按 vlm.config.json 的 localStart 拉起，
# 服务端闲置 120s 自动退出释放显存（ADR-0027）
node skill/scripts/relanim.mjs vlm demos/bench-01 --frames 1
```

`vlm.config.json`（gitignored）可写 `localStart` / `localStop` / `idleSeconds`；
没有 `localStart` 就不会自动拉起，避免 ADR-0026 的“隐式默认端点”。

**Windows 11 / Arc Pro B60 实测**：`bench-01` → **9/9 claims · 8.8 s**；
负向夹具 `scripts/vlm/fixtures/intrinsic` → **8/8 claims · 2.0 s**。

本地 Qwen3-VL-8B + OpenVINO 的 Windows/Linux 部署、模型获取与校验脚本见 [WINDOWS.md](WINDOWS.md)。
**API key 只放环境变量，不要提交。**

## 文档

| 文档 | 内容 |
|:---|:---|
| [AGENTS.md](AGENTS.md) | 项目硬规则（AI 会话开工前必读） |
| [HANDOFF.md](HANDOFF.md) | 当前状态、交接点、55 条坑 |
| [TASKS.md](TASKS.md) | 看板 + 文件归属 |
| [PROGRESS.md](PROGRESS.md) | 进度流水（append-only） |
| [WINDOWS.md](WINDOWS.md) | Windows 11 实测环境与已知差异 |
| [docs/design.md](docs/design.md) | 架构意图与边界 |
| [docs/roadmap.md](docs/roadmap.md) | 分期计划 |
| [docs/adr/](docs/adr/) | 26 条架构决策记录 |

## 明确不做 / 边界

- Canvas 后端、Lottie / AnimTOON 导出（ADR-0003 预留为可插拔后端）
- 拥挤控制只保留 `scale`；`wrap` / `drop` 明确不做（ADR-0011）
- 单场景实体上限 24（ADR-0033）；`group` 不是第二套坐标系
- 不做具象插画 / 角色绘制（这是关系动画引擎，不是绘图工具）
- 本地模型是**可选加速项**，永远不在确定性核心链路上（ADR-0018）

## License

本仓库尚未声明开源许可证；在公开分发前请先确定许可证。
