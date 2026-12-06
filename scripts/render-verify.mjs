#!/usr/bin/env node
// 渲染闸门（T-015/T-016 验收 ③ ④）—— 证明单文件 HTML **真的能渲染**，
// 而不是"文件生成了"。
//
//   node scripts/render-verify.mjs [--t 0,0.4,1.2,...] [--no-shots]
//
// 五道检查：
//   ① 自包含：无 <script src> / <link> / @import / url(http) / fetch( —— 离线可播
//   ② Node 侧抽帧：renderFrameSVG(t) 是纯函数（同 t 两次字节相同）
//   ③ 浏览器真的画出来了：Playwright 加载 file://，逐 t seek + 截图（var/frames/），
//      并用 canvas 光栅化自证"非背景像素 > 0"
//   ④ **同源渲染**：浏览器序列化出的 SVG 与 Node 侧 renderFrameSVG 的归一化结果一致
//      → 证明 Node 抽帧与浏览器播放是同一份渲染实现
//   ⑤ 浏览器侧帧级可寻址：乱序 seek 与顺序 seek 的 DOM 快照逐字节一致
//   ＋ 帧率/重建耗时报告（可选加分项）
//
// 退出码：0 = 全绿；1 = 任一失败（或 playwright 不可用）。

import { readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";

import { compile as layoutCompile } from "../packages/layout/index.mjs";
import { compileTimeline, createSampler, audit } from "../packages/timeline/index.mjs";
import { prepare, build, renderFrameSVG } from "../packages/render/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const OUT = join(ROOT, "var/frames");
const BENCHES = ["bench-01", "bench-02", "bench-03"];
const sha = (s) => createHash("sha256").update(s).digest("hex");

const argVal = (f, d = null) => {
  const i = process.argv.indexOf(f);
  return i > 0 ? process.argv[i + 1] : d;
};
const SHOTS = !process.argv.includes("--no-shots");
const TIMES = argVal("--t", "0,0.25,0.4,0.7,1.0,1.2,1.8,2.2,2.6,3.0").split(",").map(Number);

const failures = [];
const bad = (m) => failures.push(m);

/* ------------------------------------------------------------------ */
/* Playwright：本机全局安装，不引入 devDependency（见 HANDOFF §4）      */
/* ------------------------------------------------------------------ */
const require = createRequire(import.meta.url);
const CANDIDATES = [
  "playwright",
  process.env.PLAYWRIGHT_MODULE,
  "/home/user/.local/node/lib/node_modules/playwright",
  join(process.env.HOME ?? "/root", ".local/node/lib/node_modules/playwright"),
].filter(Boolean);
let chromium = null;
let pwPath = null;
for (const c of CANDIDATES) {
  try {
    ({ chromium } = require(c));
    pwPath = c;
    break;
  } catch { /* 继续找下一个 */ }
}
if (!chromium) {
  console.error("render-verify: 找不到 playwright。已试过：\n  " + CANDIDATES.join("\n  "));
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* 1. 编译 + Node 侧抽帧                                               */
/* ------------------------------------------------------------------ */
const prepared = {};
for (const bench of BENCHES) {
  const scene = JSON.parse(readFileSync(join(ROOT, `demos/${bench}/scene.json`), "utf8"));
  const timeline = JSON.parse(readFileSync(join(ROOT, `demos/${bench}/timeline.json`), "utf8"));
  const layout = layoutCompile(scene);
  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
  if (!program) { bad(`${bench}: 时间轴编译失败 ${diagnostics.unsupported.join("; ")}`); continue; }
  const sample = createSampler(program);
  const p = prepare({ scene, layout, program, sample, meta: {} });
  const html = build(p, { title: scene.meta?.title ?? bench, autoplay: true });
  const htmlPath = join(ROOT, `var/${bench}.html`);
  writeFileSync(htmlPath, html);

  // ① 自包含
  const badRefs = [
    [/<script[^>]+src=/i, "<script src>"],
    [/<link\b/i, "<link>"],
    [/@import/i, "@import"],
    [/url\(\s*["']?https?:/i, "url(http…)"],
    [/\bfetch\s*\(/, "fetch("],
    [/XMLHttpRequest/, "XMLHttpRequest"],
  ].filter(([re]) => re.test(html)).map(([, name]) => name);
  if (badRefs.length) bad(`${bench}: HTML 不自包含（${badRefs.join(", ")}）`);
  if (!html.includes("window.relanim")) bad(`${bench}: HTML 里没有 window.relanim（抽帧入口）`);

  // ② Node 侧抽帧纯函数
  for (const t of TIMES) {
    const a = renderFrameSVG(p, t);
    const b = renderFrameSVG(p, t);
    if (a !== b) bad(`${bench}: renderFrameSVG(${t}) 非纯函数`);
    if (a.length < 400) bad(`${bench}: renderFrameSVG(${t}) 输出过短，可能是空帧`);
  }
  prepared[bench] = { ...p, htmlPath, htmlBytes: statSync(htmlPath).size };
  console.log(`  ${bench} ✓ 编译 → var/${bench}.html ${(statSync(htmlPath).size / 1024).toFixed(1)}KB · 审计「${audit(program)}」`);
}

if (failures.length) {
  console.log("RENDER FAIL");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* 3~5. 浏览器                                                         */
/* ------------------------------------------------------------------ */
const norm = (s) => s.replace(/>\s+</g, "><").trim();

const browser = await chromium.launch({ args: ["--no-sandbox", "--font-render-hinting=none"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text()); });

if (SHOTS) mkdirSync(OUT, { recursive: true });
const report = [];

for (const bench of BENCHES) {
  const p = prepared[bench];
  await page.goto(`file://${p.htmlPath}`, { waitUntil: "load" });
  await page.waitForFunction(() => document.documentElement.dataset.relanimReady === "1", null, { timeout: 15000 });

  // ③④⑤：逐时刻抽帧
  const seqSig = [];
  const seqFrames = [];
  for (const t of TIMES) {
    const r = await page.evaluate(async (tt) => {
      const frame = window.relanim.seek(tt);
      const probe = await window.relanim.probe();
      const svg = document.querySelector("#stage svg");
      return {
        t: frame.t,
        ents: document.querySelectorAll("#stage g.ent").length,
        visible: frame.order.filter((id) => frame.byId[id].visible).length,
        probe,
        svg: new XMLSerializer().serializeToString(svg),
        domeSig: document.querySelector("#stage").innerHTML.length,
      };
    }, t);
    seqFrames.push(r);
    seqSig.push(sha(r.svg));
    if (SHOTS) {
      await page.screenshot({ path: join(OUT, `${bench}-t${String(t).replace(".", "_")}.png`) });
    }
    // ③ 真的画出来了：Node 说"有可见实体"时，光栅化必须出现非背景像素
    const expectVisible = p.sample(t).order.filter((id) => p.sample(t).byId[id].visible).length;
    if (!r.probe.ok) bad(`${bench} t=${t}: 光栅化失败（${r.probe.reason}）`);
    else if (expectVisible > 0 && r.probe.nonBg < 500) {
      bad(`${bench} t=${t}: Node 说 ${expectVisible} 个实体可见，但光栅化非背景像素仅 ${r.probe.nonBg}（疑似空帧）`);
    }
    // 实体数与 Node 侧一致（不含尚未入场的实体）
    if (r.ents !== expectVisible) bad(`${bench} t=${t}: DOM 实体 ${r.ents} != Node 可见实体 ${expectVisible}`);
  }

  // ④ 同源渲染：Node 抽帧 == 浏览器抽帧（归一化后逐字节）
  let diffAt = null;
  for (let i = 0; i < TIMES.length; i++) {
    if (norm(renderFrameSVG(p, TIMES[i])) !== norm(seqFrames[i].svg)) { diffAt = TIMES[i]; break; }
  }
  if (diffAt !== null) {
    const a = norm(renderFrameSVG(p, diffAt));
    const b = norm(seqFrames.find((f) => f.t === diffAt).svg);
    let k = 0;
    while (k < a.length && k < b.length && a[k] === b[k]) k++;
    bad(`${bench} t=${diffAt}: Node 与浏览器 SVG 不一致 @${k}\n     node: ${a.slice(k, k + 120)}\n     web : ${b.slice(k, k + 120)}`);
  }

  // ⑤ 浏览器侧帧级可寻址：乱序 seek 与顺序 seek 的 SVG 哈希必须一一对应
  const shuffled = [...TIMES].reverse().concat([TIMES[2], TIMES[0], TIMES[1]]);
  let shuffleBad = null;
  for (const t of shuffled) {
    const h = await page.evaluate((tt) => {
      window.relanim.seek(tt);
      return new XMLSerializer().serializeToString(document.querySelector("#stage svg"));
    }, t);
    const ref = seqSig[TIMES.indexOf(t)];
    if (sha(h) !== ref) { shuffleBad = t; break; }
  }
  if (shuffleBad !== null) bad(`${bench}: 浏览器乱序 seek(${shuffleBad}) 与顺序 seek 不一致`);

  const ratio = seqFrames.map((f) => (f.probe.ok ? (f.probe.ratio * 100).toFixed(2) : "x")).join("/");
  const painted = seqFrames[seqFrames.length - 1].probe;
  report.push(`${bench} ✓ 抽帧 ${TIMES.length} 张 · 乱序 ${shuffled.length}/${shuffled.length} 一致 · Node≡浏览器 SVG ✓ · 非背景像素占比 ${ratio}%`);

  // ＋ 帧率：连续播放 1 秒，统计真实重建次数与平均重建耗时
  const perf = await page.evaluate(() => new Promise((r) => {
    window.relanim.seek(0);
    window.relanim.play();
    setTimeout(() => {
      const s = window.relanim.stats();
      window.relanim.pause();
      r(s);
    }, 1000);
  }));
  report.push(`   ↳ 播放 1s 重建 ${perf.frames} 帧 · 平均 ${perf.avgRebuildMs.toFixed(2)}ms/帧（${
    perf.avgRebuildMs > 0 ? Math.round(1000 / perf.avgRebuildMs) : 0} fps 理论上限，浏览器 rAF 上限 60fps）`);
  if (painted.ok) {
    report.push(`   ↳ 末帧光栅化：非背景 ${painted.nonBg}px / 已绘制 ${painted.painted}px / 总 ${painted.total}px`);
  }
}

await browser.close();

if (pageErrors.length) {
  for (const e of pageErrors.slice(0, 5)) bad(`浏览器报错: ${e}`);
}

if (failures.length) {
  console.log("RENDER FAIL");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`RENDER OK ${BENCHES.length}/${BENCHES.length}（单文件自包含 · 真渲染 · Node≡浏览器 · 乱序可寻址）`);
for (const r of report) console.log(`  ${r}`);
console.log(`  截图：var/frames/*.png（不进 git）· playwright: ${pwPath}`);
process.exit(0);
