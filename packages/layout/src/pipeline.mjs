// 布局层流水线（design.md §3.2，顺序固定）：
//
//   关系原语 → 约束翻译 → 区域槽位分配 → 约束求解(Kiwi)
//            → 碰撞分离 → 安全区钳制 → 拥挤控制 → 坐标
//
// 本文件是"关系代数是否够表达力"的验证载体：所有坐标都只能由上面这条链路产生，
// 引擎内不允许出现任何来自 DSL 的绝对坐标（AGENTS.md §2.3）。
//
// 两处实现层选择（已记入 ADR-0007 / 报告）：
//   1. 安全区钳制同时以 **required 约束** 进入求解器（纯后处理钳制会静默破坏关系），
//      后处理只兜底"浮点/取整导致的 <1e-3 越界"。
//   2. 非重叠（析取）不能进线性求解器，由**确定性碰撞分离后处理**实现。
//      它才是 design.md §3.1 里"不重叠"这条 required 不变量的落点。

import kiwi from "kiwi.js";

import { STRENGTH, strengthOf, isRequired } from "./strength.mjs";
import {
  SIZE_TOKENS, length, canvasSize, regionBox, inset, splitSlots, slotAt, entitySize,
} from "./units.mjs";
import { translateRelation, boxOfVars, boxOfNumbers } from "./relations.mjs";
import { solveAll, diagnose } from "./solver.mjs";
import { DEFAULTS } from "../../core/index.mjs";

const { Variable, Constraint, Operator, Expression } = kiwi;
const EPS = 1e-6;

const num = (v) => (typeof v === "number" ? new Expression(v) : v);
const C = (lhs, op, rhs, strength) => new Constraint(num(lhs), op, rhs, strength);
const EQ = Operator.Eq;
const LE = Operator.Le;
const GE = Operator.Ge;

const round3 = (v) => {
  const r = Number(v.toFixed(3));
  return r === 0 ? 0 : r;
};

const intersects = (a, b) =>
  a.x + a.w > b.x + EPS && b.x + b.w > a.x + EPS && a.y + a.h > b.y + EPS && b.y + b.h > a.y + EPS;

/** 两个 AABB 的分离距离（相交为负） */
const separation = (a, b) => {
  const sx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const sy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  return Math.max(sx, sy);
};

const inside = (inner, outer) =>
  inner.x >= outer.x - 1e-4 && inner.y >= outer.y - 1e-4 &&
  inner.x + inner.w <= outer.x + outer.w + 1e-4 && inner.y + inner.h <= outer.y + outer.h + 1e-4;

/* ------------------------------------------------------------------ */
/* [ADR-0028] connects：跨实体连线（端点由布局结果派生，不进求解器）    */
/* ------------------------------------------------------------------ */

const centerOf = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** 点在某条边上的锚点（左边中点 / 右边中点 / 上边中点 / 下边中点） */
export function pointOnSide(b, side) {
  const c = centerOf(b);
  if (side === "left") return [b.x, c.y];
  if (side === "right") return [b.x + b.w, c.y];
  if (side === "top") return [c.x, b.y];
  return [c.x, b.y + b.h];
}

/** 缺省边：按两盒中心的相对方位自动选（from 朝对方，to 朝来方） */
export function autoSide(a, b, role) {
  const ca = centerOf(a);
  const cb = centerOf(b);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (role === "from") return dx >= 0 ? "right" : "left";
    return dx >= 0 ? "left" : "right";
  }
  if (role === "from") return dy >= 0 ? "bottom" : "top";
  return dy >= 0 ? "top" : "bottom";
}

/** 折线走线：水平边进 → 中点竖移 → 水平边出；混合边默认走一次 L 折，若终点落在出发边内侧则先向外引出 stub 避开穿框 */
export function elbowPoints(p0, s0, p1, s1) {
  const [fx, fy] = p0;
  const [tx, ty] = p1;
  const STUB = 24;
  const horiz = (s) => s === "left" || s === "right";
  const dirOf = (s) => (s === "left" || s === "top" ? -1 : 1);
  if (horiz(s0) && horiz(s1)) {
    const mx = (fx + tx) / 2;
    return [[fx, fy], [mx, fy], [mx, ty], [tx, ty]];
  }
  if (!horiz(s0) && !horiz(s1)) {
    const my = (fy + ty) / 2;
    return [[fx, fy], [fx, my], [tx, my], [tx, ty]];
  }
  const d0 = dirOf(s0);
  const d1 = dirOf(s1);
  if (horiz(s0)) {
    const out0 = (tx - fx) * d0 >= 0;
    const out1 = (fy - ty) * d1 >= 0;
    if (out0 && out1) return [[fx, fy], [tx, fy], [tx, ty]];
    const ex = fx + d0 * STUB;
    const ey = ty + d1 * STUB;
    return [[fx, fy], [ex, fy], [ex, ey], [tx, ey], [tx, ty]];
  }
  const out0 = (ty - fy) * d0 >= 0;
  const out1 = (fx - tx) * d1 >= 0;
  if (out0 && out1) return [[fx, fy], [fx, ty], [tx, ty]];
  const ey = fy + d0 * STUB;
  const ex = tx + d1 * STUB;
  return [[fx, fy], [fx, ey], [ex, ey], [ex, ty], [tx, ty]];
}

