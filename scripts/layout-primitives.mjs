#!/usr/bin/env node
// 原语覆盖测试：**10 个关系原语逐条做语义断言**。
//
// 这是 T-007 最核心的可行性证据 —— 「关系代数是否真的够表达力」不能靠"跑通不报错"回答，
// 必须对每个原语的**几何语义**逐条断言（gap 是不是真的等于 gap、距离是不是真的等于 distance…）。
//
//   node scripts/layout-primitives.mjs
//   退出码 0 = 全部通过（正常态一行），1 = 逐条定位

import { compile } from "../packages/layout/index.mjs";
import { elbowPoints } from "../packages/layout/src/pipeline.mjs";

const TOL = 5e-3;
const near = (a, b, tol = TOL) => Math.abs(a - b) <= tol;
const fails = [];
const oks = [];

const R = (e, id) => e.cy - e.h / 2;
const B = (e) => e.y + e.h;
const Rt = (e) => e.x + e.w;

function run(name, scene, check) {
  const res = compile(scene);
  let verdict;
  try {
    verdict = check(res);
  } catch (e) {
    verdict = [false, `断言抛异常：${e.message}`];
  }
  if (res.status === "unsat") verdict = [false, "引擎无解"];
  const [ok, detail] = verdict;
  if (ok) oks.push(`${name} ✓ ${detail}`);
  else fails.push(`${name} ✗ ${detail}`);
}

const base = (entities, relations, regions = {}, checks = []) => ({
  version: "0.1", canvas: { aspect: "16:9", safe_area: "md" }, regions, entities, relations, checks,
});
const text = (id, t = "x") => ({ id, type: "text", content: { text: t }, style: { font_size: "md" } });
const rect = (id) => ({ id, type: "rect", content: {}, style: {} });

/* 1. relative_to —— 四个方向各断言一次 gap */
for (const [dir, expect] of [
  ["left", (a, b, g) => [near(Rt(a) + g, b.x), `a.right(${Rt(a)}) + ${g} == b.x(${b.x})`]],
  ["right", (a, b, g) => [near(Rt(b) + g, a.x), `b.right(${Rt(b)}) + ${g} == a.x(${a.x})`]],
  ["above", (a, b, g) => [near(B(a) + g, b.y), `a.bottom(${B(a)}) + ${g} == b.y(${b.y})`]],
  ["below", (a, b, g) => [near(B(b) + g, a.y), `b.bottom(${B(b)}) + ${g} == a.y(${a.y})`]],
]) {
  run(`relative_to/${dir} (gap md=16)`, base(
    [rect("a"), rect("b")],
    [{ id: "r", primitive: "relative_to", subject: "a", target: "b", strength: "strong", params: { direction: dir, gap: "md" } }],
  ), (res) => expect(res.boxes.a, res.boxes.b, 16));
}

/* 2. inside —— 实体目标 + 区域目标（margin 两处都断言） */
run("inside/实体目标 (margin lg=24)", base(
  [text("box", "小"), rect("frame")],
  [
    { id: "r", primitive: "inside", subject: "box", target: "frame", strength: "strong", params: { margin: "lg" } },
    // 内边距是**不等式**（可行域），再由一条居中把它定死，才能逐边断言
    { id: "r2", primitive: "centered", subject: "box", target: "frame", strength: "strong", params: { axis: "both" } },
  ],
), (res) => {
  const a = res.boxes.box;
  const f = res.boxes.frame;
  const ok = a.x >= f.x + 24 - TOL && a.y >= f.y + 24 - TOL && Rt(a) <= Rt(f) - 24 + TOL && B(a) <= B(f) - 24 + TOL
    && near(a.x + a.w / 2, f.x + f.w / 2) && near(a.y + a.h / 2, f.y + f.h / 2);
  return [ok, `box(小) 完整落在 frame 内缩 24px 的盒内且居中（box=(${a.x.toFixed(1)},${a.y.toFixed(1)},${a.w},${a.h})）`];
});
run("inside/区域目标 (margin sm=8)", base(
  [rect("box")],
  [{ id: "r", primitive: "inside", subject: "box", region: "tr", strength: "strong", params: { margin: "sm" } }],
  { tr: { anchor: "top-right", coverage: 0.3, capacity: 1, pad: "md" } },
), (res) => {
  const a = res.boxes.box;
  const inner = res.regions.tr.inner;
  const ok = a.x >= inner.x - TOL && a.y >= inner.y - TOL && Rt(a) <= inner.x + inner.w + TOL && B(a) <= inner.y + inner.h + TOL;
  return [ok, `box 落在 top-right 区域内边距内（box=(${a.x},${a.y},${a.w},${a.h})）`];
});

