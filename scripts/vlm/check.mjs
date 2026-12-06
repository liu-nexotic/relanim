#!/usr/bin/env node
// `npm run vlm:check` —— 让 **VLM** 看渲染帧，由代码判定是否满足 scene.json 的声明。
// 端点/模型/key 由 backend.mjs 解析（ADR-0026）：本地或云端皆可，没有隐式默认。
//
//   npm run vlm:check -- demos/bench-01
//   npm run vlm:check -- --all                 # 35 个回归场景（先打印耗时估算）
//   npm run vlm:check -- demos/bench-01 --json
//   npm run vlm:check -- demos/bench-01 --frames 2 --no-start
//   npm run vlm:check -- demos/bench-01 --base-url https://…/compatible-mode/v1 \
//       --model qwen3.8-flash --api-key-env VLM_API_KEY --no-start
//
// 设计（ADR-0023）：
//   ① scene.json → 断言（`claims.mjs`，纯函数，不读布局结果）
//   ② 渲染 1 帧 → PNG（`render.mjs`，ffmpeg 直吃 SVG）
//   ③ PNG → 元素表（VLM 只做感知，`table.prompt.txt`）
//   ④ 元素表 → 逐条序数比较（`evaluate.mjs`，确定性）
//
// 退出码：0 = 全部通过 · 1 = 断言失败 · 2 = 服务/解析不可用（**不算验收失败**）。
// 这个命令**不进** `npm run check`（ADR-0018：check 必须与服务/网络解耦）。

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildClaims } from "./claims.mjs";
import { cleanElements, evaluate } from "./evaluate.mjs";
import { resolveBackend, describeBackend } from "./backend.mjs";
import { observe, start, stop, probe } from "./client.mjs";
import { scanPixels } from "./pixels.mjs";
import { loadScene, renderFrame, frameFractions } from "./render.mjs";

const PROMPT = readFileSync(join(import.meta.dirname, "table.prompt.txt"), "utf8");
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

if (has("--help") || has("-h")) {
  console.log(`用法：npm run vlm:check -- <scene-dir> [--all] [--frames N] [--json] [--no-start] [--theme NAME]
                          [--base-url URL] [--model NAME] [--api-key-env VAR]

  <scene-dir>       demos/bench-01 / skill/assets/templates/compare（前缀或 .scene.json 均可）
  --all             跑 scripts/regression-scenes.mjs 的全部回归场景（会先打印耗时估算）
  --frames N        每场景验几帧（默认 1；铺在时长 55%–90%）
  --json            输出机器可读 JSON（stdout 只有 JSON）
  --no-start        不自动 start/stop 端点（云端后端本来就不管理端点）
  --theme NAME      覆盖主题（仅磁盘场景）
  --base-url URL    OpenAI 兼容端点（优先级最高；也读 VLM_BASE_URL / vlm.config.json）
  --model NAME      模型名（也读 VLM_MODEL / vlm.config.json）
  --api-key-env V   从哪个环境变量取 API key（也读 VLM_API_KEY / vlm.config.json）

  没有配置就报错 —— 不给隐式默认端点。示例见 vlm.config.example.json。
  managed=yes 仅当端点在本机且 VLM_MANAGE=1；远端端点永远不由本工具起停。

退出码：0 通过 · 1 断言失败 · 2 服务/解析不可用（不算验收失败）`);
  process.exit(0);
}

const ALL = has("--all");
const JSON_OUT = has("--json");
const NO_START = has("--no-start");
const FRAMES = Math.max(1, Number(val("--frames", 1)) || 1);
const THEME = val("--theme", null);
const VALUE_FLAGS = ["--frames", "--theme", "--base-url", "--model", "--api-key-env"];
const targets = args.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));

/* ── 后端 ───────────────────────────────────────────────────────────── */
let backend;
try {
  backend = resolveBackend({
    flags: {
      baseURL: val("--base-url", undefined),
      model: val("--model", undefined),
      apiKeyEnv: val("--api-key-env", undefined),
    },
  });
} catch (e) {
  console.error(`VLM 配置错误：${e.message}`);
  process.exit(2);
}
for (const w of backend.warnings) console.error(`! VLM 配置提示：${w}`);

if (!ALL && targets.length === 0) {
  console.error("VLM 用法错误：给一个 <scene-dir> 或 --all（--help 看用法）");
  process.exit(2);
}

