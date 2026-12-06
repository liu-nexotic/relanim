#!/usr/bin/env node
// 注入故障定位能力闸门（roadmap.md 阶段 4 验收 #2）。
//
//   20 个注入故障（重叠 / 越界 / 超时 / 冲突约束 / 语法类型错误 …）
//   逐个断言：① 对应通道变红；② 输出**含预期实体 id**（具体实体/实体对）；
//             ③ 输出 token ≤ 该通道的异常预算（超限已自动摘要）。
//
// 用法：node scripts/feedback-faults.mjs [--verbose]
// 退出码：0 全过；1 有故障未被正确定位。
//
// 说明：与 `scripts/feedback-meter.mjs` 一样，这是**回归闸门**，不是模型通道。

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

import { verify, BUDGET } from "../packages/feedback/index.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERBOSE = process.argv.includes("--verbose");
const clone = structuredClone;
const load = (b) => ({
  scene: JSON.parse(readFileSync(join(ROOT, `demos/${b}/scene.json`), "utf8")),
  timeline: JSON.parse(readFileSync(join(ROOT, `demos/${b}/timeline.json`), "utf8")),
});

const b1 = load("bench-01");
const b2 = load("bench-02");
const b3 = load("bench-03");

/* ------------------------------------------------------------------ */
/* 20 个注入故障                                                       */
/* ------------------------------------------------------------------ */

function faults() {
  const F = [];
  const add = (id, group, channel, ids, scene, timeline, previousScene) =>
    F.push({ id, group, channel, ids, scene, timeline, previousScene });

  /* --- ① 编译诊断：语法 / 类型错误 ------------------------------ */
  { const s = clone(b1.scene); s.entities[1].type = "txt";
    add("F01 未知实体类型", "compile", "compile", ["item1"], s, b1.timeline); }
  { const s = clone(b1.scene); s.entities[2].id = "item1";
    add("F02 实体 id 重复", "compile", "compile", ["item1"], s, b1.timeline); }
  { const s = clone(b1.scene); s.relations[1].primitive = "leftof";
    add("F03 未知关系原语", "compile", "compile", ["item1"], s, b1.timeline); }
  { const s = clone(b1.scene); s.entities[1].x = 320;
    add("F04 DSL 里出现绝对坐标", "compile", "compile", ["item1"], s, b1.timeline); }
  { const s = clone(b1.scene); s.relations[1].target = "ghost";
    add("F05 关系引用悬空", "compile", "compile", ["item1"], s, b1.timeline); }
  { const t = clone(b1.timeline); t.tracks[1].action = "fly";
    add("F06 未知动作", "compile", "compile", ["item1"], b1.scene, t); }
  { const t = clone(b1.timeline); t.tracks[0].duration = 9;
    add("F07 轨道超出时长", "compile", "compile", ["title"], b1.scene, t); }
  { const t = clone(b1.timeline); t.tracks[0].easing = "ease_in_warp";
    add("F08 未知缓动", "compile", "compile", ["title"], b1.scene, t); }
  { const t = clone(b2.timeline); t.tracks[5].keys = [{ t: 0, v: 1 }, { t: 1, v: 1.1 }, { t: 0.4, v: 1 }];
    add("F09 关键帧 t 非单调", "compile", "compile", ["hub"], b2.scene, t); }

  /* --- ② 布局快照：冲突约束 / 拥挤 / 越界 ----------------------- */
  add("F10 required 关系互斥（最小冲突集）", "layout", "layout", ["box-a", "box-b"], b3.scene, b3.timeline);
  { const s = clone(b1.scene); s.regions.band = { anchor: "center", coverage: 0.1, capacity: 1, pad: "md" };
    for (const e of s.entities) e.region = "band";
    add("F11 区域拥挤（缩到 ×0.25 仍装不下）", "layout", "layout", ["title", "item1"], s, b1.timeline); }
  { const s = clone(b3.scene); s.regions.compact.coverage = 0.05;
    add("F12 后处理破坏已声明关系（矩阵不匹配）", "layout", "layout", ["chip-1", "chip-2"], s, b3.timeline); }
  { const s = clone(b1.scene); s.entities[1].content.text = "非常长的条目文字".repeat(30); s.entities[1].style.font_size = "4xl";
    add("F13 实体固有尺寸越出安全区", "layout", "layout", ["item1"], s, b1.timeline); }

  /* --- ③ 时间轴审计：不可作用对象 ------------------------------- */
  { const t = clone(b2.timeline); t.tracks.push({ id: "t-bad-group", subject: "g-chips", action: "enter", start: 0, duration: 0.4 });
    add("F14 轨道作用到 group（无独立盒）", "timeline", "timeline", ["g-chips"], b2.scene, t); }
  { const t = clone(b3.timeline); t.tracks.push({ id: "t-bad-group", subject: "g-density", action: "enter", start: 0, duration: 0.4 });
    add("F15 轨道作用到 group（8 子实体）", "timeline", "timeline", ["g-density"], b3.scene, t); }

  /* --- ④ 断言验证：重叠 / 越界 / 密度 / 包含 / 间隙 -------------- */
  { const s = clone(b2.scene); s.checks.push({ id: "c-nov", type: "no_overlap", subjects: ["g-chips", "chip-a"] });
    add("F16 no_overlap 被违反", "checks", "checks", ["g-chips", "chip-a"], s, b2.timeline); }
  { const s = clone(b1.scene); s.checks.push({ id: "c-top", type: "within", subject: "item1", region: "top" });
    add("F17 within 越界（不在区域内）", "checks", "checks", ["item1"], s, b1.timeline); }
  { const s = clone(b3.scene); const c = s.checks.find((x) => x.id === "c-density"); c.max = 2;
    add("F18 density 超上限（区域计数）", "checks", "checks", ["chip-1"], s, b3.timeline); }
  { const s = clone(b2.scene); s.checks.push({ id: "c-cont", type: "contains", subject: "hub", subjects: ["chip-a"] });
    add("F19 contains 被违反", "checks", "checks", ["hub", "chip-a"], s, b2.timeline); }
  { const s = clone(b2.scene); const c = s.checks.find((x) => x.id === "c-chips-gap"); c.min = 10000;
    add("F20 min_gap 不足", "checks", "checks", ["chip-a", "chip-b"], s, b2.timeline); }

  return F;
}

