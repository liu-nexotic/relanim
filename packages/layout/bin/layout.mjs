#!/usr/bin/env node
// 布局层 CLI —— 手工查看某个场景的求解结果。
//
//   node packages/layout/bin/layout.mjs demos/bench-01/scene.json            # 坐标 JSON
//   node packages/layout/bin/layout.mjs demos/bench-01/scene.json --matrix   # 实际关系矩阵
//   node packages/layout/bin/layout.mjs demos/bench-01/scene.json --snapshot # 一行快照
//   node packages/layout/bin/layout.mjs demos/bench-01/scene.json --expected # 声明推导的期望矩阵
//
// 退出码：0 = 求解成功（含 relaxed）；1 = 读取/解析失败或彻底无解。

import { readFileSync } from "node:fs";
import { compile, matrixFromBoxes, expectedMatrix, summary } from "../index.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("用法: node packages/layout/bin/layout.mjs <scene.json> [--matrix|--snapshot|--expected]");
  process.exit(1);
}

let scene;
try {
  scene = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  console.error(`✗ 读取失败 ${file}: ${e.message}`);
  process.exit(1);
}

const res = compile(scene);

if (args.includes("--snapshot")) {
  console.log(summary(res));
  process.exit(res.status === "unsat" ? 1 : 0);
}

const out = args.includes("--matrix")
  ? { status: res.status, matrix: matrixFromBoxes(res.boxes, res.order) }
  : args.includes("--expected")
    ? { expected: expectedMatrix(scene) }
    : res;

console.log(JSON.stringify(out, null, 2));
process.exit(res.status === "unsat" ? 1 : 0);
