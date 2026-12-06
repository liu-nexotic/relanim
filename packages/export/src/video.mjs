// GIF / MP4 编码：[ADR-0019] 走 **ffmpeg 直吃 SVG**。
//
// 链路（全程离线、零 npm 依赖）：
//   scene.json + timeline.json
//     → 布局层 compile() → 坐标
//     → 时间轴层 compileTimeline() → program
//     → 渲染层 renderFrameSVG(prepared, t) → N 个 SVG 帧
//     → ffmpeg（image2 + librsvg）→ GIF（palettegen/paletteuse）或 MP4（libx264）
//     → ffprobe **第三方复核**（真的解码 + 数帧，不看我们的自述）
//
// 为什么不用浏览器截图：SVG 是矢量 + 纯函数抽帧，librsvg 直接解就能出像素，
// 少一整条"起 Chromium / 等就绪 / 截图"的链路，且**退出码与耗时都可控**。
// 浏览器截图路径仍留在 `scripts/render-verify.mjs`（它证明的是"浏览器真的画出来了"，
// 那是另一件事 —— 见 ADR-0019 §决策）。

import { mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { findFFmpeg, findFFprobe, ffmpeg, probeFile, hasLibrsvg, toolVersion } from "./ffmpeg.mjs";
import { buildPrepared, writeFrames, frameTimes, frameName, scanFrames } from "./frames.mjs";

/** 支持的视频格式（闭集；`ext` 也决定 `-f` 之外的默认容器） */
export const VIDEO_FORMATS = {
  gif: {
    ext: "gif",
    mime: "image/gif",
    note: "调色板两遍（palettegen + paletteuse），循环播放",
    args: ({ fps, width, pattern, startNumber }) => {
      const scale = width ? `scale=${width}:-2:flags=lanczos,` : "";
      return [
        "-framerate", String(fps),
        "-start_number", String(startNumber),
        "-i", pattern,
        "-vf", `${scale}split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a`,
        "-loop", "0",
      ];
    },
  },
  mp4: {
    ext: "mp4",
    mime: "video/mp4",
    note: "H.264 / yuv420p / faststart（浏览器与播放器通吃）",
    args: ({ fps, width, pattern, startNumber, crf }) => {
      const vf = width ? ["-vf", `scale=${width}:-2:flags=lanczos`] : [];
      return [
        "-framerate", String(fps),
        "-start_number", String(startNumber),
        "-i", pattern,
        ...vf,
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", String(crf),
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        "-an",
      ];
    },
  },
};

export const VIDEO_FORMAT_NAMES = Object.keys(VIDEO_FORMATS);

/** 环境自检（doctor 用） */
export function ffmpegStatus() {
  const bin = findFFmpeg();
  const probe = findFFprobe();
  return {
    ffmpeg: bin, ffprobe: probe,
    version: toolVersion(bin),
    librsvg: hasLibrsvg(bin),
    ok: Boolean(bin && probe && hasLibrsvg(bin)),
  };
}

/**
 * 只做"帧目录 → 视频"这一步（编码 + ffprobe 复核）。
 * 抽出来是为了让闸门能对**被篡改的帧目录**直接做负向对照。
 *
 * @returns {{ok:boolean, out?, bytes?, codec?, frames?, ..., error?, command?, encodeMs?}}
 */
export function encodeFrames({
  framesDir, pattern = "f-%05d.svg", fps = 25, format = "gif", out,
  width = null, crf = 18, startNumber = 0, timeoutMs = 120000, expectFrames = null,
} = {}) {
  const fmt = VIDEO_FORMATS[format];
  if (!fmt) return { ok: false, error: `未知格式 ${format}（可用：${VIDEO_FORMAT_NAMES.join(" / ")}）` };
  const st = ffmpegStatus();
  if (!st.ffmpeg) return { ok: false, error: "找不到 ffmpeg（设 $RELANIM_FFMPEG 或装系统包）" };
  if (!st.ffprobe) return { ok: false, error: "找不到 ffprobe（导出必须能自证产物可解码）" };

  mkdirSync(dirname(out), { recursive: true });
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    ...fmt.args({ fps, width, crf, startNumber, pattern: join(framesDir, pattern) }),
    "-f", fmt.ext, out,
  ];
  const enc = ffmpeg(args, { timeoutMs });
  const probe = enc.ok ? probeFile(out, { timeoutMs: Math.min(timeoutMs, 60000) }) : null;
  const command = `ffmpeg ${args.join(" ")}`;

  if (!enc.ok) {
    return {
      ok: false, encodeMs: enc.ms, command, framesDir,
      error: enc.timedOut ? `ffmpeg 超时（>${timeoutMs}ms）` : (enc.err.trim() || `ffmpeg 退出码 ${enc.code}`),
    };
  }
  if (!probe?.ok) {
    return { ok: false, encodeMs: enc.ms, command, framesDir, probe, error: `产物无法被 ffprobe 打开: ${probe?.error}` };
  }
  // 硬不变量：编码出的帧数必须等于输入帧数。少了 = 帧序列有洞（ffmpeg 会警告但不一定非零退出），
  // 多了 = 有人在重复帧。两者都是"产物骗人"，一律判失败。
  if (expectFrames != null && probe.frames !== expectFrames) {
    return {
      ok: false, encodeMs: enc.ms, command, framesDir, probe,
      error: `帧数不符：输入 ${expectFrames} 帧，产物 ffprobe 只数到 ${probe.frames} 帧（帧序列有洞？）`,
    };
  }
  return {
    ok: true, out, command, framesDir, encodeMs: enc.ms, probeMs: probe.probeMs,
    format, bytes: probe.bytes, codec: probe.codec, profile: probe.profile, pixFmt: probe.pixFmt,
    width: probe.width, height: probe.height,
    frames: probe.frames, fps: probe.fps, duration: probe.duration, container: probe.format,
  };
}

