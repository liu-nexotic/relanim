# packages/export —— GIF / MP4 / 帧序列导出（T-027 · ADR-0019）

把 `scene.json` + `timeline.json` 变成**通用视频格式**。**零 npm 依赖**：
像素由系统 `ffmpeg` 出，导出层自己只做编排（几何来自布局层，属性来自时间轴层）。

## 一句话链路

```
scene + timeline
  → packages/layout   compile()          → 坐标
  → packages/timeline compileTimeline()  → program
  → packages/render   renderFrameSVG(t)  → N 个 SVG 帧（纯函数，任意 t 直接求值）
  → ffmpeg（image2 + librsvg）           → GIF（调色板两遍）/ MP4（libx264）
  → ffprobe（-count_frames）             → **第三方复核**：真的解码并数帧
```

**为什么没有浏览器**（ADR-0019）：SVG 是矢量 + 帧是纯函数，`librsvg` 直接解就能出像素；
"起 Chromium → 等就绪 → 逐帧截图" 是**另一条**链路，慢、脆、且要运维浏览器。
浏览器截图路径仍留在 `scripts/render-verify.mjs` —— 它证明的是另一件事
（"浏览器真的画出来了" + Node 抽帧与浏览器同源）。

## 用起来

```bash
npm run export -- demos/bench-01 -o var/b1.gif                      # GIF（默认 25fps，原始尺寸）
npm run export -- demos/bench-01 -o var/b1.mp4 --format mp4 --width 960 --theme neon-night
npm run export -- demos/bench-01 -o var/short.gif --frames 24 --width 720   # 只出 24 帧
npm run export -- demos/bench-01 --format frames --times 0,1,2 -o var/fr/   # 只出 SVG 帧
npm run export -- demos/bench-01 -o var/b1.mp4 --format png                 # 先出 PNG 帧再编码
npm run export -- --doctor                                          # ffmpeg / ffprobe / librsvg 自检
npm run export -- demos/bench-01 -o var/b1.gif --json               # 机器可读报告
```

技能包侧同一件事：`relanim export <dir> --format gif|mp4 -o <out>`（见 `skill/SKILL.md`）。

## API

```js
import { exportVideo, exportFrames, ffmpegStatus } from "../export/index.mjs";

exportVideo({ scene, timeline, out: "var/a.gif", format: "gif", fps: 25, width: 720, theme });
// → { ok, out, bytes, codec, width, height, frames, fps, duration, framesDir, encodeMs, probeMs }
```

| 参数 | 缺省 | 说明 |
|:---|:---|:---|
| `format` | `gif` | `gif` / `mp4`（闭集，见 `VIDEO_FORMATS`） |
| `fps` | `25` | 输入帧率 = 输出帧率 |
| `count` | `round(duration*fps)` | 帧数；**给了 `count` 就是重采样**：N 帧铺满 `[0,duration)`，播放时长 = `count/fps` |
| `width` | 原始 | 等比缩放到该宽度（高度取偶） |
| `crf` | `18` | 仅 MP4（libx264 质量） |
| `frameFormat` | `svg` | `png` = 先让 ffmpeg 转 PNG 再编码（仍不起浏览器） |
| `timeoutMs` | `180000` | **单次 ffmpeg 调用硬超时**（CONVENTIONS §8.6 第 5 条） |
| `keepFrames` | `true` | 保留帧序列目录（产物一律在 `var/`，不进 git） |

## 自证方式（不靠自述）

1. `ffprobe -count_frames` 真的解码产物并数帧 → 编码器/分辨率/帧数/时长/体积都对得上
2. `packages/export/src/container.mjs` 是**纯 JS 的第二实现**（按 GIF / ISO-BMFF 规范直接数字节），
   与 ffprobe 的结果**必须一致** → 两个独立实现交叉验证，避免"我们告诉 ffprobe 什么它就说什么"
3. `EXPORT OK` 闸门（`scripts/export-verify.mjs`）对每条断言都配 **负向对照**（8 条）：
   如"帧序列挖掉一帧 → 必须失败"、"`RELANIM_FFMPEG=none`（模拟没装）→ 必须明确失败"， 以及
   "同一输入两次导出 → 必须逐字节相同"
