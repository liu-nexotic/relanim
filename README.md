# relanim

**关系代数驱动的 2D HTML 动画引擎。**

> 模型只说“谁在谁左边、什么时候入场”；坐标由确定性求解器算，
> 产物是可离线播放的**单文件 HTML**（也可导出 GIF / MP4）。

[![check](https://github.com/liu-nexotic/relanim/actions/workflows/check.yml/badge.svg)](https://github.com/liu-nexotic/relanim/actions/workflows/check.yml)

> **给 Agent**：clone 本仓库 → `npm ci` → `node scripts/install-skill.mjs` → 新开一个 OpenCode 会话。
> 安装脚本会把技能放进 `~/.config/opencode/skills/relanim`，并生成 `relanim` 命令。

## 安装（Agent 可直接照做）

**Linux / macOS**

```bash
git clone https://github.com/liu-nexotic/relanim.git
cd relanim
npm ci
node scripts/install-skill.mjs
relanim doctor
```

**Windows PowerShell**

```powershell
git clone https://github.com/liu-nexotic/relanim.git
cd relanim
npm.cmd ci
node scripts/install-skill.mjs
relanim doctor
```

安装完成后：

1. 新开一个终端（让 PATH 生效）
2. `relanim doctor` 应显示 node / 引擎根 / kiwi.js 全 ok
3. **新开一个 OpenCode 会话**，技能列表里会出现 `relanim`

详细说明（含 ffmpeg、VLM、卸载）见 **[INSTALL.md](INSTALL.md)**；Windows 细节见 **[WINDOWS.md](WINDOWS.md)**。

## 它解决什么

| 矛盾 | relanim 的解法 |
|:---|:---|
| 语言模型没有空间几何直觉 | **关系代数**替代绝对坐标：`relative_to` / `inside` / `distributed` … |
| 全量生成动画代码 Token 成本高 | 只写声明式 DSL，编译与布局交给确定性引擎 |
| 模型“看不见”渲染结果 | 五通道文本反馈 + 关系矩阵，**沉默即正确** |
| 反复调试反复重写 | JSON Patch 增量补丁；超预算自动落文件 + 一行指针 |

一句话：**把昂贵的语言推理集中在创意规划，把重复的代码合成下沉到确定性计算。**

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

## 已经验证到什么程度

| 证据 | 结果 |
|:---|:---|
| `npm run check` | **19 道闸门**，Linux / Windows 11 均实测全绿 |
| 场景回归 | **35 场景 × 5 帧 = 307 条断言**，基准只读 |
| 布局确定性 | 100 runs/bench 字节一致 + 跨进程 3/3 |
| 性能 | 30 实体 1080p 中位数 **≈3.1 ms** |
| 反馈预算 | 正常态五通道合计 **10 tok < 100** |
| 导出 | 48/48；ffprobe 逐帧复核 + 纯 JS 容器解析交叉验证 |
| 实体渲染 | 12 种类型逐一断言 42/42（闭集扩容会先红） |
| schema 契约 | 默认值 61/61 · 63/63；参数消费 21/21 groups · 44/44 keys |

闸门全部带**负向对照**：篡改快照、改关系方向、删通道、注入渲染 bug 都会判红并点名。

## 仓库结构

```
packages/     core / layout / timeline / render / feedback / export / cli
scripts/      19 道闸门 + 回归快照 + VLM 验收
skill/        Agent Skill（SKILL.md + references + CLI + assets + demos）
demos/        3 个手写基准场景
docs/         design / roadmap / schema / ADR
references/   实体词典、关系原语、动作库
```

唯一运行时依赖：**`kiwi.js`**（Cassowary 增量单纯形）。

## 可选：VLM 渲染验收

`relanim vlm` 用视觉模型“看”渲染帧，但**判定在确定性代码里**：
VLM 只输出文字/框，序数比较与 2px 细线/空心环检测由本地代码完成。

```bash
# 需要一个 OpenAI 兼容视觉端点（本地/云端皆可；没有内置默认端点）
cp vlm.config.example.json vlm.config.json
relanim vlm demos/bench-01 --frames 1     # → VLM OK 1/1 · 9/9 claims
```

- 本地端点可以在 `vlm.config.json` 里配 `localStart` 按需拉起，
  服务端闲置 `idleSeconds`（默认 120s）后自动退出释放显存（ADR-0027）。
- 模型权重不随仓库分发；Windows 本地 Qwen3-VL 部署见 [WINDOWS.md](WINDOWS.md)。
- **API key 只放环境变量，不要提交。**

## 文档

| 文档 | 内容 |
|:---|:---|
| [INSTALL.md](INSTALL.md) | 安装 / 验收 / 卸载 |
| [WINDOWS.md](WINDOWS.md) | Windows 11 实测环境与差异 |
| [AGENTS.md](AGENTS.md) | 项目硬规则（AI 开发会话） |
| [docs/design.md](docs/design.md) | 架构意图与边界 |
| [docs/roadmap.md](docs/roadmap.md) | 分期计划 |
| [docs/adr/](docs/adr/) | 架构决策记录 |
| [docs/schema/](docs/schema/) | scene / timeline JSON Schema |
| [skill/SKILL.md](skill/SKILL.md) | Agent 使用入口 |

> 公开仓库只包含引擎、技能和设计文档；内部会话日志、交接/看板/进度记录不随公开仓库分发。

## 明确不做 / 边界

- Canvas 后端、Lottie / AnimTOON 导出（ADR-0003 预留为可插拔后端）
- 拥挤控制只保留 `scale`；`wrap` / `drop` 明确不做（ADR-0011）
- 单场景实体上限 12；`group` 不是第二套坐标系
- 不做具象插画 / 角色绘制（这是关系动画引擎，不是绘图工具）
- 本地模型是**可选加速项**，永远不在确定性核心链路上（ADR-0018）

## License

[MIT](LICENSE)
