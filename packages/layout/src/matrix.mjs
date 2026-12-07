// 关系矩阵（design.md §5.2）：把连续几何**离散成关系**，让模型一眼定位错误。
//
// 本文件有两条**必须分开**的路径：
//
//   ① matrixFromBoxes(boxes)      —— 从**求解出的坐标**重算矩阵（"实际是什么"）
//   ② expectedMatrix(scene)       —— 从**场景里声明的 relations[]** 推导矩阵
//                                     （"作者声明了什么"）
//
// ②**绝不读坐标**。它只读：relations[]、entities[].region、entities[].content.children、
// 以及由声明内容算出的固有尺寸（radial 距离是否足以分离）。这是 T-011 的"别作弊"要求：
// 期望值必须独立于被测实现。

import { entitySize, length, SIZE_TOKENS } from "./units.mjs";
import { angleDegrees } from "./relations.mjs";
import { DEFAULTS } from "../../core/index.mjs";

/* ------------------------------------------------------------------ */
/* 离散码                                                              */
/* ------------------------------------------------------------------ */

export const LEGEND = {
  L: "a 在 b 左侧（水平分离）",
  R: "a 在 b 右侧（水平分离）",
  A: "a 在 b 上方（垂直分离）",
  B: "a 在 b 下方（垂直分离）",
  UL: "a 在 b 左上",
  UR: "a 在 b 右上",
  DL: "a 在 b 左下",
  DR: "a 在 b 右下",
  I: "a 内含于 b",
  C: "a 包含 b（b 内含于 a）",
  O: "相交但互不包含",
  "-": "自身（对角线）",
  "*": "未断言：声明的关系不足以确定这一格",
  "L*": "水平左侧已确定，垂直未断言（接受 L / UL / DL）",
  "R*": "水平右侧已确定，垂直未断言（接受 R / UR / DR）",
  "A*": "垂直在上已确定，水平未断言（接受 A / UL / UR）",
  "B*": "垂直在下已确定，水平未断言（接受 B / DL / DR）",
};

/** 该期望码接受的实际码集合 */
export function acceptedCodes(code) {
  if (Array.isArray(code)) return new Set(code);
  if (code === "L*") return new Set(["L", "UL", "DL"]);
  if (code === "R*") return new Set(["R", "UR", "DR"]);
  if (code === "A*") return new Set(["A", "UL", "UR"]);
  if (code === "B*") return new Set(["B", "DL", "DR"]);
  if (code === "*") return null; // 不断言
  return new Set([code]);
}

const EPS = 1e-6;

const contains = (a, b) =>
  a.x >= b.x - EPS && a.y >= b.y - EPS && a.x + a.w <= b.x + b.w + EPS && a.y + a.h <= b.y + b.h + EPS;

const overlapsRange = (a, b) =>
  a.x + a.w > b.x + EPS && b.x + b.w > a.x + EPS && a.y + a.h > b.y + EPS && b.y + b.h > a.y + EPS;

/** 两个盒的离散关系码（"实际"一侧） */
export function classify(a, b) {
  if (!a || !b) return "*";
  const aInB = contains(a, b);
  const bInA = contains(b, a);
  if (aInB && bInA) return "I"; // 完全等值 → 视为内含（矩阵不对称性最小化）
  if (aInB) return "I";
  if (bInA) return "C";
  if (overlapsRange(a, b)) return "O";
  const h = a.x + a.w <= b.x + EPS ? "L" : b.x + b.w <= a.x + EPS ? "R" : null;
  const v = a.y + a.h <= b.y + EPS ? "A" : b.y + b.h <= a.y + EPS ? "B" : null;
  if (h && v) return (v === "A" ? "U" : "D") + h;
  if (h) return h;
  if (v) return v;
  return "O";
}

/** 从坐标盒生成完整关系矩阵（"实际"一侧） */
export function matrixFromBoxes(boxes, order) {
  const matrix = {};
  for (const a of order) {
    matrix[a] = {};
    for (const b of order) matrix[a][b] = a === b ? "-" : classify(boxes[a], boxes[b]);
  }
  return matrix;
}

/* ------------------------------------------------------------------ */
/* ② 声明 → 期望矩阵                                                   */
/* ------------------------------------------------------------------ */

const rev = {
  h: { L: "R", R: "L", ov: "ov", in: "out", out: "in" },
  v: { A: "B", B: "A", ov: "ov", in: "out", out: "in" },
};

