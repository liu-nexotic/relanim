#!/usr/bin/env node
// T-026 质量/延迟报告 —— 对**真实本地端点**跑一遍，产出可复核的数字。
//
//   npm run local:report                 # 端点不可用时自动降级为"只报回退"
//   npm run local:report -- --repeat 3   # 每个场景跑 3 次取中位数
//
// 产出：
//   var/local-report.json          机器可读（逐场景：via/reason/延迟/token/修补/字节）
//   var/local-raw/<bench>.html     模型**原始**输出（取证：围栏 + 截断都在里面）
//   var/local-out/<bench>.html     最终产物
//   var/local-engine/<bench>.html  纯引擎产物（回退基准）
// 退出码恒为 0 —— 这是**报告**不是闸门；判据在 `npm run local:verify`。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { synth, probe, DEFAULT_BASE_URL, DEFAULT_MODEL } from "../packages/local/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const VAR = join(ROOT, "var");
const argv = process.argv.slice(2);
const flag = (n, d = null) => { const i = argv.indexOf(n); return i > 0 ? argv[i + 1] : d; };
const REPEAT = Number(flag("--repeat", "2"));
const BENCHES = (flag("--benches", "bench-01,bench-02,bench-03")).split(",").map((s) => s.trim()).filter(Boolean);
const BASE_URL = flag("--base-url", DEFAULT_BASE_URL);
const MODEL = flag("--model", DEFAULT_MODEL);
const DEAD = "http://127.0.0.1:9/v1";
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

mkdirSync(join(VAR, "local-raw"), { recursive: true });
mkdirSync(join(VAR, "local-out"), { recursive: true });
mkdirSync(join(VAR, "local-engine"), { recursive: true });

const health = await probe(BASE_URL, { timeoutMs: 2000 });
const rows = [];
const note = [];

for (const b of BENCHES) {
  const dir = join(ROOT, "demos", b);
  const scene = JSON.parse(readFileSync(join(dir, "scene.json"), "utf8"));
  const timeline = JSON.parse(readFileSync(join(dir, "timeline.json"), "utf8"));
  const common = { scene, timeline, target: b };

  // 基准：纯引擎
  const eng = await synth({ ...common, via: "engine" });
  writeFileSync(join(VAR, "local-engine", `${b}.html`), eng.html);

  // 回退对照：端点不可达
  const dead = await synth({ ...common, via: "local", baseUrl: DEAD, probeTimeoutMs: 500 });
  const fallbackIdentical = dead.html === eng.html;

  // 真实调用
  const runs = [];
  for (let i = 0; i < REPEAT; i++) {
    const r = await synth({ ...common, via: "local", baseUrl: BASE_URL, model: MODEL, maxTokens: Number(flag("--max-tokens", "320")), timeoutMs: 120000 });
    runs.push(r);
  }
  const last = runs[runs.length - 1];
  const lat = runs.map((r) => r.model?.latencyMs).filter((x) => typeof x === "number");
  const bytes = runs.map((r) => r.bytes);
  const sameAcrossRuns = runs.every((r) => r.html === runs[0].html);

  writeFileSync(join(VAR, "local-out", `${b}.html`), last.html);
  if (last.raw) writeFileSync(join(VAR, "local-raw", `${b}.html`), last.raw);

  rows.push({
    bench: b,
    health: health.ok,
    via: last.via,
    reason: last.reason,
    localRuns: runs.filter((r) => r.via === "local").length,
    repeat: REPEAT,
    sameAcrossRuns,
    latencyMs: lat,
    latencyMedianMs: lat.length ? median(lat) : null,
    completionTokens: last.model?.usage?.completion_tokens ?? null,
    promptTokens: last.model?.usage?.prompt_tokens ?? null,
    finishReason: last.model?.finishReason ?? null,
    fixes: last.fixes,
    truncated: last.truncated ?? false,
    rawBytes: last.raw?.length ?? 0,
    fragmentBytes: last.fragment?.length ?? 0,
    engineBytes: eng.html.length,
    outBytes: last.bytes,
    overheadBytes: last.bytes - eng.html.length,
    fallbackIdentical,
    deadReason: dead.reason,
    rawHead: (last.raw ?? "").slice(0, 200),
  });
}

const summary = {
  generatedAt: new Date().toISOString(),
  baseUrl: BASE_URL,
  model: MODEL,
  endpoint: health,
  repeat: REPEAT,
  rows,
};
writeFileSync(join(VAR, "local-report.json"), `${JSON.stringify(summary, null, 2)}\n`);

if (argv.includes("--json")) {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.exit(0);
}

const pad = (s, n) => String(s).padEnd(n);
console.log(`T-026 本地模型适配层 —— 质量/延迟报告（repeat=${REPEAT}）`);
console.log(`端点 ${BASE_URL} · ${health.ok ? `ok model=${health.model} ${health.latencyMs}ms` : `不可用（${health.reason}）→ 只报回退`}`);
console.log("");
console.log(`${pad("场景", 10)} ${pad("via", 7)} ${pad("延迟", 10)} ${pad("completion", 11)} ${pad("finish", 8)} ${pad("原始", 8)} ${pad("产物", 10)} ${pad("回退=引擎", 10)}`);
for (const r of rows) {
  console.log([
    pad(r.bench, 10),
    pad(r.via, 7),
    pad(r.latencyMedianMs === null ? "-" : `${r.latencyMedianMs}ms`, 10),
    pad(r.completionTokens === null ? "-" : `${r.completionTokens}tok`, 11),
    pad(r.finishReason ?? "-", 8),
    pad(`${(r.rawBytes / 1024).toFixed(1)}KB`, 8),
    pad(`${(r.outBytes / 1024).toFixed(1)}KB(+${r.overheadBytes}B)`, 10),
    pad(r.fallbackIdentical ? "逐字节相同" : "不同✗", 10),
  ].join(" "));
  if (r.fixes.length) console.log(`${pad("", 10)} fix: ${r.fixes.join(", ")}${r.truncated ? "  [已截断]" : ""}`);
}
console.log("");
if (note.length) note.forEach((n) => console.log(`  · ${n}`));
console.log(`原始输出取证：var/local-raw/*.html   最终产物：var/local-out/*.html   引擎基准：var/local-engine/*.html`);
console.log(`机器可读：var/local-report.json`);
process.exit(0);
