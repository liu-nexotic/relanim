#!/usr/bin/env node
// 生成 demos/bench-0N/expected.json —— **期望关系矩阵**。
//
// 关键要求（T-011）：期望值必须从 `scene.json` 里**声明的 relations[]** 推导，
// 绝不允许从引擎求解出的坐标反推。所以本脚本只调用 expectedMatrix(scene)
// （见 packages/layout/src/matrix.mjs，它只读 relations / region / children / 声明内容）。
//
// 用法：node scripts/gen-expected.mjs [--check]
//   --check：只校验已提交的 expected.json 与当前推导一致（漂移检测），不写文件。

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { expectedMatrix, LEGEND } from "../packages/layout/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const BENCHES = ["bench-01", "bench-02", "bench-03"];
const CHECK_ONLY = process.argv.includes("--check");

function build(bench) {
  const rel = `demos/${bench}/scene.json`;
  const scene = JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
  const exp = expectedMatrix(scene);
  return {
    bench,
    version: "0.1",
    generated_by: "scripts/gen-expected.mjs",
    derived_from: `${rel} 的 relations[] + entities[].region + content.children（**不读求解坐标**）`,
    legend: LEGEND,
    entity_order: exp.entity_order,
    matrix: exp.matrix,
    expect: exp.conflict
      ? {
          status: "conflict",
          minimal_conflict: exp.conflict.required,
          contradictions: exp.contradictions,
        }
      : { status: "ok", minimal_conflict: null },
  };
}

let drift = 0;
for (const bench of BENCHES) {
  const file = `demos/${bench}/expected.json`;
  const data = build(bench);
  const text = `${JSON.stringify(data, null, 2)}\n`;
  if (CHECK_ONLY) {
    const cur = existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : null;
    if (cur !== text) {
      console.log(`  ✗ ${file} 与当前推导不一致（漂移）`);
      drift++;
    } else {
      console.log(`  ✓ ${file}`);
    }
  } else {
    writeFileSync(join(ROOT, file), text);
    console.log(`  ✓ 写入 ${file}（${data.entity_order.length} 实体 · ${data.expect.status}）`);
  }
}
process.exit(drift ? 1 : 0);
