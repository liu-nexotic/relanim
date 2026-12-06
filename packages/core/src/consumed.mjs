// [ADR-0025 §2.4] 每个关系原语 / 动作**实际消费**哪些 params 键。
//
// 为什么需要这张表：T-034 发现 `overlaps.min_overlap` 与 `morph.shape` 在 schema 里
// 声明了、实现从不读取 —— 属于"写了等于没写、引擎零反馈"的假契约。闸门 17（默认值）
// 只对账 `default`，管不到"这个键到底有没有被用"。
//
// 本表与 `scripts/schema-consumed.mjs`（第 18 道闸门）构成双向绑定：
//   A. schema 的每个 params_<name> 键 → 必须在本表登记
//   B. 本表登记的每个键 → 必须在 schema 里声明
//   C. 本表登记的每个键 → 必须在 packages/** 的代码里至少出现一次
//
// 新增/删除 DSL 参数时，**同一个工作单元**里改 schema 与本表，否则闸门红。
// 本文件零依赖。

export const CONSUMED = {
  // ---- 关系原语（docs/schema/scene.schema.json 的 $defs/params_*） ----
  relative_to: ["direction", "gap"],
  inside: ["margin"],
  centered: ["axis"],
  aligned: ["edge", "offset"],
  distributed: ["axis", "mode", "gap", "anchors"],
  overlaps: ["mode", "min_overlap"],
  sized_like: ["dimension", "scale"],
  radial: ["angle", "distance"],
  on_path: ["at", "path"],
  connects: ["from", "to", "via"],

  // ---- 动作（docs/schema/timeline.schema.json 的 $defs/params_*） ----
  enter: ["from", "distance"],
  exit: ["to", "distance"],
  fade: ["from", "to"],
  move: ["target", "offset"],
  scale: ["from", "to"],
  rotate: ["from", "to", "turns"],
  color: ["from", "to"],
  emphasize: ["kind"],
  // [ADR-0025 §2.2] target/shape 已删除；圆角插值只由 from/to 驱动
  morph: ["from", "to"],
  draw: ["from", "to"],
  typewrite: ["from", "to", "cursor"],
};
