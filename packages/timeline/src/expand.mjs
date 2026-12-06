// 动作轨 / 关键帧轨 → **通道段**（编译期）。
//
// [ADR-0006] 时间轴用「动作 + 关键帧 + 缓动」表达，编译为纯函数 sample(t)。
// [ADR-0012] 本文件把"动作语义"钉死成一张确定性的展开表：
//   每个动作 → 若干通道（属性）→ 每个通道一串段 { a,b,s,d,v0,v1,e }。
//   段只描述"值随 t 怎么变"，不描述"从上一帧推什么"。
//
// 边界：本文件是**编译期**代码（允许 import、允许读布局层常量表），
// 它产出的 program 是纯数据，才能被 runtime.mjs 求值 / 内联进 HTML。
//
// ctx = { duration, boxOf(id), hasEntity(id) }

import { SIZE_TOKENS } from "../../layout/index.mjs";
import { DEFAULTS } from "../../core/index.mjs";

// 与布局层**同一张**刻度表：'lg' 在场景层 / 布局层 / 时间轴层含义必须一致
// （ADR-0012 §3）。这里只读，不复制。
const DIST = SIZE_TOKENS;
const dist = (v, dflt) =>
  typeof v === "number" && Number.isFinite(v) ? v : (Object.hasOwn(DIST, v) ? DIST[v] : dflt);

/** 动作 → 缺省缓动（单一事实源在 core/defaults.mjs；本导出保留兼容） */
export const DEFAULT_EASING = DEFAULTS.timeline.easing;

export const ACTIONS = Object.keys(DEFAULT_EASING);

/** keyframeTrack.property → 通道名（同一视觉属性只能有一个通道名） */
export const PROPERTY_CHANNEL = {
  opacity: "opacity",
  scale: "scale",
  rotate: "rotate",
  shape: "shape",
  size: "size",
  stroke_dash: "stroke_progress",
  stroke_progress: "stroke_progress",
  text_reveal: "text_reveal",
};

/* ------------------------------------------------------------------ */
/* 段构造器                                                            */
/* ------------------------------------------------------------------ */

export const hold = (a, b, v) => ({ a, b, s: a, d: b - a, v0: v, v1: v, e: "linear" });
export const ramp = (a, dur, v0, v1, e) => ({ a, b: a + dur, s: a, d: dur, v0, v1, e });

const DIR_SIGN = { left: -1, right: 1, above: -1, below: 1 };
const P = (v, d) => (v === undefined || v === null ? d : v);

/**
 * 把一组段补成对 [lo, hi] 的**全覆盖**（首尾相接、无洞、无重叠）。
 * 覆盖是 runtime 二分定位的前提，也是"纯函数处处有定义"的保证。
 */
export function seal(segs, lo, hi, outer) {
  const kept = [];
  for (const s of segs) {
    const a = Math.max(lo, s.a);
    const b = Math.min(hi, s.b);
    if (b - a <= 0) continue; // 丢弃零长段（duration 极小或整段被裁掉）
    kept.push({ ...s, a, b });
  }
  kept.sort((x, y) => x.a - y.a || x.b - y.b);
  const out = [];
  let cur = lo;
  let last = outer;
  for (const s of kept) {
    if (s.a > cur) out.push(hold(cur, s.a, last));
    out.push(s);
    cur = s.b;
    last = s.v1;
  }
  if (cur < hi) out.push(hold(cur, hi, last));
  return out;
}

/* ------------------------------------------------------------------ */
/* 覆盖式合并（[ADR-0012] §2「后开始者接管」）                          */
/* ------------------------------------------------------------------ */

const tokenSeg = (s, from, to) => ({ ...s, kind: "token", from, to });

/**
 * 把 seg 覆盖到已画好的段表上。相交处按"后画者接管"切开，
 * 切开时保留原段的 (s,d,e) —— 所以被裁掉的部分不影响剩余取值。
 */
export function paint(existing, seg) {
  const out = [];
  for (const s of existing) {
    if (s.b <= seg.a || s.a >= seg.b) {
      out.push(s);
      continue;
    }
    if (s.a < seg.a) out.push({ ...s, b: seg.a });
    if (s.b > seg.b) out.push({ ...s, a: seg.b });
  }
  out.push(seg);
  out.sort((x, y) => x.a - y.a || x.b - y.b);
  return out;
}

