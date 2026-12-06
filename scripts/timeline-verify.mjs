#!/usr/bin/env node
// 时间轴闸门（T-014 验收 ① ②）—— `sample(t)` 是纯函数，且**帧级可寻址**。
//
//   node scripts/timeline-verify.mjs [--runs N]
//
// 四道检查：
//   ① 纯函数：同一 t 重复调用、交错调用（0.5→1.5→0.5）结果逐字节相同
//   ② 帧级可寻址：顺序播到 t 与**直接跳到 t** 一致；乱序抽帧与顺序抽帧逐字节一致
//      （乱序 = 固定种子的确定性洗牌；另起子进程再抽一遍，防进程内缓存作弊）
//   ③ 通道不变量：段首尾相接无洞无重叠、末段覆盖到 duration、值有限、opacity∈[0,1]
//   ④ 覆盖率：11 个动作 / 10 个缓动 / repeat / delay+tags / 关键帧轨 全部被真实展开
//
// 退出码：0 = 全绿；1 = 任一失败（打印首个差异的 t 与字段）。

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { compile as layoutCompile } from "../packages/layout/index.mjs";
import { compileTimeline, createSampler, audit, ACTIONS, EASING_NAMES } from "../packages/timeline/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const BENCHES = ["bench-01", "bench-02", "bench-03"];
const runsArg = process.argv.indexOf("--runs");
const RUNS = runsArg > 0 ? Number(process.argv[runsArg + 1]) : 60;

const sha = (s) => createHash("sha256").update(s).digest("hex");
const failures = [];
const report = [];
const bad = (msg) => { failures.push(msg); };

function load(bench) {
  const scene = JSON.parse(readFileSync(join(ROOT, `demos/${bench}/scene.json`), "utf8"));
  const timeline = JSON.parse(readFileSync(join(ROOT, `demos/${bench}/timeline.json`), "utf8"));
  const layout = layoutCompile(scene);
  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
  if (!program) throw new Error(`${bench} 编译失败: ${diagnostics.unsupported.join("; ")}`);
  return { scene, timeline, layout, program, diagnostics, sample: createSampler(program) };
}

