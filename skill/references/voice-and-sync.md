# 语音轴、字幕轴与三轴同步规范（Voice & Sync Spec）

> **三轴总纲**：有配音的动画必须统一管理三条轴，且以实测音频为时间基准：
> - **分镜轴（Storyboard）**：每镜唯一叙事目标、构图、实体清单（≤24）与素材（见 [storyboard-spec.md](storyboard-spec.md)、[art-direction.md](art-direction.md)）
> - **语音轴（Voice & Subtitle）**：双轨文案（成稿 vs TTS 口播）、配音合成、防跑飞质检、混流与字幕（本文）
> - **时间轴（Timeline）**：视觉动作 `start`/`duration`、`cue` 锚点、`flow` 连线与 `camera` 运镜（见 [actions.md](actions.md)）

---

## 1. 双轨文案规范（严禁混用）

每镜旁白必须拆分为两条独立文本，禁止拿 TTS 朗读稿直接上字幕，也禁止把易读糊的缩写原文直接送给 TTS：

| 字段 | 用途 | 写法要求 |
|:---|:---|:---|
| `narration` | 分镜审阅、**SRT 字幕显示** | 规范书面写法，如 `RG-EG310XS-E`、`br-lan`、`NAT`、`PPPoE`、`PHY`、`eMMC`、`6nm`、`4096-QAM`、`77%`、`kpps` |
| `tts_text` | **TTS 语音合成专用** | 按发音稳定性改写：易糊缩写逐字母隔开、连字符改空格、中文与拉丁缩写间用顿号/空格缓冲、长句拆短句 |

### 常见易读糊缩写转换规则（基准表）

| 书面写法（`narration`） | TTS 口播写法（`tts_text`） | 原因 |
|:---|:---|:---|
| `RG-EG310XS-E` | `RG 、EG 、310 、XS 、E` | 避免型号数字字母黏连 |
| `PHY` | `P H Y` | 连写易糊音 |
| `eMMC` | `、E M M C` | 直写易误读 |
| `br-lan` | `B R L A N` | 连读易丢音 |
| `NAT` / `PPPoE` | `N A T` / `P P P O E` | 避免被当英文词胡读 |
| `4096-QAM` | `4096 QAM` | 去掉易拖读的连字符 |
| `6nm` / `1.8GHz` / `320MHz` | `6 纳米` / `1.8 吉赫兹` / `320 兆赫兹` | 中文单位更自然 |
| `77%` / `kpps` | `百分之 77` / `千包每秒` | 避免符号跳过或糊读 |
| `Filogic` / `SFP+` / `USXGMII` / `DDR4` / `DMIPS` | 保持原文 | 常见词直写通常稳定（仍以实听为准） |

> 换新领域术语时，先做短句探针试听并把确认规则补回本项目的分镜/脚本头注。**实听为准，ASR 仅作辅助检查。**

---

## 2. 语音合成与 `audio/manifest.json` 规范

### 2.1 标准化 `audio/manifest.json`

所有有配音项目必须输出统一清单（`relanim retime` 与字幕生成共读同一事实源）：

```json
[
  {
    "id": "sc01-hook",
    "wav": "audio/sc01-hook.wav",
    "duration": 11.04,
    "sr": 24000,
    "text": "大家好，这里是一条光模块。……",
    "tts_text": "大家好，这里是一条光模块。本期来重制一下……",
    "seed": 100,
    "segments": [
      { "start": 0.0, "end": 2.4, "text": "大家好，这里是一条光模块" }
    ]
  }
]
```

- `id`：必须与 `storyboard.json` 场景 `id` 及 `scenes/<id>/` 目录名完全一致；
- `duration`：由 WAV 帧数/采样率实测得到（秒，保留 3 位小数），**禁止估算或写死**；
- `segments`（可选）：句界起止时间戳，供 `relanim retime` 按 `anchor_text` 精准卡点。

### 2.2 合成护栏（防跑飞与可复现）

1. **固定音色与 `seed`**：全片统一同一音色，每镜固定 `seed`（写入脚本或 manifest），确保局部重配音色不漂。
2. **串行与断点续传**：本地/局域网 TTS 服务默认串行调用，跳过已存在且非空的有效 WAV，避免重复消耗。
3. **复读跑飞防护**：
   - 传 `max_new_tokens` 限制单段最大生成时长（如按字数预估的 2–3 倍）；
   - 生成后校验 `duration`：常规中文口播语速约 `3.5–4.5 字/秒`，若 `duration > 75s` 或明显超过合理语速 2 倍，判定为复读跑飞，删 WAV 并换 `seed` 重试（最多 3–4 次）；
   - 若请求超时，先探活服务端忙闲状态再决定重试，避免堆积死锁请求。

