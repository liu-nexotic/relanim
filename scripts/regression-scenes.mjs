// 回归快照的**场景集合**与**指纹算法**（T-027 / ADR-0020）。
//
// 场景来自两处：
//   ① 只读消费仓库里已有的场景（`demos/bench-0N` · `skill/demos/NN-*` · `skill/assets/templates/*`）
//   ② **程序化构造**的矩阵场景（主题 / 9 个关系原语 / 11 个动作）——
//      这些不是"再写几份 fixture"，而是把**每一条闭集取值**都过一遍，
//      闭集扩容时会立刻多出一个场景（防"新原语没人测"）。
//
// 指纹 `fingerprint()` 覆盖四层，任一层变了 digest 就变：
//   布局（order + 舍入到 0.01 的坐标 + 实际/期望关系矩阵）
//   时间（audit 串 + 每个采样点的帧 SVG 归一化哈希）
//   反馈（`verify()` 的**一行文本**，即五通道正常态）
//   渲染（帧 SVG 的字节，经归一化）
//
// ⚠️ 指纹必须**只依赖确定性输出**：布局层与时间轴层都是纯函数（ADR-0007 / 0006），
//    渲染层 `renderFrameSVG` 也是（ADR-0008）。所以 digest 跨进程、跨会话稳定。

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { compile as layoutCompile, matrixFromBoxes, expectedMatrix } from "../packages/layout/index.mjs";
import { compileTimeline, createSampler, audit, ACTIONS } from "../packages/timeline/index.mjs";
import { prepare, renderFrameSVG } from "../packages/render/index.mjs";
import { DEFAULT_THEME, THEMES } from "../packages/render/src/theme.mjs";
import { verify } from "../packages/feedback/index.mjs";
import { svg2scene } from "../packages/cli/bin/svg2scene.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const THEME_DIR = join(ROOT, "skill/assets/themes");

/** 采样点（占时长的比例）—— 5 帧足够抓"入场/中段/收尾"的变化 */
export const SAMPLE_FRACTIONS = [0, 0.25, 0.5, 0.75, 1];

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

/** 主题：JSON 资产与内置主题深合并（与 skill CLI 的 loadTheme 口径一致） */
export function loadTheme(name) {
  if (!name) return null;
  if (THEMES[name]) return THEMES[name];
  const f = join(THEME_DIR, `${name}.json`);
  if (!existsSync(f)) throw new Error(`regression-scenes: 未知主题 ${name}`);
  const t = readJson(f);
  return {
    ...DEFAULT_THEME, ...t,
    colors: { ...DEFAULT_THEME.colors, ...(t.colors ?? {}) },
    radius: { ...DEFAULT_THEME.radius, ...(t.radius ?? {}) },
    weight: { ...DEFAULT_THEME.weight, ...(t.weight ?? {}) },
    elevation: { ...DEFAULT_THEME.elevation, ...(t.elevation ?? {}) },
  };
}

/* ------------------------------------------------------------------ */
/* 程序化场景                                                          */
/* ------------------------------------------------------------------ */

/** 原语实验台底座：一个标题 + 两张卡 + 圆点 + 两个卡内文字 */
function labBase() {
  return {
    version: "0.1",
    meta: { title: "原语实验台" },
    canvas: { aspect: "16:9", background: "bg", safe_area: "lg" },
    regions: { top: { anchor: "top", coverage: 0.16, capacity: 1, pad: "lg" } },
    entities: [
      { id: "title", type: "text", content: { text: "原语实验台" }, style: { font_size: "2xl", weight: "bold", align: "center" }, region: "top", tags: ["heading"] },
      { id: "cardA", type: "rect", content: { rounding: "lg" }, style: { fill: "primary", radius: "lg", elevation: "md" }, tags: ["card"] },
      { id: "cardB", type: "rect", content: { rounding: "lg" }, style: { fill: "secondary", radius: "lg", elevation: "md" }, tags: ["card"] },
      { id: "labelA", type: "text", content: { text: "A" }, style: { font_size: "lg", align: "center", color: "bg" }, tags: ["item"] },
      { id: "labelB", type: "text", content: { text: "B" }, style: { font_size: "lg", align: "center", color: "bg" }, tags: ["item"] },
      { id: "dot", type: "circle", content: { ratio: 1 }, style: { fill: "accent" }, tags: ["item"] },
    ],
    relations: [
      { id: "r-title", primitive: "centered", subject: "title", region: "top", params: { axis: "x" } },
      { id: "r-size-a", primitive: "sized_like", subject: "cardA", target: "labelA", strength: "required", params: { dimension: "both", scale: 1.5 } },
      { id: "r-size-b", primitive: "sized_like", subject: "cardB", target: "labelB", strength: "required", params: { dimension: "both", scale: 1.5 } },
      { id: "r-la", primitive: "centered", subject: "labelA", target: "cardA", params: { axis: "both" } },
      { id: "r-lb", primitive: "centered", subject: "labelB", target: "cardB", params: { axis: "both" } },
      { id: "r-under", primitive: "relative_to", subject: "cardA", target: "title", params: { direction: "below", gap: "xl" } },
      { id: "r-right", primitive: "relative_to", subject: "cardB", target: "cardA", params: { direction: "right", gap: "xl" } },
    ],
    checks: [
      { id: "no-overlap", type: "no_overlap", subjects: ["title", "cardA", "cardB"] },
      { id: "fits", type: "within", subject: "cardB" },
    ],
  };
}