/* 3. centered —— 区域轴 / 实体轴 */
run("centered/区域 both", base(
  [rect("c")],
  [{ id: "r", primitive: "centered", subject: "c", region: "mid", strength: "strong", params: { axis: "both" } }],
  { mid: { anchor: "center", coverage: 0.3, capacity: 1, pad: "md" } },
), (res) => {
  const a = res.boxes.c;
  const inner = res.regions.mid.inner;
  return [near(a.x + a.w / 2, inner.x + inner.w / 2) && near(a.y + a.h / 2, inner.y + inner.h / 2), "中心重合"];
});
run("centered/实体轴 x", base(
  [rect("a"), rect("b")],
  [{ id: "r", primitive: "centered", subject: "a", target: "b", strength: "strong", params: { axis: "x" } }],
), (res) => {
  const a = res.boxes.a;
  const b = res.boxes.b;
  return [near(a.x + a.w / 2, b.x + b.w / 2), `cx 相等（${a.x + a.w / 2} vs ${b.x + b.w / 2}）`];
});

/* 4. aligned —— 七种 edge 全测 */
for (const edge of ["left", "right", "top", "bottom", "center_x", "center_y", "baseline"]) {
  run(`aligned/${edge} (offset 12)`, base(
    [rect("a"), rect("b")],
    [{ id: "r", primitive: "aligned", subject: "a", target: "b", strength: "strong", params: { edge, offset: 12 } }],
  ), (res) => {
    const a = res.boxes.a;
    const b = res.boxes.b;
    const eq = {
      left: [a.x, b.x], right: [Rt(a), Rt(b)], top: [a.y, b.y], bottom: [B(a), B(b)],
      center_x: [a.x + a.w / 2, b.x + b.w / 2], center_y: [a.y + a.h / 2, b.y + b.h / 2], baseline: [B(a), B(b)],
    }[edge];
    return [near(eq[0], eq[1] + 12), `${edge}: ${eq[0]} == ${eq[1]} + 12`];
  });
}

/* 5. distributed —— even(定值 gap) 与 between(锚点之间等间隙) */
run("distributed/even axis x gap lg=24", base(
  [rect("a"), rect("b"), rect("c")],
  [{ id: "r", primitive: "distributed", subjects: ["a", "b", "c"], strength: "strong", params: { axis: "x", mode: "even", gap: "lg" } }],
), (res) => {
  const [a, b, c] = [res.boxes.a, res.boxes.b, res.boxes.c];
  const g1 = b.x - Rt(a);
  const g2 = c.x - Rt(b);
  return [near(g1, 24) && near(g2, 24), `间隙 ${g1.toFixed(3)} / ${g2.toFixed(3)} == 24`];
});
run("distributed/between 锚点间铺开", base(
  [rect("L"), rect("a"), rect("b"), rect("R")],
  [
    { id: "rl", primitive: "centered", subject: "L", region: "left", strength: "strong", params: { axis: "both" } },
    { id: "rr", primitive: "centered", subject: "R", region: "right", strength: "strong", params: { axis: "both" } },
    { id: "rd", primitive: "distributed", subjects: ["a", "b"], strength: "strong", params: { axis: "x", mode: "between", anchors: ["L", "R"] } },
  ],
  { left: { anchor: "left", coverage: 0.1, capacity: 1, pad: "md" }, right: { anchor: "right", coverage: 0.1, capacity: 1, pad: "md" } },
), (res) => {
  const [L, a, b, Rr] = [res.boxes.L, res.boxes.a, res.boxes.b, res.boxes.R];
  const g1 = a.x - Rt(L);
  const g2 = b.x - Rt(a);
  const g3 = Rr.x - Rt(b);
  return [near(g1, g2) && near(g2, g3), `三段间隙相等（${g1.toFixed(2)} / ${g2.toFixed(2)} / ${g3.toFixed(2)}）`];
});

