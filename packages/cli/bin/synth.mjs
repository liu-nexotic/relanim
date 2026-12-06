#!/usr/bin/env node
// relanim synth —— 场景 + 时间轴 → HTML，可选**本地模型**参与（T-026 阶段 6 入口）。
//
//   node packages/cli/bin/synth.mjs demos/bench-01 -o out.html --via engine
//   node packages/cli/bin/synth.mjs demos/bench-01 -o out.html --via local
//   node packages/cli/bin/synth.mjs demos/bench-01 -o var/local.html --via local --raw-dump var/raw.html
//
// 契约（ADR-0018）：`--via local` 是**加速项**。
//   端点不可用 / 模型超时 / 产物不合格 → **无感回退**为 `--via engine` 的产物，
//   退出码仍为 0，stdout 用 `via=engine` 说明原因。**回退不是错误。**
//
// 退出码：0 成功（含回退）；1 场景本身编译不出来；2 用法错误。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve, join, basename } from "node:path";

import { synth } from "../../local/index.mjs";

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
  console.log("用法: relanim synth <场景目录|scene.json> [-o out.html] [--via engine|local] [--base-url URL] [--model ID] [--max-tokens N] [--timeout ms] [--probe-timeout ms] [--max-chars N] [--theme NAME] [--no-autoplay] [--raw-dump path] [--json]");
  process.exit(argv.length === 0 ? 2 : 0);
}

const flag = (name, dflt = null) => {
  const i = argv.indexOf(name);
  return i > 0 ? argv[i + 1] : dflt;
};
const num = (name, dflt) => {
  const v = flag(name, null);
  return v === null ? dflt : Number(v);
};

const target = argv[0];
const via = flag("--via", "engine");
if (via !== "engine" && via !== "local") {
  console.error(`--via 只支持 engine|local（收到 ${via}）`);
  process.exit(2);
}

const scenePath = target.endsWith(".json") ? resolve(target) : resolve(target, "scene.json");
const timelinePath = target.endsWith(".json")
  ? join(dirname(scenePath), "timeline.json")
  : resolve(target, "timeline.json");
if (!existsSync(scenePath) || !existsSync(timelinePath)) {
  console.error(`找不到 scene.json / timeline.json：${scenePath} · ${timelinePath}`);
  process.exit(2);
}
const scene = JSON.parse(readFileSync(scenePath, "utf8"));
const timeline = JSON.parse(readFileSync(timelinePath, "utf8"));

let r;
try {
  r = await synth({
    scene,
    timeline,
    via,
    target: basename(resolve(target)),
    title: flag("--title", null) ?? undefined,
    themeName: flag("--theme", null) ?? undefined,
    autoplay: !has("--no-autoplay"),
    baseUrl: flag("--base-url", null) ?? undefined,
    model: flag("--model", null) ?? undefined,
    maxTokens: num("--max-tokens", undefined),
    timeoutMs: num("--timeout", undefined),
    probeTimeoutMs: num("--probe-timeout", undefined),
    maxChars: num("--max-chars", undefined),
  });
} catch (e) {
  console.error(`编译失败：${e?.message ?? e}`);
  process.exit(1);
}

const out = flag("-o", null);
if (flag("--raw-dump", null) && r.raw) {
  const p = resolve(flag("--raw-dump"));
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, r.raw);
}
if (out) {
  const p = resolve(out);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, r.html);
}
const bytes = Buffer.byteLength(r.html, "utf8");
const ms = r.model?.latencyMs ?? null;
const summary = {
  target: basename(resolve(target)),
  requested: via,
  via: r.via,
  reason: r.reason,
  bytes,
  out: out ? resolve(out) : null,
  endpoint: r.health ? { baseUrl: r.health.baseUrl, ok: r.health.ok, reason: r.health.reason, model: r.health.model, latencyMs: r.health.latencyMs } : null,
  inference: r.model ? { model: r.model.model, finishReason: r.model.finishReason, latencyMs: r.model.latencyMs, usage: r.model.usage } : null,
  fixes: r.fixes,
  truncated: r.truncated ?? false,
};

if (has("--json")) {
  process.stdout.write(`${JSON.stringify(summary)}\n`);
} else {
  const parts = [`html ${out ? resolve(out) : "(stdout only)"} ${(bytes / 1024).toFixed(1)}KB`, `via=${r.via}`];
  if (r.via !== "engine") parts.push(`reason=${r.reason}`);
  else if (via === "local") parts.push(`fallback=${r.reason}`);
  if (ms !== null) parts.push(`${ms}ms`);
  if (r.fixes?.length) parts.push(`fixes=${r.fixes.join(",")}`);
  console.log(parts.join(" · "));
}
if (!out) process.stdout.write(r.html);
process.exit(0);
