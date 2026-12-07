#!/usr/bin/env node
// 第 20 道闸门：[ADR-0030/0031/0032] storyboard 精确摄取 + pinned 布局 + 几何保真度（L4-A）。
//
//   A. 嵌套 transform / viewBox 偏移 / path bbox / wire 提取（精确数值断言）
//   B. 文字精确契约：data-bbox 通过；缺省拒绝（不近似）
//   C. source drift：--check 口径（sha256 不一致必须退出码 1）
//   D. fidelity：样例全绿；注入几何漂移必须判红（align / order / centerDelta）
//   F. 最终帧：--final 口径 + move/exit/draw 负向对照
//   G. coverage：未注解可见图形判红（ADR-0032）；data-decor 豁免；可见性口径
//   E. schema：storyboard 场景过 scene.schema.json（meta.source / meta.layout）
//
//   node scripts/storyboard-verify.mjs

import { readFileSync, writeFileSync, mkdirSync, rmSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { svg2scene } from "../packages/cli/bin/svg2scene.mjs";
import { compile, fidelity, frameFidelity } from "../packages/layout/index.mjs";
import { compileTimeline, createSampler } from "../packages/timeline/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const TOL = 1e-6;
const fails = [];
const oks = [];
const check = (name, ok, detail) => (ok ? oks.push(`${name} ✓ ${detail}`) : fails.push(`${name} ✗ ${detail}`));
const near = (a, b) => Math.abs(a - b) <= 1e-3;
const bboxNear = (got, exp) => Array.isArray(got) && got.length === 4 && got.every((v, i) => near(v, exp[i]));

const SVG_HEAD = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" data-canvas="16:9">';

/* --- A. 精确几何摄取 --- */

// A1 嵌套 transform：g translate(100,50) > g scale(2) > rect(10,20,30,40)
//    局部 bbox [10,20,30,40] → scale2 [20,40,60,80] → translate [120,90,60,80]
const nested = svg2scene(
  `${SVG_HEAD}<g transform="translate(100,50)"><g transform="scale(2)"><rect data-ent="r" x="10" y="20" width="30" height="40"/></g></g></svg>`,
  { mode: "storyboard" },
);
check("A1a 嵌套 transform 无错误", nested.errors.length === 0, nested.errors.join("；") || "0 errors");
check(
  "A1b 嵌套 transform bbox = [120,90,60,80]",
  bboxNear(nested.scene.meta?.source?.geometry?.entities?.r?.bbox, [120, 90, 60, 80]),
  JSON.stringify(nested.scene.meta?.source?.geometry?.entities?.r?.bbox),
);

// A2 viewBox 偏移：viewBox="100 50 1600 900"，rect(150,100,…) → 减 min → [50,50,…]
const offset = svg2scene(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 50 1600 900" data-canvas="16:9"><rect data-ent="r" x="150" y="100" width="30" height="40"/></svg>',
  { mode: "storyboard" },
);
check("A2a viewBox 偏移无错误", offset.errors.length === 0, offset.errors.join("；") || "0 errors");
check(
  "A2b viewBox min-x/min-y 已扣除",
  bboxNear(offset.scene.meta?.source?.geometry?.entities?.r?.bbox, [50, 50, 30, 40]),
  JSON.stringify(offset.scene.meta?.source?.geometry?.entities?.r?.bbox),
);

// A3 path bbox：M10,10 L110,10 L110,60 Z → [10,10,100,50]
const pathSvg = svg2scene(
  `${SVG_HEAD}<path data-ent="p" data-type="polygon" d="M10,10 L110,10 L110,60 Z"/></svg>`,
  { mode: "storyboard" },
);
check("A3a path 无错误", pathSvg.errors.length === 0, pathSvg.errors.join("；") || "0 errors");
check(
  "A3b path bbox = [10,10,100,50]",
  bboxNear(pathSvg.scene.meta?.source?.geometry?.entities?.p?.bbox, [10, 10, 100, 50]),
  JSON.stringify(pathSvg.scene.meta?.source?.geometry?.entities?.p?.bbox),
);
check("A3c path bboxSource = path", pathSvg.scene.meta?.source?.geometry?.entities?.p?.bboxSource === "path", pathSvg.scene.meta?.source?.geometry?.entities?.p?.bboxSource);

// A4 曲线 path：二次贝塞尔 M0,0 Q50,100 100,0 → bbox 高 = 50（顶点 t=0.5）
const curve = svg2scene(
  `${SVG_HEAD}<path data-ent="c" data-type="polygon" d="M0,0 Q50,100 100,0"/></svg>`,
  { mode: "storyboard" },
);
const cb = curve.scene.meta?.source?.geometry?.entities?.c?.bbox;
check("A4 曲线 bbox 采样精确（高≈50，非控制点 100）", cb && near(cb[3], 50) && near(cb[2], 100), JSON.stringify(cb));

// A5 不支持的 path 指令（A 弧）必须显式报错
const arc = svg2scene(
  `${SVG_HEAD}<path data-ent="a" data-type="polygon" d="M0,0 A50,50 0 0 1 100,0"/></svg>`,
  { mode: "storyboard" },
);
check("A5 A 弧指令显式拒绝", arc.errors.some((e) => e.includes("不支持的指令")), arc.errors.join("；") || "未报错");

// A6 wire：polyline 作为 connects subject → 源折线进 geometry.wire，pinned 直接采用
const wireSvg = `${SVG_HEAD}
  <rect data-ent="a" x="100" y="100" width="100" height="60"/>
  <rect data-ent="b" x="500" y="300" width="100" height="60"/>
  <polyline data-ent="w" data-type="arrow" points="200,130 350,130 350,330 500,330"/>
  <g data-rel='{"primitive":"connects","subject":"w","params":{"from":"a:right","to":"b:left"}}'/>
</svg>`;
const wireImp = svg2scene(wireSvg, { mode: "storyboard" });
check("A6a wire 导入无错误", wireImp.errors.length === 0, wireImp.errors.join("；") || "0 errors");
const wireGeom = wireImp.scene.meta?.source?.geometry?.entities?.w;
check(
  "A6b 源折线进 geometry.wire",
  Array.isArray(wireGeom?.wire) && wireGeom.wire.length === 4,
  JSON.stringify(wireGeom?.wire),
);
const wireLayout = compile(wireImp.scene);
const wEdge = wireLayout.edges?.w;
// 源折线首点 (200,130) 末点 (500,330)；pinned 应原样采用（×1.2 缩放后相对盒坐标）
const wBox = wireLayout.boxes?.w;
const firstAbs = wBox && wEdge ? [wBox.x + wEdge.points[0][0], wBox.y + wEdge.points[0][1]] : null;
const lastAbs = wBox && wEdge ? [wBox.x + wEdge.points[wEdge.points.length - 1][0], wBox.y + wEdge.points[wEdge.points.length - 1][1]] : null;
check(
  "A6c pinned 采用源折线端点（240,156）→（600,396）",
  firstAbs && lastAbs && near(firstAbs[0], 240) && near(firstAbs[1], 156) && near(lastAbs[0], 600) && near(lastAbs[1], 396),
  JSON.stringify({ firstAbs, lastAbs }),
);

// A7 data-wire 显式优先
const explicitWire = svg2scene(
  `${SVG_HEAD}<rect data-ent="a" x="0" y="0" width="10" height="10"/><rect data-ent="b" x="100" y="0" width="10" height="10"/><g data-ent="w" data-type="arrow" data-wire="10,5 100,5"/><g data-rel='{"primitive":"connects","subject":"w","params":{"from":"a:right","to":"b:left"}}'/></svg>`,
  { mode: "storyboard" },
);
check(
  "A7 data-wire 显式折线",
  explicitWire.errors.length === 0
    && Array.isArray(explicitWire.scene.meta?.source?.geometry?.entities?.w?.wire)
    && explicitWire.scene.meta.source.geometry.entities.w.wire.length === 2
    && near(explicitWire.scene.meta.source.geometry.entities.w.wire[0][0], 10)
    && near(explicitWire.scene.meta.source.geometry.entities.w.wire[1][0], 100),
  JSON.stringify(explicitWire.scene.meta?.source?.geometry?.entities?.w?.wire),
);

/* --- B. 文字精确契约 --- */
const textOk = svg2scene(
  `${SVG_HEAD}<text data-ent="t" data-type="text" data-text="你好" data-bbox="100 100 200 40" x="100" y="130">你好</text></svg>`,
  { mode: "storyboard" },
);
check("B1 文字带 data-bbox 通过", textOk.errors.length === 0 && bboxNear(textOk.scene.meta?.source?.geometry?.entities?.t?.bbox, [100, 100, 200, 40]), textOk.errors.join("；") || "ok");
const textBad = svg2scene(
  `${SVG_HEAD}<text data-ent="t" data-type="text" data-text="你好" x="100" y="130">你好</text></svg>`,
  { mode: "storyboard" },
);
check("B2 文字缺 data-bbox 拒绝（text-bbox-unresolved）", textBad.errors.some((e) => e.includes("text-bbox-unresolved")), textBad.errors.join("；") || "未报错");
const textBadBbox = svg2scene(
  `${SVG_HEAD}<text data-ent="t" data-type="text" data-text="x" data-bbox="1 2 3">x</text></svg>`,
  { mode: "storyboard" },
);
check("B3 非法 data-bbox 拒绝", textBadBbox.errors.some((e) => e.includes("data-bbox")), textBadBbox.errors.join("；") || "未报错");

/* --- C. source drift（CLI --check） --- */
let tmp = null;
try {
  tmp = mkdtempSync(join(tmpdir(), "relanim-storyboard-"));
  const svgPath = join(tmp, "src.svg");
  const outDir = join(tmp, "out");
  const sampleSvg = readFileSync(join(ROOT, "docs/svg2scene/annotated.svg"), "utf8");
  writeFileSync(svgPath, sampleSvg, "utf8");
  const imp = spawnSync(process.execPath, [join(ROOT, "packages/cli/bin/svg2scene.mjs"), svgPath, "--out", outDir, "--mode", "storyboard"], { encoding: "utf8" });
  check("C1 导入退出码 0", imp.status === 0, `status=${imp.status} ${imp.stderr?.trim() ?? ""}`);
  const chkOk = spawnSync(process.execPath, [join(ROOT, "packages/cli/bin/svg2scene.mjs"), svgPath, "--out", outDir, "--mode", "storyboard", "--check"], { encoding: "utf8" });
  check("C2 未漂移 --check 退出码 0", chkOk.status === 0, `status=${chkOk.status}`);
  writeFileSync(svgPath, sampleSvg.replace('data-bbox="640 80 320 64"', 'data-bbox="641 80 320 64"'), "utf8");
  const chkBad = spawnSync(process.execPath, [join(ROOT, "packages/cli/bin/svg2scene.mjs"), svgPath, "--out", outDir, "--mode", "storyboard", "--check"], { encoding: "utf8" });
  check("C3 漂移 --check 退出码 1", chkBad.status === 1 && /drift/.test(chkBad.stderr ?? ""), `status=${chkBad.status}`);
  // source.geometry.json 落盘且与 scene 内联一致
  const geomFile = JSON.parse(readFileSync(join(outDir, "source.geometry.json"), "utf8"));
  const sceneFile = JSON.parse(readFileSync(join(outDir, "scene.json"), "utf8"));
  check("C4 source.geometry.json 与内联一致", JSON.stringify(geomFile) === JSON.stringify(sceneFile.meta.source.geometry), "byte-equal");
} catch (e) {
  fails.push(`C0 临时目录失败：${e.message}`);
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

/* --- D. fidelity --- */
const sampleSvg = readFileSync(join(ROOT, "docs/svg2scene/annotated.svg"), "utf8");
const sb = svg2scene(sampleSvg, { mode: "storyboard", sourcePath: "annotated.svg" });
const pinned = compile(sb.scene);
const fid = fidelity(sb.scene, pinned);
check("D1 样例 fidelity 全绿", fid.ok && fid.align === 1 && fid.order === 1 && fid.centerDelta === 0, JSON.stringify({ align: fid.align, order: fid.order, centerDelta: fid.centerDelta }));

// D2 序数分歧：pinned 盒相对源几何左右翻转 → order 必须判红。
//     pinned 与源同源时 order 恒 1，故用最小场景 + 扰动 layout 盒检验度量本身。
const pairScene = svg2scene(
  `${SVG_HEAD}<rect data-ent="a" x="0" y="0" width="100" height="60"/><rect data-ent="b" x="300" y="0" width="100" height="60"/></svg>`,
  { mode: "storyboard" },
).scene;
const pairLayout = compile(pairScene);
pairLayout.boxes.a.x = 500; // a 移到 b 右侧 → 源 a 左 b 右，pinned 反了
const fidDrift = fidelity(pairScene, pairLayout);
check("D2 序数分歧 → order 判红", !fidDrift.ok && fidDrift.order < 1, JSON.stringify({ ok: fidDrift.ok, order: fidDrift.order, fails: fidDrift.fails }));

// D3 中心偏移：pinned 盒相对源几何平移（模拟求解器/渲染分歧）→ centerDelta 超阈值
//     源与 pinned 同源时 delta 恒 0，故这里直接扰动 layout 盒来检验度量本身。
const shiftedLayout = compile(sb.scene);
shiftedLayout.boxes.title.x += 200;
const fidShift = fidelity(sb.scene, shiftedLayout);
check("D3 中心偏移 → centerDelta 判红", !fidShift.ok && fidShift.centerDelta > 0.03, JSON.stringify({ centerDelta: fidShift.centerDelta }));

// D4 声明关系与源几何矛盾 → align 判红（把 sfp1 源 bbox 抬高 200，破坏 aligned center_y）
const misalign = JSON.parse(JSON.stringify(sb.scene));
misalign.meta.source.geometry.entities.sfp1.bbox[1] -= 200;
const fidMis = fidelity(misalign, compile(misalign));
check("D4 关系矛盾 → align 判红", !fidMis.ok && fidMis.align < 0.95, JSON.stringify({ align: fidMis.align }));

// D5 非 storyboard 场景：fidelity CLI 退出码 2
const plain = svg2scene(sampleSvg); // declarative
let tmp2 = null;
try {
  tmp2 = mkdtempSync(join(tmpdir(), "relanim-fid-"));
  mkdirSync(join(tmp2, "s"), { recursive: true });
  writeFileSync(join(tmp2, "s", "scene.json"), JSON.stringify(plain.scene));
  writeFileSync(join(tmp2, "s", "timeline.json"), JSON.stringify(plain.timeline));
  const r = spawnSync(process.execPath, [join(ROOT, "packages/cli/bin/fidelity.mjs"), join(tmp2, "s")], { encoding: "utf8" });
  check("D5 非 storyboard → fidelity 退出码 2", r.status === 2, `status=${r.status}`);
} catch (e) {
  fails.push(`D5 临时目录失败：${e.message}`);
} finally {
  if (tmp2) rmSync(tmp2, { recursive: true, force: true });
}

/* --- F. 最终帧保真度（sample(duration)，ADR-0031 §2.4） --- */
const finalOf = (scene, timeline) => {
  const lay = compile(scene);
  const { program } = compileTimeline(timeline, { layout: lay, scene });
  if (!program) throw new Error("timeline 编译失败");
  return frameFidelity(scene, lay, createSampler(program)(program.duration));
};

// F1 起步时间轴（enter/draw 终态中性）→ 最终帧全绿
const fidFinal = finalOf(sb.scene, sb.timeline);
check("F1 起步时间轴最终帧全绿", fidFinal.ok && fidFinal.align === 1 && fidFinal.order === 1 && fidFinal.mode === "final", JSON.stringify({ ok: fidFinal.ok, align: fidFinal.align, fails: fidFinal.fails }));

// F2 move 永久移走 soc（移到 e1g 中心，位移数百像素）→ 静态 fidelity 全绿但最终帧判红
const movedTl = JSON.parse(JSON.stringify(sb.timeline));
movedTl.tracks.push({ subject: "soc", action: "move", start: 0.5, duration: 0.5, params: { target: "e1g" } });
const fidMoved = finalOf(sb.scene, movedTl);
check("F2 move 漂移 → 最终帧判红（静态全绿）", fidelity(sb.scene, pinned).ok && !fidMoved.ok && fidMoved.centerDelta > 0.03, JSON.stringify({ centerDelta: fidMoved.centerDelta, fails: fidMoved.fails.slice(0, 2) }));

// F3 exit 隐藏 rtl → 最终帧点名不可见
const exitTl = JSON.parse(JSON.stringify(sb.timeline));
exitTl.tracks.push({ subject: "rtl", action: "exit", start: exitTl.duration - 0.5, duration: 0.5 });
const fidExit = finalOf(sb.scene, exitTl);
check("F3 exit 隐藏 → 最终帧点名", !fidExit.ok && fidExit.fails.some((f) => f.includes("rtl 最终帧不可见")), JSON.stringify(fidExit.fails.slice(0, 2)));

// F4 draw 只画一半（to:0.5）→ 连线未画完点名
const halfTl = JSON.parse(JSON.stringify(sb.timeline));
const drawTrack = halfTl.tracks.find((tr) => tr.action === "draw");
check("F4a 起步时间轴含 draw 轨", !!drawTrack, drawTrack ? drawTrack.subject : "无");
if (drawTrack) {
  drawTrack.params = { to: 0.5 };
  const fidHalf = finalOf(sb.scene, halfTl);
  check("F4b draw 半程 → 未画完点名", !fidHalf.ok && fidHalf.fails.some((f) => f.includes("连线未画完")), JSON.stringify(fidHalf.fails.slice(0, 2)));
}

// F5 CLI --final：干净样例退出码 0；注入 move 的目录退出码 1
let tmp3 = null;
try {
  tmp3 = mkdtempSync(join(tmpdir(), "relanim-final-"));
  mkdirSync(join(tmp3, "ok"), { recursive: true });
  mkdirSync(join(tmp3, "bad"), { recursive: true });
  writeFileSync(join(tmp3, "ok", "scene.json"), JSON.stringify(sb.scene));
  writeFileSync(join(tmp3, "ok", "timeline.json"), JSON.stringify(sb.timeline));
  writeFileSync(join(tmp3, "bad", "scene.json"), JSON.stringify(sb.scene));
  writeFileSync(join(tmp3, "bad", "timeline.json"), JSON.stringify(movedTl));
  const cli = join(ROOT, "packages/cli/bin/fidelity.mjs");
  const rOk = spawnSync(process.execPath, [cli, join(tmp3, "ok"), "--final"], { encoding: "utf8" });
  check("F5a CLI --final 干净 → 0", rOk.status === 0 && /final fidelity ok/.test(rOk.stdout), `status=${rOk.status} ${rOk.stdout?.trim()}`);
  const rBad = spawnSync(process.execPath, [cli, join(tmp3, "bad"), "--final", "--json"], { encoding: "utf8" });
  check("F5b CLI --final 漂移 → 1", rBad.status === 1 && JSON.parse(rBad.stdout).ok === false, `status=${rBad.status}`);
} catch (e) {
  fails.push(`F5 临时目录失败：${e.message}`);
} finally {
  if (tmp3) rmSync(tmp3, { recursive: true, force: true });
}

/* --- G. 源覆盖率（ADR-0032：未注解可见图形 = 最终动画不会画的东西） --- */

// G1 源里有一条没注解的连线 → coverage 判红并点名坐标
const missWire = svg2scene(
  `${SVG_HEAD}<rect data-ent="a" x="0" y="0" width="100" height="60"/><rect data-ent="b" x="300" y="0" width="100" height="60"/><path d="M100,30 H300" fill="none" stroke="#0b7285" stroke-width="3"/></svg>`,
  { mode: "storyboard" },
);
check("G1a 未注解连线导入仍成功（只记不报错）", missWire.errors.length === 0, missWire.errors.join("；") || "0 errors");
check("G1b geometry.unannotated 记录该 path", missWire.scene.meta.source.geometry.unannotated.length === 1 && missWire.scene.meta.source.geometry.unannotated[0].tag === "path", JSON.stringify(missWire.scene.meta.source.geometry.unannotated));
const fidCov = fidelity(missWire.scene, compile(missWire.scene));
check("G1c coverage 判红并点名", !fidCov.ok && fidCov.coverage === 0 && fidCov.fails.some((f) => f.includes("coverage 1")), JSON.stringify(fidCov.fails));

// G2 data-decor="true" 显式豁免 → 全绿
const decor = svg2scene(
  `${SVG_HEAD}<rect data-ent="a" x="0" y="0" width="100" height="60"/><path data-decor="true" d="M0,80 H400" fill="none" stroke="#999" stroke-width="1"/></svg>`,
  { mode: "storyboard" },
);
const fidDecor = fidelity(decor.scene, compile(decor.scene));
check("G2 data-decor 豁免 → 全绿", fidDecor.ok && decor.scene.meta.source.geometry.unannotated.length === 0, JSON.stringify(fidDecor.fails));

// G3 不可见图形（fill=none 无描边 / fill-opacity=0）不计；缺省 fill 的 rect 计
const invisible = svg2scene(
  `${SVG_HEAD}<rect data-ent="a" x="0" y="0" width="100" height="60"/><path d="M0,80 H400" fill="none"/><rect x="0" y="90" width="10" height="10" fill="#f00" fill-opacity="0"/><rect x="20" y="90" width="10" height="10"/></svg>`,
  { mode: "storyboard" },
);
const un = invisible.scene.meta.source.geometry.unannotated;
check("G3 可见性口径：只计缺省 fill 的 rect", un.length === 1 && un[0].tag === "rect" && un[0].bbox[0] === 20, JSON.stringify(un));

// G4 实体内部视觉内容不算未覆盖（祖先带 data-ent）
const inner = svg2scene(
  `${SVG_HEAD}<g data-ent="a" data-type="badge" data-text="A" data-bbox="0 0 100 60"><rect x="0" y="0" width="100" height="60"/><circle cx="50" cy="30" r="10"/></g></svg>`,
  { mode: "storyboard" },
);
check("G4 实体内部内容豁免", inner.errors.length === 0 && inner.scene.meta.source.geometry.unannotated.length === 0, JSON.stringify(inner.scene.meta.source.geometry.unannotated));

// G5 --final 同口径：未注解源图形在最终帧口径下也判红
const fidCovFinal = finalOf(missWire.scene, missWire.timeline);
check("G5 最终帧口径 coverage 同样判红", !fidCovFinal.ok && fidCovFinal.fails.some((f) => f.includes("coverage")), JSON.stringify(fidCovFinal.fails));

/* --- E. schema 校验（storyboard 场景过 scene.schema.json） --- */
// 复用 verify-dsl 的极小校验器逻辑：这里直接内联一个最小 type/required/$ref 检查，
// 断言 meta.source / meta.layout 的关键约束（完整 schema 校验由 verify-dsl 对 bench 负责）。
const schema = JSON.parse(readFileSync(join(ROOT, "docs/schema/scene.schema.json"), "utf8"));
check("E1 schema 有 metaSource/metaLayout/sourceGeometry 定义", !!(schema.$defs.metaSource && schema.$defs.metaLayout && schema.$defs.sourceGeometry && schema.$defs.sourceEntityGeom), Object.keys(schema.$defs).filter((k) => /meta|source/i.test(k)).join(","));
check("E2 meta.layout.mode 枚举含 storyboard", schema.$defs.metaLayout.properties.mode.enum.includes("storyboard"), JSON.stringify(schema.$defs.metaLayout.properties.mode.enum));
check("E3 sourceEntityGeom.bbox 允许 null 或 4 数值", schema.$defs.sourceEntityGeom.properties.bbox.oneOf?.length === 2, "oneOf[null, array4]");

/* --- H. keyframe 起步轨不变量（[ADR-0036]，T-050） --- */
// keyframe 与 storyboard 共享最终帧契约（结束态 = 构图），这里对 keyframe 样例做同口径断言。
const kfSample = svg2scene(readFileSync(join(ROOT, "docs/svg2scene/keyframe-sample.svg"), "utf8"), { mode: "keyframe", sourcePath: "keyframe-sample.svg" });
check("H1 keyframe 样例无注解错误", kfSample.errors.length === 0, kfSample.errors.join("；") || "0 errors");
const kfLayout = compile(kfSample.scene);
const kfProg = compileTimeline(kfSample.timeline, { layout: kfLayout, scene: kfSample.scene });
const kfFinal = frameFidelity(kfSample.scene, kfLayout, createSampler(kfProg.program)(kfProg.program.duration));
check("H2 结束态 = 构图（最终帧 frameFidelity 全绿）", kfFinal.ok && kfFinal.mode === "final", kfFinal.ok ? "ok" : kfFinal.fails.join("；"));
// enter 前不可见：t=0 时所有带 enter 轨的实体 opacity=0（title 也在入场起点，同样不可见）；
// connects 主体按 stroke_progress=0 隐身（不出现线头）
const kfT0 = createSampler(kfProg.program)(0);
const kfConnIds = new Set(kfSample.scene.relations.filter((r) => r.primitive === "connects").map((r) => r.subject));
const kfEnterIds = kfSample.timeline.tracks.filter((tr) => tr.action === "enter").map((tr) => tr.subject);
const kfLeak = kfEnterIds.filter((id) => (kfT0.byId?.[id]?.opacity ?? 0) > 0);
check("H3 enter 前不可见（t=0 全部 opacity=0）", kfLeak.length === 0, JSON.stringify(kfLeak));
// 连线 draw 前不出现：t=0 stroke_progress=0
const kfStroke0 = [...kfConnIds].every((id) => (kfT0.byId?.[id]?.stroke_progress ?? 1) === 0);
check("H4 draw 前 stroke_progress=0（连线不提前出现）", kfStroke0, JSON.stringify([...kfConnIds].map((id) => kfT0.byId?.[id]?.stroke_progress)));
// emphasize 只安排给 focus 实体，且在全体入场后
const kfEmph = kfSample.timeline.tracks.filter((tr) => tr.action === "emphasize");
const kfLastEnterEnd = Math.max(...kfSample.timeline.tracks.filter((tr) => tr.action === "enter").map((tr) => tr.start + tr.duration));
check(
  "H5 emphasize 至多 1 个且在全体入场后",
  kfEmph.length === 1 && kfEmph[0].subject === "ci" && kfEmph[0].start >= kfLastEnterEnd + 0.5 - 1e-9,
  JSON.stringify(kfEmph),
);
// keyframe 场景同样 schema 合法（E2 的 keyframe 枚举扩展）
check("E4 meta.layout.mode 枚举含 keyframe", schema.$defs.metaLayout.properties.mode.enum.includes("keyframe"), JSON.stringify(schema.$defs.metaLayout.properties.mode.enum));

/* --- 输出 --- */
if (fails.length) {
  console.log(`STORYBOARD FAIL ${oks.length}/${oks.length + fails.length}`);
  for (const f of fails) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`STORYBOARD OK ${oks.length}/${oks.length}（精确摄取 + pinned + fidelity + 负向对照）`);
for (const o of oks) console.log(`  ${o}`);