#!/usr/bin/env node
// 性能闸门：30 实体 1080p 场景求解 < 50ms（验收项 ⑤）。
//
//   node scripts/layout-bench.mjs [--runs N] [--dump]
//
// 说明：大场景由本脚本**程序化生成**（零绝对坐标，只用关系原语）。
// 它刻意超过 DSL v0 的 `entities.maxItems = 12` 上限 —— 那条上限是给"模型一次输出"的
// 预算，不是引擎的能力边界；这里测的是引擎本身的规模表现（见报告「已发现的规格张力」）。

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { compile } from "../packages/layout/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const runsArg = process.argv.indexOf("--runs");
const RUNS = runsArg > 0 ? Number(process.argv[runsArg + 1]) : 50;
const DUMP = process.argv.includes("--dump");

/** 30 实体 · 16:9(1920×1080) · 4 个区域 · 22 条关系 */
function largeScene() {
  const entities = [];
  const relations = [];
  const regions = {
    top: { anchor: "top", coverage: 0.16, capacity: 2, pad: "lg", flow: "row" },
    center: { anchor: "center", coverage: 0.26, capacity: 1, pad: "lg" },
    bottom: { anchor: "bottom", coverage: 0.18, capacity: 8, pad: "md", flow: "row" },
    right: { anchor: "right", coverage: 0.2, capacity: 9, pad: "md", flow: "column" },
  };

  entities.push({ id: "title", type: "text", content: { text: "季度经营总览" }, style: { font_size: "3xl", weight: "bold", align: "center" }, region: "top" });
  entities.push({ id: "subtitle", type: "text", content: { text: "2026 Q3 · 关系代数布局" }, style: { font_size: "lg", color: "muted" }, region: "top" });
  entities.push({ id: "hub", type: "circle", content: { ratio: 1 }, style: { fill: "accent" }, region: "center" });

  const dirs = [["n", "N"], ["e", "E"], ["s", "S"], ["w", "W"]];
  for (const [id, ang] of dirs) {
    entities.push({ id: `lab-${id}`, type: "text", content: { text: `标${id}` }, style: { font_size: "md", align: "center" } });
    relations.push({ id: `r-lab-${id}`, primitive: "radial", subject: `lab-${id}`, target: "hub", strength: "strong", params: { angle: ang, distance: 210 } });
    relations.push({ id: `r-lab-align-${id}`, primitive: "aligned", subject: `lab-${id}`, target: "hub", strength: "medium", params: { edge: ang === "N" || ang === "S" ? "center_x" : "center_y" } });
  }

  const right = [];
  for (let i = 1; i <= 9; i++) {
    const id = `card-${i}`;
    entities.push({ id, type: "rect", content: { rounding: "md" }, style: { fill: i % 2 ? "primary" : "secondary", radius: "md" }, region: "right" });
    right.push(id);
  }
  relations.push({ id: "r-cards-dist", primitive: "distributed", subjects: right, strength: "strong", params: { axis: "y", mode: "even", gap: "md" } });
  relations.push({ id: "r-cards-align", primitive: "aligned", subject: "card-2", target: "card-1", strength: "medium", params: { edge: "left" } });
  relations.push({ id: "r-cards-size", primitive: "sized_like", subject: "card-3", target: "card-1", strength: "medium", params: { dimension: "both", scale: 1 } });

  const chips = [];
  for (let i = 1; i <= 8; i++) {
    const id = `chip-${i}`;
    entities.push({ id, type: "badge", content: { text: `${i}`, tone: "muted" } });
    chips.push(id);
  }
  entities.push({ id: "g-chips", type: "group", content: { children: chips } });
  relations.push({ id: "r-chips-in", primitive: "inside", subject: "g-chips", region: "bottom", strength: "strong", params: { margin: "sm" } });
  relations.push({ id: "r-chips-dist", primitive: "distributed", subjects: chips, strength: "strong", params: { axis: "x", mode: "even", gap: "sm" } });
  relations.push({ id: "r-chips-align", primitive: "aligned", subject: "chip-2", target: "chip-1", strength: "medium", params: { edge: "center_y" } });

  // 补足到 30 实体：5 个角标
  for (let i = 1; i <= 5; i++) {
    entities.push({ id: `tag-${i}`, type: "badge", content: { text: `#${i}`, tone: "accent" } });
    relations.push({ id: `r-tag-${i}`, primitive: "relative_to", subject: `tag-${i}`, target: "hub", strength: "medium", params: { direction: i % 2 ? "below" : "above", gap: "lg" } });
  }
  relations.push({ id: "r-hub-center", primitive: "centered", subject: "hub", region: "center", strength: "strong", params: { axis: "both" } });
  relations.push({ id: "r-title-center", primitive: "centered", subject: "title", region: "top", strength: "strong", params: { axis: "x" } });
  relations.push({ id: "r-sub-below", primitive: "relative_to", subject: "subtitle", target: "title", strength: "strong", params: { direction: "below", gap: "lg" } });

  return {
    version: "0.1",
    meta: { title: "bench-large · 30 实体压力场景", description: "程序化生成，零绝对坐标；超出 DSL v0 的 12 实体上限，仅用于引擎性能基线" },
    canvas: { aspect: "16:9", background: "bg", safe_area: "md" },
    regions,
    entities,
    relations,
    checks: [{ id: "c-nooverlap", type: "no_overlap", subjects: chips }, { id: "c-hub-within", type: "within", subject: "hub", region: "center" }],
  };
}