export function expectedMatrix(scene) {
  const entities = (Array.isArray(scene?.entities) ? scene.entities : []).filter((e) => e.hidden !== true);
  const order = entities.map((e) => e.id);
  const byId = new Map(entities.map((e) => [e.id, e]));
  const size = new Map(entities.map((e) => [e.id, entitySize(e)]));
  const relations = (Array.isArray(scene?.relations) ? scene.relations : []).map((r, i) => ({ ...r, id: r.id ?? `r#${i}` }));

  const facts = new Map(); // "A|B" → { h:Set, v:Set, src:Set }
  const contradictions = [];
  const conflictRels = new Set();

  const cell = (a, b) => {
    const k = `${a}|${b}`;
    if (!facts.has(k)) facts.set(k, { h: new Set(), v: new Set(), src: new Set(), byFact: new Map() });
    return facts.get(k);
  };
  const put = (a, b, axis, fact, src) => {
    if (!byId.has(a) || !byId.has(b) || a === b) return;
    const c = cell(a, b);
    c[axis].add(fact);
    c.src.add(src);
    const fk = `${axis}:${fact}`;
    if (!c.byFact.has(fk)) c.byFact.set(fk, new Set());
    c.byFact.get(fk).add(src);
  };
  /** 加一对互反事实（关系有方向，矩阵是双向的） */
  const putSym = (a, b, axis, fact, src) => {
    put(a, b, axis, fact, src);
    put(b, a, axis, rev[axis][fact], src);
  };

  const enough = (dist, ra, rb) => dist >= (ra + rb) / 2 - 1e-9;

  for (const rel of relations) {
    const p = rel.params ?? {};
    const subj = rel.subjects ? rel.subjects.slice() : rel.subject ? [rel.subject] : [];
    const target = rel.target;

    switch (rel.primitive) {
      case "relative_to": {
        if (!target) break;
        const dir = p.direction;
        if (dir === "left") putSym(subj[0], target, "h", "L", rel.id);
        else if (dir === "right") putSym(subj[0], target, "h", "R", rel.id);
        else if (dir === "above") putSym(subj[0], target, "v", "A", rel.id);
        else if (dir === "below") putSym(subj[0], target, "v", "B", rel.id);
        break;
      }
      case "centered": {
        if (!target) break;
        const axis = p.axis ?? DEFAULTS.relation.axis;
        if (axis === "x" || axis === "both") putSym(subj[0], target, "h", "ov", rel.id);
        if (axis === "y" || axis === "both") putSym(subj[0], target, "v", "ov", rel.id);
        break;
      }
      case "aligned": {
        if (!target) break;
        const edge = p.edge ?? DEFAULTS.relation.edge;
        // [ADR-0036 §7.2] aligned + offset：作者意图是"对齐 + 固定偏移"，
        // 两盒在该轴是否重叠**不是意图的一部分**（offset 大于半宽/半高和时盒必然分离）。
        // 期望矩阵只有 ov/in/out 三档，表达不了"对齐+偏移" → 不断言（"*"），
        // 几何忠实性由 fidelity 的 order/centerDelta 对源几何校验兜住。
        // 无 offset 的 aligned 仍断言 ov（对齐即该轴中心重合，盒必然重叠）。
        const code = p.offset !== undefined ? "*" : "ov";
        if (edge === "left" || edge === "right" || edge === "center_x") putSym(subj[0], target, "h", code, rel.id);
        else putSym(subj[0], target, "v", code, rel.id);
        break;
      }
      case "inside": {
        if (!target) break; // region 版不产生"实体对"断言
        put(subj[0], target, "h", "in", rel.id);
        put(subj[0], target, "v", "in", rel.id);
        put(target, subj[0], "h", "out", rel.id);
        put(target, subj[0], "v", "out", rel.id);
        break;
      }
      case "distributed": {
        const axis = p.axis ?? "x";
        const key = axis === "x" ? "h" : "v";
        const fact = axis === "x" ? "L" : "A";
        for (let i = 0; i < subj.length; i++) {
          for (let j = i + 1; j < subj.length; j++) putSym(subj[i], subj[j], key, fact, rel.id);
        }
        break;
      }
      case "overlaps": {
        if (!target) break;
        const mode = p.mode ?? DEFAULTS.relation.modeAny;
        if (mode === "edge") break; // 只约束了一个轴 → 不足以定码
        putSym(subj[0], target, "h", "ov", rel.id);
        putSym(subj[0], target, "v", "ov", rel.id);
        break;
      }
      case "radial": {
        if (!target) break;
        const sa = size.get(subj[0]);
        const sb = size.get(target);
        if (!sa || !sb || byId.get(subj[0])?.type === "group" || byId.get(target)?.type === "group") break;
        const deg = angleDegrees(p.angle ?? DEFAULTS.relation.angle);
        const d = length(p.distance, SIZE_TOKENS.xl);
        const rad = (deg * Math.PI) / 180;
        const dx = d * Math.cos(rad);
        const dy = d * Math.sin(rad);
        const hDir = dx > 1e-9 ? "R" : dx < -1e-9 ? "L" : null;
        const vDir = dy > 1e-9 ? "A" : dy < -1e-9 ? "B" : null; // 屏幕 y 向下 → 正 dy = 在上
        if (!hDir) putSym(subj[0], target, "h", "ov", rel.id); // 纯垂直 → 中线对齐
        else if (enough(Math.abs(dx), sa.w, sb.w)) putSym(subj[0], target, "h", hDir, rel.id);
        if (!vDir) putSym(subj[0], target, "v", "ov", rel.id);
        else if (enough(Math.abs(dy), sa.h, sb.h)) putSym(subj[0], target, "v", vDir, rel.id);
        break;
      }
      default:
        break; // sized_like / on_path 不产生方向断言
    }
  }

  // 组：子实体内含于组（这是**声明** content.children，不是求解结果）
  for (const e of entities) {
    if (e.type !== "group") continue;
    for (const c of e.content?.children ?? []) {
      if (!byId.has(c)) continue;
      put(c, e.id, "h", "in", `group:${e.id}`);
      put(c, e.id, "v", "in", `group:${e.id}`);
      put(e.id, c, "h", "out", `group:${e.id}`);
      put(e.id, c, "v", "out", `group:${e.id}`);
    }
  }

  // 矛盾检测（只对 required 之间）：同一对、同一轴出现互斥事实。
  // 只有"互斥两侧各自都有 required 来源"才算真冲突（一边是 strong 时它会自己让步）。
  const requiredRels = new Map(relations.map((r) => [r.id, (r.strength ?? DEFAULTS.relation.strength) === "required"]));
  for (const [k, rec] of [...facts].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    const [a, b] = k.split("|");
    for (const axis of ["h", "v"]) {
      const set = rec[axis];
      const pairA = axis === "h" ? ["L", "R"] : ["A", "B"];
      if (!(set.has(pairA[0]) && set.has(pairA[1]))) continue;
      const reqSide = (fact) => [...(rec.byFact.get(`${axis}:${fact}`) ?? [])].filter((r) => requiredRels.get(r) === true);
      const left = reqSide(pairA[0]);
      const right = reqSide(pairA[1]);
      contradictions.push({ pair: [a, b], axis, facts: pairA, required_sources: [...left, ...right].sort() });
      set.delete(pairA[0]);
      set.delete(pairA[1]);
      if (left.length && right.length) [...left, ...right].forEach((r) => conflictRels.add(r));
    }
  }

  // 传递闭包（只对 L/R/A/B，按 index 顺序迭代到不动点 → 确定性）
  const idx = new Map(order.map((id, i) => [id, i]));
  const closeAxis = (axis, factsPair) => {
    const rel = new Map(); // a → Set(b)
    for (const [k, rec] of facts) {
      const [a, b] = k.split("|");
      if (!idx.has(a) || !idx.has(b)) continue;
      if (rec[axis].has(factsPair)) {
        if (!rel.has(a)) rel.set(a, new Set());
        rel.get(a).add(b);
      }
    }
    for (let iter = 0; iter < order.length; iter++) {
      let changed = false;
      for (const a of order) {
        const bs = rel.get(a);
        if (!bs) continue;
        for (const b of [...bs].sort((x, y) => idx.get(x) - idx.get(y))) {
          const cs = rel.get(b);
          if (!cs) continue;
          for (const c of cs) {
            if (c === a) continue;
            if (!bs.has(c)) { bs.add(c); changed = true; }
          }
        }
      }
      if (!changed) break;
    }
    for (const [a, bs] of rel) for (const b of bs) put(a, b, axis, factsPair, "closure");
  };
  closeAxis("h", "L");
  closeAxis("h", "R");
  closeAxis("v", "A");
  closeAxis("v", "B");

  // 合成矩阵
  const resolve = (set, sep, ov) => {
    if (sep.some((f) => set.has(f))) return sep.find((f) => set.has(f));
    if (set.has("in")) return "in";
    if (set.has("out")) return "out";
    if (set.has(ov)) return "ov";
    return null;
  };

  const matrix = {};
  const sources = {};
  for (const a of order) {
    matrix[a] = {};
    sources[a] = {};
    for (const b of order) {
      if (a === b) { matrix[a][b] = "-"; continue; }
      const rec = facts.get(`${a}|${b}`);
      const h = rec ? resolve(rec.h, ["L", "R"], "ov") : null;
      const v = rec ? resolve(rec.v, ["A", "B"], "ov") : null;
      const hSep = h === "L" || h === "R";
      const vSep = v === "A" || v === "B";
      const hOverlapish = h === "ov" || h === "in" || h === "out";
      const vOverlapish = v === "ov" || v === "in" || v === "out";
      let code = "*";
      if (hSep && vSep) code = (v === "A" ? "U" : "D") + h;
      else if (hSep) code = vOverlapish ? h : `${h}*`;
      else if (vSep) code = hOverlapish ? v : `${v}*`;
      else if (h === "in" && v === "in") code = "I";
      else if (h === "out" && v === "out") code = "C";
      else if (hOverlapish && vOverlapish) code = ["O", "I", "C"];
      matrix[a][b] = code;
      if (rec) sources[a][b] = [...rec.src].sort();
    }
  }

  return {
    matrix,
    sources,
    contradictions,
    conflict: conflictRels.size ? { required: [...conflictRels].sort() } : null,
    entity_order: order,
  };
}