/** 每个关系原语一条"受测关系"（其余关系保持底座不变 → 差异只来自这一条） */
const PRIMITIVE_CASES = {
  relative_to: { id: "p-relative_to", primitive: "relative_to", subject: "dot", target: "cardB", strength: "medium", params: { direction: "below", gap: "md" } },
  inside: { id: "p-inside", primitive: "inside", subject: "labelA", target: "cardA", params: { margin: "sm" } },
  centered: { id: "p-centered", primitive: "centered", subject: "dot", target: "cardB", strength: "medium", params: { axis: "x" } },
  aligned: { id: "p-aligned", primitive: "aligned", subject: "dot", target: "cardB", strength: "medium", params: { edge: "top" } },
  distributed: { id: "p-distributed", primitive: "distributed", subjects: ["cardA", "cardB", "dot"], strength: "medium", params: { axis: "x", mode: "even", gap: "lg" } },
  overlaps: { id: "p-overlaps", primitive: "overlaps", subject: "cardB", target: "cardA", strength: "weak", params: { mode: "any" } },
  sized_like: { id: "p-sized_like", primitive: "sized_like", subject: "dot", target: "cardA", strength: "medium", params: { dimension: "width", scale: 0.5 } },
  radial: { id: "p-radial", primitive: "radial", subject: "dot", target: "cardA", strength: "medium", params: { angle: "SE", distance: "xl" } },
  on_path: { id: "p-on_path", primitive: "on_path", subject: "dot", target: "cardB", strength: "medium", params: { at: 0.5, path: [[0.15, 0.75], [0.85, 0.75]] } },
};

/** 每个动作一条轨道（其余时间轴为空 → 差异只来自这一个动作） */
const ACTION_CASES = {
  enter: { action: "enter", params: { from: "below", distance: "lg" } },
  exit: { action: "exit", params: { to: "left", distance: "md" } },
  fade: { action: "fade", params: { from: 0, to: 1 } },
  move: { action: "move", params: { target: "item2" } },
  scale: { action: "scale", params: { from: 0.8, to: 1.15 } },
  rotate: { action: "rotate", params: { from: 0, turns: 0.5 } },
  color: { action: "color", params: { from: "primary", to: "accent" } },
  emphasize: { action: "emphasize", params: { kind: "pulse" } },
  morph: { action: "morph", params: { from: 0, to: 1 } },
  draw: { action: "draw", params: { from: 0, to: 1 } },
  typewrite: { action: "typewrite", params: { from: 0, to: 1, cursor: true } },
};

/** 动作矩阵的底座：用 stack 模板（有 heading/item tag，动作都能命中实体） */
function stackBase() {
  return {
    scene: readJson(join(ROOT, "skill/assets/templates/stack.scene.json")),
    timeline: readJson(join(ROOT, "skill/assets/templates/stack.timeline.json")),
  };
}

const DEFAULT_TIMELINE = { version: "0.1", meta: { title: "快照时间轴" }, duration: 2, fps: 60, loop: false, tracks: [] };

/**
 * 构造全部回归场景。
 * @returns {Array<{id:string, source:string, scene:object, timeline:object, theme?:object|null}>}
 */