/**
 * 导出视频。
 *
 * @param {object} o
 * @param {object} o.scene      scene.json
 * @param {object} o.timeline   timeline.json
 * @param {string} o.out        产物路径（.gif / .mp4）
 * @param {"gif"|"mp4"} [o.format="gif"]
 * @param {number} [o.fps=25]
 * @param {number|null} [o.count=null]   帧数（缺省 = round(duration*fps)）
 * @param {number|null} [o.width=null]   输出宽度（等比缩放；高度取偶）
 * @param {number} [o.crf=18]
 * @param {object|null} [o.theme=null]
 * @param {string|null} [o.framesDir=null] 帧序列落盘目录（缺省 <out 同级>/<name>-frames）
 * @param {boolean} [o.keepFrames=true]
 * @param {number} [o.timeoutMs=180000]   单次 ffmpeg 调用的**硬超时**
 * @returns {{ok:boolean, ...}}
 */
export function exportVideo(o) {
  const {
    scene, timeline, out, format = "gif", fps = 25, count = null, width = null,
    crf = 18, theme = null, timeoutMs = 180000, keepFrames = true, startNumber = 0,
    frameFormat = "svg",
  } = o;

  if (!VIDEO_FORMATS[format]) return { ok: false, error: `未知格式 ${format}（可用：${VIDEO_FORMAT_NAMES.join(" / ")}）` };
  const st = ffmpegStatus();
  if (!st.ffmpeg) return { ok: false, error: "找不到 ffmpeg（设 $RELANIM_FFMPEG 或装系统包）" };
  if (!st.ffprobe) return { ok: false, error: "找不到 ffprobe（导出必须能自证产物可解码）" };
  if (!st.librsvg) return { ok: false, error: "本机 ffmpeg 不带 librsvg，无法直吃 SVG（ADR-0019 的前置）" };

  const built = buildPrepared({ scene, timeline, theme });
  if (!built.ok) return { ok: false, error: built.error };

  const duration = Number(timeline.duration ?? 0) || 0;
  const times = frameTimes({ duration, fps, count });
  if (times.length < 2) return { ok: false, error: `帧数不足（duration=${duration} fps=${fps}）` };

  const framesDir = o.framesDir ?? join(dirname(out), `${basename(out).replace(/\.[^.]+$/, "")}-frames`);
  // 帧永远先落成 SVG（渲染层的原生输出），PNG 只是交给 ffmpeg 的**可选**转码。
  const svgPattern = "f-%05d.svg";
  const written = writeFrames({ prepared: built.prepared, times, outDir: framesDir, pattern: svgPattern });
  let inputPattern = svgPattern;

  // PNG 帧：让 ffmpeg 把 SVG 转成 PNG（仍然不起浏览器）
  if (frameFormat === "png") {
    const pngPattern = "f-%05d.png";
    const conv = ffmpeg([
      "-hide_banner", "-loglevel", "error", "-y",
      "-framerate", String(fps), "-start_number", String(startNumber),
      "-i", join(framesDir, svgPattern),
      "-f", "image2", "-start_number", String(startNumber), join(framesDir, pngPattern),
    ], { timeoutMs });
    if (!conv.ok) {
      if (!keepFrames) rmSync(framesDir, { recursive: true, force: true });
      return { ok: false, error: conv.timedOut ? "SVG→PNG 转换超时" : `SVG→PNG 失败: ${conv.err.trim()}`, framesDir, times };
    }
    inputPattern = pngPattern;
  }

  const enc = encodeFrames({
    framesDir, pattern: inputPattern, fps, format, out, width, crf, startNumber, timeoutMs,
    expectFrames: times.length,
  });
  if (!enc.ok && !keepFrames) rmSync(framesDir, { recursive: true, force: true });
  if (!enc.ok) return { ...enc, times, framesBytes: written.bytes };

  const report = {
    ...enc,
    ok: true,
    requested: { fps, count: times.length, width: width ?? enc.width, duration },
    theme: built.theme,
    framesDir: keepFrames ? framesDir : null,
    framesBytes: written.bytes,
  };
  if (!keepFrames) rmSync(framesDir, { recursive: true, force: true });
  return report;
}

/** 帧级细节（给闸门/调试）：只写 SVG 帧，不编码（PNG 转码请走 `exportVideo({frameFormat:"png"})`） */
export function exportFrames({ scene, timeline, times, outDir, theme = null, pattern = "f-%05d.svg" }) {
  const built = buildPrepared({ scene, timeline, theme });
  if (!built.ok) return { ok: false, error: built.error };
  const w = writeFrames({ prepared: built.prepared, times, outDir, pattern });
  return { ok: true, ...w, theme: built.theme };
}

export { probeFile, findFFmpeg, findFFprobe, ffmpeg, hasLibrsvg, frameTimes, frameName, scanFrames, buildPrepared, writeFrames };
