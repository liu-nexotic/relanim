#!/usr/bin/env node
// relanim export —— 场景 + 时间轴 → GIF / MP4 / 帧序列（T-027，ADR-0019）。
//
//   node packages/cli/bin/export.mjs demos/bench-01 -o var/b1.gif
//   node packages/cli/bin/export.mjs demos/bench-01 -o var/b1.mp4 --format mp4 --fps 30
//   node packages/cli/bin/export.mjs demos/bench-01 -o var/b1.gif --width 720 --frames 24
//   node packages/cli/bin/export.mjs demos/bench-01 --format frames --times 0,1,2 -o var/fr/
//   node packages/cli/bin/export.mjs demos/bench-01 --format png  -o var/b1.mp4   # PNG 帧再编码
//   node packages/cli/bin/export.mjs --doctor          # ffmpeg / librsvg / ffprobe 自检
//
// 退出码：0 成功（且 ffprobe 复核通过）；1 导出或复核失败；2 用法错误。
//
// 分层（docs/design.md §2）：本文件只做编排，几何/时间/编码分别在
//   packages/layout · packages/timeline · packages/export（ffmpeg）。

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

import {
  exportVideo, exportFrames, ffmpegStatus, VIDEO_FORMAT_NAMES, VIDEO_FORMATS, frameTimes,
} from "../../export/index.mjs";
import { THEMES, DEFAULT_THEME } from "../../render/src/theme.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

const argv = process.argv.slice(2);
const flag = (name, dflt = null) => {
  const i = argv.indexOf(name);
  return i > 0 ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(name);

if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
  console.log(`用法: relanim export <场景目录|scene.json> [-o <out.gif|out.mp4|frames 目录>]
             [--format ${VIDEO_FORMAT_NAMES.join("|")}|frames|png] [--fps 25] [--frames N]
             [--width 960] [--crf 18] [--theme <名>] [--times t1,t2,…] [--no-keep-frames] [--json]
             relanim export --doctor`);
  process.exit(argv.length === 0 ? 2 : 0);
}

/* ── 环境自检 ── */
if (argv[0] === "--doctor" || argv[0] === "doctor") {
  const st = ffmpegStatus();
  console.log(`ffmpeg    ${st.ffmpeg ?? "(未找到)"} ${st.version ?? ""}`);
  console.log(`ffprobe   ${st.ffprobe ?? "(未找到)"}`);
  console.log(`librsvg   ${st.librsvg ? "可用（SVG 可直吃）" : "不可用（无法直吃 SVG）"}`);
  console.log(st.ok ? "EXPORT DOCTOR ok" : "EXPORT DOCTOR fail");
  process.exit(st.ok ? 0 : 1);
}

const target = argv[0];
const scenePath = target.endsWith(".json") ? resolve(target) : resolve(target, "scene.json");
const timelinePath = target.endsWith(".json") ? join(dirname(scenePath), "timeline.json") : resolve(target, "timeline.json");
if (!existsSync(scenePath) || !existsSync(timelinePath)) {
  console.error(`找不到 scene.json / timeline.json：${scenePath} · ${timelinePath}`);
  process.exit(2);
}
const scene = JSON.parse(readFileSync(scenePath, "utf8"));
const timeline = JSON.parse(readFileSync(timelinePath, "utf8"));

/** 主题：内置优先，其次技能包主题资产（`skill/assets/themes/<名>.json`）。
 *  JSON 资产只写差异字段，必须与内置主题**深合并**（否则 `weight`/`elevation` 等缺键会炸）。 */
function loadTheme(name) {
  if (!name) return null;
  if (THEMES[name]) return THEMES[name];
  const f = join(ROOT, "skill/assets/themes", `${name}.json`);
  if (!existsSync(f)) {
    console.error(`未知主题 ${name}（内置：${Object.keys(THEMES).join(" ")} · 技能包主题见 relanim themes）`);
    process.exit(2);
  }
  const t = JSON.parse(readFileSync(f, "utf8"));
  return {
    ...DEFAULT_THEME, ...t,
    colors: { ...DEFAULT_THEME.colors, ...(t.colors ?? {}) },
    radius: { ...DEFAULT_THEME.radius, ...(t.radius ?? {}) },
    weight: { ...DEFAULT_THEME.weight, ...(t.weight ?? {}) },
    elevation: { ...DEFAULT_THEME.elevation, ...(t.elevation ?? {}) },
  };
}

const theme = loadTheme(flag("--theme", scene.meta?.theme ?? null));
const fps = Number(flag("--fps", 25));
const count = flag("--frames", null) ? Number(flag("--frames")) : null;
const width = flag("--width", null) ? Number(flag("--width")) : null;
const crf = Number(flag("--crf", 18));
const format = flag("--format", "gif");
const json = has("--json");
const out = flag("-o", null);
const keepFrames = !has("--no-keep-frames");
const timeoutMs = Number(flag("--timeout", 180000));

const emit = (r) => {
  if (json) console.log(JSON.stringify(r, null, 2));
  else if (r.ok) {
    console.log(
      `${r.format} ${r.out} ${(r.bytes / 1024).toFixed(1)}KB · ${r.width}x${r.height} · ` +
      `${r.frames}f · ${r.duration?.toFixed(2)}s · ${r.fps?.toFixed(2)}fps · ${r.codec} · ` +
      `theme=${r.theme} · ${r.encodeMs}ms(+probe ${r.probeMs}ms)` +
      (r.framesDir ? `\n  帧序列 ${r.framesDir}（${(r.framesBytes / 1024).toFixed(0)}KB）` : ""),
    );
  } else console.error(`export 失败: ${r.error}`);
  process.exit(r.ok ? 0 : 1);
};

/* ── 帧序列模式 ── */
if (format === "frames") {
  const times = flag("--times", null)
    ? String(flag("--times")).split(",").filter(Boolean).map(Number)
    : frameTimes({ duration: Number(timeline.duration ?? 0), fps, count });
  const outDir = resolve(out ?? join(dirname(scenePath), "frames"));
  const r = exportFrames({ scene, timeline, times, outDir, theme });
  if (!r.ok) { console.error(`export 失败: ${r.error}`); process.exit(1); }
  if (json) console.log(JSON.stringify({ ...r, ok: true }, null, 2));
  else console.log(`svg ×${r.times.length} → ${r.dir}（${(r.bytes / 1024).toFixed(0)}KB · ${r.pattern}）`);
  process.exit(0);
}

if (!out) {
  console.error(`--format ${format} 需要 -o <输出文件>`);
  process.exit(2);
}

// `--format png` = 先出 PNG 帧再编码（仍然不起浏览器）；容器由 -o 后缀决定。
const ext = out.slice(out.lastIndexOf(".") + 1).toLowerCase();
const container = format === "png" ? (VIDEO_FORMATS[ext] ? ext : null) : format;
if (!container) {
  console.error(`--format png 的输出后缀必须是 ${VIDEO_FORMAT_NAMES.join(" / ")} 之一（收到 .${ext}）`);
  process.exit(2);
}
const r = exportVideo({
  scene, timeline, out: resolve(out), format: container,
  fps, count, width, crf, theme, keepFrames, timeoutMs,
  frameFormat: format === "png" ? "png" : "svg",
});
if (r.ok && format === "png") r.format = `png+${container}`;
emit(r);