/* ------------------------------------------------------------------ */

const list = faults();
let pass = 0;
const rows = [];

for (const f of list) {
  const reasons = [];
  let r;
  try {
    r = verify(f.scene, f.timeline, { previousScene: f.previousScene });
  } catch (e) {
    reasons.push(`verify 抛错：${e.message}`);
    rows.push({ f, ok: false, reasons, channel: null });
    continue;
  }
  const ch = r.byId[f.channel];
  if (!ch) reasons.push(`没有 ${f.channel} 通道`);
  else {
    if (ch.ok) reasons.push(`${f.channel} 未变红（未能发现故障）`);
    const budget = BUDGET[f.channel].abnormal;
    if (ch.tokens > budget) reasons.push(`token ${ch.tokens} > 异常预算 ${budget}`);
    for (const id of f.ids) {
      if (!ch.text.includes(id)) reasons.push(`通道输出缺少实体「${id}」`);
    }
    // 汇总文本同样必须能定位（模型读的是它）
    for (const id of f.ids) if (!r.text.includes(id)) reasons.push(`汇总输出缺少实体「${id}」`);
  }
  const ok = reasons.length === 0;
  if (ok) pass++;
  rows.push({ f, ok, reasons, channel: ch });
}

console.log("注入故障定位能力闸门  ·  20 个故障 → 通道输出必须含实体 id");
console.log("──────────────────────────────────────────────────────────────────────────");
for (const { f, ok, reasons, channel } of rows) {
  const toks = channel ? `${String(channel.tokens).padStart(3)}/${BUDGET[f.channel].abnormal}` : "  -  ";
  console.log(`  ${ok ? "✓" : "✗"} ${f.id.padEnd(34)} [${f.channel}] ${toks}  ← ${f.ids.join("/")}`);
  if (!ok) for (const why of reasons) console.log(`      ↳ ${why}`);
  if (VERBOSE && channel) console.log(`      ${channel.text.split("\n")[0].slice(0, 110)}`);
}
console.log("");
if (pass !== list.length) {
  console.log(`FAULTS FAIL · ${pass}/${list.length}`);
  process.exit(1);
}
console.log(`FAULTS OK ${pass}/${list.length} · 每个故障都定位到实体 id，且全部 ≤ 异常预算`);
process.exit(0);
