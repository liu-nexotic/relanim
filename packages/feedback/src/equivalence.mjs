// 编译产物的「等价性签名」——差异协议证明"补丁重编译 == 全量重写重编译"的判据。
//
// 布局层与时间轴层**均为确定性纯函数**（AGENTS.md §2.4 / ADR-0007 / ADR-0012），
// 因此"两份 JSON 文档相等 ⇒ 编译产物逐字节相等"。签名把这条性质做成可执行断言。

import { compile as layoutCompile, matrixFromBoxes } from "../../layout/index.mjs";
import { compileTimeline } from "../../timeline/index.mjs";
import { jsonPatch, applyPatch, deepEqual } from "./diff.mjs";

/** scene + timeline → 布局结果 + 时间轴 program（与 CLI 走同一条链） */
export function compileScene(scene, timeline) {
  const layout = layoutCompile(scene);
  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
  return { layout, program, diagnostics };
}

/** 编译产物的逐字节签名（坐标、关系矩阵、通道段全部纳入） */
export function signature(scene, timeline) {
  const { layout, program } = compileScene(scene, timeline);
  const order = layout.order ?? Object.keys(layout.boxes ?? {});
  return JSON.stringify({
    status: layout.status,
    canvas: layout.canvas,
    boxes: layout.boxes,
    matrix: matrixFromBoxes(layout.boxes, order),
    program: program
      ? { duration: program.duration, fps: program.fps, order: program.order, entities: program.entities }
      : null,
  });
}

/**
 * 差异协议等价性证明：
 *   ① patch = jsonPatch(old, new)
 *   ② applyPatch(old, patch) 深等于 new（补丁可逆）
 *   ③ signature(应用后的场景) == signature(new)（**逐字节**）
 */
export function equivalent(oldScene, newScene, timeline) {
  const patch = jsonPatch(oldScene, newScene);
  let applied;
  let applies = false;
  let applyError = null;
  try {
    applied = applyPatch(oldScene, patch);
    applies = deepEqual(applied, newScene);
  } catch (e) {
    applyError = e.message;
  }
  let byteEqual = false;
  let rewriteError = null;
  if (applies) {
    try {
      byteEqual = signature(applied, timeline) === signature(newScene, timeline);
    } catch (e) {
      rewriteError = e.message;
    }
  }
  return { patch, applies, byteEqual, applyError, rewriteError };
}
