// 时间轴层公开出口。外部（渲染层 / CLI / 测试）只许 import 本文件。
//
// [ADR-0006] 表示：动作 + 关键帧 + 缓动 → 编译为纯函数 sample(t)
// [ADR-0012] 通道段表示与动作语义细则
//
// 用法：
//   const { program, diagnostics } = compileTimeline(timelineJson, { layout, scene });
//   const sample = createSampler(program);       // 纯函数，任意顺序任意 t
//   audit(program)                                // 审计通道（沉默即正确）

export { compileTimeline, audit, summary } from "./src/compile.mjs";
export { createSampler, ease, EASINGS, EASING_NAMES, valueAt, activeSegment, channelValue } from "./src/runtime.mjs";
export { ACTIONS, DEFAULT_EASING, PROPERTY_CHANNEL } from "./src/expand.mjs";