const scene = largeScene();
if (DUMP) {
  console.log(JSON.stringify(scene, null, 2));
  process.exit(0);
}

// 冷启动一次（保证 JIT/模块加载不计入）
compile(scene);
for (let i = 0; i < 10; i++) compile(scene);

const times = [];
for (let i = 0; i < RUNS; i++) {
  const t0 = performance.now();
  compile(scene);
  times.push(performance.now() - t0);
}
const sorted = [...times].sort((a, b) => a - b);
const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const median = pick(0.5);
const fmt = (x) => `${x.toFixed(3)}ms`;

console.log(`PERF 30 实体 1080p · ${RUNS} runs`);
console.log(`  min=${fmt(sorted[0])} median=${fmt(median)} p95=${fmt(pick(0.95))} max=${fmt(sorted[sorted.length - 1])}`);
console.log(`  实体=${scene.entities.length} 关系=${scene.relations.length} 区域=${Object.keys(scene.regions).length}`);
{
  const r = compile(scene);
  const bad = r.diagnostics.checks.filter((c) => !c.ok);
  console.log(
    `  正确性：status=${r.status} 声明检查 ${r.diagnostics.checks.length - bad.length}/${r.diagnostics.checks.length} 通过` +
    `${bad.length ? ` 失败=[${bad.map((c) => c.id).join(",")}]` : ""}` +
    ` 拥挤=${r.diagnostics.crowding.length} 碰撞分离=${r.diagnostics.separated.length} 安全区钳制=${r.diagnostics.clamped.length}` +
    ` entries=${r.diagnostics.stats.entries} required=${r.diagnostics.stats.required} solves=${r.diagnostics.stats.solves}`,
  );
}

const benches = ["bench-01", "bench-02", "bench-03"];
for (const b of benches) {
  const s = JSON.parse(readFileSync(join(ROOT, `demos/${b}/scene.json`), "utf8"));
  compile(s);
  const t0 = performance.now();
  const N = 20;
  for (let i = 0; i < N; i++) compile(s);
  console.log(`  ${b}: ${fmt((performance.now() - t0) / N)}（${N} runs 均值·实体 ${s.entities.length}）`);
}

if (median < 50) {
  console.log(`  ✓ 通过：median ${fmt(median)} < 50ms（验收项 ⑤）`);
  process.exit(0);
}
console.log(`  ✗ 未通过：median ${fmt(median)} ≥ 50ms`);
process.exit(1);
