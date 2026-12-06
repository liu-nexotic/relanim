#!/usr/bin/env node
// 布局层回归闸门（T-011）。
//
//   node scripts/layout-verify.mjs [--verbose]
//     全部通过 → 退出码 0，正常态**一行**：OK 3/3 · ...
//     任一失败 → 退出码 1，逐条定位到**具体实体对** + 期望 vs 实际
//
// 每个 bench 做四件事：
//   ① 跑布局引擎拿到坐标（compile(scene)）
//   ② 从坐标**重算**关系矩阵（matrixFromBoxes —— "实际是什么"）
//   ③ 与 demos/bench-0N/expected.json 比对（"作者声明了什么"）
//   ④ 若 expected 声明了 required 冲突，断言引擎报出的**最小冲突集**与之一致
//
// 另有一个防漂移检查：重新从 scene 推导期望矩阵，必须与提交的 expected.json 逐字节一致，
// 否则说明"期望值被手改过"或"推导逻辑变了但没重新生成"。
//
// 之后**所有布局层改动都必须先过这个脚本**（AGENTS.md §2.1 / HANDOFF §2）。

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { compile, matrixFromBoxes, expectedMatrix, acceptedCodes, LEGEND } from "../packages/layout/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const BENCHES = ["bench-01", "bench-02", "bench-03"];
const VERBOSE = process.argv.includes("--verbose");

const read = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));

const failures = [];
const infos = [];
let passed = 0;
let conflictNote = "";

for (const bench of BENCHES) {
  const sceneFile = `demos/${bench}/scene.json`;
  const expectedFile = `demos/${bench}/expected.json`;
  const before = failures.length;

  let scene;
  let expected;
  try {
    scene = read(sceneFile);
    expected = read(expectedFile);
  } catch (e) {
    failures.push(`${bench}: 读取失败 ${e.message}`);
    continue;
  }

  /* --- 防漂移：期望值必须能由声明重新推导出来 ---------------------- */
  const derived = expectedMatrix(scene);
  const derivedDoc = JSON.stringify({
    entity_order: derived.entity_order,
    matrix: derived.matrix,
  });
  const committedDoc = JSON.stringify({
    entity_order: expected.entity_order,
    matrix: expected.matrix,
  });
  if (derivedDoc !== committedDoc) {
    failures.push(`${bench}: expected.json 与"从 scene 声明重新推导"的结果不一致（漂移）—— 请跑 scripts/gen-expected.mjs 重新生成`);
  }

  /* --- ① 求解 ------------------------------------------------------ */
  const res = compile(scene);
  if (res.diagnostics.solver_error) {
    // 这类失败说明是引擎内部错误（约束构造抛异常），坐标不可信 → 必须当失败
    failures.push(`${bench}: 求解器内部错误 entry=${res.diagnostics.solver_error.entry} ${res.diagnostics.solver_error.message}`);
    continue;
  }
  if (res.status === "unsat") {
    failures.push(`${bench}: 引擎彻底无解（连丢弃冲突集后也解不出）`);
    continue;
  }

  /* --- ④ 冲突集断言（先报，因为它决定 status） --------------------- */
  const wantConflict = expected.expect?.status === "conflict" ? expected.expect.minimal_conflict : null;
  const gotConflict = res.diagnostics.conflict ? res.diagnostics.conflict.relations : null;
  if (wantConflict) {
    if (!gotConflict) {
      failures.push(`${bench}: expected 声明了 required 冲突 ${JSON.stringify(wantConflict)}，但引擎未报冲突`);
    } else {
      const a = [...wantConflict].sort().join(",");
      const b = [...gotConflict].sort().join(",");
      if (a !== b) failures.push(`${bench}: 最小冲突集不符 —— 期望 [${a}] 实际 [${b}]`);
      else conflictNote = `${bench} 最小冲突集 = [${a}]（与 expected.json 一致）`;
    }
    if (res.status !== "relaxed") {
      failures.push(`${bench}: 冲突场景应以 relaxed 状态给出可诊断坐标，实际 status=${res.status}`);
    }
  } else if (res.status !== "ok") {
    failures.push(`${bench}: expected 未声明冲突，但引擎 status=${res.status}${gotConflict ? `（冲突集 [${gotConflict}]）` : ""}`);
  }

  /* --- ② 从坐标重算关系矩阵 ---------------------------------------- */
  const actual = matrixFromBoxes(res.boxes, res.order);
  const order = expected.entity_order;
  let asserted = 0;
  let skipped = 0;

  for (const a of order) {
    for (const b of order) {
      if (a === b) continue;
      const want = expected.matrix[a]?.[b];
      if (want === undefined) {
        failures.push(`${bench}: expected.json 缺少 ${a}/${b} 这一格`);
        continue;
      }
      const accept = acceptedCodes(want);
      if (accept === null) { skipped++; continue; } // "*" = 声明不足以断言
      asserted++;
      const got = actual[a]?.[b];
      if (!accept.has(got)) {
        const sources = derived.sources?.[a]?.[b]?.filter((s) => !s.startsWith("closure")) ?? [];
        const why = sources.length ? `（期望来自 ${sources.join(", ")}）` : "";
        failures.push(
          `${bench}: ${a}/${b} 期望 ${want} = ${[...accept].join("|")}（${LEGEND[want] ?? ""}），实际 ${got}${why}`,
        );
      }
    }
  }

  /* --- ③.5 场景断言必须全部通过（闸门，不容忍） --------------------- */
  /* ADR-0010 §3 遗留项：此前这里只做信息性展示，导致失败的 check 被静默放过，
     闸门形同虚设。现在任何未通过的 check 都判 FAIL。 */
  const failedChecks = res.diagnostics.checks.filter((c) => !c.ok);
  if (failedChecks.length) {
    failures.push(
      `${bench}: 场景断言未通过 —— ` +
        failedChecks.map((c) => `${c.id}${c.detail ? `（${c.detail}）` : ""}`).join("；"),
    );
  }

  if (failures.length === before) passed++;
  infos.push(
    `${bench}: status=${res.status} 实体=${res.order.length} 断言格=${asserted} 未断言格=${skipped}` +
    `${res.diagnostics.crowding.length ? ` 拥挤=${res.diagnostics.crowding.map((c) => `${c.region}:${c.assigned}>${c.capacity}×${c.factor}`).join(",")}` : ""}` +
    ` 场景断言=${res.diagnostics.checks.length - failedChecks.length}/${res.diagnostics.checks.length}`,
  );
}

/* --- 输出 ---------------------------------------------------------- */
if (failures.length > 0) {
  console.log(`FAIL ${passed}/${BENCHES.length}`);
  for (const f of failures) console.log(`  ${f}`);
  if (VERBOSE) for (const i of infos) console.log(`  · ${i}`);
  process.exit(1);
}

console.log(`OK ${passed}/${BENCHES.length}${conflictNote ? ` · ${conflictNote}` : ""}`);
if (VERBOSE) for (const i of infos) console.log(`  · ${i}`);
process.exit(0);
