#!/usr/bin/env node
// 时间轴层 CLI —— 供跨进程/乱序抽帧验证使用。
//
//   node packages/timeline/bin/timeline.mjs demos/bench-01                 # 概览（审计 + t=0 帧）
//   node ... demos/bench-01 --seq                                        # 按 fps 顺序抽帧，NDJSON
//   node ... demos/bench-01 --list 0,0.25,1.5                             # 按给定顺序抽帧（可乱序）
//   node ... demos/bench-01 --program                                     # 打印可内联的 program
//
// NDJSON：每行一帧，字段顺序由 runtime 固定 → 可字节级比对。
// [ADR-0006] sample(t) 无状态，所以"乱序抽帧"与"顺序抽帧"必须逐字节一致。

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";
import { compile as layoutCompile } from "../../layout/index.mjs";
import { compileTimeline, createSampler, audit } from "../index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

function load(dir) {
  const base = existsSync(join(dir, "scene.json")) ? dir : join(ROOT, dir);
  const scene = JSON.parse(readFileSync(join(base, "scene.json"), "utf8"));
  const timeline = JSON.parse(readFileSync(join(base, "timeline.json"), "utf8"));
  return { base, scene, timeline };
}

const argv = process.argv.slice(2);
const target = argv[0];
if (!target) {
  console.error("用法: node packages/timeline/bin/timeline.mjs <bench目录> [--seq|--list t,…|--program]");
  process.exit(2);
}
const { scene, timeline } = load(target);
const layout = layoutCompile(scene);
const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
if (!program) {
  console.error(`timeline error: ${diagnostics.unsupported.join("; ")}`);
  process.exit(1);
}
const sample = createSampler(program);

const argVal = (flag) => {
  const i = argv.indexOf(flag);
  return i > 0 ? argv[i + 1] : null;
};

if (argv.includes("--program")) {
  process.stdout.write(`${JSON.stringify(program)}\n`);
} else if (argv.includes("--seq")) {
  const n = Math.ceil(program.duration * program.fps);
  const out = [];
  for (let k = 0; k <= n; k++) out.push(JSON.stringify(sample(k / program.fps)));
  process.stdout.write(`${out.join("\n")}\n`);
} else if (argVal("--list")) {
  const times = String(argVal("--list")).split(",").filter(Boolean).map(Number);
  process.stdout.write(`${times.map((t) => JSON.stringify(sample(t))).join("\n")}\n`);
} else {
  process.stdout.write(`${JSON.stringify({ audit: audit(program), stats: diagnostics.stats, t0: sample(0) }, null, 2)}\n`);
}
