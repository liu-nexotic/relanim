// 时间轴求值运行时 —— 纯函数 · 零依赖 · 零状态。
//
// 契约（docs/design.md §4 · ADR-0006 · ADR-0012）：
//   * 每个视觉属性 = 时间的纯函数：`sample(t)` 对任意 t 独立求值
//   * 帧级可寻址：渲染器可任意顺序请求任意 t，结果与顺序播放一致
//   * 无状态机、无"上一帧依赖"、无随机、无时间戳参与计算
//   * 缓动在 sample 内部完成，渲染器只读结果（design.md §4）
//
// ⚠️ 本文件被 packages/render **原样内联**进单文件 HTML（见 ADR-0008）。
//    因此它必须保持：零 import、零 DOM 依赖、只用 Math。
//    任何新增依赖都会破坏"单文件、离线可播"这条硬要求。
//
// 通道表示（ADR-0012）：一条通道 = 一串**有定义域的段**，每段自带缓动：
//   { a, b,       // 绝对时间域 [a,b]，段之间首尾相接、互不重叠
//     s, d,       // 缓动窗口起点与时长（被别的轨道裁剪后仍保留原窗口，
//                 //   这样"裁掉一半"不会改变剩下的取值 —— 纯函数性质的关键）
//     v0, v1,     // 端点值
//     e }         // 缓动名
// 值(t) = v0 + (v1 - v0) * ease(e, (t - s) / d)

/* ------------------------------------------------------------------ */
/* 缓动闭集（10 个，与 docs/schema/timeline.schema.json 的 enum 一致）  */
/* ------------------------------------------------------------------ */

const c1 = 1.70158;
const c3 = c1 + 1;
const c4 = (2 * Math.PI) / 3;

/** ease_out_bounce 的四段多项式（纯算术，跨进程稳定） */
function bounceOut(u) {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (u < 1 / d1) return n1 * u * u;
  if (u < 2 / d1) {
    const x = u - 1.5 / d1;
    return n1 * x * x + 0.75;
  }
  if (u < 2.5 / d1) {
    const x = u - 2.25 / d1;
    return n1 * x * x + 0.9375;
  }
  const x = u - 2.625 / d1;
  return n1 * x * x + 0.984375;
}

export const EASINGS = {
  linear: (u) => u,
  ease_in_quad: (u) => u * u,
  ease_out_quad: (u) => u * (2 - u),
  ease_in_out_quad: (u) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u)),
  ease_in_cubic: (u) => u * u * u,
  ease_out_cubic: (u) => 1 - (1 - u) * (1 - u) * (1 - u),
  ease_in_out_cubic: (u) => (u < 0.5 ? 4 * u * u * u : 1 - 4 * (1 - u) * (1 - u) * (1 - u)),
  ease_out_back: (u) => 1 + c3 * (u - 1) ** 3 + c1 * (u - 1) ** 2,
  ease_out_elastic: (u) => (u === 0 ? 0 : u === 1 ? 1 : 2 ** (-10 * u) * Math.sin((u * 10 - 0.75) * c4) + 1),
  ease_out_bounce: bounceOut,
};

export const EASING_NAMES = Object.keys(EASINGS);

const clamp01 = (u) => (u < 0 ? 0 : u > 1 ? 1 : u);

/** 缓动求值。未知名字回退 linear（编译器已在编译期报告，这里只保证不抛） */
export function ease(name, u) {
  const f = EASINGS[name] ?? EASINGS.linear;
  return f(clamp01(u));
}

/* ------------------------------------------------------------------ */
/* 通道求值                                                            */
/* ------------------------------------------------------------------ */

/** 段内取值：缓动窗口 (s,d) 与显示域 [a,b] 分离，裁剪不改变取值 */
export function valueAt(seg, t) {
  const p = seg.d > 0 ? (t - seg.s) / seg.d : 1;
  return seg.v0 + (seg.v1 - seg.v0) * ease(seg.e, p);
}

/** 定位 t 所在的段。通道必须**全覆盖** [0, duration]，越界按端点值外推 */
export function activeSegment(segs, t) {
  const n = segs.length;
  if (n === 0) return null;
  if (t <= segs[0].a) return segs[0];
  const last = segs[n - 1];
  if (t >= last.b) return last;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].a <= t) lo = mid;
    else hi = mid - 1;
  }
  return segs[lo];
}

