// 反馈层公开出口（design.md §5.1「五通道反馈」）。
//
//   const r = verify(scene, timeline);              // 五个通道汇总，正常态极简
//   const r = verify(scene, timeline, { previousScene: prev });   // 附加差异协议
//   const r = verify(scene, timeline, { verbose: true });         // 逃生口：不受预算约束
//
// 纪律：**沉默即正确**。正常态整行 `ok Ne`（≈3 tok），只有异常通道才展开，
// 且每个通道受 §5.1 的**硬上限**约束（超限自动摘要；`verbose` 绕过）。
//
// 层级：本包只做"人/模型可读的反馈"，不参与几何与时间语义 —— 上游只读复用。

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { compile as layoutCompile } from "../layout/index.mjs";
import { compileTimeline } from "../timeline/index.mjs";

import { countTokens, enforceBudget, BUDGET, CHANNEL_ORDER, PREFIX } from "./src/tokens.mjs";
import { compileChannel, diagnoseDsl } from "./src/compile-diag.mjs";
import { layoutChannel, timelineChannel, checksChannel, diffChannel, matrixMismatches } from "./src/channels.mjs";
import { jsonPatch, applyPatch, deepEqual, parsePointer, summarizePatch } from "./src/diff.mjs";
import { equivalent, signature, compileScene } from "./src/equivalence.mjs";

export {
  countTokens, enforceBudget, BUDGET, CHANNEL_ORDER, PREFIX,
  diagnoseDsl, matrixMismatches,
  jsonPatch, applyPatch, deepEqual, parsePointer, summarizePatch,
  equivalent, signature, compileScene,
  layoutChannel, timelineChannel, checksChannel, diffChannel, compileChannel,
};

/**
 * 统一反馈出口。
 * @param {object} scene    scene.json
 * @param {object} timeline timeline.json
 * @param {object} [opts]
 *   @param {object} [opts.layout]        复用已求得的布局结果（避免重算）
 *   @param {object} [opts.previousScene] 上一版场景 → 触发「差异协议」通道
 *   @param {string} [opts.patchOut]      差异协议超预算时补丁写盘路径（ADR-0017）
 *   @param {boolean} [opts.verbose]      逃生口：不做预算截断
 */
export function verify(scene, timeline, opts = {}) {
  const verbose = opts.verbose === true;
  const layout = opts.layout ?? safeLayout(scene);
  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });

  // [ADR-0017] 超预算的 JSON Patch 写文件、回一行指针；此处负责真正的落盘。
  const patchOut = typeof opts.patchOut === "string" && opts.patchOut ? opts.patchOut : null;
  const writePatch = typeof opts.writePatch === "function"
    ? opts.writePatch
    : patchOut
      ? (p, data) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${data}\n`); }
      : undefined;

  const raw = [
    compileChannel(scene, timeline),
    layoutChannel(scene, layout),
    timelineChannel(program, diagnostics),
    checksChannel(scene, layout),
    diffChannel(opts.previousScene, scene, timeline, { patchOut, writePatch }),
  ];

  const channels = raw.map((ch) => {
    const b = BUDGET[ch.id];
    const budget = ch.ok ? b.normal : b.abnormal;
    const tokens = countTokens(ch.text);
    // [ADR-0017] 差异通道是机器接口：正常态文本要么是合法补丁、要么是指针，均已定形，
    // **绝不截断**（截断会产出不可解析文本）。异常态（补丁不可应用等）仍按异常预算截断。
    if (ch.id === "diff" && ch.ok) return { ...ch, budget, tokens, capped: false };
    if (verbose || tokens <= budget) return { ...ch, budget, tokens, capped: false };
    const capped = enforceBudget(ch.text, budget);
    return { ...ch, budget, tokens: capped.tokens, capped: true, rawTokens: tokens, text: capped.text };
  });

  const abnormal = channels.filter((c) => !c.ok);
  // 差异协议是唯一"正常态也有 payload"的通道：给了 previousScene 就一定要把补丁交给模型。
  const show = channels.filter((c) => !c.ok || (c.id === "diff" && opts.previousScene));
  const text = show.length === 0
    ? `ok ${layout?.order?.length ?? 0}e`
    : show.map((c) => `${PREFIX[c.id]}: ${c.text}`).join("\n");

  return {
    ok: abnormal.length === 0,
    channels,
    byId: Object.fromEntries(channels.map((c) => [c.id, c])),
    text,
    tokens: countTokens(text),
    normalTotal: channels.reduce((n, c) => n + (c.ok ? c.tokens : BUDGET[c.id].normal), 0),
    layout,
    program,
    diagnostics,
  };
}

/** 计量仪表：逐通道的 token 实测行（供 scripts/feedback-meter.mjs 用） */
export function meter(scene, timeline, opts = {}) {
  const r = verify(scene, timeline, opts);
  return CHANNEL_ORDER.map((id) => {
    const c = r.byId[id];
    return { id, ok: c.ok, tokens: c.tokens, budget: c.budget, over: c.tokens > c.budget, text: c.text };
  });
}

function safeLayout(scene) {
  try {
    return layoutCompile(scene);
  } catch (e) {
    return {
      version: "0.1", engine: "relanim-layout/0.1", status: "unsat",
      canvas: { w: 0, h: 0 }, safe_area: { x: 0, y: 0, w: 0, h: 0 },
      boxes: {}, order: [], regions: {},
      diagnostics: {
        conflict: null, solver_error: { entry: null, message: String(e?.message ?? e) },
        crowding: [], checks: [], unsupported: [`scene 编译抛错：${e?.message ?? e}`], separated: [], clamped: [],
        stats: { entities: 0, relations: 0, entries: 0, required: 0, solves: 0 },
      },
    };
  }
}
