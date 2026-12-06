// 五个通道的实现（design.md §5.1）。
//
// 共同纪律（AGENTS.md §2.5）：
//   · 正常态**沉默即正确** —— 一行极简确认；
//   · 异常态必须**定位到具体实体/实体对**（不是泛泛 "error"）；
//   · 文本先产出，再由 index.mjs 按 §5.1 的硬上限截断（`--verbose` 可绕过）。
//
// 复用上游、不重造：
//   · 布局快照 → `layout.summary()`；关系矩阵 → `matrixFromBoxes` / `expectedMatrix` / `acceptedCodes`
//   · 时间轴审计 → `timeline.audit()`
//   · 断言验证 → `layout.diagnostics.checks`（布局层已评估，本文件只做定位）

import {
  matrixFromBoxes,
  expectedMatrix,
  acceptedCodes,
} from "../../layout/index.mjs";
import { audit } from "../../timeline/index.mjs";

import { jsonPatch, applyPatch, deepEqual, summarizePatch } from "./diff.mjs";
import { signature } from "./equivalence.mjs";
import { countTokens, BUDGET } from "./tokens.mjs";

/* ------------------------------------------------------------------ */
/* 布局快照（≤15 / ≤200 tok）                                          */
/* ------------------------------------------------------------------ */

/** 实际矩阵 vs 声明期望矩阵的**不匹配格**（只在异常态用） */
export function matrixMismatches(scene, layout) {
  const exp = expectedMatrix(scene);
  const order = exp.entity_order;
  const actual = matrixFromBoxes(layout.boxes ?? {}, order);
  const out = [];
  for (const a of order) {
    for (const b of order) {
      if (a === b) continue;
      const want = exp.matrix[a]?.[b];
      const accepted = acceptedCodes(want); // "*" → null（不断言）
      if (!accepted) continue;
      const got = actual[a]?.[b];
      if (!accepted.has(got)) out.push({ a, b, want: Array.isArray(want) ? want.join("|") : want, actual: got ?? "?" });
    }
  }
  return out;
}

export function layoutChannel(scene, layout) {
  const d = layout?.diagnostics ?? {};
  const badCrowd = (d.crowding ?? []).filter((c) => c.fits === false);
  const notes = d.unsupported ?? [];
  // 「布局快照」只报**几何/求解**健康度；断言失败归「断言验证」通道（避免两个通道重复报警）。
  const geomOk = layout?.status === "ok" && badCrowd.length === 0 && notes.length === 0;
  if (geomOk) return { id: "layout", ok: true, text: `ok ${layout?.order?.length ?? 0}e` };

  const parts = [layout?.status ?? "?"];
  if (d.conflict) {
    const ids = resolveEntities(scene, d.conflict.minimal ?? []);
    parts.push(`conflict=[${(d.conflict.minimal ?? []).join(",")}]${ids.length ? ` ${ids.join("/")}` : ""}`);
  }
  for (const m of matrixMismatches(scene, layout)) parts.push(`${m.a}/${m.b} 期望 ${m.want} 实际 ${m.actual}`);
  for (const c of badCrowd) {
    const ids = regionIds(scene, c.region);
    parts.push(`crowd ${c.region}${ids.length ? `[${ids.join(",")}]` : ""}: ${c.assigned}>${c.capacity} ×${c.factor} 仍装不下`);
  }
  for (const n of notes.slice(0, 4)) parts.push(n);
  if (d.solver_error) parts.push(`solver ${d.solver_error.entry ?? ""}: ${d.solver_error.message}`);
  return { id: "layout", ok: false, text: parts.join(" · ") };
}

/** 冲突条目 id（关系 id / 内部约束 id）→ 涉及实体 id（去重、按场景顺序） */
function resolveEntities(scene, entries) {
  const rels = Array.isArray(scene?.relations) ? scene.relations : [];
  const out = new Set();
  for (const e of entries) {
    const rel = rels.find((r, i) => (r.id ?? `r#${i}`) === e);
    if (!rel) continue;
    if (rel.subject) out.add(rel.subject);
    for (const s of rel.subjects ?? []) out.add(s);
    if (rel.target) out.add(rel.target);
  }
  return [...out];
}