export function buildScenes() {
  const out = [];
  const push = (id, source, scene, timeline, theme = null) => out.push({ id, source, scene, timeline, theme });

  // ① 仓库里已有的场景（只读消费）
  for (const b of ["bench-01", "bench-02", "bench-03"]) {
    const d = join(ROOT, "demos", b);
    push(`demo/${b}`, "demos/**", readJson(join(d, "scene.json")), readJson(join(d, "timeline.json")));
  }
  const skillDemos = readdirSync(join(ROOT, "skill/demos")).filter((d) => existsSync(join(ROOT, "skill/demos", d, "scene.json"))).sort();
  for (const d of skillDemos) {
    const p = join(ROOT, "skill/demos", d);
    push(`skill/${d}`, "skill/demos/**", readJson(join(p, "scene.json")), readJson(join(p, "timeline.json")));
  }
  for (const t of ["stack", "compare", "flow", "stat"]) {
    const p = join(ROOT, "skill/assets/templates");
    push(`template/${t}`, "skill/assets/templates/**", readJson(join(p, `${t}.scene.json`)), readJson(join(p, `${t}.timeline.json`)));
  }

  // ② 主题矩阵（同一场景，三套主题 → 渲染层必须跟着变）
  const cmp = readJson(join(ROOT, "skill/assets/templates/compare.scene.json"));
  const cmpTl = readJson(join(ROOT, "skill/assets/templates/compare.timeline.json"));
  for (const th of ["paper-light", "neon-night", "mono-print"]) {
    push(`theme/${th}`, "程序化：主题矩阵", { ...cmp, meta: { ...cmp.meta, theme: th } }, cmpTl, loadTheme(th));
  }

  // ③ 关系原语矩阵（闭集每一条）
  for (const [name, rel] of Object.entries(PRIMITIVE_CASES)) {
    const scene = labBase();
    scene.meta = { ...scene.meta, title: `原语 ${name}` };
    scene.relations = [...scene.relations, rel];
    const tl = { ...DEFAULT_TIMELINE, tracks: [
      { subject: "cardA", action: "enter", start: 0, duration: 0.5 },
      { subject: "cardB", action: "enter", start: 0.4, duration: 0.5 },
      { subject: "dot", action: "fade", start: 0.8, duration: 0.5 },
    ] };
    push(`primitive/${name}`, "程序化：原语矩阵", scene, tl);
  }

  // ④ 动作矩阵（闭集每一条）
  const st = stackBase();
  for (const [name, act] of Object.entries(ACTION_CASES)) {
    const tl = {
      ...DEFAULT_TIMELINE,
      meta: { title: `动作 ${name}` },
      tracks: [{ subject: "item1", action: act.action, start: 0.3, duration: 0.6, params: act.params }],
    };
    push(`action/${name}`, "程序化：动作矩阵", { ...st.scene, meta: { ...st.scene.meta, title: `动作 ${name}` } }, tl);
  }

  // ⑤ [ADR-0036] keyframe 样例（svg2scene --mode keyframe 的端到端产物：
  //    量出回填几何 + 丰富默认动效起步轨，锁定五层入场/draw/emphasize 的指纹）
  const kfSvgText = readFileSync(join(ROOT, "docs/svg2scene/keyframe-sample.svg"), "utf8");
  const kf = svg2scene(kfSvgText, { mode: "keyframe", sourcePath: "keyframe-sample.svg" });
  if (kf.errors.length) throw new Error(`keyframe 样例导入失败: ${kf.errors.join("; ")}`);
  push("svg2scene/keyframe-sample", "docs/svg2scene/**（keyframe）", kf.scene, kf.timeline);

  return out;
}

/** 闭集完备性：schema 的枚举值必须**每一个**都有场景覆盖（防"新原语没人测"） */
export function coverageReport() {
  return {
    primitives: Object.keys(PRIMITIVE_CASES),
    actions: Object.keys(ACTION_CASES),
    actionCatalog: [...(ACTIONS ?? [])],
  };
}

/* ------------------------------------------------------------------ */
/* 指纹                                                                */
/* ------------------------------------------------------------------ */

const norm = (s) => s.replace(/>\s+</g, "><").trim();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const r2 = (v) => Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;

/**
 * 一个场景的确定性指纹。
 * @returns {{ok:boolean, error?:string, digest?:string, detail?:object}}
 */
export function fingerprint({ scene, timeline, theme = null, fractions = SAMPLE_FRACTIONS }) {
  const layout = layoutCompile(scene);
  const order = layout.order ?? [];
  const boxes = layout.boxes ?? {};
  if (!order.length) return { ok: false, error: `布局层没给出任何实体（status=${layout.status}）` };

  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
  if (!program) {
    return { ok: false, error: `时间轴编译失败: ${[...(diagnostics?.unsupported ?? []), ...(diagnostics?.errors ?? [])].join("; ")}` };
  }
  const sample = createSampler(program);
  const prepared = prepare({ scene, layout, program, sample, theme: theme ?? THEME_FALLBACK(scene) });

  const duration = Number(timeline.duration ?? 0) || 0;
  const times = fractions.map((f) => Number((duration * f).toFixed(6)));

  // 布局层：坐标舍入到 0.01 + 实际/期望关系矩阵
  const boxSig = {};
  for (const id of order) {
    const b = boxes[id] ?? {};
    boxSig[id] = [r2(b.x), r2(b.y), r2(b.w), r2(b.h)].join(",");
  }
  const actual = order.length ? matrixFromBoxes(boxes, order) : {};
  const expect = expectedMatrix(scene).matrix;

  // 时间轴 + 渲染层：每帧归一化 SVG 的哈希
  const frameHashes = times.map((t) => sha(norm(renderFrameSVG(prepared, t))));

  // 反馈层：五通道文本（正常态一行）
  let feedback = "-";
  try { feedback = verify(scene, timeline, { layout }).text.trim(); } catch (e) { feedback = `verify 抛错: ${e.message}`; }

  const detail = {
    status: layout.status,
    entities: order.length,
    duration,
    times,
    audit: audit(program),
    feedback,
    frameHashes,
  };
  const digest = sha(JSON.stringify([
    ["layout", layout.status, order, boxSig, actual, expect],
    ["timeline", detail.times, detail.audit],
    ["frames", frameHashes],
    ["feedback", feedback],
  ]));
  return { ok: true, digest, detail, order, boxes };
}

/** 内置主题兜底（与 render 层默认一致） */
function THEME_FALLBACK(scene) {
  return THEMES[scene?.meta?.theme] ?? DEFAULT_THEME;
}
