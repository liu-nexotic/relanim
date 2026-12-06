// packages/core —— 跨层共享的零依赖事实表。
// 默认值：[ADR-0024] 代码是事实源，schema 是镜像。
// 参数消费清单：[ADR-0025] 第 18 道闸门的坐标系。

export { DEFAULTS, DEFAULT_BINDINGS, flattenDefaults } from "./src/defaults.mjs";
export { CONSUMED } from "./src/consumed.mjs";
