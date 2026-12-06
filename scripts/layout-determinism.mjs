#!/usr/bin/env node
// 确定性闸门（AGENTS.md §2.4）：同输入必须**字节级**同输出。
//
//   node scripts/layout-determinism.mjs [--runs N]
//
// 三道检查：
//   ① 进程内重复：每个 bench 连续编译 N 次（默认 100），JSON 序列化后 sha256 必须全同
//   ② 跨进程：另起 3 个子进程编译同一场景，哈希必须与进程内一致
//      （防止 V8 哈希种子/对象键序之类只在"新进程"里才暴露的不确定）
//   ③ 乱序无关：把同一个 bench 编译 3 次，但每次先编译别的 bench（污染变量/求解器状态），
//      结果仍必须一致（防止求解器实例之间串味）
//
// 退出码：0 = 全部一致；1 = 有不一致（打印首个差异位置与哈希）。

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { compile } from "../packages/layout/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const BENCHES = ["bench-01", "bench-02", "bench-03"];
const runsArg = process.argv.indexOf("--runs");
const RUNS = runsArg > 0 ? Number(process.argv[runsArg + 1]) : 100;

const sha = (s) => createHash("sha256").update(s).digest("hex");
const load = (b) => JSON.parse(readFileSync(join(ROOT, `demos/${b}/scene.json`), "utf8"));

const fail = [];
const report = [];

for (const bench of BENCHES) {
  const scene = load(bench);
  const first = JSON.stringify(compile(scene));
  const h0 = sha(first);
  let mismatch = null;

  // ① 进程内 N 次
  for (let i = 1; i < RUNS; i++) {
    const cur = JSON.stringify(compile(scene));
    if (cur !== first && !mismatch) {
      let off = 0;
      while (off < Math.min(cur.length, first.length) && cur[off] === first[off]) off++;
      mismatch = { i, off, a: sha(cur).slice(0, 12), b: h0.slice(0, 12) };
    }
  }

  // ③ 交替编译（状态污染检查）
  for (let i = 0; i < 3; i++) {
    for (const other of BENCHES) compile(load(other));
    const cur = JSON.stringify(compile(scene));
    if (cur !== first && !mismatch) mismatch = { i: `interleaved#${i}`, off: 0, a: sha(cur).slice(0, 12), b: h0.slice(0, 12) };
  }

  if (mismatch) {
    fail.push(`${bench}: 第 ${mismatch.i} 次不一致（首个差异 @${mismatch.off}）sha256 ${mismatch.b} vs ${mismatch.a}`);
    report.push(`${bench} ✗`);
    continue;
  }

  // ② 跨进程
  const sub = [];
  for (let k = 0; k < 3; k++) {
    const out = execFileSync(
      process.execPath,
      [join(ROOT, "packages/layout/bin/layout.mjs"), join(ROOT, `demos/${bench}/scene.json`)],
      { encoding: "utf8", timeout: 60000, maxBuffer: 1 << 24 },
    );
    sub.push(sha(out));
  }
  const same = sub.every((h) => h === sha(`${JSON.stringify(compile(scene), null, 2)}\n`));
  if (!same) {
    fail.push(`${bench}: 跨进程 JSON 输出与本进程不一致（${sub.map((s) => s.slice(0, 12)).join(", ")}）`);
    report.push(`${bench} ✗`);
  } else {
    report.push(`${bench} ✓ ${RUNS}× 字节级一致 sha256=${h0.slice(0, 16)} 跨进程 3/3 一致`);
  }
}

if (fail.length) {
  console.log(`DETERMINISM FAIL ${BENCHES.length - fail.length}/${BENCHES.length}`);
  for (const f of fail) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`DETERMINISM OK ${BENCHES.length}/${BENCHES.length} · ${RUNS} runs/bench · 跨进程 3/3`);
for (const r of report) console.log(`  ${r}`);
process.exit(0);