4. 产物落在 `var/`，`.gitignore` 已覆盖 —— 工作树不被污染

## 环境事实

- 本机 `ffmpeg 7.1.5` 带 `--enable-librsvg` → **SVG 可直吃**（`ffmpeg -i f.svg out.png` 已验证 1920×1080）
- 可用 `$RELANIM_FFMPEG` / `$RELANIM_FFPROBE` 覆盖二进制路径
- 30 帧 1080p → 0.2–0.6 s；**不需要** Playwright（坑 ㉗：Playwright 不进 `package.json`）

## 实测取证（2026-10-17 · ranim-08）

产物：`var/deliver/`（不进 git）。命令均为 `npm run export -- …`。

### GIF · bench-01（960×540，25fps）

```
$ node packages/cli/bin/export.mjs demos/bench-01 -o var/deliver/bench-01.gif --width 960
gif …/var/deliver/bench-01.gif 98.0KB · 960x540 · 80f · 3.20s · 25.00fps · gif · theme=relanim-dark · 994ms(+probe 39ms)

$ ffprobe -v error -count_frames -select_streams v:0 \
    -show_entries stream=codec_name,width,height,nb_read_frames,avg_frame_rate \
    -show_entries format=format_name,duration,size -of default=nw=1 var/deliver/bench-01.gif
codec_name=gif      width=960   height=540
avg_frame_rate=25/1  nb_read_frames=80
format_name=gif     duration=3.200000  size=100312
```

**第二实现（纯 JS 按 GIF 规范数字节）**：`parseGif()` →
`960x540 · 图像描述符 80 个 · 延时合计 3.20s · NETSCAPE loop=0（无限循环）` —— 与 ffprobe 一致。

### MP4 · bench-01（1280×720，H.264）

```
$ node packages/cli/bin/export.mjs demos/bench-01 -o var/deliver/bench-01.mp4 \
    --format mp4 --width 1280 --theme neon-night
mp4 …/var/deliver/bench-01.mp4 27.1KB · 1280x720 · 80f · 3.20s · 25.00fps · h264 · theme=neon-night · 310ms(+probe 74ms)

$ ffprobe -v error -count_frames -select_streams v:0 \
    -show_entries stream=codec_name,profile,width,height,pix_fmt,nb_read_frames,avg_frame_rate \
    -show_entries format=format_name,duration,size -of default=nw=1 var/deliver/bench-01.mp4
codec_name=h264  profile=High  width=1280  height=720  pix_fmt=yuv420p
avg_frame_rate=25/1  nb_read_frames=80
format_name=mov,mp4,m4a,3gp,3g2,mj2  duration=3.200000  size=27780
```

**第二实现（纯 JS 按 ISO-BMFF 盒树）**：`parseMp4()` →
`stsz 样本数 80 · mvhd 时长 3.20s · moov 在前（faststart）` —— 与 ffprobe 一致。

### 负向对照实测（"能抓回归"不是推理）

| 破坏 | 结果 |
|:---|:---|
| 帧序列**挖掉中间一帧**再编码 | ffmpeg 只警告、退出码可能是 0 → 被 **帧数不变量**抓住：`帧数不符：输入 20 帧，产物 ffprobe 只数到 19 帧` |
| 上一轮 80 帧没清、这一轮只要 20 帧 | 被同一不变量抓住 → 因此 `writeFrames()` 默认**先清同后缀旧帧** |
| `RELANIM_FFMPEG=none`（模拟没装） | 导出**明确失败**（退出码 1/2 + 提示），**不静默降级、不回退浏览器**；`--format times` 仍可出帧 |
| 未知格式 `webm` / 只有 1 帧 / 帧目录不存在 / `--format png` 给不认识的后缀 | 全部按预期失败（闸门 8 条负向对照） |
| 同一输入导出两次 | GIF / MP4 **逐字节相同**（确定性也进了闸门） |