/* ------------------------------------------------------------------ */
/* 动作展开                                                            */
/* ------------------------------------------------------------------ */

/**
 * 单个动作 → { channels: { 名: 段[] }, notes: [] }
 * `t0` = 该次展开的起点（repeat 把同一条轨复制成 N 份，各有各的 t0）
 */
export function expandAction(action, params, easing, t0, dur, ctx) {
  const p = params ?? {};
  const e = easing;
  const end = t0 + dur;
  const D = ctx.duration;
  /** 动作作用于 [t0, D]：先把 t0 之后的尾巴补满，之前的区域留给更早的轨道 */
  const band = (segs, outer) => seal(segs, t0, D, outer);

  switch (action) {
    case "enter": {
      const from = P(p.from, DEFAULTS.timeline.enterFrom);
      const d = dist(p.distance, DIST[DEFAULTS.timeline.enterDistance]);
      const ch = { opacity: band([ramp(t0, dur, 0, 1, e)], 1) };
      if (from === "scale") ch.scale = band([ramp(t0, dur, 0.6, 1, e)], 1);
      else if (DIR_SIGN[from] !== undefined) {
        const key = from === "left" || from === "right" ? "dx" : "dy";
        ch[key] = band([ramp(t0, dur, DIR_SIGN[from] * d, 0, e)], 0);
      }
      return { channels: ch, notes: [] };
    }
    case "exit": {
      const to = P(p.to, DEFAULTS.timeline.exitTo);
      const d = dist(p.distance, DIST[DEFAULTS.timeline.exitDistance]);
      // 退出轨从 t0 起**接管到底**：之后一直保持"已退出"状态
      const ch = { opacity: band([ramp(t0, dur, 1, 0, e)], 0) };
      if (to === "scale") ch.scale = band([ramp(t0, dur, 1, 0.6, e)], 1);
      else if (DIR_SIGN[to] !== undefined) {
        const key = to === "left" || to === "right" ? "dx" : "dy";
        ch[key] = band([ramp(t0, dur, 0, DIR_SIGN[to] * d, e)], 0);
      }
      return { channels: ch, notes: [] };
    }
    case "fade":
      return { channels: { opacity: band([ramp(t0, dur, P(p.from, DEFAULTS.timeline.fadeFrom), P(p.to, DEFAULTS.timeline.fadeTo), e)], 1) }, notes: [] };
    case "move": {
      const notes = [];
      if (p.offset) {
        const dir = p.offset.direction ?? "right";
        const gap = dist(p.offset.gap, DIST[DEFAULTS.timeline.moveGap]);
        const key = dir === "left" || dir === "right" ? "dx" : "dy";
        const s = DIR_SIGN[dir] ?? 1;
        return { channels: { [key]: band([ramp(t0, dur, 0, s * gap, e)], 0) }, notes };
      }
      const self = ctx.boxOf(ctx.selfId);
      const target = ctx.boxOf(p.target);
      if (!self || !target) {
        return { channels: {}, notes: [`move: 目标 "${p.target}" 无布局盒，已跳过`] };
      }
      // [ADR-0012] move.target 解析为"目标中心 − 自身中心"的**常量位移**。
      // 用冻结的布局盒，不追求目标也在动 —— 追目标就是"上一帧依赖"，禁止。
      const tx = target.x + target.w / 2 - (self.x + self.w / 2);
      const ty = target.y + target.h / 2 - (self.y + self.h / 2);
      return { channels: { dx: band([ramp(t0, dur, 0, tx, e)], 0), dy: band([ramp(t0, dur, 0, ty, e)], 0) }, notes };
    }
    case "scale":
      return { channels: { scale: band([ramp(t0, dur, P(p.from, DEFAULTS.timeline.scaleFrom), P(p.to, DEFAULTS.timeline.scaleTo), e)], 1) }, notes: [] };
    case "rotate": {
      const to = p.to !== undefined ? p.to : p.turns !== undefined ? 360 * p.turns : 360;
      return { channels: { rotate: band([ramp(t0, dur, P(p.from, DEFAULTS.timeline.rotateFrom), to, e)], 0) }, notes: [] };
    }
    case "color": {
      const from = P(p.from, DEFAULTS.timeline.colorFrom);
      const to = P(p.to, DEFAULTS.timeline.colorTo);
      // token 段必须整条带都带 from/to（seal 的补洞段也要），否则尾部会退化成标量
      const body = [tokenSeg(ramp(t0, dur, 0, 1, e), from, to), tokenSeg(hold(end, D, 1), from, to)];
      return { channels: { tint: seal(body, t0, D, 0) }, notes: [] };
    }
    case "emphasize": {
      const kind = P(p.kind, DEFAULTS.timeline.emphasizeKind);
      const half = dur / 2;
      if (kind === "flash") {
        const segs = [ramp(t0, half, 0, 1, "ease_out_quad"), ramp(t0 + half, half, 1, 0, "ease_in_out_quad")];
        return { channels: { flash: band(segs, 0) }, notes: [] };
      }
      if (kind === "bounce") {
        const d = dist(p.distance, DIST.md);
        const segs = [ramp(t0, half, 0, -d, "ease_out_quad"), ramp(t0 + half, half, -d, 0, "ease_out_bounce")];
        return { channels: { dy: band(segs, 0) }, notes: [] };
      }
      const segs = [ramp(t0, half, 1, 1.12, "ease_out_quad"), ramp(t0 + half, half, 1.12, 1, "ease_in_out_quad")];
      return { channels: { scale: band(segs, 1) }, notes: [] };
    }
    case "morph": {
      // [ADR-0025 §2.2] 只驱动圆角插值通道：0 = 实体自声明圆角，1 = 胶囊（短边/2）。
      // `target` / `shape` 枚举已从 DSL 删除（它们从未影响几何）；
      // 恒为 1→1 的 `size` 占位段已删除（morph 不再附带尺寸变化）；
      // [ADR-0025 §2.5] `size` 通道保留 —— 它改盒尺寸，与 `scale`（transform）不同义。
      const segs = [ramp(t0, dur, P(p.from, DEFAULTS.timeline.morphFrom), P(p.to, DEFAULTS.timeline.morphTo), e)];
      return { channels: { shape: band(segs, 0) }, notes: [] };
    }
    case "draw":
      return { channels: { stroke_progress: band([ramp(t0, dur, P(p.from, DEFAULTS.timeline.drawFrom), P(p.to, DEFAULTS.timeline.drawTo), e)], 1) }, notes: [] };
    case "typewrite": {
      const ch = { text_reveal: band([ramp(t0, dur, P(p.from, DEFAULTS.timeline.typewriteFrom), P(p.to, DEFAULTS.timeline.typewriteTo), e)], 1) };
      if (p.cursor === true) ch.cursor = band([hold(end, D, 1)], 0);
      return { channels: ch, notes: [] };
    }
    default:
      return { channels: {}, notes: [`未知动作 "${action}"`] };
  }
}

/* ------------------------------------------------------------------ */
/* 关键帧轨展开                                                        */
/* ------------------------------------------------------------------ */

export function expandKeyframes(track, easing, t0, dur, ctx) {
  const notes = [];
  const name = PROPERTY_CHANNEL[track.property];
  if (!name) return { channels: {}, notes: [`未知属性 "${track.property}"`] };
  const keys = Array.isArray(track.keys) ? track.keys : [];
  if (keys.length < 2) return { channels: {}, notes: ["keys 少于 2 个"] };

  const D = ctx.duration;
  const at = (u) => t0 + Math.max(0, Math.min(1, u)) * dur;
  const segs = [];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = at(keys[i].t);
    const b = at(keys[i + 1].t);
    if (b <= a) continue;
    segs.push(ramp(a, b - a, keys[i].v, keys[i + 1].v, easing));
  }
  const lastV = keys[keys.length - 1].v;
  segs.push(hold(at(keys[keys.length - 1].t), D, lastV));
  return { channels: { [name]: seal(segs, t0, D, lastV) }, notes };
}
