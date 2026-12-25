// 时间轴编译器：timeline.json + 布局盒 → **program**（纯数据）+ 诊断。
//
// [ADR-0006] 表示是「动作 + 关键帧 + 缓动」，语义是纯函数 sample(t)。
// [ADR-0012] 编译产物 = 每个实体的每条通道一串段；求值交给 runtime.mjs。
//            编译期做完全部"有歧义的事"（动作语义、缓动查表、通道合并、
//            词表展开），运行时只剩区间查找 + 插值。
//
// 输出 program 只含数字/字符串/数组/对象，可直接 JSON.stringify 内联进 HTML。

import { EASINGS } from "./runtime.mjs";
import {
  ACTIONS, DEFAULT_EASING, expandAction, expandKeyframes, paint,
} from "./expand.mjs";
import { DEFAULTS } from "../../core/index.mjs";

const VERSION = "0.1";
const ENGINE = "relanim-timeline/0.1";

/** 通道缺省值（未声明该通道时实体的取值） */
const BASE_SCALAR = {
  dx: 0, dy: 0, opacity: 1, scale: 1, rotate: 0, size: 1,
  shape: 0, stroke_progress: 1, text_reveal: 1, cursor: 0, flash: 0,
};

/**
 * @param {object} timeline  timeline.json
 * @param {{layout: object, scene: object}} input
 *   layout = packages/layout 的 compile(scene) 结果（坐标来源，只读）
 *   scene  = scene.json（取 style.opacity / tags / type）
 */
