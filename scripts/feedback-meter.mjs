#!/usr/bin/env node
// 五通道 token 计量仪表（design.md §5.1 的硬上限**必须可实测**）。
//
// 用法：node scripts/feedback-meter.mjs [--verbose]
//   · 正常态：逐通道实测 token，断言"五通道正常态合计 < 100"
//   · 异常态：为每个通道注入一个代表性故障，断言"超限自动摘要后 ≤ 异常预算"
//   · 逃生口：`--verbose` 下通道不被截断（rawTokens 可见）
//
// 退出码：0 全部在预算内；1 有通道超限。
//
// 说明：token 估算器见 `packages/feedback/src/tokens.mjs`（ADR-0014）。
// 本脚本是**回归闸门**，输出可以啰嗦（与面向模型的通道不同）。

import { readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

import { verify, BUDGET, CHANNEL_ORDER } from "../packages/feedback/index.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERBOSE = process.argv.includes("--verbose");
const OUT = join(ROOT, "var", "feedback");

const clone = (v) => structuredClone(v);
const load = (b) => ({
  scene: JSON.parse(readFileSync(join(ROOT, `demos/${b}/scene.json`), "utf8")),
  timeline: JSON.parse(readFileSync(join(ROOT, `demos/${b}/timeline.json`), "utf8")),
});

const b1 = load("bench-01");
const b2 = load("bench-02");
const b3 = load("bench-03");

/* ------------------------------------------------------------------ */
/* 异常态探针（每个通道一个代表性故障，都必须能定位到实体）              */
/* ------------------------------------------------------------------ */

function probes() {
  const p = [];

  // 编译诊断：未知实体类型 + 未知原语
  {
    const scene = clone(b1.scene);
    scene.entities[1].type = "txt";
    scene.relations[1].primitive = "leftof";
    p.push({ id: "compile", scene, timeline: b1.timeline });
  }
  // 布局快照：bench-03 是"带 relaxed 冲突仍出帧"的 fixture
  p.push({ id: "layout", scene: b3.scene, timeline: b3.timeline });
  // 时间轴审计：未知动作
  {
    const timeline = clone(b1.timeline);
    timeline.tracks[1].action = "fly";
    p.push({ id: "timeline", scene: b1.scene, timeline });
  }
  // 断言验证：把 item1 断言在 top 区域内（实际不在）
  {
    const scene = clone(b1.scene);
    scene.checks.push({ id: "c-top", type: "within", subject: "item1", region: "top" });
    p.push({ id: "checks", scene, timeline: b1.timeline });
  }
  // 差异协议：[ADR-0017] 整份 relations 重排 → 补丁超预算 → **不是异常**，
  // 而是「写文件 + 一行指针」（恒定 ≈8 tok）。这里验指针形式可用且省 token。
  {
    const scene = clone(b1.scene);
    scene.relations = scene.relations.map((r, i) => ({ ...r, strength: i % 2 ? "required" : "medium", id: `${r.id}-v2` }));
    scene.entities = scene.entities.map((e) => ({ ...e, tags: [...(e.tags ?? []), "v2"] }));
    p.push({ id: "diff", scene, timeline: b1.timeline, previousScene: b1.scene, pointer: true });
  }
  return p;
}

/* ------------------------------------------------------------------ */

let failures = 0;
const fmt = (n) => String(n).padStart(3);

console.log("五通道 token 计量仪表  ·  估算器：packages/feedback/src/tokens.mjs（ADR-0014）");
console.log("──────────────────────────────────────────────────────────────────────────");
console.log(`通道预算（正常/异常 tok）：${CHANNEL_ORDER.map((c) => `${c} ${BUDGET[c].normal}/${BUDGET[c].abnormal}`).join("  ")}`);
console.log("");

/* --- 1. 正常态 --- */
console.log("【正常态】沉默即正确 —— 逐通道实测");
let cleanTotal = null;
for (const [name, b] of [["bench-01", b1], ["bench-02", b2]]) {
  const r = verify(b.scene, b.timeline);
  const row = CHANNEL_ORDER.map((id) => {
    const c = r.byId[id];
    const over = c.tokens > c.budget;
    if (over) failures++;
    return `${id}=${fmt(c.tokens)}/${c.budget}${over ? "!" : ""}`;
  }).join("  ");
  const total = r.normalTotal;
  cleanTotal = total;
  const okTotal = total < 100;
  if (!okTotal) failures++;
  console.log(`  ${name}  ${row}   合计 ${fmt(total)} ${okTotal ? "< 100 ✓" : "≥ 100 ✗"}`);
}
console.log(`  ── 结论：五通道正常态合计 = ${cleanTotal} tok ${cleanTotal < 100 ? "（< 100 ✓）" : "（✗）"}`);

/* --- 2. 异常态 --- */
console.log("");
console.log("【异常态】必须定位到实体，且超限自动摘要后仍在异常预算内");
mkdirSync(OUT, { recursive: true });
for (const probe of probes()) {
  const head = (t) => String(t).split("\n")[0].slice(0, 62);
  if (probe.pointer) {
    // [ADR-0017] 差异通道超预算 = 指针形式：ok、文本为 `N ops → path`、token 恒定小
    const patchOut = join(OUT, "meter-patch.json");
    const r = verify(probe.scene, probe.timeline, { previousScene: probe.previousScene, patchOut });
    const c = r.byId[probe.id];
    const usable = c.ok === true && c.pointer === true && c.patchRef === patchOut
      && /^\d+ ops → .+$/.test(c.text) && c.tokens <= BUDGET[probe.id].abnormal;
    if (!usable) failures++;
    console.log(`  ${probe.id.padEnd(8)} ${fmt(c.tokens)}/${BUDGET[probe.id].abnormal} ${usable ? "✓" : "✗"}  指针形式 ${head(c.text)}`);
    continue;
  }
  const r = verify(probe.scene, probe.timeline, { previousScene: probe.previousScene });
  const c = r.byId[probe.id];
  const over = c.tokens > BUDGET[probe.id].abnormal;
  if (over) failures++;
  if (c.ok) { failures++; }
  console.log(`  ${probe.id.padEnd(8)} ${fmt(c.tokens)}/${BUDGET[probe.id].abnormal} ${over ? "✗ 超限" : "✓"}  ${c.capped ? "[已摘要] " : ""}${head(c.text)}`);
}

/* --- 3. 逃生口 --- */
console.log("");
console.log("【逃生口】--verbose 绕过预算截断（可看到未摘要的原文）");
{
  const scene = clone(b3.scene);
  scene.regions.compact.coverage = 0.05; // 制造一个超限的布局通道
  const capped = verify(scene, b3.timeline).byId.layout;
  const raw = verify(scene, b3.timeline, { verbose: true }).byId.layout;
  console.log(`  layout 默认    ${String(capped.tokens).padStart(3)} tok（异常预算 ${BUDGET.layout.abnormal}，capped=${capped.capped}）`);
  console.log(`  layout verbose ${String(raw.tokens).padStart(3)} tok（未截断；逃生口不受预算约束）`);
}

console.log("");
if (failures > 0) {
  console.log(`METER FAIL · ${failures} 项超出预算`);
  process.exit(1);
}
console.log(`METER OK · 五通道 ${CHANNEL_ORDER.length}/${CHANNEL_ORDER.length} 在预算内 · 正常态合计 ${cleanTotal} tok < 100`);
if (VERBOSE) console.log("（--verbose：上面所有 token 均为最终文本的实测值）");
process.exit(0);
