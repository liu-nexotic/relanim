// 场景装载 + 抽帧 + SVG→PNG（T-036 / ADR-0023）。
//
// 渲染链复用确定性纯函数：`compile` → `compileTimeline` → `prepare` → `renderFrameSVG(t)`。
// PNG 由本机 ffmpeg 直吃 SVG 生成（带 librsvg，ADR-0019）—— 不起浏览器，也不需要 Playwright。
// 中途产物全部落 `var/vlm-check/`（gitignore），不碰 `scripts/snapshots/**`。

import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { compile as layoutCompile } from "../../packages/layout/index.mjs";
import { compileTimeline, createSampler } from "../../packages/timeline/index.mjs";
import { prepare, renderFrameSVG, themeByName } from "../../packages/render/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "../..");
export const OUT_DIR = join(ROOT, "var/vlm-check");
export const IMAGE_WIDTH = Number(process.env.VLM_WIDTH ?? 1280);

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

/**
 * 从磁盘装载场景。支持：
 *   demos/bench-01                （目录，含 scene.json / timeline.json）
 *   skill/assets/templates/compare（前缀，对应 compare.scene.json）
 *   skill/assets/templates/compare.scene.json
 */
export function loadScene(target) {
  const p = resolve(ROOT, target);
  let scenePath, timelinePath;
  if (existsSync(p) && statSync(p).isDirectory()) {
    scenePath = join(p, "scene.json");
    timelinePath = join(p, "timeline.json");
  } else if (p.endsWith(".scene.json")) {
    scenePath = p;
    timelinePath = p.replace(/\.scene\.json$/, ".timeline.json");
  } else {
    const stem = p.replace(/\.json$/, "");
    scenePath = `${stem}.scene.json`;
    timelinePath = `${stem}.timeline.json`;
    if (!existsSync(scenePath) && existsSync(p.replace(/\.json$/, "") + "/scene.json")) {
      scenePath = p.replace(/\.json$/, "") + "/scene.json";
      timelinePath = p.replace(/\.json$/, "") + "/timeline.json";
    }
  }
  if (!existsSync(scenePath)) throw new Error(`找不到场景：${scenePath}`);
  if (!existsSync(timelinePath)) throw new Error(`找不到时间轴：${timelinePath}`);
  // [Windows] 不能用 `${ROOT}/` 做字符串替换（分隔符是 `\`）；relative 在两平台都得到仓库相对路径
  const rel = relative(ROOT, scenePath).replace(/\\/g, "/");
  return {
    id: rel.replace(/\/scene\.json$/, "").replace(/\.scene\.json$/, ""),
    source: rel,
    scenePath,
    scene: readJson(scenePath),
    timeline: readJson(timelinePath),
    theme: null,
  };
}

/** 默认只验 1 帧。帧选在"入场都已结束、退场尚未开始"的窗口里：
 *   `enterEnd = max(start+duration)`（非 exit 轨），`exitStart = min(start)`（exit 轨）。
 *   演示场景在 60% 时长时常常还有元素没入场（demo-04 的 f2/f3），这是以前的坑。 */
export function frameFractions(count, timeline) {
  const duration = Number(timeline?.duration ?? 1) || 1;
  const tracks = timeline?.tracks ?? [];
  // 所有非 exit 轨都可能改变画面（入场 / 缩放 / 高亮），
  // 尽量等它们结束再抽帧；若与退场窗口冲突，就贴着退场前抽。
  const enterEnd = tracks.filter((t) => t.action !== "exit").reduce((m, t) => Math.max(m, (t.start ?? 0) + (t.duration ?? 0)), 0);
  const exits = tracks.filter((t) => t.action === "exit").map((t) => t.start ?? 0);
  const exitStart = exits.length ? Math.min(...exits) : null;
  let a = Math.max(0.05, enterEnd);
  let b = exitStart != null ? exitStart : duration * 0.98;
  if (b <= a + 0.02) a = Math.max(0, b * 0.85);
  if (b <= a + 0.01) a = Math.max(0, b - 0.05 * duration);
  const times = count <= 1 ? [(a + b) / 2] : Array.from({ length: count }, (_, i) => a + ((b - a) * i) / (count - 1));
  return times.map((t) => Math.min(1, Math.max(0, t / duration)));
}

/** 编译 + 渲染任一 t 的 SVG */
export function compileScene({ scene, timeline, theme }) {
  const layout = layoutCompile(scene);
  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
  if (!program) {
    throw new Error(`时间轴编译失败：${[...(diagnostics?.unsupported ?? []), ...(diagnostics?.errors ?? [])].join("; ") || "未知"}`);
  }
  const prepared = prepare({
    scene, layout, program,
    sample: createSampler(program),
    theme: theme ?? themeByName(scene.meta?.theme),
  });
  return { layout, prepared };
}

function safeName(id) {
  return String(id).replace(/[^\w.@-]+/g, "_").slice(0, 120) || "scene";
}

/**
 * 渲染一帧并栅格化。
 * @returns {{svgPath:string,pngPath:string,t:number,duration:number,layoutStatus:string}}
 */
export function renderFrame(loaded, fraction, outRoot = OUT_DIR) {
  const { scene, timeline } = loaded;
  const { layout, prepared } = compileScene(loaded);
  const duration = Number(timeline.duration ?? 1);
  const t = Math.round(duration * fraction * 1000) / 1000;
  const dir = join(outRoot, safeName(loaded.id));
  mkdirSync(dir, { recursive: true });
  const svgPath = join(dir, `t${String(t).replace(".", "_")}.svg`);
  const pngPath = join(dir, `t${String(t).replace(".", "_")}.png`);
  writeFileSync(svgPath, renderFrameSVG(prepared, t));
  try {
    execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-i", svgPath,
      "-vf", `scale=${IMAGE_WIDTH}:-1:flags=lanczos`,
      "-frames:v", "1", pngPath,
    ], { timeout: 60_000, stdio: "pipe" });
  } catch (e) {
    throw new Error(`SVG→PNG 失败（ffmpeg/librsvg）：${String(e.stderr ?? e.message ?? e).split("\n")[0]}`);
  }
  return { svgPath, pngPath, t, duration, layoutStatus: layout.status };
}
