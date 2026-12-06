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