/* ── 场景清单 ───────────────────────────────────────────────────────── */
let scenes;
try {
  if (ALL) {
    const { buildScenes } = await import("../regression-scenes.mjs");
    scenes = buildScenes();
  } else {
    scenes = targets.map((t) => loadScene(t));
    if (THEME) {
      const { loadTheme } = await import("../regression-scenes.mjs");
      for (const s of scenes) s.theme = loadTheme(THEME);
    }
  }
} catch (e) {
  console.error(`VLM 场景装载失败：${e.message}`);
  process.exit(2);
}

const totalFrames = scenes.length * FRAMES;
const estimate = Math.round(totalFrames * 5 + scenes.length * 0.5);
if (!JSON_OUT) {
  console.log(`VLM: ${scenes.length} 个场景 × ${FRAMES} 帧 ≈ ${estimate}s（backend=${describeBackend(backend)}）`);
  if (backend.apiKeyConfigured) console.log(`     key: 已配置（长度 ${backend.apiKeyLength}）· 仅本进程使用，不落盘不打印`);
}
if (ALL && !JSON_OUT) console.log(`     先打印估算，再开始 —— 中断不会留下半张基准（本命令不写任何基准文件）`);

/* ── 端点 ───────────────────────────────────────────────────────────── */
// managed=yes（本机 + VLM_MANAGE=1）才起停；远端后端只做不烧 token 的鉴权预检。
let startedByUs = false;
if (!backend.managed && !JSON_OUT) {
  console.log(`     端点由外部管理（managed=no）—— 不 start/stop，连不上就是退出码 2`);
}
if (backend.managed && !NO_START) {
  const r = await start(backend, { log: JSON_OUT ? () => {} : (m) => console.log(m) });
  if (!r.ready) {
    console.error(`VLM UNAVAILABLE：${r.error ?? "端点不可用"}（没有把服务故障混进验收失败）`);
    process.exit(2);
  }
  startedByUs = r.started;
  const cleanup = () => { if (startedByUs) stop(backend, { log: () => {} }); };
  process.on("SIGINT", () => { cleanup(); process.exit(130); });
  process.on("SIGTERM", () => { cleanup(); process.exit(143); });
}

const pre = await probe(backend);
if (!pre.ok) {
  console.error(`VLM UNAVAILABLE：${pre.hint}（端点 ${backend.baseURL}，退出码 2 不算验收失败）`);
  if (startedByUs) stop(backend, { log: () => {} });
  process.exit(2);
}
if (!JSON_OUT) console.log(`     预检：${pre.hint}`);


/* ── 主循环 ─────────────────────────────────────────────────────────── */
const t0 = Date.now();
const sceneReports = [];
const coverage = { relationsTotal: 0, verified: 0, weak: 0, dropped: 0, byPrimitive: {} };
let tokens = { prompt: 0, completion: 0, total: 0 };
let unavailable = 0;

