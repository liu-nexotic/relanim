#!/usr/bin/env node
// 端到端闸门（T-016 验收 ③）—— `compile` CLI 真的能产出**自包含**的单文件 HTML。
//
//   node scripts/e2e-verify.mjs [--frame 1.0]
//
// 覆盖（全部不依赖浏览器，故可进 npm run check）：
//   ① CLI 退出码 0，HTML 与 SVG 都落盘
//   ② HTML 自包含：无 <script src> / <link> / @import / url(http…) / fetch( / XHR
//   ③ HTML 里确实带 window.relanim（抽帧/播放入口）
//   ④ **可复现**：同一个 bench 编译两次，HTML 逐字节相同
//      （时间轴 + 布局的确定性一路传到产物；任何 Math.random/键序遍历都会在这里露馅）
//   ⑤ CLI 的 --svg 与库函数 renderFrameSVG 输出逐字节相同（不存在两条抽帧路径）
//
// 浏览器侧（真的能渲染、Node≡浏览器）见 `scripts/render-verify.mjs`。

import { readFileSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { compile as layoutCompile } from "../packages/layout/index.mjs";
import { compileTimeline, createSampler, audit } from "../packages/timeline/index.mjs";
import { prepare, build, renderFrameSVG } from "../packages/render/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const BENCHES = ["bench-01", "bench-02", "bench-03"];
const frameArg = process.argv.indexOf("--frame");
const FRAME = frameArg > 0 ? Number(process.argv[frameArg + 1]) : 1.0;
const sha = (s) => createHash("sha256").update(s).digest("hex");

const failures = [];
const bad = (m) => failures.push(m);
const report = [];

const FORBIDDEN = [
  [/<script[^>]+src=/i, "<script src>"],
  [/<link\b/i, "<link>"],
  [/@import/i, "@import"],
  [/url\(\s*["']?https?:/i, "url(http…)"],
  [/\bfetch\s*\(/, "fetch("],
  [/XMLHttpRequest/, "XMLHttpRequest"],
];

for (const bench of BENCHES) {
  const scene = JSON.parse(readFileSync(join(ROOT, `demos/${bench}/scene.json`), "utf8"));
  const timeline = JSON.parse(readFileSync(join(ROOT, `demos/${bench}/timeline.json`), "utf8"));
  const dir = join(ROOT, `demos/${bench}`);
  const htmlA = join(ROOT, `var/e2e-${bench}-a.html`);
  const htmlB = join(ROOT, `var/e2e-${bench}-b.html`);
  const svgOut = join(ROOT, `var/e2e-${bench}-f${FRAME}.svg`);

  const run = (out) => execFileSync(
    process.execPath,
    [join(ROOT, "packages/cli/bin/compile.mjs"), dir, "-o", out, "--frame", String(FRAME), "--svg", svgOut],
    { encoding: "utf8", timeout: 120000 },
  );

  let stdout = "";
  try {
    stdout = run(htmlA);
  } catch (e) {
    bad(`${bench}: CLI 退出码非 0 —— ${String(e.stdout ?? e.message).trim().split("\n").slice(-1)[0]}`);
    continue;
  }
  run(htmlB);

  // ① 产物落盘
  for (const f of [htmlA, htmlB, svgOut]) {
    if (!existsSync(f) || statSync(f).size === 0) bad(`${bench}: 产物缺失或为空 ${f}`);
  }
  const html = readFileSync(htmlA, "utf8");

  // ② 自包含
  const hits = FORBIDDEN.filter(([re]) => re.test(html)).map(([, n]) => n);
  if (hits.length) bad(`${bench}: HTML 不自包含（${hits.join(", ")}）`);

  // ③ 抽帧/播放入口
  if (!html.includes("window.relanim")) bad(`${bench}: HTML 缺 window.relanim`);

  // ④ 编译可复现（字节级）
  if (sha(html) !== sha(readFileSync(htmlB, "utf8"))) bad(`${bench}: 两次编译的 HTML 不一致`);

  // ⑤ CLI --svg ≡ 库函数 renderFrameSVG
  const layout = layoutCompile(scene);
  const { program } = compileTimeline(timeline, { layout, scene });
  const prepared = prepare({ scene, layout, program, sample: createSampler(program) });
  const libSvg = renderFrameSVG(prepared, FRAME);
  if (libSvg !== readFileSync(svgOut, "utf8")) bad(`${bench}: CLI --svg 与 renderFrameSVG 不一致`);
  // build() 必须与 CLI 产物逐字节相同（复刻 CLI 的 title/meta 入参）
  const cliLike = build(prepared, {
    title: scene.meta?.title ?? bench,
    autoplay: true,
    meta: { scene: scene.meta ?? {}, timeline: timeline.meta ?? {} },
  });
  if (cliLike !== html) bad(`${bench}: build() 与 CLI 产物不一致`);

  report.push(
    `${bench} ✓ ${(statSync(htmlA).size / 1024).toFixed(1)}KB 自包含 · 两次编译一致 sha256=${sha(html).slice(0, 12)} · t=${FRAME} 帧 ${statSync(svgOut).size}B · 审计「${audit(program)}」`,
  );
}

if (failures.length) {
  console.log(`E2E FAIL ${BENCHES.length - failures.length}/${BENCHES.length}`);
  for (const f of failures.slice(0, 10)) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`E2E OK ${BENCHES.length}/${BENCHES.length}（compile CLI → 自包含单文件 HTML，可复现）`);
for (const r of report) console.log(`  ${r}`);
process.exit(0);