const polylineLength = (pts) => {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return total;
};

/* ------------------------------------------------------------------ */

/* --- [ADR-0030] storyboard pinned layout：源 bbox 是事实，不做求解/分离/钳制 --- */
function compileStoryboard(scene, { canvas, safe, entities, byId, order, relations, notes }) {
  const geom = scene?.meta?.source?.geometry;
  if (!geom || !geom.entities) {
    return {
      version: "0.1",
      engine: "relanim-layout/0.1",
      status: "unsat",
      canvas,
      safe_area: safe,
      boxes: {},
      edges: {},
      order,
      regions: {},
      diagnostics: {
        conflict: null,
        solver_error: { entry: null, message: "storyboard 模式缺少 meta.source.geometry" },
        crowding: [],
        checks: [],
        unsupported: ["storyboard: 缺少 meta.source.geometry"],
        separated: [],
        clamped: [],
        stats: { entities: entities.length, relations: relations.length, entries: 0, required: 0, solves: 0 },
      },
    };
  }

  const vb = Array.isArray(geom.source?.viewBox) && geom.source.viewBox.length === 2
    ? geom.source.viewBox
    : [canvas.w, canvas.h];
  const sx = canvas.w / vb[0];
  const sy = canvas.h / vb[1];
  const outNotes = notes.slice();
  const boxes = {};
  for (const id of order) {
    const g = geom.entities[id];
    if (!g?.bbox || g.bbox.length !== 4) continue;
    const [x, y, w, h] = g.bbox;
    boxes[id] = { x: round3(x * sx), y: round3(y * sy), w: round3(w * sx), h: round3(h * sy) };
  }

  const connectSubjects = new Set(relations.filter((r) => r.primitive === "connects" && r.subject).map((r) => r.subject));
  const EDGE_SIDES = new Set(["left", "right", "top", "bottom"]);
  const parseEndpoint = (v) => {
    if (typeof v !== "string") return null;
    const m = /^([a-z][a-z0-9_-]*)(?::(left|right|top|bottom))?$/.exec(v);
    if (!m || !boxes[m[1]]) return null;
    const side = m[2] ?? null;
    if (side !== null && !EDGE_SIDES.has(side)) return null;
    return { id: m[1], side };
  };
  const edges = {};
  for (const rel of relations) {
    if (rel.primitive !== "connects") continue;
    const subj = rel.subject;
    if (!subj) { outNotes.push(`connects:${rel.id}: 缺少 subject`); continue; }

    const sourceWire = geom.entities[subj]?.wire;
    let pts;
    if (Array.isArray(sourceWire) && sourceWire.length >= 2) {
      pts = sourceWire.map(([x, y]) => [x * sx, y * sy]);
    } else {
      const f = parseEndpoint(rel.params?.from);
      const t = parseEndpoint(rel.params?.to);
      if (!f || !t) { outNotes.push(`connects:${rel.id}: from/to 无效`); continue; }
      if (f.id === t.id) { outNotes.push(`connects:${rel.id}: from/to 指向同一实体`); continue; }
      const A = boxes[f.id];
      const B = boxes[t.id];
      const fSide = f.side ?? autoSide(A, B, "from");
      const tSide = t.side ?? autoSide(A, B, "to");
      const p0 = pointOnSide(A, fSide);
      const p1 = pointOnSide(B, tSide);
      const via = rel.params?.via ?? DEFAULTS.relation.via;
      const raw = via === "straight" ? [p0, p1] : elbowPoints(p0, fSide, p1, tSide);
      pts = [];
      for (const p of raw) {
        const q = pts[pts.length - 1];
        if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) pts.push(p);
      }
    }
    if (!Array.isArray(pts) || pts.length < 2) { outNotes.push(`connects:${rel.id}: 连线长度为零`); continue; }
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const bx = Math.min(...xs);
    const by = Math.min(...ys);
    const bw = Math.max(1, Math.max(...xs) - bx);
    const bh = Math.max(1, Math.max(...ys) - by);
    boxes[subj] = { x: round3(bx), y: round3(by), w: round3(bw), h: round3(bh) };
    edges[subj] = {
      from: rel.params?.from ?? "",
      to: rel.params?.to ?? "",
      via: rel.params?.via ?? DEFAULTS.relation.via,
      length: round3(polylineLength(pts)),
      points: pts.map(([px, py]) => [round3(px - bx), round3(py - by)]),
    };
  }

  const regionsOut = {};
  for (const [name, def] of Object.entries(scene?.regions ?? {})) {
    const box = regionBox(def, canvas);
    const pad = length(def.pad, SIZE_TOKENS[DEFAULTS.region.pad]);
    regionsOut[name] = { box, inner: inset(box, pad), slots: 0, assigned: 0 };
  }

  const missing = order.filter((id) => !boxes[id] && !connectSubjects.has(id));
  for (const id of missing) outNotes.push(`storyboard:${id}: 缺少源 bbox`);
  const status = missing.length ? "unsat" : "ok";

  return {
    version: "0.1",
    engine: "relanim-layout/0.1",
    status,
    canvas,
    safe_area: safe,
    boxes,
    edges,
    order,
    regions: regionsOut,
    diagnostics: {
      conflict: null,
      solver_error: null,
      crowding: [],
      checks: [],
      unsupported: outNotes,
      separated: [],
      clamped: [],
      stats: {
        entities: entities.length,
        relations: relations.length,
        entries: 0,
        required: relations.filter((r) => r.strength === "required").length,
        solves: 0,
      },
    },
  };
}

