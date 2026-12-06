# ADR-0019：导出后端 = 系统 ffmpeg 直吃 SVG（不引入浏览器截图链路）

- 状态：**accepted**
- 日期：2026-10-17
- 会话：`ranim-08`（T-027）
- 相关：ADR-0008（SVG 主后端）、ADR-0018（本地模型不在确定性核心链路上）

## 背景

阶段 7 要求"把动画导出成通用视频格式"（`docs/roadmap.md` 阶段 7：GIF/MP4 导出）。
渲染层已经能对任意 `t` 输出一帧 SVG（`renderFrameSVG(prepared, t)`，纯函数、字节级确定），
所以缺的只是"帧 → 视频"这一步。两条候选链路：

| 链路 | 步骤 | 依赖 |
|:---|:---|:---|
| **A. ffmpeg 直吃 SVG** | 写 N 个 `.svg` → `ffmpeg -i f-%05d.svg` | 系统 `ffmpeg`（本机 7.1.5，`--enable-librsvg`） |
| B. 浏览器截图 | 起 Chromium → 加载 HTML → 逐 t `seek` + `screenshot()` → PNG → ffmpeg | Playwright + Chromium（本机全局已装，**但不许进 `package.json`**，坑 ㉗） |

## 决策

**采用 A。**`packages/export` 是唯一的导出实现，`gif` / `mp4` 都是
"SVG 帧序列 → ffmpeg"；`png` 帧是可选项，且**由 ffmpeg 转**（不是浏览器截）。

理由：

1. **少一整条链路**：B 要管进程生命周期、`file://` 加载、就绪信号、视口尺寸、截图时机；
   这些都不是本项目的领域问题（ADR-0018 同款取舍：不把非确定性环节放进产物链）。
2. **确定性**：A 的输入是"逐字节可复现的 SVG 串"，产物只取决于 ffmpeg 参数；
   B 的像素还受字体回退、设备像素比、GPU 光栅化影响。
3. **零新增依赖**：`ffmpeg` 是**系统包**，不是 npm 依赖 → 依赖计数保持 0。
4. **浏览器证明它该证明的事**：`scripts/render-verify.mjs` 已经在做
   "浏览器真的画出来了 / Node 抽帧 ≡ 浏览器抽帧"的证明 —— 那是**闸门**的职责，
   不是导出链路的职责。导出不需要重复它。

## 后果

- ✅ `export --format gif|mp4` 离线可用、退出码可控、每次调用都有**硬超时**（§8.6 第 5 条）
- ✅ 帧率/尺寸/时长全部显式参数化（`fps` / `width` / `count` / `crf`）
- ⚠️ 前置条件成立才能用：`ffmpeg` 必须带 `librsvg`。
  `exportVideo()` 在缺 `ffmpeg`/`ffprobe`/`librsvg` 时**明确报错**（不回退到浏览器，不静默降级）；
  `relanim export --doctor` 一条命令给出自检结论。
- ⚠️ `--frames N`（或 API 的 `count`）语义是**重采样**：N 帧铺满 `[0, duration)`，
  播放时长变成 `N/fps`。默认不给 `count`（= `round(duration*fps)`）才是"原速"。
- ❌ 不做 `webm`/`av1` 等更多容器：需要时加一条 `VIDEO_FORMATS` 条目即可（数据结构已留口）。

## 验证（可机械复核）

1. `ffprobe -count_frames` 对产物**解码 + 数帧** —— 不是自述（见 `packages/export/README.md`）
2. `scripts/export-verify.mjs` 进 `npm run check`：GIF/MP4 各出一份 + 逐条负向对照
3. 产物一律落在 `var/`（`.gitignore` 覆盖），工作树不被污染