/** 区域内实体 id（声明式：entity.region + `inside`/`centered` 关系，与 pipeline 的分配口径一致） */
function regionIds(scene, region, limit = 6) {
  const byId = new Map((scene?.entities ?? []).map((e) => [e.id, e]));
  const out = [];
  const add = (id) => {
    const e = byId.get(id);
    if (!e || e.hidden === true) return;
    if (e.type === "group") { for (const c of e.content?.children ?? []) add(c); return; }
    if (!out.includes(id)) out.push(id);
  };
  for (const e of scene?.entities ?? []) if (e.region === region) add(e.id);
  for (const r of scene?.relations ?? []) {
    if (r?.region !== region) continue;
    if (r.primitive !== "inside" && r.primitive !== "centered") continue;
    if (r.subject) add(r.subject);
  }
  return out.slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* 时间轴审计（≤10 / ≤150 tok）—— 薄封装 `timeline.audit()`             */
/* ------------------------------------------------------------------ */

export function timelineChannel(program, diagnostics) {
  if (!program) {
    const why = (diagnostics?.unsupported ?? []).join("; ") || "未知原因";
    return { id: "timeline", ok: false, text: `编译失败: ${why}` };
  }
  const text = audit(program);
  const ok = program.diagnostics.unsupported.length === 0 && program.diagnostics.warnings.length === 0;
  return { id: "timeline", ok, text };
}

/* ------------------------------------------------------------------ */
/* 断言验证（≤20 / ≤300 tok）                                          */
/* ------------------------------------------------------------------ */

export function checksChannel(scene, layout) {
  const declared = Array.isArray(scene?.checks) ? scene.checks : [];
  const results = layout?.diagnostics?.checks ?? [];
  const failed = [];
  results.forEach((r, i) => {
    if (r.ok) return;
    const dec = declared[i] ?? {};
    let ids = [];
    if (dec.subject) ids.push(dec.subject);
    if (Array.isArray(dec.subjects)) ids.push(...dec.subjects);
    // density / region 类断言没有 subject：用「区域内实体」把故障定位到实体
    if (ids.length === 0 && dec.region) ids = regionIds(scene, dec.region);
    failed.push({ id: r.id ?? `check#${i}`, type: r.type, ids, region: dec.region ?? null, detail: r.detail ?? "" });
  });
  if (failed.length === 0) return { id: "checks", ok: true, text: `ok ${results.length}` };
  const parts = failed.map((f) => `${f.id} ${f.type} ${f.ids.join("/") || f.region || "-"}: ${f.detail}`);
  return { id: "checks", ok: false, failed, text: parts.join("\n") };
}

/* ------------------------------------------------------------------ */
/* 差异协议（≤30 / ≤50 tok）                                           */
/* ------------------------------------------------------------------ */

export function diffChannel(fromScene, toScene, timeline, opts = {}) {
  if (!fromScene) return { id: "diff", ok: true, text: "-", patch: [] };
  const patch = jsonPatch(fromScene, toScene);
  let applied;
  try {
    applied = applyPatch(fromScene, patch);
  } catch (e) {
    return { id: "diff", ok: false, text: `补丁不可应用: ${e.message}`, patch };
  }
  if (!deepEqual(applied, toScene)) {
    return { id: "diff", ok: false, text: `补丁不可逆: ${summarizePatch(patch, 3)}`, patch };
  }
  let same = true;
  try {
    same = signature(applied, timeline) === signature(toScene, timeline);
  } catch (e) {
    same = false;
  }
  if (!same) return { id: "diff", ok: false, text: `重编译不等价: ${summarizePatch(patch, 3)}`, patch };

  const raw = JSON.stringify(patch);
  const tokens = countTokens(raw);
  if (tokens <= BUDGET.diff.normal) {
    return { id: "diff", ok: true, inline: true, text: raw, patch, tokens };
  }
  // [ADR-0017] 补丁超预算时**绝不退化为叙述**（叙述不是合法 JSON，无法 `relanim patch` 应用）。
  // 改为「写文件 + 一行指针」：`D: 4 ops → <dir>/patch.json`（≈8 tok，恒定，比原叙述更省）。
  const ref = typeof opts.patchOut === "string" && opts.patchOut ? opts.patchOut : null;
  if (ref && typeof opts.writePatch === "function") {
    opts.writePatch(ref, raw);
    const pointer = `${patch.length} ops → ${ref}`;
    return { id: "diff", ok: true, inline: false, pointer: true, patchRef: ref, patchTokens: tokens, patch, text: pointer, tokens: countTokens(pointer) };
  }
  // 没有落盘通道（库内直调、未给 --patch-out）：宁可内联**可用**的补丁，也不输出叙述。
  return { id: "diff", ok: true, inline: true, overBudget: true, patch, text: raw, tokens };
}