export function compileTimeline(timeline, input = {}) {
  const { layout, scene } = input;
  const warnings = [];
  const unsupported = [];
  const tracks = [];

  if (!timeline || typeof timeline !== "object") {
    return fail("timeline 不是对象");
  }
  if (timeline.version !== VERSION) warnings.push(`version=${timeline.version}（期望 ${VERSION}）`);
  const duration = Number(timeline.duration);
  if (!Number.isFinite(duration) || duration <= 0) return fail("duration 必须为正数");
  const fps = Number.isInteger(timeline.fps) ? timeline.fps : DEFAULTS.timeline.fps;
  const loop = (timeline.loop ?? DEFAULTS.timeline.loop) === true;

  if (!layout || !layout.boxes) return fail("缺少布局结果（layout.boxes）");
  const canvas = { w: layout.canvas.w, h: layout.canvas.h };
  const boxes = layout.boxes;

  const sceneEntities = new Map();
  for (const e of Array.isArray(scene?.entities) ? scene.entities : []) sceneEntities.set(e.id, e);

  // 可渲染实体 = 布局层给了盒、且不是 group（group 无盒、只是结构）
  const order = [];
  for (const id of layout.order ?? Object.keys(boxes)) {
    const box = boxes[id];
    if (!box) continue;
    const se = sceneEntities.get(id);
    if (se && se.type === "group") continue;
    order.push(id);
  }
  const hasEntity = (id) => boxes[id] !== undefined;

  const ctx = {
    duration,
    hasEntity,
    boxOf: (id) => boxes[id],
    selfId: null,
  };

  /** id → { 通道名: { kind, segs } } */
  const perEntity = new Map(order.map((id) => [id, {}]));
  const hasEnter = new Set();
  /** 待绘制的通道操作（统一排序后再画，保证与轨道数组顺序无关） */
  const ops = [];

  const rawTracks = Array.isArray(timeline.tracks) ? timeline.tracks : [];
  for (let index = 0; index < rawTracks.length; index++) {
    const track = rawTracks[index] ?? {};
    const isKeyframe = track.property !== undefined;
    const label = track.id ?? `#${index}`;

    // --- 作用对象 -------------------------------------------------
    let targets = [];
    let delay = 0;
    if (typeof track.subject === "string") {
      if (!perEntity.has(track.subject)) {
        const why = hasEntity(track.subject) ? "是 group（无独立盒）" : "不存在或已被布局层隐藏";
        unsupported.push(`${label}: subject "${track.subject}" ${why}`);
        continue;
      }
      targets = [track.subject];
    } else if (Array.isArray(track.tags) && track.tags.length > 0) {
      targets = order.filter((id) => {
        const tags = sceneEntities.get(id)?.tags ?? [];
        return track.tags.every((t) => tags.includes(t));
      });
      if (targets.length === 0) {
        unsupported.push(`${label}: tags [${track.tags.join(",")}] 未命中任何实体`);
        continue;
      }
      delay = Number.isFinite(track.delay) ? Math.max(0, track.delay) : DEFAULTS.timeline.delay;
    } else {
      unsupported.push(`${label}: 既无 subject 也无 tags（无法确定作用对象）`);
      continue;
    }

    // --- 时间与缓动 -----------------------------------------------
    const start = Number.isFinite(track.start) ? Math.max(0, track.start) : 0;
    let dur = Number.isFinite(track.duration) ? track.duration : 0;
    if (dur <= 0) {
      unsupported.push(`${label}: duration 必须为正数`);
      continue;
    }
    if (start + dur > duration) {
      warnings.push(`${label}: start+duration=${start + dur} 超出 duration=${duration}，已裁剪`);
      dur = duration - start;
      if (dur <= 0) {
        unsupported.push(`${label}: 完全落在 duration 之外`);
        continue;
      }
    }
    const action = isKeyframe ? track.property : track.action;
    // 关键帧轨没有动作名 → 缺省 linear；动作轨查动作 → 缓动表。未知动作仍回落 linear（防御性）。
    const defaultEasing = isKeyframe
      ? DEFAULTS.timeline.keyframeEasing
      : (DEFAULT_EASING[track.action] ?? "linear");
    const easing = typeof track.easing === "string" ? track.easing : defaultEasing;
    if (typeof track.easing === "string" && !Object.hasOwn(EASINGS, track.easing)) {
      warnings.push(`${label}: 未知缓动 "${track.easing}" → ${defaultEasing}`);
    }
    if (!isKeyframe && !ACTIONS.includes(track.action)) {
      unsupported.push(`${label}: 未知动作 "${track.action}"`);
      continue;
    }
    const effEasing = Object.hasOwn(EASINGS, easing) ? easing : defaultEasing;

    // --- repeat：同一条轨展开 N 份（start + k*duration），仍是纯函数 --
    const repeat = Number.isInteger(track.repeat) ? Math.max(0, Math.min(20, track.repeat)) : DEFAULTS.timeline.repeat;
    const copies = [];
    for (let k = 0; k <= repeat; k++) {
      const t0 = start + k * dur;
      if (t0 >= duration) break;
      copies.push({ t0, k });
    }

    // 展开成"绘制操作"，**先收集再排序**：
    // 优先级 = (生效起点 t0, 轨道声明顺序, repeat 序号, 组内序号)。
    // [ADR-0012 §2] 后开始者接管交叠区间 —— 与轨道在数组里的先后无关，
    // 只与"谁开始得更晚"有关（同起点时按声明顺序后者胜）。
    for (let ti = 0; ti < targets.length; ti++) {
      const id = targets[ti];
      for (const copy of copies) {
        const t0 = copy.t0 + ti * delay;
        if (t0 >= duration) continue;
        let out;
        if (isKeyframe) {
          out = expandKeyframes(track, effEasing, t0, dur, ctx);
        } else {
          ctx.selfId = id;
          out = expandAction(track.action, track.params, effEasing, t0, dur, ctx);
        }
        for (const n of out.notes) unsupported.push(`${label}/${id}: ${n}`);
        for (const name in out.channels) {
          if (out.channels[name].length === 0) continue;
          ops.push({ t0, index, copy: copy.k, ti, id, name, segs: out.channels[name] });
          if (track.action === "enter" && name === "opacity") hasEnter.add(id);
        }
      }
    }

    tracks.push({
      index,
      id: track.id ?? null,
      kind: isKeyframe ? "keyframes" : "action",
      name: action,
      targets,
      start,
      duration: dur,
      easing: effEasing,
      repeat,
      copies: copies.length,
      delay,
    });
  }

  /* --- 通道合并：按 (t0, 声明顺序, repeat, 组内序号) 升序覆盖 ---------- */
  ops.sort((a, b) =>
    a.t0 - b.t0 || a.index - b.index || a.copy - b.copy || a.ti - b.ti || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const op of ops) {
    const bag = perEntity.get(op.id);
    const kind = op.segs.some((s) => s.kind === "token") ? "token" : "scalar";
    const prev = bag[op.name];
    let acc = prev ? prev.segs.slice() : [];
    for (const s of op.segs) acc = paint(acc, s);
    bag[op.name] = { kind, segs: acc };
  }

  /* --- 组装 program（纯数据，无函数、无引用环） -------------------- */
  const entities = {};
  let segments = 0;
  for (const id of order) {
    const se = sceneEntities.get(id) ?? {};
    const box = boxes[id];
    const base = {
      x: box.x, y: box.y, w: box.w, h: box.h,
      fill: se.style?.fill ?? null,
      stroke: se.style?.stroke ?? null,
      color: se.style?.color ?? null,
      ...BASE_SCALAR,
    };
    // 有 enter 轨的实体在入场前**不可见**（否则会在 t<start 漏出静态帧）
    base.opacity = hasEnter.has(id) ? 0 : (typeof se.style?.opacity === "number" ? se.style.opacity : 1);

    const channels = {};
    for (const name in perEntity.get(id)) {
      const ch = perEntity.get(id)[name];
      channels[name] = { kind: ch.kind, segs: ch.segs };
      segments += ch.segs.length;
    }
    entities[id] = { id, kind: se.type ?? "rect", base, channels };
  }

  // --- 全局 camera 运镜轨（可选，不影响既有单实体通道） -------------------
  let camera = null;
  if (Array.isArray(timeline.camera) && timeline.camera.length > 0) {
    const sortedCam = timeline.camera
      .map((c, idx) => ({ ...(c ?? {}), _idx: idx }))
      .sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
    const camSegs = [];
    let curT = 0;
    let curCx = canvas.w / 2;
    let curCy = canvas.h / 2;
    let curZoom = 1;
    for (const c of sortedCam) {
      const s = Number(c.start);
      const d = Number(c.duration);
      if (!Number.isFinite(s) || s < 0 || !Number.isFinite(d) || d <= 0) {
        unsupported.push(`camera#${c._idx}: start/duration 非法`);
        continue;
      }
      let nextCx = canvas.w / 2;
      let nextCy = canvas.h / 2;
      if (typeof c.target === "string" && c.target !== "canvas") {
        const tb = boxes[c.target];
        if (!tb) {
          unsupported.push(`camera#${c._idx}: target "${c.target}" 不存在或已隐藏`);
          continue;
        }
        nextCx = tb.x + tb.w / 2;
        nextCy = tb.y + tb.h / 2;
      }
      const nextZoom = typeof c.zoom === "number" && Number.isFinite(c.zoom) ? Math.min(5, Math.max(0.5, c.zoom)) : 1;
      const easing = typeof c.easing === "string" ? c.easing : "ease_in_out_cubic";
      const segStart = Math.max(curT, s);
      if (segStart > curT) {
        camSegs.push({ a: curT, b: segStart, s: curT, d: segStart - curT, cx0: curCx, cy0: curCy, z0: curZoom, cx1: curCx, cy1: curCy, z1: curZoom, e: "linear" });
      }
      camSegs.push({ a: segStart, b: segStart + d, s: segStart, d, cx0: curCx, cy0: curCy, z0: curZoom, cx1: nextCx, cy1: nextCy, z1: nextZoom, e: easing });
      curT = segStart + d;
      curCx = nextCx;
      curCy = nextCy;
      curZoom = nextZoom;
    }
    if (curT < duration && camSegs.length > 0) {
      camSegs.push({ a: curT, b: duration, s: curT, d: duration - curT, cx0: curCx, cy0: curCy, z0: curZoom, cx1: curCx, cy1: curCy, z1: curZoom, e: "linear" });
    }
    if (camSegs.length > 0) camera = camSegs;
  }

  const program = {
    version: VERSION,
    engine: ENGINE,
    duration,
    fps,
    loop,
    canvas,
    order,
    entities,
    tracks,
    ...(camera ? { camera } : {}),
    diagnostics: {
      warnings,
      unsupported,
      stats: {
        entities: order.length,
        tracks: tracks.length,
        declared: rawTracks.length,
        channels: Object.values(entities).reduce((n, e) => n + Object.keys(e.channels).length, 0),
        segments,
        duration,
        fps,
      },
    },
  };
  return { program, diagnostics: program.diagnostics };

  function fail(why) {
    return {
      program: null,
      diagnostics: {
        warnings,
        unsupported: [why, ...unsupported],
        stats: { entities: 0, tracks: 0, declared: 0, channels: 0, segments: 0, duration: 0, fps: 0 },
      },
    };
  }
}

