// 确定性判定（T-036 / ADR-0023）—— **VLM 只给元素表，结论在这里算**。
//
// 为什么不用 VLM 的判断题：同一张图，"对不对"会漂；"这个字的框在哪"稳定得多。
// 所以 VLM 的输出只有**描述**（kind / text / bbox），
// 左右、上下、高矮、有没有这行字，全部变成这里的序数比较 —— 可复现、可审计。

import { normText } from "./claims.mjs";

const EPS = 0.005;

const cx = (e) => (e.bbox[0] + e.bbox[2]) / 2;
const cy = (e) => (e.bbox[1] + e.bbox[3]) / 2;
const bw = (e) => Math.max(0, e.bbox[2] - e.bbox[0]);
const bh = (e) => Math.max(0, e.bbox[3] - e.bbox[1]);
const area = (e) => bw(e) * bh(e);
const fmt = (v) => Number(v).toFixed(3);

/** 把 VLM 原始元素表清洗成可计算的形状；坏行直接丢。
 *  Qwen3-VL 的 bbox 坐标制式会漂（0..1 / 0..1000 / 图像像素），按**整表**统一换算：
 *  max≤1.2 → 已是归一化；max≤1100 → 视作 0..1000；否则视作像素坐标。 */
export function cleanElements(raw, size) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.elements) ? raw.elements : [];
  const nums = [];
  for (const el of list) {
    if (!el || !Array.isArray(el.bbox) || el.bbox.length !== 4) continue;
    for (const v of el.bbox) if (typeof v === "number" && Number.isFinite(v)) nums.push(Math.abs(v));
  }
  const max = nums.length ? Math.max(...nums) : 0;
  const W = size?.width ?? 1280, H = size?.height ?? 720;
  const mode = max <= 1.2 ? "unit" : max <= 1100 ? "grid1000" : "pixels";
  const conv = (v, axis) => {
    if (mode === "unit") return v;
    if (mode === "grid1000") return v / 1000;
    return v / (axis === "x" ? W : H);
  };
  const out = [];
  for (const el of list) {
    if (!el || typeof el !== "object") continue;
    const b = el.bbox;
    if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => typeof v === "number" && Number.isFinite(v))) continue;
    const bbox = [conv(b[0], "x"), conv(b[1], "y"), conv(b[2], "x"), conv(b[3], "y")]
      .map((v) => Math.max(0, Math.min(1, v)));
    // 细线可能被报成零宽/零高（竖直线的 x0===x1）—— 只要不是"点"就保留
    if (bbox[2] - bbox[0] < 1e-4 && bbox[3] - bbox[1] < 1e-4) continue;
    const text = typeof el.text === "string" ? el.text : "";
    const kind = text.trim() ? "text" : (typeof el.kind === "string" ? el.kind.trim().toLowerCase() : "unknown");
    out.push({ kind, text, bbox });
  }
  return out;
}

