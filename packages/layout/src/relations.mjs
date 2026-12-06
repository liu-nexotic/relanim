// [ADR-0005] 9 个关系原语 → Kiwi 线性约束（翻译表）。
//
// 翻译规则与 `references/relation-primitives.md` 的"翻译为约束（示意）"列一一对应。
// 每个原语产出**一条 entry**（entry 内含 1..n 条 Kiwi 约束，强度相同、原子提交：
// 冲突诊断以 entry 为单位报 id）。
//
// 表达力缺口（ADR-0007 已记录）：
//   - Kiwi 只有合取线性约束，没有析取。
//     `overlaps` 用"区间相交"的合取不等式表达（`edge` 只能近似成水平边交叠）；
//     `no_overlap` 不进求解器，由确定性碰撞分离后处理实现（pipeline.mjs）。
//   - `sized_like dimension=area` 是非线性，用 √scale 同时缩放两边近似。

import kiwi from "kiwi.js";
import { SIZE_TOKENS, length, canvasSize } from "./units.mjs";
import { isRequired, strengthOf, STRENGTH } from "./strength.mjs";
import { DEFAULTS } from "../../core/index.mjs";

const { Constraint, Operator, Expression } = kiwi;

const EQ = Operator.Eq;
const LE = Operator.Le;
const GE = Operator.Ge;

const num = (v) => (typeof v === "number" ? new Expression(v) : v);

/** 变量盒 → 表达式盒（right/bottom/cx/cy 都是表达式） */
export function boxOfVars(v) {
  return {
    x: v.x, y: v.y, w: v.w, h: v.h,
    right: v.x.plus(v.w),
    bottom: v.y.plus(v.h),
    cx: v.x.plus(v.w.divide(2)),
    cy: v.y.plus(v.h.divide(2)),
  };
}

/** 常量盒 → 表达式盒 */
export function boxOfNumbers(b) {
  return {
    x: num(b.x), y: num(b.y), w: num(b.w), h: num(b.h),
    right: num(b.x + b.w),
    bottom: num(b.y + b.h),
    cx: num(b.x + b.w / 2),
    cy: num(b.y + b.h / 2),
  };
}

const C = (lhs, op, rhs, strength) => new Constraint(num(lhs), op, rhs, strength);

/* ------------------------------------------------------------------ */
/* 角度：0 = 右（东），逆时针为正；屏幕 y 轴向下                          */
/* ------------------------------------------------------------------ */

const COMPASS = { E: 0, NE: 45, N: 90, NW: 135, W: 180, SW: 225, S: 270, SE: 315 };

export function angleDegrees(angle) {
  if (typeof angle === "string" && Object.hasOwn(COMPASS, angle)) return COMPASS[angle];
  if (typeof angle === "number") return angle;
  return 0;
}

/** 精确三角函数：45° 的整数倍用查表，避免 6e-17 噪声 */
function cosDeg(deg) {
  const m = ((deg % 360) + 360) % 360;
  const table = { 0: 1, 90: 0, 180: -1, 270: 0, 45: Math.SQRT1_2, 135: -Math.SQRT1_2, 225: -Math.SQRT1_2, 315: Math.SQRT1_2 };
  return Object.hasOwn(table, m) ? table[m] : Math.cos((m * Math.PI) / 180);
}
function sinDeg(deg) {
  const m = ((deg % 360) + 360) % 360;
  const table = { 0: 0, 90: 1, 180: 0, 270: -1, 45: Math.SQRT1_2, 135: Math.SQRT1_2, 225: -Math.SQRT1_2, 315: -Math.SQRT1_2 };
  return Object.hasOwn(table, m) ? table[m] : Math.sin((m * Math.PI) / 180);
}

/** 归一化点列 + 参数 t → 绝对坐标（按弧长参数化，确定性） */
export function pointOnPolyline(points, t) {
  if (points.length === 1) return points[0];
  const segs = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    segs.push(d);
    total += d;
  }
  if (total === 0) return points[0];
  let target = Math.min(Math.max(t, 0), 1) * total;
  for (let i = 0; i < segs.length; i++) {
    if (target <= segs[i] || i === segs.length - 1) {
      const k = segs[i] === 0 ? 0 : target / segs[i];
      const [ax, ay] = points[i];
      const [bx, by] = points[i + 1];
      return [ax + (bx - ax) * k, ay + (by - ay) * k];
    }
    target -= segs[i];
  }
  return points[points.length - 1];
}

/* ------------------------------------------------------------------ */
/* 主翻译                                                              */
/* ------------------------------------------------------------------ */

/**
 * @param {object} rel  关系原语（已补 id）
 * @param {object} ctx  { box(id), regionBox(name), expand(id), canvas, note(msg) }
 * @returns {{ entries: Array, notes: string[] }}
 */