/**
 * 时间轴审计（design.md §5.1「时间轴审计」通道）。
 * 沉默即正确：正常态一行、≤10 token；异常态才展开，且受 150 token 预算约束。
 */
export function audit(program) {
  if (!program) return "timeline: 编译失败";
  const s = program.diagnostics.stats;
  const w = program.diagnostics.warnings;
  const u = program.diagnostics.unsupported;
  if (u.length === 0 && w.length === 0) {
    return `ok ${s.entities}e ${s.tracks}t ${s.duration}s`; // 正常态
  }
  const parts = [`${s.entities}e ${s.tracks}t ${s.duration}s`];
  for (const m of u.slice(0, 6)) parts.push(`!${m}`);
  for (const m of w.slice(0, 4)) parts.push(`~${m}`);
  if (u.length + w.length > 10) parts.push(`+${u.length + w.length - 10} more`);
  return parts.join(" · ").slice(0, 1200);
}

/** 编译诊断（design.md §5.1「编译诊断」通道）：只报真正阻塞的东西 */
export function summary(diagnostics) {
  if (!diagnostics) return "timeline error";
  if (diagnostics.unsupported.length === 0 && diagnostics.warnings.length === 0) return "ok";
  return audit({ diagnostics: { ...diagnostics, stats: diagnostics.stats } });
}
