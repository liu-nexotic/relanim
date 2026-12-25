// 布局层公开出口。外部（时间轴层 / 渲染层 / CLI / 测试）只许 import 本文件。

export { compile } from "./src/pipeline.mjs";
export { classify, matrixFromBoxes, expectedMatrix, acceptedCodes, LEGEND } from "./src/matrix.mjs";
export { fidelity, frameFidelity, fidelitySummary, sourceBoxes } from "./src/fidelity.mjs";
export { checkTextFit } from "./src/fit.mjs";
export { STRENGTH, DSL_STRENGTHS, strengthOf } from "./src/strength.mjs";
export { entitySize, canvasSize, SIZE_TOKENS, FONT_TOKENS } from "./src/units.mjs";

/**
 * 布局快照（design.md §5.1「布局快照」通道）：
 * 沉默即正确 —— 正常态一行极简；异常态才展开，且总长受 token 预算约束。
 */
export function summary(res) {
  const d = res.diagnostics;
  const bad = d.checks.filter((c) => !c.ok);
  if (res.status === "ok" && bad.length === 0 && d.crowding.length === 0 && d.unsupported.length === 0) {
    return `ok ${res.order.length}e`; // 正常态：~3 token
  }
  const parts = [res.status];
  if (d.conflict) parts.push(`conflict [${d.conflict.minimal.join(",")}]`);
  for (const c of d.crowding) parts.push(`crowd ${c.region}:${c.assigned}>${c.capacity}×${c.factor}`);
  for (const c of bad) parts.push(`check ${c.id}: ${c.detail}`);
  for (const u of d.unsupported.slice(0, 3)) parts.push(`note ${u}`);
  return parts.join(" · ");
}
