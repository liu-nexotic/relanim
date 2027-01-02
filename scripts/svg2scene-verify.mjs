#!/usr/bin/env node
// 第 19 道闸门：[ADR-0029] svg2scene 注解导入（方案 2a）。
//
//   A. 样例 SVG 导入 → 实体/关系计数正确、无注解错误
//   B. 产物通过布局编译（status=ok）且 connects 折线存在于 layout.edges
//   C. 负向对照：悬空 target → 必须报注解错误（退出码 1 口径）
//   D. 负向对照：无实体 → 必须报错
//
//   node scripts/svg2scene-verify.mjs

import { readFileSync, rmSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { svg2scene } from "../packages/cli/bin/svg2scene.mjs";
import { compile } from "../packages/layout/index.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const TOL = 1e-6;
const fails = [];
const oks = [];
const check = (name, ok, detail) => (ok ? oks.push(`${name} ✓ ${detail}`) : fails.push(`${name} ✗ ${detail}`));

/* --- A. 样例导入 --- */
const svg = readFileSync(join(ROOT, "docs/svg2scene/annotated.svg"), "utf8");
const { scene, timeline, errors } = svg2scene(svg);

check("A1 无注解错误", errors.length === 0, errors.length ? errors.join("；") : "0 errors");
check("A2 实体计数 11", scene.entities.length === 11, `实际 ${scene.entities.length}`);
check("A3 关系计数 17", scene.relations.length === 17, `实际 ${scene.relations.length}`);
check(
  "A4 connects ×4",
  scene.relations.filter((r) => r.primitive === "connects").length === 4,
  `实际 ${scene.relations.filter((r) => r.primitive === "connects").length}`,
);
check("A5 canvas/theme 透传", scene.canvas.aspect === "16:9" && scene.meta.theme === "neon-night", `${scene.canvas.aspect} / ${scene.meta.theme}`);
check("A6 timeline 起步轨道 = 实体数", timeline.tracks.length === scene.entities.length, `${timeline.tracks.length}/${scene.entities.length}`);
check("A7 区域定义导入", scene.regions?.top?.anchor === "top", JSON.stringify(scene.regions ?? {}));

/* --- B. 布局编译 --- */
const layout = compile(scene);
check("B1 布局 status=ok", layout.status === "ok", `status=${layout.status}`);
const wireIds = scene.relations.filter((r) => r.primitive === "connects").map((r) => r.subject);
check(
  "B2 每条 connects 都有折线",
  wireIds.every((id) => Array.isArray(layout.edges?.[id]?.points) && layout.edges[id].points.length >= 2),
  wireIds.join(", "),
);
const w1 = layout.edges?.w1;
if (w1) {
  const w = layout.boxes.w1;
  const a = layout.boxes.soc;
  const b = layout.boxes.rtl;
  const p0 = w1.points[0];
  const pN = w1.points[w1.points.length - 1];
  const startOk = Math.abs(w.x + p0[0] - (a.x + a.w)) <= TOL;
  const endOk = Math.abs(w.x + pN[0] - b.x) <= TOL;
  check("B3 w1 端点贴 soc.right / rtl.left", startOk && endOk, `start=${startOk} end=${endOk}`);
} else {
  check("B3 w1 端点", false, "layout.edges.w1 缺失");
}

/* --- C. 负向对照：悬空 target --- */
const dangling = svg.replace(
  '"primitive":"relative_to","subject":"soc","target":"title"',
  '"primitive":"relative_to","subject":"soc","target":"nope"',
);
const bad1 = svg2scene(dangling);
check("C1 悬空 target 被拒绝", bad1.errors.some((e) => e.includes("target 悬空")), bad1.errors.join("；") || "未报错");

/* --- D. 负向对照：无实体 --- */
const bad2 = svg2scene('<svg xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="10" height="10"/></svg>');
check("D1 无实体被拒绝", bad2.errors.some((e) => e.includes("没有找到任何 data-ent")), bad2.errors.join("；") || "未报错");

/* --- F. storyboard 精确摄取（L4-A） --- */
const sb = svg2scene(svg, { mode: "storyboard", sourcePath: "annotated.svg" });
check("F1 storyboard 无错误", sb.errors.length === 0, sb.errors.length ? sb.errors.join("；") : "0 errors");
check(
  "F2 meta.layout / meta.source",
  sb.scene.meta?.layout?.mode === "storyboard" && sb.scene.meta?.source?.geometry?.source?.viewBox?.[0] === 1600,
  JSON.stringify({ mode: sb.scene.meta?.layout?.mode, viewBox: sb.scene.meta?.source?.geometry?.source?.viewBox }),
);
const sg = sb.scene.meta?.source?.geometry;
const bboxCount = Object.values(sg?.entities ?? {}).filter((g) => Array.isArray(g.bbox)).length;
check("F3 精确 bbox 7 个（title + 6 badge）", bboxCount === 7, `实际 ${bboxCount}`);
check(
  "F4 其余实体必须显式 derived",
  Object.values(sg?.entities ?? {}).every((g) => Array.isArray(g.bbox) || g.derived === true),
  JSON.stringify(Object.entries(sg?.entities ?? {}).filter(([, g]) => !g.bbox && !g.derived).map(([id]) => id)),
);
const pinned = compile(sb.scene);
check("F5 pinned 布局 status=ok", pinned.status === "ok", `status=${pinned.status}`);
const t = pinned.boxes.title;
const expected = [768, 96, 384, 76.8];
const tOk = t && Math.abs(t.x - expected[0]) <= TOL && Math.abs(t.y - expected[1]) <= TOL
  && Math.abs(t.w - expected[2]) <= TOL && Math.abs(t.h - expected[3]) <= TOL;
check("F6 title bbox 按 1600×900 → 1920×1080 映射", tOk, JSON.stringify(t));
check(
  "F7 pinned connects 仍派生折线",
  Array.isArray(pinned.edges?.w1?.points) && pinned.edges.w1.points.length >= 2,
  JSON.stringify(pinned.edges?.w1?.points),
);
const badText = svg2scene(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><text data-ent="t" data-type="text" data-text="x" x="1" y="1">x</text></svg>',
  { mode: "storyboard" },
);
check(
  "F8 文字缺 data-bbox 必须拒绝（不近似）",
  badText.errors.some((e) => e.includes("text-bbox-unresolved")),
  badText.errors.join("；") || "未报错",
);

/* --- K. keyframe 模式（ADR-0036，T-050） --- */
const kfSvg = readFileSync(join(ROOT, "docs/svg2scene/keyframe-sample.svg"), "utf8");
const kf = svg2scene(kfSvg, { mode: "keyframe", sourcePath: "keyframe-sample.svg" });
const kfGeom = kf.scene.meta?.source?.geometry?.entities ?? {};
const kfTracks = kf.timeline?.tracks ?? [];
check("K1 keyframe 无注解错误", kf.errors.length === 0, kf.errors.length ? kf.errors.join("；") : "0 errors");
check(
  "K2 meta.layout mode/seed/fidelity",
  kf.scene.meta?.layout?.mode === "keyframe"
    && kf.scene.meta?.layout?.seed === "keyframe"
    && kf.scene.meta?.layout?.fidelity?.align === 0.95,
  JSON.stringify(kf.scene.meta?.layout),
);
const kfMeasured = Object.values(kfGeom).filter((g) => g.measured === true);
const kfShaped = Object.values(kfGeom).filter((g) => g.bboxSource === "shape");
check(
  "K3 量出回填：纯文字 measured、arrow 不量出（T-052 后：带子形状的实体不再标 measured）",
  kfGeom.title?.bboxSource === "measured" && kfGeom.title?.measured === true
    && kfGeom.status?.measured === true
    && kfGeom.src?.bboxSource === "shape" && kfGeom.src?.measured === undefined
    && kfGeom.w1?.measured === undefined
    && kfGeom.w1?.derived === true,
  `measured=${kfMeasured.length} shape=${kfShaped.length} w1=${JSON.stringify(kfGeom.w1)}`,
);
check(
  "K4 量出 bbox 位置来自子形状/文字锚点（非原点堆叠）",
  kfGeom.title.bbox[0] > 100 && kfGeom.src.bbox[0] > 100 && kfGeom.status.bbox[1] > kfGeom.dev.bbox[1],
  JSON.stringify({ title: kfGeom.title.bbox, src: kfGeom.src.bbox, status: kfGeom.status.bbox }),
);
check(
  "K4b [T-052] 子形状尺寸被尊重：src/ci/dev bbox = rect 真实尺寸 200×70",
  (() => {
    const exp = { src: [200, 300, 200, 70], ci: [560, 300, 200, 70], dev: [920, 300, 200, 70] };
    return Object.entries(exp).every(([id, b]) =>
      kfGeom[id]?.bbox?.every((v, i2) => Math.abs(v - b[i2]) <= TOL) && kfGeom[id]?.bboxSource === "shape");
  })(),
  JSON.stringify({ src: kfGeom.src.bbox, ci: kfGeom.ci.bbox, dev: kfGeom.dev.bbox }),
);
check(
  "K4c [T-052] 纯文字实体维持量出：title/status measured:true、w/h 来自 entitySize",
  kfGeom.title.measured === true && kfGeom.status.measured === true
    && kfGeom.title.bboxSource === "measured" && kfGeom.status.bboxSource === "measured"
    && Math.abs(kfGeom.status.bbox[2] - 125.77) <= 0.01 && Math.abs(kfGeom.status.bbox[3] - 25.67) <= 0.01,
  JSON.stringify({ title: kfGeom.title.bbox, status: kfGeom.status.bbox }),
);
check(
  "K5 data-focus 恰好 1 个（ci）",
  kf.scene.entities.filter((e) => e.focus === true).map((e) => e.id).join(",") === "ci",
  JSON.stringify(kf.scene.entities.filter((e) => e.focus === true).map((e) => e.id)),
);
const kfTrack = (id, action) => kfTracks.filter((tr) => tr.subject === id && tr.action === action);
check(
  "K6 起步轨五层形态",
  kfTrack("title", "enter").length === 1 && kfTrack("title", "enter")[0].params?.from === "above"
    && kfTrack("src", "enter")[0]?.params?.from === "scale" && kfTrack("src", "enter")[0]?.start === 0.4
    && kfTrack("ci", "enter")[0]?.params?.from === "below" && kfTrack("dev", "enter")[0]?.start > kfTrack("ci", "enter")[0]?.start
    && kfTrack("status", "enter")[0]?.start > kfTrack("dev", "enter")[0]?.start
    && kfTrack("w1", "draw").length === 1 && kfTrack("w1", "enter").length === 0
    && kfTrack("ci", "emphasize").length === 1 && kfTrack("ci", "emphasize")[0].params?.kind === "pulse"
    && kfTrack("src", "emphasize").length === 0,
  JSON.stringify(kfTracks.map((tr) => `${tr.subject}:${tr.action}@${tr.start}`)),
);
check(
  "K7 draw 在其两端实体入场完成后 +0.3",
  (() => {
    const endsOf = (tr) => ["from", "to"].map((k) => {
      // 从 sample SVG 关系里查两端；这里直接从 kf.scene.relations 反查
      return null;
    });
    const relOf = new Map(kf.scene.relations.filter((r) => r.primitive === "connects").map((r) => [r.subject, r]));
    return kfTracks.filter((tr) => tr.action === "draw").every((tr) => {
      const rel = relOf.get(tr.subject);
      const endIds = ["from", "to"].map((k) => (typeof rel?.params?.[k] === "string" ? rel.params[k].split(":")[0] : ""));
      const lastEnter = Math.max(
        ...endIds.map((id) => {
          const t = kfTracks.find((x) => x.subject === id && x.action === "enter");
          return t ? t.start + t.duration : 0;
        }),
      );
      return tr.start >= lastEnter + 0.3 - 1e-9;
    });
  })(),
  JSON.stringify(kfTracks.filter((tr) => tr.action === "draw").map((tr) => tr.start)),
);
const kfPinned = compile(kf.scene);
check("K8 pinned 布局 status=ok", kfPinned.status === "ok", `status=${kfPinned.status}`);
const { compileTimeline, createSampler } = await import("../packages/timeline/index.mjs");
const { frameFidelity } = await import("../packages/layout/index.mjs");
const kfProgram = compileTimeline(kf.timeline, { layout: kfPinned, scene: kf.scene });
const kfFrame = createSampler(kfProgram.program)(kfProgram.program.duration);
const kfFinal = frameFidelity(kf.scene, kfPinned, kfFrame);
check(
  "K9 结束态 = 构图（最终帧采样后中心/尺寸回到 pinned 几何）",
  kfFinal.ok === true,
  kfFinal.ok ? "frameFidelity ok" : kfFinal.fails.join("；"),
);
const kfDeclarative = svg2scene(kfSvg); // 同一 SVG 走 declarative：measured 不出现
check(
  "K10 measured 只在 keyframe 模式出现",
  kfDeclarative.scene.meta?.source === undefined && kfDeclarative.timeline.tracks.every((tr) => tr.action === "enter" || tr.action === "draw"),
  `meta.source=${kfDeclarative.scene.meta?.source === undefined ? "无" : "有"}`,
);
const kfFocusMany = svg2scene(
  kfSvg.replace('data-ent="dev" data-type="badge"', 'data-ent="dev" data-type="badge" data-focus="true"'),
  { mode: "keyframe" },
);
check(
  "K11 多个 data-focus 取声明序第一个",
  kfFocusMany.scene.entities.filter((e) => e.focus === true).map((e) => e.id).join(",") === "ci"
    && kfFocusMany.timeline.tracks.filter((tr) => tr.action === "emphasize").length === 1,
  JSON.stringify(kfFocusMany.scene.entities.filter((e) => e.focus === true).map((e) => e.id)),
);
{
  const preserveSvgInput = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" data-canvas="16:9">
    <g data-ent="chip" data-type="rect" data-preserve="true" data-bbox="100 200 300 180">
      <rect x="100" y="200" width="300" height="180" rx="12" fill="#0d5c8c" data-decor="true"/>
      <circle cx="250" cy="290" r="40" fill="#ffffff" onclick="alert(1)"/>
    </g>
  </svg>`;
  const pRes = svg2scene(preserveSvgInput, { mode: "keyframe" });
  const c = pRes.scene.entities[0]?.content ?? {};
  check(
    "K12 [阶段B] data-preserve 保留内部矢量并清洗 data-*/事件属性",
    typeof c.svg === "string" && c.svg.includes('<circle cx="250" cy="290" r="40"')
      && !c.svg.includes("data-decor") && !c.svg.includes("onclick")
      && Array.isArray(c.svg_box) && c.svg_box[0] === 100 && c.svg_box[2] === 300,
    JSON.stringify({ hasSvg: Boolean(c.svg), svg_box: c.svg_box }),
  );
  // K12b: keyframe 模式下无 data-bbox（走子形状回填 continue 分支）仍必须保留 data-preserve 矢量
  const preserveNoBbox = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" data-canvas="16:9">
    <g data-ent="chip" data-type="rect" data-preserve="true">
      <rect x="120" y="180" width="320" height="200" rx="12" fill="#0d5c8c"/>
      <circle cx="280" cy="280" r="36" fill="#ffffff"/>
    </g>
  </svg>`;
  const pNb = svg2scene(preserveNoBbox, { mode: "keyframe" });
  const cNb = pNb.scene.entities[0]?.content ?? {};
  check(
    "K12b [阶段B 修复] keyframe 无 data-bbox 时 data-preserve 仍保留 svg/svg_box",
    typeof cNb.svg === "string" && cNb.svg.includes('<circle cx="280" cy="280" r="36"')
      && Array.isArray(cNb.svg_box) && cNb.svg_box[0] === 120 && cNb.svg_box[2] === 320,
    JSON.stringify({ hasSvg: Boolean(cNb.svg), svg_box: cNb.svg_box }),
  );
}

/* --- 输出 --- */
let tmp = null;
try {
  tmp = mkdtempSync(join(tmpdir(), "relanim-svg2scene-"));
  const { writeFileSync, mkdirSync } = await import("node:fs");
  mkdirSync(join(tmp, "s"), { recursive: true });
  writeFileSync(join(tmp, "s", "scene.json"), JSON.stringify(scene));
  writeFileSync(join(tmp, "s", "timeline.json"), JSON.stringify(timeline));
} catch (e) {
  fails.push(`E1 临时目录写入失败：${e.message}`);
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

if (fails.length) {
  console.log(`SVG2SCENE FAIL ${oks.length}/${oks.length + fails.length}`);
  for (const f of fails) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`SVG2SCENE OK ${oks.length}/${oks.length}（注解导入 + 布局 + 负向对照）`);
for (const o of oks) console.log(`  ${o}`);