export function compile(scene, options = {}) {
  const canvas = canvasSize(scene?.canvas?.aspect ?? "16:9");
  const safePad = length(scene?.canvas?.safe_area, SIZE_TOKENS[DEFAULTS.canvas.safeArea]);
  const bottomPad = scene?.canvas?.safe_area_bottom !== undefined ? length(scene.canvas.safe_area_bottom, safePad) : safePad;
  const safe = { x: safePad, y: safePad, w: canvas.w - 2 * safePad, h: canvas.h - safePad - bottomPad };
  const notes = [];
  let solves = 0;

  const all = Array.isArray(scene?.entities) ? scene.entities : [];
  const entities = all.filter((e) => e.hidden !== true);
  const byId = new Map(entities.map((e) => [e.id, e]));
  const order = entities.map((e) => e.id);
  const isGroup = (e) => e.type === "group";
  const solids = entities.filter((e) => !isGroup(e));
  // [ADR-0025 §2.3] image.src 只接受 data: URI（单文件 HTML 不能外链）。
  // schema 已用 pattern 拒绝文件路径/http(s)；这里给绕过 schema 的程序化场景兜底诊断。
  for (const e of solids) {
    if (e.type !== "image") continue;
    const src = e?.content?.src;
    if (!(typeof src === "string" && src.startsWith("data:image/"))) {
      notes.push(`image:${e.id}: content.src 必须是 data: URI（单文件 HTML 不能外链；当前按占位图渲染）`);
    }
  }
  const relations = (Array.isArray(scene?.relations) ? scene.relations : []).map((r, i) => ({
    ...r,
    id: r.id ?? `r#${i}`,
  }));

  // [ADR-0030/0036] storyboard 与 keyframe 同走 pinned 分支：源 bbox 是几何事实。
  // keyframe 的几何是"起草"（seed），定稿以关键帧目检为准 —— 但派生动画的结束态
  // 必须回到该构图（fidelity --final 契约），所以布局同样不重排。
  if (scene?.meta?.layout?.mode === "storyboard" || scene?.meta?.layout?.mode === "keyframe") {
    return compileStoryboard(scene, { canvas, safe, entities, byId, order, relations, notes });
  }

  const childrenOf = (e) => (Array.isArray(e?.content?.children) ? e.content.children : []);
  const expand = (id) => {
    const e = byId.get(id);
    if (!e) return [];
    if (!isGroup(e)) return [id];
    return childrenOf(e).filter((c) => byId.has(c) && !isGroup(byId.get(c)));
  };

  /* --- 1. 区域盒 --------------------------------------------------- */
  const regions = new Map();
  for (const [name, def] of Object.entries(scene?.regions ?? {})) {
    const box = regionBox(def, canvas);
    const pad = length(def.pad, SIZE_TOKENS[DEFAULTS.region.pad]);
    const anchor = def.anchor;
    const flow = def.flow ?? (anchor === "left" || anchor === "right" ? "column" : "row");
    regions.set(name, { name, def, box, pad, inner: inset(box, pad), capacity: def.capacity ?? null, flow });
  }

  /* --- 2. 区域槽位分配（先到先得：实体声明 → 关系声明） ---------------- */
  const assign = new Map(); // region → ids[]
  const regionOf = new Map(); // id → region
  const pushAssign = (regionName, id) => {
    const e = byId.get(id);
    if (!e || isGroup(e) || regionOf.has(id)) return;
    regionOf.set(id, regionName);
    if (!assign.has(regionName)) assign.set(regionName, []);
    assign.get(regionName).push(id);
  };
  for (const e of entities) if (e.region && regions.has(e.region)) pushAssign(e.region, e.id);
  for (const rel of relations) {
    if (!rel.region || !regions.has(rel.region) || !rel.subject) continue;
    if (rel.primitive !== "inside" && rel.primitive !== "centered") continue;
    for (const id of expand(rel.subject)) pushAssign(rel.region, id);
  }

  /* --- 3. 拥挤控制（密度超阈值 → 缩放；**先于**尺寸定稿） ------------- */
  const crowding = [];
  const regionPlan = new Map(); // region → {cols, rows, factor}
  for (const [name, R] of regions) {
    const list = assign.get(name) ?? [];
    const n = list.length;
    const cap = R.capacity ?? Math.max(1, n);
    const flow = R.flow;
    const baseCols = flow === "column" ? 1 : flow === "grid" ? (R.def.cols ?? Math.ceil(Math.sqrt(cap))) : cap;
    const baseRows = flow === "row" ? 1 : flow === "grid" ? Math.ceil(cap / (R.def.cols ?? Math.ceil(Math.sqrt(cap)))) : cap;
    let cols = baseCols;
    let rows = baseRows;
    let factor = 1;
    if (n > cap) {
      // 策略：缩放（保持已声明的主轴相邻关系不被"换行"打断）
      // 缩放因子下限 0.25（避免字/元素退化成不可读的尺寸）；触底会记 note 并如实报 fits。
      const raw = cap / n;
      factor = Math.max(raw, 0.25);
      if (factor > raw) notes.push(`crowding: 区域 ${name} 需要 ×${round3(raw)} 才能维持密度，已保底 ×0.25（更低会不可读）`);
      if (flow === "column") { cols = 1; rows = n; } else { cols = n; rows = 1; }
      // [ADR-0011] 拥挤控制的自动策略**只有 scale 一档**，wrap/drop 明确不做：
      //   · wrap 会改变主轴行列结构 -> 破坏已声明的 distributed/aligned；
      //     需要换行的场景应自己声明 region.flow="grid"（那是声明，不是引擎降级）。
      //   · drop 会丢弃实体 -> 丢弃场景语义，属引擎越权。
      //   缩放到 ×0.25 仍不够 -> 如实报 fits=false，不得静默。
      //   本实现只做 scale —— 因为 wrap 会打断已声明的 distributed 相邻关系（会让关系矩阵断言
      //   之外的可视语义变差）。要放开必须先决定"声明关系 vs 拥挤策略"谁优先（需要 ADR）。
      crowding.push({ region: name, assigned: n, capacity: cap, overflow: n - cap, policy: "scale", factor: round3(factor), fits: null });
    }
    regionPlan.set(name, { cols, rows, factor, cap, n });
  }

  /* --- 4. 内容固有尺寸 → 尺寸解析（含拥挤缩放因子） ------------------- */
  // 尺寸在预阶段一次性定稿为**常量**：求解器只解位置（x/y）。
  // 这样 strong 的关系原语不可能通过"拉伸盒子"来满足间隙（见 ADR-0007 §尺寸解析）。
  const size = new Map();
  for (const e of solids) {
    const base = entitySize(e);
    size.set(e.id, { w: base.w, h: base.h });
  }
  // 4a. sized_like：声明式尺寸覆盖（按声明顺序，可传递）
  for (const rel of relations) {
    if (rel.primitive !== "sized_like") continue;
    const a = size.get(rel.subject);
    const b = size.get(rel.target);
    if (!a || !b) continue;
    const dim = rel.params?.dimension ?? DEFAULTS.relation.dimension;
    const scale = typeof rel.params?.scale === "number" ? rel.params.scale : DEFAULTS.relation.scale;
    // [ADR-0035] image 声明了 content.ratio 时，sized_like 单轴缩放保持比例
    // （否则宽度变了高度仍 180，bbox 比例失真、contain 留白重新出现）。
    const aEnt = byId.get(rel.subject);
    const ratio = aEnt?.type === "image" && typeof aEnt?.content?.ratio === "number"
      ? aEnt.content.ratio : null;
    if (dim === "width" || dim === "both") {
      a.w = b.w * scale;
      if (ratio !== null) a.h = a.w / ratio; // 宽度驱动，高度随比例
    }
    if (dim === "height" || dim === "both") {
      a.h = b.h * scale;
      if (ratio !== null && dim === "height") a.w = a.h * ratio; // 高度驱动，宽度随比例
    }
    if (dim === "area") { const k = Math.sqrt(Math.max(0, scale)); a.w = b.w * k; a.h = b.h * k; }
  }
  // 4b. 拥挤缩放因子
  for (const e of solids) {
    const rn = regionOf.get(e.id);
    const f = rn ? regionPlan.get(rn).factor : 1;
    if (f !== 1) {
      const s = size.get(e.id);
      s.w *= f;
      s.h *= f;
    }
  }
  // 4c. 拥挤报告补 "缩放后是否装得下"
  for (const rep of crowding) {
    const R = regions.get(rep.region);
    const list = assign.get(rep.region) ?? [];
    const horiz = R.flow !== "column";
    const need = list.reduce((acc, id, i) => {
      const s = size.get(id);
      const gap = i === 0 ? 0 : SIZE_TOKENS.xs;
      return acc + (horiz ? s.w : s.h) + gap;
    }, 0);
    rep.fits = round3(need) <= round3(horiz ? R.inner.w : R.inner.h);
    if (!rep.fits) notes.push(`crowding: 区域 ${rep.region} 缩放到 ×${rep.factor} 后仍装不下（需 ${round3(need)}px）`);
  }

  /* --- 5. 槽位盒 --------------------------------------------------- */
  const slots = new Map();
  const slotOf = new Map();
  for (const [name, R] of regions) {
    const plan = regionPlan.get(name);
    const list = splitSlots(R.inner, plan.cols, plan.rows);
    slots.set(name, list);
    (assign.get(name) ?? []).forEach((id, i) => slotOf.set(id, slotAt(list, i)));
  }

  /* --- 6. 约束翻译 ------------------------------------------------- */
  // 变量只有 x / y 两个（尺寸已是常量）→ 单纯形规模约减半，且**尺寸不可被关系拉伸**。
  const vars = new Map();
  for (const e of solids) {
    vars.set(e.id, { x: new Variable(`${e.id}.x`), y: new Variable(`${e.id}.y`) });
  }
  const box = (id) => {
    const v = vars.get(id);
    if (!v) return null;
    const s = size.get(id);
    return boxOfVars({ x: v.x, y: v.y, w: num(s.w), h: num(s.h) });
  };
  const regionBoxRef = (name) =>
    (regions.has(name) ? boxOfNumbers(regions.get(name).inner) : null);

  const entries = [];

  // 6a. 区域槽位（internal：包含 500 / 居中 4）
  for (const e of solids) {
    const v = vars.get(e.id);
    const s = slotOf.get(e.id);
    if (!s) continue;
    const R = boxOfNumbers(s);
    entries.push({
      id: `~slot:${e.id}`, kind: "internal", axis: "both", subjects: [e.id],
      strength: STRENGTH.slotContain, required: false,
      build: () => [
        C(v.x, GE, R.x, STRENGTH.slotContain), C(v.x.plus(size.get(e.id).w), LE, R.right, STRENGTH.slotContain),
        C(v.y, GE, R.y, STRENGTH.slotContain), C(v.y.plus(size.get(e.id).h), LE, R.bottom, STRENGTH.slotContain),
        C(v.x.plus(size.get(e.id).w / 2), EQ, R.cx, STRENGTH.slotCenter),
        C(v.y.plus(size.get(e.id).h / 2), EQ, R.cy, STRENGTH.slotCenter),
      ],
    });
  }

  // 6b. 安全区（required：不出画布是硬性不变量）
  // 例外：实体固有尺寸本身就大于安全区（无法满足）→ 降为 strong 并记 note，
  // 避免把"作者塞了个巨物"误报成"关系原语互相打架"。
  for (const e of solids) {
    const v = vars.get(e.id);
    const s = size.get(e.id);
    const fits = s.w <= safe.w + 1e-9 && s.h <= safe.h + 1e-9;
    if (!fits) notes.push(`~safe:${e.id}: 固有尺寸 ${round3(s.w)}×${round3(s.h)} 大于安全区 → 该实体安全区约束降为 strong`);
    const st = fits ? STRENGTH.required : STRENGTH.strong;
    entries.push({
      id: `~safe:${e.id}`, kind: "internal", axis: "both",
      strength: st, required: fits,
      build: () => [
        C(v.x, GE, safe.x, st),
        C(v.x.plus(s.w), LE, safe.x + safe.w, st),
        C(v.y, GE, safe.y, st),
        C(v.y.plus(s.h), LE, safe.y + safe.h, st),
      ],
    });
  }

  // 6c. 声明的关系原语（按声明顺序 → 确定性）
  const relatedPairs = new Set();
  const markPair = (a, b) => { relatedPairs.add(`${a}|${b}`); relatedPairs.add(`${b}|${a}`); };
  const ctx = {
    canvasAspect: scene?.canvas?.aspect ?? "16:9",
    box,
    regionBox: regionBoxRef,
    expand,
    note: (m) => notes.push(m),
  };
  for (const rel of relations) {
    if (rel.primitive === "overlaps" && rel.subject && rel.target) markPair(rel.subject, rel.target);
    if (rel.primitive === "connects") continue; // 连线在步骤 11c 另行派生（不进求解器）
    const ids = rel.subjects ? rel.subjects.slice() : rel.subject ? [rel.subject] : [];
    for (const a of ids) for (const b of ids) if (a !== b) markPair(a, b);
    for (const a of ids) if (rel.target) markPair(a, rel.target);
    const { entries: es, notes: ns } = translateRelation(rel, ctx);
    ns.forEach((n) => notes.push(n));
    for (const en of es) entries.push(en);
  }

  // 6d. 兜底"贴近画布中心"（weak）：只作用于**在本次求解中没有任何声明触及**的轴。
  //     必须在"丢弃了冲突关系的 relaxed 求解"里重新计算，否则被丢弃的关系会
  //     让某条轴既无约束也无兜底 → 求解器给出任意的枢轴值（bench-03 的 box-b 曾落到 x=16）。
  const centerEntry = (e, axis) => {
    const v = vars.get(e.id);
    const s = size.get(e.id);
    const half = axis === "x" ? s.w / 2 : s.h / 2;
    const center = axis === "x" ? canvas.w / 2 : canvas.h / 2;
    return {
      id: `~center:${e.id}:${axis}`, kind: "internal", axis, subjects: [],
      strength: STRENGTH.canvasCenter, required: false,
      build: () => [axis === "x"
        ? C(v.x.plus(half), EQ, center, STRENGTH.canvasCenter)
        : C(v.y.plus(half), EQ, center, STRENGTH.canvasCenter)],
    };
  };
  const buildSolveEntries = (dropSet) => {
    const list = entries.filter((e) => !dropSet.has(e.id));
    const axes = new Map();
    for (const en of list) {
      if (en.kind !== "relation" && !String(en.id).startsWith("~slot:")) continue;
      for (const id of en.subjects ?? []) {
        if (!axes.has(id)) axes.set(id, new Set());
        if (en.axis === "both") { axes.get(id).add("x"); axes.get(id).add("y"); }
        else axes.get(id).add(en.axis);
      }
    }
    const extra = [];
    for (const e of solids) {
      const t = axes.get(e.id) ?? new Set();
      for (const axis of ["x", "y"]) if (!t.has(axis)) extra.push(centerEntry(e, axis));
    }
    return list.concat(extra);
  };

  /* --- 7. 求解（含最小冲突集诊断） ---------------------------------- */
  let result = solveAll(buildSolveEntries(new Set()));
  solves++;
  let status = "ok";
  let conflict = null;
  let dropped = [];
  let dropSet = new Set();
  if (!result.ok) {
    const required = entries.filter((e) => e.required);
    const diag = diagnose(required);
    if (diag) {
      solves += diag.tests;
      status = "relaxed";
      dropped = diag.entries.map((e) => e.id);
      conflict = {
        minimal: diag.entries.map((e) => e.id),
        relations: diag.relations,
        internal: diag.internal,
        dropped,
        message: `required 约束无解；已丢弃最小冲突集（${diag.entries.length} 条）后用余下约束求解`,
      };
      dropSet = new Set(dropped);
      result = solveAll(buildSolveEntries(dropSet));
      solves++;
    }
    if (!result.ok) status = "unsat";
  }

  /* --- 7b. overlaps.min_overlap（[ADR-0010 §2 / ADR-0025 §2.1]） -------
   * `min(a.right,b.right) - max(a.x,b.x) >= m` 直接表达会引入 min/max；
   * 但它等价于**一对线性不等式**：
   *     a.right >= b.x + m  且  b.right >= a.x + m
   * （两条同时成立 ⇔ 较短的那段交叠也 ≥ m；缺一条会让盒子越过对方后"假满足"）。
   * 主轴由**第一遍求解结果**选（mode=edge 固定 x；否则取交叠更长的一轴），
   * 再追加这对约束解第二遍。只在 m > 0 时发生；m = 0 不增加约束、不多求解。
   */
  const minOverlapSpecs = [];
  if (status === "ok") {
    const numBox = (id) => {
      const v = vars.get(id);
      const s = size.get(id);
      if (!v || !s) return null;
      return { x: v.x.value(), y: v.y.value(), w: s.w, h: s.h, cx: v.x.value() + s.w / 2, cy: v.y.value() + s.h / 2 };
    };
    const extra = [];
    for (const rel of relations) {
      if (rel.primitive !== "overlaps") continue;
      const m = length(rel.params?.min_overlap, DEFAULTS.relation.minOverlap);
      if (!(m > 0)) continue;
      const ids = rel.subjects ? rel.subjects.slice() : rel.subject ? [rel.subject] : [];
      const B = rel.target ? numBox(rel.target) : null;
      if (!B) continue;
      const mode = rel.params?.mode ?? DEFAULTS.relation.modeAny;
      for (const id of ids) {
        const a = numBox(id);
        if (!a) continue;
        const ox = Math.min(a.x + a.w, B.x + B.w) - Math.max(a.x, B.x);
        const oy = Math.min(a.y + a.h, B.y + B.h) - Math.max(a.y, B.y);
        // mode=edge 只约束水平边 → 固定 x；其它取交叠**更短**的一轴（更紧的那条），并列取 x。
        // 取更长的一轴会让约束在"沿另一轴分离"的常见场景里恒真 —— 那就又变成假契约了。
        const axis = mode === "edge" ? "x" : oy < ox ? "y" : "x";
        const s = strengthOf(rel.strength);
        const eA = box(id);
        const eB = box(rel.target);
        // 对称的一对不等式：两条都成立才等价于"沿该轴的交叠 ≥ m"
        const cons = axis === "x"
          ? [C(eA.right, GE, eB.x.plus(num(m)), s), C(eB.right, GE, eA.x.plus(num(m)), s)]
          : [C(eA.bottom, GE, eB.y.plus(num(m)), s), C(eB.bottom, GE, eA.y.plus(num(m)), s)];
        const spec = { relId: rel.id, id, target: rel.target, axis, min: m };
        minOverlapSpecs.push(spec);
        extra.push({
          id: `~min_overlap:${rel.id}:${id}`, kind: "relation", axis, subjects: [id],
          strength: s, required: isRequired(rel.strength), build: () => cons,
        });
      }
    }
    if (extra.length > 0) {
      const before = entries.length;
      entries.push(...extra);
      const second = solveAll(buildSolveEntries(dropSet));
      solves++;
      if (second.ok) {
        result = second;
      } else {
        // 与 required 冲突：保留第一遍的可用布局，如实写诊断（不把整个布局判 unsat）
        entries.length = before;
        result = solveAll(buildSolveEntries(dropSet));
        solves++;
        minOverlapSpecs.length = 0;
        notes.push(`overlaps: min_overlap 与 required 约束冲突，已放弃（${extra.map((e) => e.id).join(", ")}）`);
      }
    }
  }
  const solverError = result.ok
    ? null
    : { entry: result.failedAt ? result.failedAt.id : null, message: String(result.error && result.error.message) };

  /* --- 8. 坐标（求解输出） ------------------------------------------ */
  const boxes = {};
  for (const e of solids) {
    const v = vars.get(e.id);
    const s = size.get(e.id);
    boxes[e.id] = { x: round3(v.x.value()), y: round3(v.y.value()), w: round3(s.w), h: round3(s.h) };
  }

  /* --- 9. 碰撞分离（确定性扫描推开；实现"不重叠"这条 required 不变量） -- */
  const noOverlapPairs = [];
  for (const c of scene?.checks ?? []) {
    if (c.type === "no_overlap" && Array.isArray(c.subjects)) {
      for (let i = 0; i < c.subjects.length; i++)
        for (let j = i + 1; j < c.subjects.length; j++) noOverlapPairs.push([c.subjects[i], c.subjects[j]]);
    }
  }
  const kin = (a, b) => {
    const ea = byId.get(a);
    const eb = byId.get(b);
    const isParent = (x, y) => !!x && isGroup(x) && childrenOf(x).includes(y);
    return isParent(ea, b) || isParent(eb, a);
  };
  // 候选对：① checks 声明的 no_overlap；② 无任何声明关系的相交对（design.md §3.1
  // "不重叠"是 required 不变量）。父子、声明要重叠的对一律跳过。
  const pairs = noOverlapPairs.slice();
  const pairSeen = new Set(pairs.map(([a, b]) => `${a}|${b}`));
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const a = order[i];
      const b = order[j];
      if (!boxes[a] || !boxes[b]) continue;
      if (pairSeen.has(`${a}|${b}`)) continue;
      if (relatedPairs.has(`${a}|${b}`) || kin(a, b)) continue;
      if (!intersects(boxes[a], boxes[b])) continue;
      pairSeen.add(`${a}|${b}`);
      pairs.push([a, b]);
    }
  }
  const separated = [];
  const connectSubjects = new Set(relations.filter((r) => r.primitive === "connects" && r.subject).map((r) => r.subject));
  for (let iter = 0; iter < 4; iter++) {
    let moved = false;
    for (const [a, b] of pairs) {
      if (connectSubjects.has(a) || connectSubjects.has(b)) continue;
      const A = boxes[a]; const B = boxes[b];
      if (!A || !B || !intersects(A, B)) continue;
      const penX = Math.min(A.x + A.w - B.x, B.x + B.w - A.x);
      const penY = Math.min(A.y + A.h - B.y, B.y + B.h - A.y);
      if (penY <= penX) {
        const dir = B.y + B.h / 2 >= A.y + A.h / 2 ? 1 : -1;
        B.y = round3(B.y + dir * (penY + 1));
      } else {
        const dir = B.x + B.w / 2 >= A.x + A.w / 2 ? 1 : -1;
        B.x = round3(B.x + dir * (penX + 1));
      }
      moved = true;
      if (!separated.some(([x, y]) => x === a && y === b)) separated.push([a, b]);
    }
    if (!moved) break;
  }

  /* --- 10. 安全区钳制（兜底：取整/后处理造成的 <1e-3 越界 → 平移回去） --- */
  const clamped = [];
  for (const id of order) {
    const b = boxes[id];
    if (!b) continue;
    let dx = 0;
    let dy = 0;
    if (b.x < safe.x) dx = safe.x - b.x;
    else if (b.x + b.w > safe.x + safe.w) dx = safe.x + safe.w - (b.x + b.w);
    if (b.y < safe.y) dy = safe.y - b.y;
    else if (b.y + b.h > safe.y + safe.h) dy = safe.y + safe.h - (b.y + b.h);
    if (dx !== 0 || dy !== 0) {
      b.x = round3(b.x + dx);
      b.y = round3(b.y + dy);
      clamped.push(id);
    }
  }

  /* --- 11. group 盒 = 子实体并集（求解后推导） ---------------------- */
  for (const e of entities) {
    if (!isGroup(e)) continue;
    const kids = childrenOf(e).filter((c) => boxes[c]);
    if (kids.length === 0) { boxes[e.id] = { x: 0, y: 0, w: 0, h: 0 }; continue; }
    const xs = kids.map((c) => boxes[c].x);
    const ys = kids.map((c) => boxes[c].y);
    const x2 = kids.map((c) => boxes[c].x + boxes[c].w);
    const y2 = kids.map((c) => boxes[c].y + boxes[c].h);
    boxes[e.id] = { x: round3(Math.min(...xs)), y: round3(Math.min(...ys)), w: round3(Math.max(...x2) - Math.min(...xs)), h: round3(Math.max(...y2) - Math.min(...ys)) };
  }

  /* --- 11c. connects 连线：端点跟随最终盒（碰撞分离/钳制之后派生） ----
   * [ADR-0028] 只解位置、不确定尺寸的引擎里，连线的几何是**派生量**：
   *   subject（arrow/line）的盒子被重定义为折线包围盒；points 存局部坐标。
   *   这样 draw 动作（stroke_progress）可以直接沿折线生长，无需新动作。
   */
  const edges = {};
  const EDGE_SIDES = new Set(["left", "right", "top", "bottom"]);
  const parseEndpoint = (v) => {
    if (typeof v !== "string") return null;
    const m = /^([a-z][a-z0-9_-]*)(?::(left|right|top|bottom))?$/.exec(v);
    if (!m || !boxes[m[1]]) return null;
    const side = m[2] ?? null;
    if (side !== null && !EDGE_SIDES.has(side)) return null;
    return { id: m[1], side };
  };
  for (const rel of relations) {
    if (rel.primitive !== "connects") continue;
    const subj = rel.subject;
    if (!subj || !boxes[subj]) { notes.push(`connects:${rel.id}: subject 不是有效实体 → 跳过`); continue; }
    const f = parseEndpoint(rel.params?.from);
    const t = parseEndpoint(rel.params?.to);
    if (!f || !t) { notes.push(`connects:${rel.id}: from/to 悬空或格式错误（期望 id 或 id:side）→ 跳过`); continue; }
    if (f.id === t.id) { notes.push(`connects:${rel.id}: from/to 指向同一实体 → 跳过`); continue; }
    const A = boxes[f.id];
    const B = boxes[t.id];
    const fSide = f.side ?? autoSide(A, B, "from");
    const tSide = t.side ?? autoSide(A, B, "to");
    const p0 = pointOnSide(A, fSide);
    const p1 = pointOnSide(B, tSide);
    const via = rel.params?.via ?? DEFAULTS.relation.via;
    const raw = via === "straight" ? [p0, p1] : elbowPoints(p0, fSide, p1, tSide);
    const pts = [];
    for (const p of raw) {
      const q = pts[pts.length - 1];
      if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) pts.push(p);
    }
    if (pts.length < 2) { notes.push(`connects:${rel.id}: 连线长度为零 → 跳过`); continue; }
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const bx = Math.min(...xs);
    const by = Math.min(...ys);
    const bw = Math.max(1, Math.max(...xs) - bx);
    const bh = Math.max(1, Math.max(...ys) - by);
    boxes[subj] = { x: round3(bx), y: round3(by), w: round3(bw), h: round3(bh) };
    edges[subj] = {
      from: `${f.id}:${fSide}`,
      to: `${t.id}:${tSide}`,
      via,
      length: round3(polylineLength(pts)),
      points: pts.map(([px, py]) => [round3(px - bx), round3(py - by)]),
    };
    if (rel.subject) markPair(f.id, t.id);
  }

  /* --- 11b. min_overlap 复核（碰撞分离/安全区钳制之后仍要满足） -------- */
  for (const spec of minOverlapSpecs) {
    const a = boxes[spec.id];
    const b = boxes[spec.target];
    if (!a || !b) continue;
    const got = spec.axis === "x"
      ? Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      : Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (got < spec.min - 1e-6) {
      notes.push(`overlaps:${spec.relId}: min_overlap ${spec.min} 未满足（主轴 ${spec.axis} 交叠 ${round3(got)}）`);
    }
  }

  /* --- 12. 断言（checks）评估：只诊断，不改变布局 -------------------- */
  const checks = [];
  for (const c of scene?.checks ?? []) {
    const id = c.id ?? `check#${checks.length}`;
    const base = { id, type: c.type };
    if (c.type === "no_overlap") {
      const bad = [];
      const sub = (c.subjects ?? []).filter((x) => boxes[x]);
      for (let i = 0; i < sub.length; i++)
        for (let j = i + 1; j < sub.length; j++)
          if (intersects(boxes[sub[i]], boxes[sub[j]])) bad.push([sub[i], sub[j]]);
      checks.push({ ...base, ok: bad.length === 0, detail: bad.length ? `重叠对：${bad.map((p) => p.join("/")).join(", ")}` : "无重叠" });
    } else if (c.type === "min_gap") {
      const sub = (c.subjects ?? []).filter((x) => boxes[x]);
      const min = typeof c.min === "number" ? c.min : 0;
      const bad = [];
      let worst = Infinity;
      for (let i = 1; i < sub.length; i++) {
        const g = separation(boxes[sub[i]], boxes[sub[i - 1]]);
        worst = Math.min(worst, g);
        if (g < min - 1e-6) bad.push(`${sub[i - 1]}→${sub[i]}=${round3(g)}`);
      }
      checks.push({ ...base, ok: bad.length === 0, detail: bad.length ? `间隙不足 ${min}：${bad.join(", ")}` : `最小间隙 ${round3(worst)} ≥ ${min}` });
    } else if (c.type === "within") {
      const target = c.region && regions.has(c.region) ? regions.get(c.region).inner : safe;
      const b = boxes[c.subject];
      const ok = !!b && inside(b, target);
      checks.push({ ...base, ok, detail: ok ? "在界内" : `超出 ${c.region ? `区域 ${c.region}` : "安全区"}` });
    } else if (c.type === "contains") {
      const outer = boxes[c.subject];
      const sub = (c.subjects ?? []).filter((x) => boxes[x]);
      const bad = outer ? sub.filter((x) => !inside(boxes[x], outer)) : sub;
      checks.push({ ...base, ok: !!outer && bad.length === 0, detail: bad.length ? `未被包含：${bad.join(", ")}` : "已包含" });
    } else if (c.type === "density") {
      const n = assign.get(c.region)?.length ?? 0;
      const max = typeof c.max === "number" ? c.max : Infinity;
      const rep = crowding.find((x) => x.region === c.region);
      checks.push({
        ...base,
        ok: n <= max,
        detail: `${c.region} 内 ${n} 个实体，上限 ${max}${rep ? `（拥挤策略 ${rep.policy} ×${rep.factor}）` : ""}`,
      });
    } else {
      checks.push({ ...base, ok: true, detail: `未实现的检查类型 ${c.type}（跳过）` });
    }
  }

  /* --- 13. 输出 ----------------------------------------------------- */
  const unsupported = notes.slice();
  return {
    version: "0.1",
    engine: "relanim-layout/0.1",
    status,
    canvas,
    safe_area: safe,
    boxes,
    edges,
    order,
    regions: Object.fromEntries(
      [...regions].map(([n, R]) => [n, { box: R.box, inner: R.inner, slots: (slots.get(n) ?? []).length, assigned: (assign.get(n) ?? []).length }]),
    ),
    diagnostics: {
      conflict,
      solver_error: solverError,
      crowding,
      checks,
      unsupported,
      separated,
      clamped,
      stats: {
        entities: entities.length,
        relations: relations.length,
        entries: entries.length,
        required: entries.filter((e) => e.required).length,
        solves,
      },
    },
  };
}
