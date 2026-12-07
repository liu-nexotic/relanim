// [ADR-0031] 几何级保真度（L4-A）：pinned 布局 vs 源分镜几何。
//
// 口径（**不是像素/SSIM**）：
//   align       声明关系在 pinned 几何上的满足率（期望矩阵 vs 实际矩阵，
//               复用 matrix.mjs 的同一套离散码 —— 与布局断言同口径）
//   order       实体对的相对方位（左右/上下）与源几何一致的比例
//   centerDelta 归一化中心偏移最大值（画布对角线归一）
//   sizeDelta   归一化尺寸偏移最大值（同上）
//   coverage    [ADR-0032] 源覆盖率：源 SVG 里未注解的可见图形数必须为 0
//               （装饰须 data-decor 显式豁免）——"没画完"机械可查
//
// [ADR-0036] keyframe 模式：fidelity 是**定稿期契约**（几何来自关键帧起草）；
//   量出回填的实体标 measured:true（ADR-0030"不做近似"的模式内豁免），
//   报告以 `measured:N` 点名 —— 提示这些实体的几何是近似值，定稿后可回填精确 data-bbox。
//
// 纯函数：同输入同输出。不读时间轴、不读渲染层。

import { matrixFromBoxes, expectedMatrix, acceptedCodes } from "./matrix.mjs";

const round4 = (v) => {
  const r = Number(v.toFixed(4));
  return r === 0 ? 0 : r;
};

/** 源几何（viewBox 坐标）→ 画布坐标盒。与 compileStoryboard 同一映射。 */
export function sourceBoxes(scene, layout) {
  const geom = scene?.meta?.source?.geometry;
  const vb = Array.isArray(geom?.source?.viewBox) && geom.source.viewBox.length === 2
    ? geom.source.viewBox
    : [layout.canvas.w, layout.canvas.h];
  const sx = layout.canvas.w / vb[0];
  const sy = layout.canvas.h / vb[1];
  const boxes = {};
  for (const [id, g] of Object.entries(geom?.entities ?? {})) {
    if (!Array.isArray(g?.bbox) || g.bbox.length !== 4) continue;
    const [x, y, w, h] = g.bbox;
    boxes[id] = { x: x * sx, y: y * sy, w: w * sx, h: h * sy };
  }
  return boxes;
}

/** 方位序数：水平/垂直分离方向；重叠/内含记 0（无方向）。 */
const axisSign = (a, b, axis) => {
  const lo = axis === "h" ? a.x + a.w : a.y + a.h;
  const hi = axis === "h" ? b.x : b.y;
  const lo2 = axis === "h" ? b.x + b.w : b.y + b.h;
  const hi2 = axis === "h" ? a.x : a.y;
  if (lo <= hi + 1e-6) return -1;
  if (lo2 <= hi2 + 1e-6) return 1;
  return 0;
};

/**
 * @param {object} scene   scene.json（storyboard 模式）
 * @param {object} layout  compile(scene) 的结果
 * @returns {{ok:boolean, align:number, order:number, centerDelta:number, sizeDelta:number,
 *            thresholds:object, fails:string[], stats:object}}
 */
export function fidelity(scene, layout) {
  const th = {
    align: 0.95,
    order: 1.0,
    centerDelta: 0.03,
    ...(scene?.meta?.layout?.fidelity ?? {}),
  };
  const fails = [];
  const src = sourceBoxes(scene, layout);
  const order = (layout.order ?? []).filter((id) => layout.boxes?.[id] && src[id]);

  /* --- align：声明关系满足率 --- */
  const exp = expectedMatrix(scene);
  const act = matrixFromBoxes(layout.boxes, layout.order ?? []);
  let asserted = 0;
  let satisfied = 0;
  const alignFails = [];
  for (const a of order) {
    for (const b of order) {
      if (a === b) continue;
      const code = exp.matrix?.[a]?.[b];
      if (code === undefined || code === "*" || code === "-") continue;
      asserted++;
      const accepted = acceptedCodes(code);
      const actual = act[a]?.[b] ?? "*";
      if (accepted && accepted.has(actual)) satisfied++;
      else alignFails.push(`${a}→${b}: 期望 ${JSON.stringify(code)} 实际 ${actual}`);
    }
  }
  const align = asserted ? satisfied / asserted : 1;

  /* --- order：实体对方位与源一致 --- */
  let pairs = 0;
  let orderOk = 0;
  const orderFails = [];
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const a = order[i], b = order[j];
      pairs++;
      let ok = true;
      for (const axis of ["h", "v"]) {
        const s1 = axisSign(layout.boxes[a], layout.boxes[b], axis);
        const s2 = axisSign(src[a], src[b], axis);
        // 源有方向而 pinned 丢了方向（或反向）→ 不一致；源无方向（重叠）不计
        if (s2 !== 0 && s1 !== s2) ok = false;
      }
      if (ok) orderOk++;
      else orderFails.push(`${a}|${b}`);
    }
  }
  const orderScore = pairs ? orderOk / pairs : 1;

  /* --- centerDelta / sizeDelta：归一化偏移 --- */
  const diag = Math.hypot(layout.canvas.w, layout.canvas.h);
  let centerDelta = 0;
  let sizeDelta = 0;
  const worst = { center: null, size: null };
  for (const id of order) {
    const p = layout.boxes[id];
    const s = src[id];
    const dc = Math.hypot(p.x + p.w / 2 - (s.x + s.w / 2), p.y + p.h / 2 - (s.y + s.h / 2)) / diag;
    const ds = Math.hypot(p.w - s.w, p.h - s.h) / diag;
    if (dc > centerDelta) { centerDelta = dc; worst.center = id; }
    if (ds > sizeDelta) { sizeDelta = ds; worst.size = id; }
  }

  if (align < th.align) fails.push(`align ${round4(align)} < ${th.align}${alignFails.length ? `（${alignFails.slice(0, 3).join("；")}）` : ""}`);
  if (orderScore < th.order) fails.push(`order ${round4(orderScore)} < ${th.order}${orderFails.length ? `（${orderFails.slice(0, 3).join("，")}）` : ""}`);
  if (centerDelta > th.centerDelta) fails.push(`centerDelta ${round4(centerDelta)} > ${th.centerDelta}（${worst.center}）`);
  if (sizeDelta > th.centerDelta) fails.push(`sizeDelta ${round4(sizeDelta)} > ${th.centerDelta}（${worst.size}）`);

  // [ADR-0032] 源覆盖率：源里每个未注解的可见图形都是"最终动画不会画出来的东西"。
  // 逐条点名（tag + 源坐标），装饰应在源 SVG 标 data-decor="true" 显式豁免。
  const unannotated = scene?.meta?.source?.geometry?.unannotated ?? [];
  if (unannotated.length) {
    const named = unannotated.slice(0, 5).map((u) => `${u.tag}@${Array.isArray(u.bbox) ? u.bbox.map((v) => Math.round(v)).join(",") : "?"}`);
    fails.push(`coverage ${unannotated.length} 个源图形未注解（${named.join("；")}${unannotated.length > 5 ? "；…" : ""}；装饰标 data-decor="true"）`);
  }
  // [ADR-0036] keyframe 量出回填：只提示不判红 —— 几何是起草，量出值用于构图评审。
  // 正常态在 summary 行附 `measured:N`（见 fidelitySummary）；异常态这里不展开。
  const measured = Object.values(scene?.meta?.source?.geometry?.entities ?? {})
    .filter((g) => g?.measured === true).length;

  return {
    ok: fails.length === 0,
    align: round4(align),
    order: round4(orderScore),
    centerDelta: round4(centerDelta),
    sizeDelta: round4(sizeDelta),
    coverage: round4(unannotated.length ? 0 : 1),
    measured,
    thresholds: th,
    fails,
    stats: { entities: order.length, asserted, satisfied, pairs, unannotated: unannotated.length, measured },
  };
}