/* 6. overlaps —— any / center / edge 三档 */
run("overlaps/any", base(
  [rect("t"), rect("s")],
  [
    { id: "rt", primitive: "centered", subject: "t", region: "left", strength: "strong", params: { axis: "both" } },
    { id: "ro", primitive: "overlaps", subject: "s", target: "t", strength: "strong", params: { mode: "any" } },
  ],
  { left: { anchor: "left", coverage: 0.2, capacity: 1, pad: "md" } },
), (res) => {
  const s = res.boxes.s;
  const t = res.boxes.t;
  // 语义定义：区间相交（非严格，相切也算）。见报告「已发现的规格张力」。
  const ok = Rt(s) >= t.x - TOL && Rt(t) >= s.x - TOL && B(s) >= t.y - TOL && B(t) >= s.y - TOL;
  return [ok, `区间相交（s=(${s.x},${s.y}) t=(${t.x},${t.y})，非严格）`];
});
run("overlaps/center", base(
  [rect("t"), rect("s")],
  [
    { id: "rt", primitive: "centered", subject: "t", region: "left", strength: "strong", params: { axis: "both" } },
    { id: "ro", primitive: "overlaps", subject: "s", target: "t", strength: "strong", params: { mode: "center" } },
  ],
  { left: { anchor: "left", coverage: 0.2, capacity: 1, pad: "md" } },
), (res) => {
  const s = res.boxes.s;
  const t = res.boxes.t;
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  return [cx >= t.x - TOL && cx <= Rt(t) + TOL && cy >= t.y - TOL && cy <= B(t) + TOL, `s 中心落在 t 内（${cx.toFixed(1)},${cy.toFixed(1)}）`];
});
run("overlaps/edge", base(
  [rect("t"), rect("s")],
  [
    { id: "rt", primitive: "centered", subject: "t", region: "left", strength: "strong", params: { axis: "both" } },
    { id: "ro", primitive: "overlaps", subject: "s", target: "t", strength: "strong", params: { mode: "edge" } },
  ],
  { left: { anchor: "left", coverage: 0.2, capacity: 1, pad: "md" } },
), (res) => {
  const s = res.boxes.s;
  const t = res.boxes.t;
  return [Rt(s) >= t.x - TOL && Rt(t) >= s.x - TOL, "水平边交叠"];
});

/* 7. sized_like —— 尺寸解析预阶段（width / both / area） */
run("sized_like/width ×2", base(
  [rect("a"), rect("b")],
  [{ id: "r", primitive: "sized_like", subject: "a", target: "b", strength: "medium", params: { dimension: "width", scale: 2 } }],
), (res) => {
  const a = res.boxes.a;
  const b = res.boxes.b;
  return [near(a.w, b.w * 2) && near(a.h, b.h), `a.w=${a.w} == 2×b.w(${b.w * 2})，高度不变`];
});
run("sized_like/both ×1 + area ×4", base(
  [rect("a"), rect("b"), rect("c")],
  [
    { id: "r1", primitive: "sized_like", subject: "a", target: "b", strength: "medium", params: { dimension: "both", scale: 1 } },
    { id: "r2", primitive: "sized_like", subject: "c", target: "b", strength: "medium", params: { dimension: "area", scale: 4 } },
  ],
), (res) => {
  const a = res.boxes.a;
  const b = res.boxes.b;
  const c = res.boxes.c;
  return [near(a.w, b.w) && near(a.h, b.h) && near(c.w, b.w * 2) && near(c.h, b.h * 2), `a 等尺寸、c 面积 ×4（c=${c.w}×${c.h}）`];
});

/* 8. radial —— 方位词与任意角度、距离断言 */
run("radial/N distance 150", base(
  [rect("hub"), text("lab", "北")],
  [{ id: "r", primitive: "radial", subject: "lab", target: "hub", strength: "strong", params: { angle: "N", distance: 150 } }],
), (res) => {
  const s = res.boxes.lab;
  const h = res.boxes.hub;
  const d = (h.y + h.h / 2) - (s.y + s.h / 2);
  return [near(s.x + s.w / 2, h.x + h.w / 2) && near(d, 150), `正上方，中心距 ${d.toFixed(3)} == 150`];
});
run("radial/E distance 200 (数值角 0)", base(
  [rect("hub"), text("lab", "东")],
  [{ id: "r", primitive: "radial", subject: "lab", target: "hub", strength: "strong", params: { angle: 0, distance: 200 } }],
), (res) => {
  const s = res.boxes.lab;
  const h = res.boxes.hub;
  const d = (s.x + s.w / 2) - (h.x + h.w / 2);
  return [near(s.y + s.h / 2, h.y + h.h / 2) && near(d, 200), `正右方，中心距 ${d.toFixed(3)} == 200`];
});
run("radial/SE distance 120", base(
  [rect("hub"), text("lab", "东南")],
  [{ id: "r", primitive: "radial", subject: "lab", target: "hub", strength: "strong", params: { angle: "SE", distance: 120 } }],
), (res) => {
  const s = res.boxes.lab;
  const h = res.boxes.hub;
  const dx = (s.x + s.w / 2) - (h.x + h.w / 2);
  const dy = (s.y + s.h / 2) - (h.y + h.h / 2);
  const d = Math.hypot(dx, dy);
  return [dx > 0 && dy > 0 && near(d, 120, 0.05), `右下方向，实际距离 ${d.toFixed(3)}`];
});

