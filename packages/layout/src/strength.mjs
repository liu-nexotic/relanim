// [ADR-0007] 约束强度分层。
//
// DSL 只暴露四档（required / strong / medium / weak）；
// 引擎内部另有派生档，用于"默认行为"（槽位分配、固有尺寸、兜底居中）。
// 派生档**永远夹在相邻两档之间**，因此：
//   - DSL 写 strong 一定能压过槽位分配；
//   - DSL 写 weak  一定压不过槽位分配。
// 新增派生态必须在这里登记，并在 ADR-0007 的表里同步。

import kiwi from "kiwi.js";

import { DEFAULTS } from "../../core/index.mjs";

const { Strength } = kiwi;

/** DSL 四档（对外契约） */
export const STRENGTH = {
  required: Strength.required, // 1001001000
  strong: Strength.strong, // 1e6
  medium: Strength.medium, // 1e3
  weak: Strength.weak, // 1
  // --- 引擎内部派生档（不属于 DSL）---
  slotContain: Strength.create(0, 0.5, 0), // 500：区域槽位包含（medium 之下、weak 之上）
  slotCenter: Strength.create(0, 0, 4), // 4：槽位内居中
  canvasCenter: Strength.create(0, 0, 1), // 1：兜底"贴近画布中心"
  ovHint: Strength.create(0, 0, 2), // 2：overlaps 的"尽量同心"倾向（弱于槽位居中）
};

export const DSL_STRENGTHS = ["required", "strong", "medium", "weak"];

/** 把 DSL 强度名映射为数值；未知/缺省 → strong（原语词典缺省值） */
export function strengthOf(name) {
  const s = STRENGTH[name];
  return typeof s === "number" ? s : STRENGTH[DEFAULTS.relation.strength];
}

/** 该数值强度是否为 required（required 是唯一"无解即报冲突"的档） */
export function isRequired(value) {
  return value >= Strength.required;
}
