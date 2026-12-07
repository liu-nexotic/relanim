#!/usr/bin/env node
// relanim compile —— 场景 + 时间轴 → 可播放的单文件 HTML（T-016 端到端入口）。
//
//   node packages/cli/bin/compile.mjs demos/bench-01 -o out.html
//   node packages/cli/bin/compile.mjs demos/bench-01 -o var/b1.html --frame 1.2 --svg var/f1.svg
//   node packages/cli/bin/compile.mjs demos/bench-01 --json          # 只输出五通道文本协议
//
// 退出码：0 成功；1 编译失败（诊断已打印）；2 用法错误。
//
// 分层（docs/design.md §2）：本文件只做**编排**，不含几何、不含时间语义：
//   scene.json → 布局层 compile() → 坐标
//   timeline.json + 坐标 → 时间轴层 compileTimeline() → program
//   坐标 + program → 渲染层 build() → 单文件 HTML

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, basename } from "node:path";

import { compile as layoutCompile, summary as layoutSummary } from "../../layout/index.mjs";
import { compileTimeline, createSampler, audit } from "../../timeline/index.mjs";
import { prepare, build, renderFrameSVG } from "../../render/index.mjs";
import { THEMES, DEFAULT_THEME, mergeTheme } from "../../render/src/theme.mjs";
import { verify } from "../../feedback/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

const argv = process.argv.slice(2);
if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
  console.log("用法: relanim compile <场景目录|scene.json> [-o out.html] [--frame <t> --svg <path>] [--no-autoplay] [--theme <name>] [--json] [--feedback [--prev prev-scene.json] [--verbose]]");
  process.exit(argv.length === 0 ? 2 : 0);
}

const flag = (name, dflt = null) => {
  const i = argv.indexOf(name);
  return i > 0 ? argv[i + 1] : dflt;
};

const target = argv[0];
const scenePath = target.endsWith(".json") ? resolve(target) : resolve(target, "scene.json");
const timelinePath = target.endsWith(".json") ? join(dirname(scenePath), "timeline.json") : resolve(target, "timeline.json");
if (!existsSync(scenePath) || !existsSync(timelinePath)) {
  console.error(`找不到 scene.json / timeline.json：${scenePath} · ${timelinePath}`);
  process.exit(2);
}

const scene = JSON.parse(readFileSync(scenePath, "utf8"));
const timeline = JSON.parse(readFileSync(timelinePath, "utf8"));

/* 1. 布局层（只读上游） */
const layout = layoutCompile(scene);
const boxCount = Object.keys(layout.boxes ?? {}).length;
if (boxCount === 0) {
  console.error(`layout: 无坐标可渲染 —— ${layoutSummary(layout)}`);
  process.exit(1);
}
// 布局层 status != ok 不阻塞渲染：bench-03 的整份 fixture 就是为了"带冲突仍可出帧"。
// 但必须让人看见（写 stderr，不污染 stdout 的机器可读输出）。
if (layout.status !== "ok") {
  console.error(`layout: ${layoutSummary(layout)}`);
}

/* 2. 时间轴层 */
const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
if (!program) {
  console.error(`timeline: ${diagnostics.unsupported.join("; ")}`);
  process.exit(1);
}
const sample = createSampler(program);

/* 3. 渲染层 */
function loadTheme(name) {
  if (!name) return DEFAULT_THEME;
  if (THEMES[name]) return THEMES[name];
  const f = join(ROOT, "skill/assets/themes", `${name}.json`);
  if (existsSync(f)) return mergeTheme(JSON.parse(readFileSync(f, "utf8")));
  return DEFAULT_THEME;
}
const theme = loadTheme(flag("--theme", scene.meta?.theme ?? "relanim-dark"));
const prepared = prepare({ scene, layout, program, sample, theme });
const title = scene.meta?.title ?? basename(resolve(target));

const htmlPath = flag("-o", null);
const frameT = flag("--frame", null);
const svgPath = flag("--svg", null);

if (htmlPath) {
  const out = resolve(htmlPath);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, build(prepared, { title, autoplay: !argv.includes("--no-autoplay"), meta: { scene: scene.meta ?? {}, timeline: timeline.meta ?? {} } }));
  const bytes = readFileSync(out).length;
  console.log(`html ${out} ${(bytes / 1024).toFixed(1)}KB`);
}
if (frameT !== null) {
  const svg = renderFrameSVG(prepared, Number(frameT));
  if (svgPath) {
    const out = resolve(svgPath);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, svg);
    console.log(`svg ${out} t=${frameT} ${svg.length}B`);
  } else {
    process.stdout.write(svg);
  }
}
if (argv.includes("--json")) {
  process.stdout.write(`${JSON.stringify({
    layout: layoutSummary(layout),
    timeline: audit(program),
    stats: diagnostics.stats,
    segments: diagnostics.stats.segments,
  })}\n`);
}
// 五通道文本协议（design.md §5.1）：面向**模型**的统一反馈出口。
//   --feedback          打印五通道汇总（正常态极简：`ok Ne`）
//   --prev <scene.json> 上一版场景 → 触发差异协议（JSON Patch）
//   --verbose           逃生口：不做 token 预算截断
if (argv.includes("--feedback")) {
  const prevPath = flag("--prev", null);
  const previousScene = prevPath ? JSON.parse(readFileSync(resolve(prevPath), "utf8")) : undefined;
  const fb = verify(scene, timeline, { layout, previousScene, verbose: argv.includes("--verbose") });
  process.stdout.write(`${fb.text}\n`);
}
if (!htmlPath && frameT === null && !argv.includes("--json") && !argv.includes("--feedback")) {
  console.error("什么都没做：请给 -o <out.html> 或 --frame <t> 或 --feedback");
  process.exit(2);
}
process.exit(0);
