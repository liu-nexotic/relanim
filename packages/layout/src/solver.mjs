// [ADR-0007] 求解器唯一接触点。
//
// 只用到 Kiwi 的最小公共 API（Variable / Solver / Constraint / Operator / Strength）。
// 换求解器（含自研）只需重写本文件，并重跑 scripts/layout-verify.mjs 与
// scripts/layout-determinism.mjs 两道闸门。
//
// 关键设计：
//   - 软约束（strength < required）永远不会导致无解，因此**无解只可能来自
//     required 子集**。冲突诊断因此只在 required 子集上做（fixture 很小，快）。
//   - 「最小冲突集」= 不可约不可行子集（IIS）：先试基数 1、2 的子集（覆盖绝大多数
//     实际冲突），再退化到删除过滤（deletion filter）。

import kiwi from "kiwi.js";

const { Solver, Constraint } = kiwi;

export { Constraint };

function isDuplicate(err) {
  return /duplicate constraint/i.test(String(err && err.message));
}

function addEntry(solver, entry) {
  for (const c of entry.build()) solver.addConstraint(c);
}

/** 反复尝试整个约束集；返回 { ok, entries } */
export function solveAll(entries) {
  const solver = new Solver();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    try {
      addEntry(solver, e);
    } catch (err) {
      if (isDuplicate(err)) continue;
      return { ok: false, solver: null, failedAt: e, error: err };
    }
  }
  solver.updateVariables();
  return { ok: true, solver, failedAt: null, error: null };
}

/** 只加一个子集，只为判断可行性（不改动变量语义；不调用 updateVariables 之外的副作用） */
export function feasible(entries) {
  const solver = new Solver();
  for (const e of entries) {
    try {
      addEntry(solver, e);
    } catch (err) {
      if (isDuplicate(err)) continue;
      return false;
    }
  }
  solver.updateVariables();
  return true;
}

function subsets(entries, k) {
  const out = [];
  const n = entries.length;
  const idx = [];
  const rec = (start) => {
    if (idx.length === k) {
      out.push(idx.map((i) => entries[i]));
      return;
    }
    for (let i = start; i < n; i++) {
      idx.push(i);
      rec(i + 1);
      idx.pop();
    }
  };
  rec(0);
  return out;
}

/**
 * 求最小冲突集（IIS）。
 * @param {Array} requiredEntries 只含 required 档的条目（保持声明顺序）
 * @returns {{ entries: Array, relations: string[], internal: string[] } | null}
 */
export function diagnose(requiredEntries) {
  if (requiredEntries.length === 0) return null;
  let tests = 1;
  if (feasible(requiredEntries)) return null;

  // ① 最小基数优先：单条、两条。bench-03 的 r-conflict-1/2 就落在这一档。
  for (const k of [1, 2]) {
    if (k > requiredEntries.length) break;
    for (const sub of subsets(requiredEntries, k)) {
      tests++;
      if (!feasible(sub)) return summarize(sub, tests);
    }
  }

  // ② 退化：删除过滤求 IIS（一遍扫描，顺序固定 → 确定性）
  let set = requiredEntries.slice();
  for (const e of requiredEntries) {
    const trial = set.filter((x) => x !== e);
    tests++;
    if (trial.length && !feasible(trial)) set = trial;
  }
  return summarize(set, tests);
}

function summarize(entries, tests) {
  return {
    tests,
    entries,
    relations: entries.filter((e) => e.kind === "relation").map((e) => e.id),
    internal: entries.filter((e) => e.kind !== "relation").map((e) => e.id),
  };
}
