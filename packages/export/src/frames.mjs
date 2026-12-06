// 帧序列：`renderFrameSVG(prepared, t)` × N 个时刻 → 磁盘上的一串帧文件。
//
// 帧格式只有两种，**都不需要浏览器**：
//   svg —— 渲染层直接产出（零转换，ffmpeg 用 librsvg 解）
//   png —— 交给 ffmpeg 转（`-i f-%05d.svg -f image2 f-%05d.png`）
//
// ⚠️ 这里**没有** Playwright 路径：SVG 直出比"起浏览器截图"少一整条链路
//   （ADR-0019）。Playwright 仍在渲染闸门里用于"浏览器真的画出来了"的证明。

import { mkdirSync, writeFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { join } from "node:path";

import { compile as layoutCompile } from "../../layout/index.mjs";
import { compileTimeline, createSampler } from "../../timeline/index.mjs";
import { prepare, renderFrameSVG } from "../../render/index.mjs";
import { themeByName } from "../../render/src/theme.mjs";

/** `f-%05d.svg` 这类 printf 风格名（只支持 %d / %0Nd） */
export function frameName(pattern, i) {
  return pattern.replace(/%0?(\d*)d/, (_, w) => String(i).padStart(Number(w || 0), "0"));
}

/**
 * 均匀采样时刻。`count` 缺省 = `round(duration * fps)`（≥2），
 * 即"时长正好 = duration"的帧数（MP4/GIF 的时长由 帧数/fps 决定）。
 */
export function frameTimes({ duration, fps = 25, count = null, from = 0, to = null }) {
  const span = (to ?? duration) - from;
  const n = count ?? Math.max(2, Math.round(span * fps));
  const out = [];
  for (let i = 0; i < n; i++) out.push(Number((from + (i * span) / (n === 1 ? 1 : n)).toFixed(6)));
  return out;
}

/**
 * 场景 + 时间轴 → `prepared`（与 `compile` CLI 完全同一条链）。
 * @param {{scene:object, timeline:object, theme?:object|null}} input
 *   `theme` 为**主题对象**（技能包的主题是 JSON 资产，由调用方读取后传入）；
 *   缺省按 `scene.meta.theme` 找内置主题。
 */
export function buildPrepared({ scene, timeline, theme = null }) {
  const layout = layoutCompile(scene);
  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
  if (!program) {
    const why = [...(diagnostics?.unsupported ?? []), ...(diagnostics?.errors ?? [])].join("; ");
    return { ok: false, error: `时间轴编译失败: ${why || "未知原因"}`, layout, diagnostics };
  }
  const sample = createSampler(program);
  const th = theme ?? themeByName(scene.meta?.theme ?? null);
  const prepared = prepare({ scene, layout, program, sample, theme: th });
  return { ok: true, layout, program, diagnostics, prepared, theme: th.name };
}

/**
 * 写一帧序列到 `outDir`（覆盖同名文件）。
 * `clear`（默认 true）先把该目录里**同后缀的旧帧**删掉 —— 否则少帧重导会留下上一轮的
 * 尾巴，产物帧数就与请求不符（这种"帧序列有洞"由 `encodeFrames` 的帧数不变量兜住）。
 * @returns {{dir:string, pattern:string, names:string[], times:number[], bytes:number, cleared:number}}
 */
export function writeFrames({ prepared, times, outDir, pattern = "f-%05d.svg", clear = true }) {
  mkdirSync(outDir, { recursive: true });
  const ext = pattern.slice(pattern.lastIndexOf("."));
  let cleared = 0;
  if (clear) {
    for (const n of readdirSync(outDir)) {
      if (!n.endsWith(ext)) continue;
      rmSync(join(outDir, n), { force: true });
      cleared += 1;
    }
  }
  const names = [];
  let bytes = 0;
  for (let i = 0; i < times.length; i++) {
    const name = frameName(pattern, i);
    const svg = renderFrameSVG(prepared, times[i]);
    writeFileSync(join(outDir, name), svg);
    names.push(name);
    bytes += Buffer.byteLength(svg);
  }
  return { dir: outDir, pattern, names, times, bytes, cleared };
}

/** 磁盘上现有帧的登记（复用上次结果时用） */
export function scanFrames(dir, pattern = "f-%05d.svg") {
  if (!dir) return { count: 0, bytes: 0, names: [] };
  let names;
  try { names = readdirSync(dir).sort(); } catch { return { count: 0, bytes: 0, names: [] }; }
  const ext = pattern.slice(pattern.lastIndexOf("."));
  names = names.filter((n) => n.endsWith(ext));
  let bytes = 0;
  for (const n of names) bytes += statSync(join(dir, n)).size;
  return { count: names.length, bytes, names };
}