export function translateRelation(rel, ctx) {
  const notes = [];
  const s = strengthOf(rel.strength);
  const params = rel.params || {};
  const id = rel.id;

  const subjIds = rel.subjects ? rel.subjects.slice() : rel.subject ? ctx.expand(rel.subject) : [];
  const boxes = subjIds.map((x) => ctx.box(x)).filter(Boolean);
  if (boxes.length === 0) {
    notes.push(`${id}: 无有效 subject（可能全是 group/hidden）→ 跳过`);
    return { entries: [], notes };
  }

  const targetBox = rel.target && ctx.box(rel.target) ? ctx.box(rel.target) : null;
  const regionBox = rel.region && ctx.regionBox(rel.region) ? ctx.regionBox(rel.region) : null;
  const anchorBox = targetBox || regionBox;

  const entry = (axis, build, extra = {}) => ({
    id, kind: "relation", axis, strength: s, required: isRequired(s), build, subjects: subjIds, ...extra,
  });

  switch (rel.primitive) {
    case "relative_to": {
      if (!anchorBox) { notes.push(`${id}: relative_to 缺少 target/region → 跳过`); return { entries: [], notes }; }
      const dir = params.direction ?? "left";
      const gap = length(params.gap, SIZE_TOKENS[DEFAULTS.relation.gap]);
      const B = anchorBox;
      const axis = dir === "left" || dir === "right" ? "x" : "y";
      const build = () => {
        const a = boxes[0];
        if (dir === "left") return [C(a.right, EQ, B.x.minus(gap), s)];
        if (dir === "right") return [C(B.right, EQ, a.x.minus(gap), s)];
        if (dir === "above") return [C(a.bottom, EQ, B.y.minus(gap), s)];
        return [C(B.bottom, EQ, a.y.minus(gap), s)]; // below
      };
      return { entries: [entry(axis, build)], notes };
    }

    case "inside": {
      if (!anchorBox) { notes.push(`${id}: inside 缺少 target/region → 跳过`); return { entries: [], notes }; }
      const m = length(params.margin, SIZE_TOKENS[DEFAULTS.relation.margin]);
      const B = anchorBox;
      const build = () => boxes.flatMap((a) => [
        C(a.x, GE, B.x.plus(m), s),
        C(a.right, LE, B.right.minus(m), s),
        C(a.y, GE, B.y.plus(m), s),
        C(a.bottom, LE, B.bottom.minus(m), s),
      ]);
      return { entries: [entry("both", build)], notes };
    }

    case "centered": {
      if (!anchorBox) { notes.push(`${id}: centered 缺少 target/region → 跳过`); return { entries: [], notes }; }
      const axis = params.axis ?? DEFAULTS.relation.axis;
      const B = anchorBox;
      const build = () => {
        const out = [];
        for (const a of boxes) {
          if (axis === "x" || axis === "both") out.push(C(a.cx, EQ, B.cx, s));
          if (axis === "y" || axis === "both") out.push(C(a.cy, EQ, B.cy, s));
        }
        return out;
      };
      const ax = axis === "both" ? "both" : axis;
      return { entries: [entry(ax, build)], notes };
    }

    case "aligned": {
      if (!targetBox) { notes.push(`${id}: aligned 缺少 target → 跳过`); return { entries: [], notes }; }
      const edge = params.edge ?? DEFAULTS.relation.edge;
      const off = typeof params.offset === "number" ? params.offset : DEFAULTS.relation.offset;
      const axis = edge === "left" || edge === "right" || edge === "center_x" ? "x" : "y";
      const B = targetBox;
      const build = () => boxes.map((a) => {
        switch (edge) {
          case "left": return C(a.x, EQ, B.x.plus(off), s);
          case "right": return C(a.right, EQ, B.right.plus(off), s);
          case "top": return C(a.y, EQ, B.y.plus(off), s);
          case "bottom": case "baseline": return C(a.bottom, EQ, B.bottom.plus(off), s);
          case "center_x": return C(a.cx, EQ, B.cx.plus(off), s);
          case "center_y": default: return C(a.cy, EQ, B.cy.plus(off), s);
        }
      });
      return { entries: [entry(axis, build)], notes };
    }

    case "distributed": {
      const axis = params.axis ?? "x";
      const mode = params.mode ?? DEFAULTS.relation.modeEven;
      const gap = params.gap === undefined ? null : length(params.gap, SIZE_TOKENS.sm);
      const horiz = axis === "x";
      const lead = (a) => (horiz ? a.x : a.y); // 主轴起点
      const trail = (a) => (horiz ? a.right : a.bottom); // 主轴终点
      if (boxes.length < 2 && !params.anchors) {
        notes.push(`${id}: distributed 需要 ≥2 个 subject → 跳过`);
        return { entries: [], notes };
      }
      const build = () => {
        const out = [];
        if (mode === "between" && Array.isArray(params.anchors)) {
          const [a0, b0] = params.anchors.map((x) => ctx.box(x));
          if (!a0 || !b0) return out;
          // 首间隙 == 相邻间隙 == 尾间隙（全部相等，magnitude 自由）
          const first = lead(boxes[0]).minus(trail(a0));
          for (let i = 1; i < boxes.length; i++) {
            out.push(C(lead(boxes[i]).minus(trail(boxes[i - 1])), EQ, first, s));
          }
          out.push(C(lead(b0).minus(trail(boxes[boxes.length - 1])), EQ, first, s));
          return out;
        }
        for (let i = 1; i < boxes.length; i++) {
          if (i >= 2) {
            // 相邻间隙相等
            out.push(C(lead(boxes[i]).minus(trail(boxes[i - 1])), EQ, lead(boxes[i - 1]).minus(trail(boxes[i - 2])), s));
          }
          if (gap !== null) out.push(C(lead(boxes[i]), EQ, trail(boxes[i - 1]).plus(gap), s));
        }
        return out;
      };
      return { entries: [entry(horiz ? "x" : "y", build)], notes };
    }

    case "overlaps": {
      const mode = params.mode ?? DEFAULTS.relation.modeAny;
      if (mode !== "any") notes.push(`${id}: overlaps.mode=${mode} 用合取不等式近似（Kiwi 无析取）`);
      const B = targetBox;
      if (!B) { notes.push(`${id}: overlaps 缺少 target → 跳过`); return { entries: [], notes }; }
      const build = () => {
        const out = [];
        for (const a of boxes) {
          // overlaps 只给"相交"的合取不等式 → 可行域有 4 个自由度；
          // 再加两条**极弱**的"尽量同心"倾向（2），让结果自然且不再落在可行域边界上。
          // 任何 DSL 声明（≥ weak=1 之外的实际关系）都能压过它。
          out.push(C(a.cx, EQ, B.cx, STRENGTH.ovHint), C(a.cy, EQ, B.cy, STRENGTH.ovHint));
          if (mode === "center") {
            out.push(C(a.cx, GE, B.x, s), C(a.cx, LE, B.right, s), C(a.cy, GE, B.y, s), C(a.cy, LE, B.bottom, s));
          } else if (mode === "edge") {
            out.push(C(a.right, GE, B.x, s), C(B.right, GE, a.x, s));
          } else {
            out.push(
              C(a.right, GE, B.x, s), C(B.right, GE, a.x, s),
              C(a.bottom, GE, B.y, s), C(B.bottom, GE, a.y, s),
            );
          }
        }
        return out;
      };
      return { entries: [entry("both", build)], notes };
    }

    case "sized_like":
      // 尺寸在**尺寸解析预阶段**（pipeline 步骤 4）作为声明式覆盖应用，不进求解器。
      // 理由：把 w/h 做成求解变量会让 strong 的关系原语通过"拉伸盒子"来满足间隙约束
      // （实测：bench-02 的 chip-b 被撑到 420px 以满足 distributed 链）。
      // 代价：sized_like 不参与强度让步（见 ADR-0007 §尺寸解析）。
      // 正常态**不产生 note**：这是引擎的既有语义，不是异常（design.md §5.1 沉默即正确）。
      return { entries: [], notes };

    case "radial": {
      if (!targetBox) { notes.push(`${id}: radial 缺少 target → 跳过`); return { entries: [], notes }; }
      const deg = angleDegrees(params.angle ?? DEFAULTS.relation.angle);
      const d = length(params.distance, SIZE_TOKENS.xl);
      const dx = d * cosDeg(deg);
      const dy = -d * sinDeg(deg); // 屏幕 y 向下
      const B = targetBox;
      const build = () => boxes.flatMap((a) => [
        C(a.cx, EQ, B.cx.plus(dx), s),
        C(a.cy, EQ, B.cy.plus(dy), s),
      ]);
      return { entries: [entry("both", build)], notes };
    }

    case "on_path": {
      const at = typeof params.at === "number" ? params.at : 0;
      const hasPath = Array.isArray(params.path) && params.path.length >= 2;
      if (!hasPath && !targetBox) { notes.push(`${id}: on_path 缺少 path/target → 跳过`); return { entries: [], notes }; }
      if (!hasPath) notes.push(`${id}: on_path(target) 以目标包围盒对角线插值近似（词典未定义参照点；本 bench 未覆盖）`);
      const build = () => {
        if (hasPath) {
          const cv = canvasSize(ctx.canvasAspect);
          const pts = params.path.map(([px, py]) => [px * cv.w, py * cv.h]);
          const [px, py] = pointOnPolyline(pts, at);
          return boxes.flatMap((a) => [C(a.cx, EQ, num(px), s), C(a.cy, EQ, num(py), s)]);
        }
        const B = targetBox;
        const k = Math.min(Math.max(at, 0), 1);
        const x0 = B.x; const y0 = B.y;
        return boxes.flatMap((a) => [
          C(a.cx, EQ, x0.plus(B.right.minus(x0).multiply(k)), s),
          C(a.cy, EQ, y0.plus(B.bottom.minus(y0).multiply(k)), s),
        ]);
      };
      return { entries: [entry("both", build)], notes };
    }

    default:
      notes.push(`${id}: 未知原语 ${rel.primitive} → 跳过`);
      return { entries: [], notes };
  }
}