/* 9. on_path —— 归一化点列 + at 参数（按弧长参数化） */
run("on_path/path L 形 at 0.5", base(
  [text("dot", "•")],
  [{ id: "r", primitive: "on_path", subject: "dot", strength: "strong", params: { at: 0.5, path: [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75]] } }],
), (res) => {
  const a = res.boxes.dot;
  const cx = a.x + a.w / 2;
  const cy = a.y + a.h / 2;
  // 弧长 960+540=1500，中点 750 落在第一段上：(480+750, 270) = (1230, 270)
  return [near(cx, 1230, 0.05) && near(cy, 270, 0.05), `弧长中点（${cx.toFixed(1)}, ${cy.toFixed(1)}）== (1230, 270)`];
});
run("on_path/path 对角线 at 0.25", base(
  [text("dot", "•")],
  [{ id: "r", primitive: "on_path", subject: "dot", strength: "strong", params: { at: 0.25, path: [[0, 0], [1, 1]] } }],
), (res) => {
  const a = res.boxes.dot;
  return [near(a.x + a.w / 2, 480, 0.05) && near(a.y + a.h / 2, 270, 0.05), `(0.25W, 0.25H) = (480, 270)，实际 (${(a.x + a.w / 2).toFixed(1)}, ${(a.y + a.h / 2).toFixed(1)})`];
});
run("on_path/target 实体盒对角线 at 0.5", base(
  [rect("line"), text("dot", "•")],
  [
    { id: "rl", primitive: "centered", subject: "line", region: "mid", strength: "strong", params: { axis: "both" } },
    { id: "r", primitive: "on_path", subject: "dot", target: "line", strength: "strong", params: { at: 0.5 } },
  ],
  { mid: { anchor: "center", coverage: 0.2, capacity: 1, pad: "md" } },
), (res) => {
  const l = res.boxes.line;
  const a = res.boxes.dot;
  const cx = a.x + a.w / 2;
  const cy = a.y + a.h / 2;
  return [near(cx, l.x + l.w / 2) && near(cy, l.y + l.h / 2), `落在 target 盒中心（docs: 对角线插值，at=0.5 → 中心）`];
});

/* 10. connects —— 端点贴两侧中点、折线包围盒成为 subject 盒 */
run("connects/elbow (a:right → b:left)", base(
  [rect("a"), rect("b"), { id: "w", type: "arrow", content: { head: "end" }, style: { stroke: "accent" } }],
  [
    { id: "r1", primitive: "centered", subject: "a", region: "l", strength: "strong", params: { axis: "both" } },
    { id: "r2", primitive: "centered", subject: "b", region: "r", strength: "strong", params: { axis: "both" } },
    { id: "r3", primitive: "connects", subject: "w", params: { from: "a:right", to: "b:left", via: "elbow" } },
  ],
  { l: { anchor: "left", coverage: 0.35, capacity: 1 }, r: { anchor: "right", coverage: 0.35, capacity: 1 } },
), (res) => {
  const a = res.boxes.a;
  const b = res.boxes.b;
  const w = res.boxes.w;
  const e = res.edges.w;
  if (!e || !Array.isArray(e.points)) return [false, "edges.w 缺失"];
  const p0 = e.points[0];
  const pN = e.points[e.points.length - 1];
  const fromOk = near(w.x + p0[0], Rt(a)) && near(w.y + p0[1], a.y + a.h / 2);
  const toOk = near(w.x + pN[0], b.x) && near(w.y + pN[1], b.y + b.h / 2);
  return [fromOk && toOk, `端点贴 a.right(${Rt(a)}) / b.left(${b.x})，points=${e.points.length}，length=${e.length}`];
});