/** 确定性洗牌（LCG，固定种子）—— 保证"乱序"本身可复现 */
function shuffle(list, seed = 20261017) {
  const a = list.slice();
  let s = seed >>> 0;
  for (let i = a.length - 1; i > 0; i--) {
    s = (1103515245 * s + 12345) >>> 0;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* 抽帧时刻表：帧栅格 + 若干非栅格时刻 + 边界附近（验证区间判定的边界一致性） */
function timeTable(program) {
  const ts = [];
  const n = Math.ceil(program.duration * program.fps);
  for (let k = 0; k <= n; k++) ts.push(k / program.fps);
  for (const t of [0, 0.001, 0.4, 0.65, 1.0, 1.8, 2.34, 3.199, program.duration, program.duration + 0.5, -0.5]) {
    if (Number.isFinite(t)) ts.push(t);
  }
  return ts;
}

/* ------------------------------------------------------------------ */
for (const bench of BENCHES) {
  const { program, diagnostics, sample } = load(bench);
  const times = timeTable(program);
  const D = program.duration;

  /* ① 纯函数：同 t 重复 + 交错 -------------------------------------- */
  const base = new Map(times.map((t) => [t, JSON.stringify(sample(t))]));
  for (let r = 0; r < RUNS; r++) {
    for (const t of times) {
      const cur = JSON.stringify(sample(t));
      if (cur !== base.get(t)) bad(`${bench}: 纯函数失败 t=${t}（第 ${r} 轮）`);
    }
  }
  const interleave = [0.5, 1.5, 0.5, D, 0.5, 0, D, 0.5].filter((t) => t <= D + 0.5);
  for (const t of interleave) {
    if (JSON.stringify(sample(t)) !== base.get(t)) bad(`${bench}: 交错调用污染 t=${t}`);
  }

  /* ② 帧级可寻址：顺序 vs 乱序 vs 子进程 ---------------------------- */
  const order = shuffle(times);
  let mismatch = null;
  for (let i = 0; i < order.length; i++) {
    const t = order[i];
    const cur = JSON.stringify(sample(t)); // 此刻采样器刚被"别的 t"用过
    if (cur !== base.get(t)) { mismatch = { t, i }; break; }
  }
  if (mismatch) bad(`${bench}: 乱序抽帧与顺序抽帧不一致 t=${mismatch.t}（第 ${mismatch.i} 个）`);

  // 子进程：完全独立的进程 + 完全乱序的请求顺序 + 只有 t 列表
  const listArg = shuffle(times, 4242);
  const out = execFileSync(
    process.execPath,
    [join(ROOT, "packages/timeline/bin/timeline.mjs"), join(ROOT, `demos/${bench}`), "--list", listArg.join(",")],
    { encoding: "utf8", timeout: 90000, maxBuffer: 1 << 24 },
  ).trimEnd().split("\n");
  let crossBad = null;
  if (out.length !== listArg.length) crossBad = `行数 ${out.length} != ${listArg.length}`;
  else for (let i = 0; i < listArg.length; i++) {
    if (out[i] !== base.get(listArg[i])) { crossBad = `t=${listArg[i]}`; break; }
  }
  if (crossBad) bad(`${bench}: 跨进程乱序抽帧不一致 ${crossBad}`);

  /* ③ 通道不变量 --------------------------------------------------- */
  let segs = 0;
  for (const id of program.order) {
    for (const [name, ch] of Object.entries(program.entities[id].channels)) {
      const s = ch.segs;
      segs += s.length;
      if (Math.abs(s[s.length - 1].b - D) > 1e-9) bad(`${bench}: 通道 ${id}.${name} 未覆盖到 duration（止于 ${s[s.length - 1].b}）`);
      for (let i = 1; i < s.length; i++) {
        if (Math.abs(s[i].a - s[i - 1].b) > 1e-9) bad(`${bench}: 通道 ${id}.${name} 第 ${i} 段断口 ${s[i - 1].b}→${s[i].a}`);
        if (s[i].a < s[i - 1].a) bad(`${bench}: 通道 ${id}.${name} 段未按时间排序`);
      }
      if (ch.kind === "token" && s.some((g) => !g.from || !g.to)) bad(`${bench}: 通道 ${id}.${name} token 段缺 from/to`);
    }
    const st = sample(D * 0.7).byId[id];
    for (const [k, v] of Object.entries(st)) {
      if (typeof v === "number" && !Number.isFinite(v)) bad(`${bench}: ${id}.${k} 非有限值`);
    }
    if (st.opacity < 0 || st.opacity > 1) bad(`${bench}: ${id}.opacity 越界 ${st.opacity}`);
  }
  for (const t of times) {
    const f = sample(t);
    const line = JSON.stringify(f);
    if (line.includes("null") && t >= 0 && t <= D) {
      // 允许 tint:null（无 color 轨），但不允许 canvas/order 为 null
      if (!f.order || !f.canvas) bad(`${bench}: t=${t} 帧结构缺字段`);
    }
  }

  report.push(
    `${bench} ✓ ${times.length} 帧 × ${RUNS} 轮纯函数 · 乱序 ${order.length}/${order.length} · 跨进程 ${listArg.length}/${listArg.length} · 通道段 ${segs} · 审计「${audit(program)}」`,
  );
}

/* ④ 覆盖率：11 动作 / 10 缓动 / repeat / delay+tags / 关键帧 --------- */
{
  const bench = load("bench-01");
  const entities = bench.scene.entities.map((e) => e.id);
  const tl = {
    version: "0.1",
    duration: 6,
    fps: 60,
    loop: false,
    tracks: [
      ...ACTIONS.map((action, i) => ({
        id: `a-${action}`,
        subject: entities[i % entities.length],
        action,
        start: 0.1 * i,
        duration: 0.3 + 0.05 * i,
        easing: EASING_NAMES[i % EASING_NAMES.length],
        repeat: i % 4,
        params: action === "move" ? { offset: { direction: "right", gap: "md" } } : undefined,
      })),
      { id: "k-1", subject: entities[0], property: "opacity", start: 3.0, duration: 0.8, easing: "ease_out_quad", keys: [{ t: 0, v: 0.2 }, { t: 0.5, v: 1 }, { t: 1, v: 0.6 }] },
      { id: "t-all", tags: ["item"], action: "enter", start: 4.0, duration: 0.5, delay: 0.06, params: { from: "right", distance: "sm" } },
    ],
  };
  const layout = layoutCompile(bench.scene);
  const { program, diagnostics } = compileTimeline(tl, { layout, scene: bench.scene });
  if (!program) bad(`覆盖率场景编译失败: ${diagnostics.unsupported.join("; ")}`);
  else {
    const used = new Set(program.tracks.map((t) => t.name));
    const missing = ACTIONS.filter((a) => !used.has(a));
    if (missing.length) bad(`覆盖率：动作未展开 ${missing.join(",")}`);
    for (const t of ACTIONS) {
      if (!program.tracks.some((x) => x.name === t && x.kind === "action")) bad(`覆盖率：动作 ${t} 未产生轨道`);
    }
    if (!program.tracks.some((x) => x.copies > 1)) bad("覆盖率：repeat 未展开成多份");
    if (!program.tracks.some((x) => x.delay > 0 && x.targets.length > 1)) bad("覆盖率：delay+tags 未按组错峰");
    if (!program.tracks.some((x) => x.kind === "keyframes")) bad("覆盖率：关键帧轨未展开");
    if (diagnostics.unsupported.length) bad(`覆盖率：出现未支持项 ${diagnostics.unsupported.join("; ")}`);
    const sample = createSampler(program);
    if (JSON.stringify(sample(0.3)) !== JSON.stringify(sample(0.3))) bad("覆盖率：sample 不纯");
    report.push(
      `覆盖率 ✓ 动作 ${ACTIONS.length}/${ACTIONS.length} · 缓动 ${EASING_NAMES.length}/${EASING_NAMES.length} · repeat/delay+tags/关键帧 均展开 · 审计「${audit(program)}」`,
    );
  }
}

/* ⑥ 语义不变量（ADR-0012 钉死的那几条，必须可回归）------------------- */
{
  const base = load("bench-01");
  const mk = (tl) => createSampler(compileTimeline(tl, { layout: base.layout, scene: base.scene }).program);
  const V = (tl) => { const { program } = compileTimeline(tl, { layout: base.layout, scene: base.scene }); return program; };

  // (a) enter + exit 同实体同属性 → 后者接管尾部，中间保持
  const A = {
    version: "0.1", duration: 3.2,
    tracks: [
      { id: "in", subject: "title", action: "enter", start: 0, duration: 0.5, params: { from: "fade" } },
      { id: "out", subject: "title", action: "exit", start: 2.5, duration: 0.4, params: { to: "fade" } },
    ],
  };
  const a = mk(A);
  const want = [[0, 0], [0.5, 1], [2.4, 1], [2.9, 0], [3.2, 0]];
  for (const [t, v] of want) if (Math.abs(a(t).byId.title.opacity - v) > 1e-6) bad(`⑥a enter+exit 接管 t=${t} 期望 ${v} 实得 ${a(t).byId.title.opacity}`);

  // (b) 调换 tracks 数组顺序 → 结果必须逐字节相同（合并与声明顺序无关）
  const B = { ...A, tracks: [A.tracks[1], A.tracks[0]] };
  for (const t of [0, 0.3, 1.0, 2.6, 3.0]) {
    if (JSON.stringify(mk(B)(t)) !== JSON.stringify(a(t))) bad(`⑥b 调换 tracks 顺序后结果变了（t=${t}）`);
  }

  // (c) repeat = 展开 N 份，不是循环叠加
  const C = {
    version: "0.1", duration: 3.0,
    tracks: [{ id: "r", subject: "item1", action: "fade", start: 0.5, duration: 0.5, repeat: 2, params: { from: 0, to: 1 } }],
  };
  const c = mk(C);
  if (Math.abs(c(1.6).byId.item1.opacity - 0.08) > 0.05) bad(`⑥c repeat 未按份展开（t=1.6 应回落到新一份的起点值）`);
  if (V(C).tracks[0].copies !== 3) bad(`⑥c repeat=2 应展开 3 份，实得 ${V(C).tracks[0].copies}`);

  // (d) 同起点平局 → 声明顺序后者胜
  const D = {
    version: "0.1", duration: 2,
    tracks: [
      { id: "x", subject: "item2", action: "fade", start: 0.5, duration: 0.5, params: { from: 0, to: 0.3 } },
      { id: "y", subject: "item2", action: "fade", start: 0.5, duration: 0.5, params: { from: 0, to: 0.9 } },
    ],
  };
  if (Math.abs(mk(D)(1.0).byId.item2.opacity - 0.9) > 1e-6) bad("⑥d 同起点平局未按声明顺序后者胜");

  // (e) 有 enter 轨的实体在 t=start 之前不可见（否则静态帧会漏出）
  if (mk(A)(0).byId.title.visible !== false) bad("⑥e enter 之前实体竟然可见");

  report.push("语义不变量 ✓ enter+exit 接管 / tracks 顺序无关 / repeat 展开 / 同起点后者胜 / enter 前不可见");
}

{
  const lines = BENCHES.map((b) => audit(load(b).program));
  for (let i = 0; i < lines.length; i++) {
    const words = lines[i].trim().split(/\s+/).length;
    if (words > 6) bad(`审计通道过长（${BENCHES[i]}）: 「${lines[i]}」`);
  }
}

/* ------------------------------------------------------------------ */
if (failures.length) {
  console.log(`TIMELINE FAIL`);
  for (const f of failures.slice(0, 12)) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`TIMELINE OK ${BENCHES.length}/${BENCHES.length}（纯函数 + 帧级可寻址 + 通道不变量）`);
for (const r of report) console.log(`  ${r}`);
console.log(`  乱序/跨进程逐字节一致 · 哈希样例 ${sha(JSON.stringify(load("bench-01").sample(1.0))).slice(0, 16)}`);
process.exit(0);