/**
 * [ADR-0031 §2.4] 最终帧保真度：sample(duration) 的帧 vs 源几何。
 * 纯函数 —— 接收调用方已采样的帧（不读时间轴层，保持布局层零上游依赖）。
 *
 * 有效盒 = state.x/y/w/h 再叠加 scale 与 rotate（绕中心，取 AABB）；
 * 可见性口径与渲染层 entityElement 一致（opacity≤1e-4 且无 flash → 不可见）；
 * connects 连线额外要求 stroke_progress≈1（draw 必须画完）。
 * 源里有、最终帧却不可见的实体 → 逐条点名（分镜契约：最终帧必须呈现完整分镜）。
 */
export function frameFidelity(scene, layout, frame) {
  const src = sourceBoxes(scene, layout);
  const eps = 1e-4;
  const boxes = {};
  const hidden = [];
  for (const id of layout.order ?? []) {
    const st = frame?.byId?.[id];
    const needed = !!(src[id] || layout.edges?.[id]);
    if (!st || (!(st.opacity > eps) && !(st.flash > eps))) {
      if (needed) hidden.push(id);
      continue;
    }
    if (!layout.boxes?.[id]) continue;
    const s = Number.isFinite(st.scale) ? st.scale : 1;
    const rad = ((Number.isFinite(st.rotate) ? st.rotate : 0) * Math.PI) / 180;
    const c = Math.abs(Math.cos(rad));
    const sn = Math.abs(Math.sin(rad));
    const w = (st.w * c + st.h * sn) * s;
    const h = (st.w * sn + st.h * c) * s;
    boxes[id] = { x: st.x + st.w / 2 - w / 2, y: st.y + st.h / 2 - h / 2, w, h };
  }
  const r = fidelity(scene, { ...layout, boxes });
  const fails = r.fails.slice();
  for (const id of hidden) fails.push(`${id} 最终帧不可见`);
  const undrawn = [];
  for (const id of Object.keys(layout.edges ?? {})) {
    const st = frame?.byId?.[id];
    if (!st || !(st.opacity > eps)) continue; // 不可见已由 hidden 报告
    if ((st.stroke_progress ?? 1) < 1 - 1e-3) undrawn.push(id);
  }
  for (const id of undrawn) fails.push(`${id} 连线未画完（stroke_progress ${round4(frame.byId[id].stroke_progress)}）`);
  return {
    ...r,
    ok: fails.length === 0,
    fails,
    mode: "final",
    stats: { ...r.stats, hidden: hidden.length, undrawn: undrawn.length },
  };
}

/** 一行反馈（沉默即正确；异常态点名，≤150 tok 量级）。
 *  [ADR-0036] keyframe 场景（有量出回填实体时）在正常态行尾附 `measured:N`：
 *  这是唯一一个让正常态输出变长的口子，理由记录在 ADR-0036 —— measured:N 是
 *  "这些几何是近似值"的定稿提示，Agent 靠它决定是否回填精确 data-bbox。 */
export function fidelitySummary(r) {
  const label = r.mode === "final" ? "final fidelity" : "fidelity";
  const measured = r.measured > 0 ? ` · measured ${r.measured}` : "";
  if (r.ok) return `${label} ok · align ${r.align} · order ${r.order}${r.coverage !== undefined ? ` · coverage ${r.coverage}` : ""}${measured}`;
  return `${label} FAIL · ${r.fails.join(" · ")}`;
}