/* 11. connects/straight —— 两点直连（无折点） */
run("connects/straight (a:right → b:left)", base(
  [rect("a"), rect("b"), { id: "w", type: "line", content: {}, style: { stroke: "accent" } }],
  [
    { id: "r1", primitive: "centered", subject: "a", region: "l", strength: "strong", params: { axis: "both" } },
    { id: "r2", primitive: "centered", subject: "b", region: "r", strength: "strong", params: { axis: "both" } },
    { id: "r3", primitive: "connects", subject: "w", params: { from: "a:right", to: "b:left", via: "straight" } },
  ],
  { l: { anchor: "left", coverage: 0.35, capacity: 1 }, r: { anchor: "right", coverage: 0.35, capacity: 1 } },
), (res) => {
  const e = res.edges.w;
  return [!!e && e.via === "straight" && e.points.length === 2, `via=${e?.via}，points=${e?.points?.length}`];
});

/* 12. elbowPoints 混合边防穿框：起点/终点朝向内侧时必须先沿法线向外引出 stub */
{
  const cases = [
    ["top→left 内侧逃逸", [355, 240], "top", [1360, 259], "left", (pts) => pts[1][1] < pts[0][1] && pts[pts.length - 2][0] < pts[pts.length - 1][0]],
    ["bottom→left 内侧逃逸", [355, 770], "bottom", [1360, 757], "left", (pts) => pts[1][1] > pts[0][1] && pts[pts.length - 2][0] < pts[pts.length - 1][0]],
    ["right→bottom 内侧逃逸", [100, 100], "right", [300, 150], "bottom", (pts) => pts[1][0] > pts[0][0] && pts[pts.length - 2][1] > pts[pts.length - 1][1]],
    ["top→left 正常外侧保持 L 折", [355, 240], "top", [600, 100], "left", (pts) => pts.length === 3],
  ];
  for (const [name, p0, s0, p1, s1, pred] of cases) {
    const pts = elbowPoints(p0, s0, p1, s1);
    const pass = pred(pts);
    if (pass) oks.push(`${name} ✓ pts=${JSON.stringify(pts)}`);
    else fails.push(`${name} ✗ pts=${JSON.stringify(pts)}`);
  }
}

/* 覆盖性：10 个原语同场出现且不产生 unsupported note */
run("原语覆盖：10/10 全部产生约束", base(
  [rect("a"), rect("b"), rect("c"), text("d", "d"), rect("e"), rect("f"), rect("g")],
  [
    { id: "p1", primitive: "relative_to", subject: "a", target: "b", strength: "strong", params: { direction: "below" } },
    { id: "p2", primitive: "inside", subject: "b", target: "c", strength: "strong", params: { margin: "sm" } },
    { id: "p3", primitive: "centered", subject: "c", target: "d", strength: "strong", params: { axis: "x" } },
    { id: "p4", primitive: "aligned", subject: "d", target: "e", strength: "medium", params: { edge: "top" } },
    { id: "p5", primitive: "distributed", subjects: ["e", "f"], strength: "strong", params: { axis: "x", mode: "even", gap: "md" } },
    { id: "p6", primitive: "overlaps", subject: "f", target: "e", strength: "medium", params: { mode: "any" } },
    { id: "p7", primitive: "sized_like", subject: "b", target: "a", strength: "medium", params: { dimension: "width", scale: 1 } },
    { id: "p8", primitive: "radial", subject: "d", target: "c", strength: "medium", params: { angle: "N", distance: 140 } },
    { id: "p9", primitive: "on_path", subject: "f", strength: "weak", params: { at: 0.1, path: [[0, 0], [1, 1]] } },
    { id: "p10", primitive: "connects", subject: "g", params: { from: "a:right", to: "b:left" } },
  ],
), (res) => {
  const notes = res.diagnostics.unsupported;
  return [res.status !== "unsat" && notes.length === 0, `status=${res.status}，unsupported note=${notes.length}`];
});

if (fails.length) {
  console.log(`PRIMITIVES FAIL ${oks.length}/${oks.length + fails.length}`);
  for (const f of fails) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`PRIMITIVES OK ${oks.length}/${oks.length}（10 个原语逐条语义断言）`);
for (const o of oks) console.log(`  ${o}`);
process.exit(0);