/** 解析锚点。找不到返回 null；找到多个时按"面积最小/最大"的确定性规则取一个 */
export function resolveAnchor(anchor, elements) {
  if (!anchor) return null;
  if (anchor.by === "kind") {
    const hits = elements.filter((e) => e.kind === anchor.kind);
    if (!hits.length) return null;
    // 形状优先用像素传感器的结果（确定性）；VLM 偶尔会把文字误报成圆/矩形。
    const pixelHits = hits.filter((e) => e.sensor === "pixel");
    const pool = pixelHits.length ? pixelHits : hits;
    return [...pool].sort((a, b) => area(b) - area(a))[0];
  }
  const target = normText(anchor.text);
  if (!target) return null;
  const score = [];
  for (const e of elements) {
    const t = normText(e.text);
    if (!t) continue;
    let s = -1;
    if (t === target) s = 2;
    else if (t.includes(target)) s = 1;
    else if (target.includes(t) && t.length >= 2) s = 1;
    if (s >= 0) score.push({ e, s });
  }
  if (!score.length) return null;
  score.sort((a, b) => b.s - a.s || area(a.e) - area(b.e) || cmp(cy(a.e), cy(b.e)) || cmp(cx(a.e), cx(b.e)));
  return score[0].e;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function near(a, b, tol) { return Math.abs(a - b) <= tol; }

function checkRadial(c, a, b) {
  const dx = cx(a) - cx(b);
  const dy = cy(a) - cy(b);
  const ax = Math.abs(dx), ay = Math.abs(dy);
  switch (c.angle) {
    case "N": return dy < -0.02 && ay > 2 * ax;
    case "S": return dy > 0.02 && ay > 2 * ax;
    case "E": return dx > 0.02 && ax > 2 * ay;
    case "W": return dx < -0.02 && ax > 2 * ay;
    case "NE": return dx > 0.02 && dy < -0.02 && ax > 0.5 * ay && ay > 0.5 * ax;
    case "NW": return dx < -0.02 && dy < -0.02 && ax > 0.5 * ay && ay > 0.5 * ax;
    case "SE": return dx > 0.02 && dy > 0.02 && ax > 0.5 * ay && ay > 0.5 * ax;
    case "SW": return dx < -0.02 && dy > 0.02 && ax > 0.5 * ay && ay > 0.5 * ax;
    default: return false;
  }
}

/**
 * 逐条判定。
 * @param {Array} claims buildClaims 的产出
 * @param {Array} elements cleanElements 的产出
 * @returns {{results:Array<{id:string,ok:boolean,reason:string}>, passed:number, failed:number, skipped:number}}
 */
export function evaluate(claims, elements) {
  const results = [];
  const at = (a) => resolveAnchor(a, elements);
  let passed = 0, failed = 0, skipped = 0;

  const push = (c, ok, detail) => {
    results.push({ id: c.id, kind: c.kind, ok, reason: ok ? c.reason : `${c.reason}（${detail}）` });
    if (ok) passed += 1; else failed += 1;
  };
  const missing = (c, label) => { results.push({ id: c.id, kind: c.kind, ok: false, reason: `${c.reason}（图上没找到${label}）` }); failed += 1; };

  for (const c of claims) {
    switch (c.kind) {
      case "text_present": {
        const a = at(c.anchor);
        if (!a) missing(c, `文字「${c.anchor.text}」`);
        else push(c, true, "");
        break;
      }
      case "shape_present": {
        const a = at(c.anchor);
        if (!a) missing(c, `可辨识的 ${c.anchor.kind} 形状`);
        else push(c, true, "");
        break;
      }
      case "shape_aspect": {
        const a = at(c.anchor);
        if (!a) { missing(c, "line 形状"); break; }
        const r = bw(a) / Math.max(bh(a), 1e-6);
        const ok = c.axis === "vertical" ? r < 0.35 : r > 3;
        push(c, ok, `实测 宽/高=${fmt(r)}`);
        break;
      }
      case "relative": {
        const a = at(c.a), b = at(c.b);
        if (!a) { missing(c, "主体"); break; }
        if (!b) { missing(c, "参照物"); break; }
        let ok = false, d = "";
        if (c.direction === "left") { ok = cx(a) < cx(b) - EPS; d = `主体 cx=${fmt(cx(a))} 参照 cx=${fmt(cx(b))}`; }
        if (c.direction === "right") { ok = cx(a) > cx(b) + EPS; d = `主体 cx=${fmt(cx(a))} 参照 cx=${fmt(cx(b))}`; }
        if (c.direction === "above") { ok = cy(a) < cy(b) - EPS; d = `主体 cy=${fmt(cy(a))} 参照 cy=${fmt(cy(b))}`; }
        if (c.direction === "below") { ok = cy(a) > cy(b) + EPS; d = `主体 cy=${fmt(cy(a))} 参照 cy=${fmt(cy(b))}`; }
        push(c, ok, d);
        break;
      }
      case "aligned": {
        const a = at(c.a), b = at(c.b);
        if (!a) { missing(c, "主体"); break; }
        if (!b) { missing(c, "参照物"); break; }
        const bothText = c.a.by === "text" && c.b.by === "text";
        const tol = bothText ? 0.035 : c.edge.startsWith("center_") ? 0.05 : 0.02;
        let ok = false, d = "";
        if (c.edge === "left") { ok = near(a.bbox[0], b.bbox[0], tol); d = `x0 ${fmt(a.bbox[0])} vs ${fmt(b.bbox[0])}`; }
        if (c.edge === "right") { ok = near(a.bbox[2], b.bbox[2], tol); d = `x1 ${fmt(a.bbox[2])} vs ${fmt(b.bbox[2])}`; }
        if (c.edge === "top") { ok = near(a.bbox[1], b.bbox[1], tol); d = `y0 ${fmt(a.bbox[1])} vs ${fmt(b.bbox[1])}`; }
        if (c.edge === "bottom") { ok = near(a.bbox[3], b.bbox[3], tol); d = `y1 ${fmt(a.bbox[3])} vs ${fmt(b.bbox[3])}`; }
        if (c.edge === "center_x") { ok = near(cx(a), cx(b), tol); d = `cx ${fmt(cx(a))} vs ${fmt(cx(b))}`; }
        if (c.edge === "center_y") { ok = near(cy(a), cy(b), tol); d = `cy ${fmt(cy(a))} vs ${fmt(cy(b))}`; }
        push(c, ok, `${d}，容差 ${tol}`);
        break;
      }
      case "centered_region": {
        const a = at(c.a);
        if (!a) { missing(c, "主体"); break; }
        const rx = (c.rect.x0 + c.rect.x1) / 2, ry = (c.rect.y0 + c.rect.y1) / 2;
        const tol = 0.08;
        const okX = near(cx(a), rx, tol), okY = near(cy(a), ry, tol);
        const ok = c.axis === "x" ? okX : c.axis === "y" ? okY : okX && okY;
        push(c, ok, `中心 (${fmt(cx(a))},${fmt(cy(a))}) 应接近 (${fmt(rx)},${fmt(ry)})`);
        break;
      }
      case "centered_on": {
        const a = at(c.a), b = at(c.b);
        if (!a) { missing(c, "主体"); break; }
        if (!b) { missing(c, "参照物"); break; }
        const tol = 0.05;
        const okX = near(cx(a), cx(b), tol), okY = near(cy(a), cy(b), tol);
        const ok = c.axis === "x" ? okX : c.axis === "y" ? okY : okX && okY;
        push(c, ok, `中心 (${fmt(cx(a))},${fmt(cy(a))}) vs (${fmt(cx(b))},${fmt(cy(b))})`);
        break;
      }
      case "radial": {
        const a = at(c.a), b = at(c.b);
        if (!a) { missing(c, "主体"); break; }
        if (!b) { missing(c, "参照物"); break; }
        push(c, checkRadial(c, a, b), `相对位置 Δ=(${fmt(cx(a) - cx(b))},${fmt(cy(a) - cy(b))})`);
        break;
      }
      case "group_order": {
        const els = c.anchors.map(at);
        const miss = els.findIndex((e) => !e);
        if (miss >= 0) { missing(c, `第 ${miss + 1} 个成员`); break; }
        const axis = c.axis === "y" ? "y" : "x";
        const centers = els.map((e) => (axis === "y" ? cy(e) : cx(e)));
        let ordered = true;
        for (let i = 1; i < centers.length; i++) if (centers[i] <= centers[i - 1] + 0.002) ordered = false;
        const gaps = centers.slice(1).map((v, i) => v - centers[i]);
        const even = gaps.length < 2 || Math.max(...gaps) <= 2.2 * Math.max(1e-6, Math.min(...gaps));
        push(c, ordered && even, `实测中心 ${centers.map(fmt).join(" / ")}${ordered ? "" : "（顺序不对）"}${even ? "" : "（间距不均）"}`);
        break;
      }
      case "group_set": {
        const hits = elements.filter((e) => e.kind === c.shapeKind);
        if (hits.length < c.count) { missing(c, `${c.count} 个 ${c.shapeKind}（只看到 ${hits.length} 个）`); break; }
        const axis = c.axis === "y" ? "y" : "x";
        const centers = hits.map((e) => (axis === "y" ? cy(e) : cx(e))).sort((a, b) => a - b);
        const span = centers[centers.length - 1] - centers[0];
        const gaps = centers.slice(1).map((v, i) => v - centers[i]);
        const even = gaps.length < 2 || Math.max(...gaps) <= 2.2 * Math.max(1e-6, Math.min(...gaps));
        push(c, span > 0.02 * (c.count - 1) && even, `看到 ${hits.length} 个，跨度 ${fmt(span)}${even ? "" : "，间距不均"}`);
        break;
      }
      case "inside_region": {
        const els = c.anchors.map(at);
        const miss = els.findIndex((e) => !e);
        if (miss >= 0) { missing(c, `第 ${miss + 1} 个成员`); break; }
        const bad = els.find((e) => cx(e) < c.rect.x0 - 0.01 || cx(e) > c.rect.x1 + 0.01 || cy(e) < c.rect.y0 - 0.01 || cy(e) > c.rect.y1 + 0.01);
        push(c, !bad, bad ? `成员中心 (${fmt(cx(bad))},${fmt(cy(bad))}) 落在 [${fmt(c.rect.x0)},${fmt(c.rect.y0)}]-[${fmt(c.rect.x1)},${fmt(c.rect.y1)}] 外` : `都在 [${fmt(c.rect.x0)},${fmt(c.rect.y0)}]-[${fmt(c.rect.x1)},${fmt(c.rect.y1)}] 内`);
        break;
      }
      case "inside": {
        const a = at(c.a), b = at(c.b);
        if (!a) { missing(c, "主体"); break; }
        if (!b) { missing(c, "容器"); break; }
        const tol = 0.02;
        const ok = a.bbox[0] >= b.bbox[0] - tol && a.bbox[1] >= b.bbox[1] - tol && a.bbox[2] <= b.bbox[2] + tol && a.bbox[3] <= b.bbox[3] + tol;
        push(c, ok, `主体框 [${a.bbox.map(fmt).join(",")}] vs 容器 [${b.bbox.map(fmt).join(",")}]`);
        break;
      }
      case "size_equal": {
        const a = at(c.a), b = at(c.b);
        if (!a) { missing(c, "主体"); break; }
        if (!b) { missing(c, "参照物"); break; }
        const ratio = (x, y) => (Math.max(x, y) / Math.max(1e-6, Math.min(x, y)));
        const rw = ratio(bw(a), bw(b)), rh = ratio(bh(a), bh(b));
        const ok = c.dimension === "width" ? rw <= 1.4 : c.dimension === "height" ? rh <= 1.4 : rw <= 1.4 && rh <= 1.4;
        push(c, ok, `宽比 ${fmt(rw)} 高比 ${fmt(rh)}（容差 1.4×）`);
        break;
      }
      default:
        skipped += 1;
    }
  }
  return { results, passed, failed, skipped };
}