---

## 3. 时间轴 × 语音轴对齐规范

1. **固定起播与尾帧公式**：
   - 混流起播延迟：`adelay = 0.25s`（ffmpeg `adelay=250|250`）；
   - 尾帧呼吸余量：`tail_pad = 0.8s`（范围 `0.6–1.0s`）；
   - 场景总时长：`duration = audio_duration + 0.25 + tail_pad`；
   - 执行命令：`relanim retime <dir> --manifest audio/manifest.json --adelay 0.25 --tail 0.8`。
2. **节奏约束**：
   - 有 `segments` 时，`cue.anchor_text` 对应动作对齐 `segment.start + adelay`（误差 `±0.2s`）；
   - 无 `segments` 时按可用区间线性缩放，同时保证：标题 `0.0s` 起播、相邻入场错峰 `≥ 0.25s`、`draw` 不早于两端实体 `enter` 结束 `+0.15s`、所有动作收尾 `≤ duration - 0.4s`；
   - 禁止“前 3 秒出完所有元素，后面干晾十几秒”或“旁白念完了画面还没出”。

---

## 4. 混流与字幕轴规范

### 4.1 音画混流基准

- 视频渲染统一 `--fps 25`（或全片统一 `30`，禁止跨镜混用帧率）；
- 每镜混流统一：`adelay=250|250,apad,aresample=48000,aformat=channel_layouts=stereo`，音频编码 AAC `192k`，加 `-shortest` 与 `-movflags +faststart`；
- 全片拼接使用 `concat` demuxer（`-c copy`），总时长 = 各镜实测时长累加。

### 4.2 字幕切分与压制标准

- **文本源**：优先取 `narration`；若从 `tts_text` 反推，必须先脱 TTS 读法（还原逐字母串、合并型号、剥离断句顿号）。
- **单条规则**：宽度上限 `30`（中文全角=`1`，半角=`0.5`）、最短 `0.9s`、最长 `8.0s`；不跨句末标点（`。！？；`）合并；剥除行尾标点。
- **静音吸附**：优先结合音频静音检测将句界吸附至真实停顿，全局起点 = 前序实测段长累加 + `0.25s`。
- **位置与样式**：
  - 画面必须预留 `safe_area_bottom: 130`（`y ≤ 950`），字幕稳落底部 `130px` 安全带内；
  - 硬字幕推荐白字深描边（`BorderStyle=1, Outline=2, Shadow=1, MarginV=24`），在浅底与深底画面上均保持高对比可读。
  - Windows 压制字幕时切换工作目录并使用相对路径，规避路径冒号/反斜杠转义问题。

---

## 5. 标准提示词模板（三轴一体化 · 可直接复用）

在启动多镜或配音动画制作时，可将以下提示词作为系统/任务规范注入：

```markdown
请按 relanim 三轴标准化流程制作本视频，严禁跳过规划直接写代码：
1. 【分镜轴】先产出 storyboard.json（锁定单一主题、palette_semantics 色彩语义表、safe_area_bottom=130、
   每镜 1 个叙事目标、实体 ≤24 且小写 id、焦点 focus 至多 1 个），用 `relanim plan` 校验通过；
   素材收集与排版严格遵循 references/art-direction.md（禁水印/低清/拉伸/占位图，优先实拍与 32 项内置图标，
   参数卡用 variant=card + align=left + Key: Value，卡片高度贴合内容）。
2. 【语音轴】每镜拆分双轨文案：narration（规范书面/字幕用）与 tts_text（按发音规则转写，易糊缩写隔开）；
   串行合成配音并启用时长防跑飞校验，产出 audio/manifest.json（实测 duration + seed + 可选 segments）。
3. 【时间轴】用 `relanim svg2scene --mode keyframe` 摄取精修 SVG 后，用 `relanim retime --manifest audio/manifest.json`
   按 audio + 0.25 + 0.8 自动对齐各镜时长与 cue；保持 draw 晚于两端入场、尾帧定格完整构图、camera 慢推慢拉切镜归位。
4. 【验收与交付】每镜必须通过 `relanim verify` 与 `relanim fidelity --final --fit --subtitle-safe`；
   渲染（统一 fps）并按 adelay=250|250 混流拼接后，从成片抽帧目检画面/留白/字幕不压画，输出 MP4 与规范化 SRT。
```