for (let si = 0; si < scenes.length; si++) {
  const loaded = scenes[si];
  let built;
  try {
    built = buildClaims(loaded.scene);
  } catch (e) {
    sceneReports.push({ id: loaded.id, unavailable: true, error: `断言生成失败：${e.message}` });
    unavailable += 1;
    continue;
  }
  coverage.relationsTotal += built.stats.relationsTotal;
  coverage.verified += built.stats.verified;
  coverage.weak += built.stats.weak;
  coverage.dropped += built.stats.dropped.length;
  for (const [p, v] of Object.entries(built.byPrimitive)) {
    const b = (coverage.byPrimitive[p] ??= { total: 0, verified: 0, weak: 0, dropped: 0 });
    b.total += v.total; b.verified += v.verified; b.weak += v.weak; b.dropped += v.dropped;
  }

  const fractions = frameFractions(FRAMES, loaded.timeline);
  const failedById = new Map();
  let frameOk = 0, framesRun = 0;
  let sceneUnavailable = false;
  let tokensScene = 0;
  let msScene = 0;
  const observedKinds = new Set();

  for (const f of fractions) {
    let rendered;
    try {
      rendered = renderFrame(loaded, f);
    } catch (e) {
      sceneUnavailable = true;
      sceneReports.push({ id: loaded.id, unavailable: true, error: e.message });
      unavailable += 1;
      break;
    }
    const res = await observe(rendered.pngPath, PROMPT, { backend });
    if (res.usage) {
      tokens.prompt += res.usage.prompt_tokens ?? 0;
      tokens.completion += res.usage.completion_tokens ?? 0;
      tokens.total += res.usage.total_tokens ?? 0;
      tokensScene += res.usage.total_tokens ?? 0;
    }
    msScene += res.ms;
    framesRun += 1;
    if (!res.ok) {
      sceneUnavailable = true;
      sceneReports.push({ id: loaded.id, unavailable: true, error: `VLM 调用失败：${res.error}` });
      unavailable += 1;
      break;
    }
    let sensor0;
    try {
      sensor0 = scanPixels(rendered.pngPath);
    } catch (e) {
      sceneUnavailable = true;
      sceneReports.push({ id: loaded.id, unavailable: true, error: e.message });
      unavailable += 1;
      break;
    }
    const elements = cleanElements(res.elements, { width: sensor0.width, height: sensor0.height })
      .filter((e) => e.kind === "text"); // 形状一律用下面的像素传感器，避免 VLM 误报形状
    for (const l of sensor0.lines) elements.push({ kind: "line", text: "", bbox: l.bbox, sensor: "pixel", orientation: l.orientation });
    for (const r of sensor0.rings) elements.push({ kind: "circle", text: "", bbox: r.bbox, sensor: "pixel", hollow: true });
    for (const b of sensor0.blobs) elements.push({ kind: b.kind, text: "", bbox: b.bbox, sensor: "pixel", blob: true });
    for (const e of elements) observedKinds.add(e.kind);
    if (elements.length === 0) {
      sceneUnavailable = true;
      sceneReports.push({ id: loaded.id, unavailable: true, error: "VLM 返回空元素表，无法判定" });
      unavailable += 1;
      break;
    }
    const ev = evaluate(built.claims, elements);
    if (ev.failed === 0) frameOk += 1;
    for (const r of ev.results) {
      if (!r.ok && !failedById.has(r.id)) failedById.set(r.id, r);
    }
  }

  if (sceneUnavailable) continue;
  const claimsPassed = built.claims.filter((c) => !failedById.has(c.id)).length;
  sceneReports.push({
    id: loaded.id,
    unavailable: false,
    scene: loaded.id,
    claims: built.claims.length,
    claimsPassed,
    frames: framesRun,
    ok: failedById.size === 0,
    failures: [...failedById.values()].map((r) => ({ id: r.id, reason: r.reason })),
    coverage: built.stats,
    dropped: built.stats.dropped,
    tokens: tokensScene,
    ms: msScene,
    observedKinds: [...observedKinds].sort(),
  });
}

const elapsed = Date.now() - t0;
const usable = sceneReports.filter((r) => !r.unavailable);
const scenesPassed = usable.filter((r) => r.ok).length;
const claims = usable.reduce((a, r) => a + r.claims, 0);
const claimsPassed = usable.reduce((a, r) => a + r.claimsPassed, 0);
const failedScenes = usable.filter((r) => !r.ok);

const payload = {
  tool: "vlm:check",
  version: 1,
  ok: failedScenes.length === 0 && unavailable === 0,
  exitCode: unavailable > 0 ? 2 : failedScenes.length > 0 ? 1 : 0,
  totals: {
    scenes: usable.length,
    scenesPassed,
    frames: usable.reduce((a, r) => a + r.frames, 0),
    claims,
    claimsPassed,
    ms: elapsed,
    tokens,
  },
  coverage,
  unavailable,
  scenes: sceneReports,
};

if (JSON_OUT) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  const tok = tokens.total >= 1000 ? `${(tokens.total / 1000).toFixed(1)}k` : String(tokens.total);
  const head = `VLM ${payload.ok ? "OK" : failedScenes.length ? "FAIL" : "UNAVAILABLE"} ` +
    `${scenesPassed}/${usable.length} scenes · ${claimsPassed}/${claims} claims · ` +
    `${payload.totals.frames} frames · ${(elapsed / 1000).toFixed(1)}s · ${tok} tok`;
  console.log(head);
  if (failedScenes.length) {
    for (const r of failedScenes) {
      for (const f of r.failures) console.log(`✗ ${r.id} · ${f.id} · ${f.reason}`);
    }
    const pct = coverage.relationsTotal ? Math.round((coverage.verified / coverage.relationsTotal) * 100) : 0;
    console.log(`COVERAGE relations ${coverage.verified}/${coverage.relationsTotal} 可验（${pct}%）· ${coverage.weak} 组级 · ${coverage.dropped} 丢弃`);
  }
  const bad = sceneReports.filter((r) => r.unavailable);
  for (const r of bad) console.log(`! ${r.id} · unavailable · ${r.error}`);
}

if (startedByUs) stop(backend, { log: JSON_OUT ? () => {} : (m) => console.log(m) });
process.exit(payload.exitCode);