/** 通道在 t 处的值（纯函数） */
export function channelValue(segs, t) {
  const seg = activeSegment(segs, t);
  if (seg === null) return 0;
  if (t <= segs[0].a) return segs[0].v0;
  if (t >= segs[segs.length - 1].b) return segs[segs.length - 1].v1;
  return valueAt(seg, t);
}

/* ------------------------------------------------------------------ */
/* 采样器                                                             */
/* ------------------------------------------------------------------ */

// 数值通道（缺省值见程序集的 base）。dx/dy 是**相对布局盒**的位移，
// 不是绝对坐标（AGENTS.md §2.3）；最终坐标由 base + 位移得到。
const SCALAR_KEYS = [
  "dx", "dy", "opacity", "scale", "rotate", "size",
  "shape", "stroke_progress", "text_reveal", "cursor", "flash",
];
const TOKEN_KEYS = ["fill", "stroke", "color"];
const UNIT_KEYS = new Set(["opacity", "shape", "stroke_progress", "text_reveal", "cursor", "flash"]);

const R = 1e6;
const r6 = (v) => (Number.isFinite(v) ? Math.round(v * R) / R : 0);

/**
 * 由编译产物（program，纯数据）构造采样器。
 * 返回的 sample(t) **不含任何状态**：同一 t 永远得到同一结果，
 * 调用顺序、调用次数、是否先播过别的 t 都不影响输出。
 */
export function createSampler(program) {
  const duration = program.duration;
  const order = program.order.slice();
  const ents = program.entities;
  const canvas = { w: program.canvas.w, h: program.canvas.h };

  return function sample(t) {
    const tt = Number.isFinite(t) ? t : 0;
    const byId = {};
    for (const id of order) {
      const e = ents[id];
      const base = e.base;
      const st = { id, kind: e.kind };

      st.dx = base.dx;
      st.dy = base.dy;
      for (const k of SCALAR_KEYS) st[k] = base[k];
      for (const k of TOKEN_KEYS) st[k] = base[k];
      let tint = null;

      const channels = e.channels;
      for (const name in channels) {
        const ch = channels[name];
        const seg = activeSegment(ch.segs, tt);
        if (seg === null) continue;
        let v;
        if (tt <= ch.segs[0].a) v = ch.segs[0].v0;
        else if (tt >= ch.segs[ch.segs.length - 1].b) v = ch.segs[ch.segs.length - 1].v1;
        else v = valueAt(seg, tt);
        if (ch.kind === "token") tint = { from: seg.from, to: seg.to, mix: r6(v) };
        else st[name] = UNIT_KEYS.has(name) ? Math.min(1, Math.max(0, v)) : v;
      }

      for (const k of SCALAR_KEYS) st[k] = r6(st[k]);
      st.tint = tint;
      // 最终盒 = 布局盒 + 时间位移；w/h × size（关键帧轨 `property:"size"`）。
      // [ADR-0025 §2.5] `size` 改的是**绘制盒尺寸**（rx 重算、边框宽度不变）；
      // `scale` 是渲染层 transform，整体缩放（边框跟着变粗）—— 两者不同义。
      st.x = r6(base.x + st.dx);
      st.y = r6(base.y + st.dy);
      st.w = r6(base.w * st.size);
      st.h = r6(base.h * st.size);
      st.visible = st.opacity > 1e-4;
      byId[id] = st;
    }
    let camera;
    if (Array.isArray(program.camera) && program.camera.length > 0) {
      const seg = activeSegment(program.camera, tt);
      if (seg) {
        let u = 0;
        if (tt <= program.camera[0].a) u = 0;
        else if (tt >= program.camera[program.camera.length - 1].b) u = 1;
        else u = ease(seg.e, seg.d > 0 ? (tt - seg.s) / seg.d : 1);
        camera = {
          cx: r6(seg.cx0 + (seg.cx1 - seg.cx0) * u),
          cy: r6(seg.cy0 + (seg.cy1 - seg.cy0) * u),
          zoom: r6(seg.z0 + (seg.z1 - seg.z0) * u),
        };
      }
    }
    return camera ? { t: r6(tt), canvas, duration, order, byId, camera } : { t: r6(tt), canvas, duration, order, byId };
  };
}
