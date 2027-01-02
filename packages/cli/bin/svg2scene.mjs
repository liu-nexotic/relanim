#!/usr/bin/env node
// [ADR-0029] svg2scene —— 手写 SVG 概念图 → relanim 场景（约定驱动）。
//
// 用法：
//   node packages/cli/bin/svg2scene.mjs <input.svg> [--out <dir>]
//       [--mode declarative|storyboard|keyframe] [--check] [--force]
//
// 三种模式：
//   declarative（缺省，ADR-0029）：只映射 data-* 声明，几何属性一律忽略，布局由求解器决定。
//   storyboard（ADR-0030/0031，L4-A）：手绘分镜是**几何事实源** —— 解析 viewBox /
//     嵌套 transform / 形状 bbox / 文字精确 bbox（data-bbox，不做近似）/ connects 源折线，
//     写进 meta.source.geometry（实体层仍零坐标），布局走 pinned 分支。
//   keyframe（ADR-0036，T-050）：storyboard 的摄取规则 + **起草姿态** ——
//     meta.layout.mode="keyframe"、meta.layout.seed="keyframe"；文字缺 data-bbox 时
//     引擎按实体固有尺寸量出近似 bbox 回填（标 measured:true，fidelity 报告点名 measured:N；
//     这是对 ADR-0030 §2.3"不做近似"的 keyframe 模式内豁免）；并生成**带丰富默认动效**
//     的起步时间轴（§4.2：enter 分层 + stagger + draws + emphasize）。
//     几何是"起草"不是"长期契约"：定稿以关键帧目检为准，之后可转 declarative 微调。
//
// 约定（写在 SVG 元素的 data-* 属性里）：
//
//   <svg data-canvas="16:9" data-theme="neon-night" data-title="示例">
//     <rect data-ent="soc" data-type="badge" data-text="MT7988A"
//           data-tone="primary" data-region="left" data-tags="chip,primary"
//           data-style='{"font_size":"lg"}' data-content='{}'/>
//     <g data-rel='{"primitive":"relative_to","subject":"soc","target":"title",
//                   "params":{"direction":"below","gap":"xl"}}'/>
//   </svg>
//
// 输出：<out>/scene.json + <out>/timeline.json（storyboard 另写 source.geometry.json）。
// 缺 data-ent 的图形视为纯装饰，忽略。
//
// 退出码：0 = 成功；1 = 注解/几何错误（--check 时 1 = source drift）；2 = 用法错误。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve, basename } from "node:path";
import { FONT_TOKENS, canvasSize, entitySize } from "../../layout/index.mjs";

const FONT_TOKEN_LIST = Object.entries(FONT_TOKENS);
function quantizeFontSize(px) {
  let best = "md";
  let bestDiff = Infinity;
  for (const [tok, val] of FONT_TOKEN_LIST) {
    const d = Math.abs(px - val);
    if (d < bestDiff) { bestDiff = d; best = tok; }
  }
  return best;
}

const ENTITY_TYPES = new Set(["text", "rect", "circle", "polygon", "line", "arrow", "image", "icon", "badge", "progress", "chart", "group"]);
const TAG_TO_TYPE = { text: "text", rect: "rect", circle: "circle", ellipse: "circle", polygon: "polygon", line: "line", image: "image" };

const XML_ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s) =>
  s.replace(/&(amp|lt|gt|quot|apos);/g, (_m, k) => XML_ENT[k]).replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)));

function parseAttrs(text) {
  const out = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(text))) out[m[1]] = unescapeXml(m[2] ?? m[3] ?? "");
  return out;
}

/** 扫出所有带 data-ent / data-rel 的元素（按文档顺序）。
 *  [ADR-0030] storyboard 需要祖先 transform：这里做轻量树扫描（栈式），
 *  每个命中元素带上祖先矩阵链；declarative 模式忽略 matrix 字段，行为不变。
 *  [ADR-0032] collectUnannotated：同时收集未注解的可见图形（源覆盖率检查用）。 */
const UNANNOTATED_TAGS = new Set(["rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text", "image"]);

function sanitizePreserveSvg(raw) {
  return String(raw ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+data-[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .trim();
}

function scanElements(svg, { collectUnannotated = false } = {}) {
  const els = [];
  const unannotated = [];
  const stack = []; // { tag, matrix }
  const clean = svg.replace(/<!--[\s\S]*?-->/g, "");
  const re = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[^>]*?)?)(\/?)>/g;
  let m;
  /** 子元素位置线索（[ADR-0036] keyframe 量出回填用）。结构：
   *  { shape:[minX,minY] —— 形状子元素的顶边（最终用户坐标）；
   *    text:{x,y,anchor} —— 首个文字子元素的锚点（x=起点/中心，y=基线）。} */
  const SHAPE_TAGS = new Set(["rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "image"]);
  const childHints = new Map(); // entId → { shape, text }
  const recordHint = (entId, tag, attrs, matrix) => {
    const h = childHints.get(entId) ?? { shape: null, text: null };
    if (tag === "text") {
      if (!h.text) {
        const x = Number(attrs.x), y = Number(attrs.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          h.text = { x, y, anchor: attrs["text-anchor"] === "middle" ? "middle" : "start" };
        }
      }
    } else if (SHAPE_TAGS.has(tag)) {
      let bb = null;
      if (tag === "path") {
        const segs = parsePath(attrs.d);
        if (segs) bb = pathBbox(segs);
      } else {
        bb = shapeBbox(tag, attrs);
      }
      if (bb) {
        if (matrix) bb = transformBbox(bb, matrix);
        // [T-052] 完整 bbox（不只顶边）：keyframe 回填直接用形状的 w/h，
        // 手绘尺寸不再被 entitySize 估值覆盖。多形状取并集（确定性：
        // 按文档序扫描，min/max 合成）。
        h.shape = h.shape
          ? [Math.min(h.shape[0], bb[0]), Math.min(h.shape[1], bb[1]),
             Math.max(h.shape[0] + h.shape[2], bb[0] + bb[2]) - Math.min(h.shape[0], bb[0]),
             Math.max(h.shape[1] + h.shape[3], bb[1] + bb[3]) - Math.min(h.shape[1], bb[1])]
          : [bb[0], bb[1], bb[2], bb[3]];
      }
    }
    childHints.set(entId, h);
  };
  while ((m = re.exec(clean))) {
    const [, closing, rawTag, attrText, selfClose] = m;
    const tag = rawTag.toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          if (stack[i].preserveTarget && stack[i].innerStart !== undefined) {
            const inner = sanitizePreserveSvg(clean.slice(stack[i].innerStart, m.index));
            const mat = stack[i].preserveTarget.matrix;
            stack[i].preserveTarget.preserveSvg = mat && inner
              ? `<g transform="matrix(${mat.join(" ")})">${inner}</g>`
              : inner;
          }
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const parent = stack.length ? stack[stack.length - 1].matrix : null;
    if (tag === "svg" || tag === "defs" || tag === "style" || tag === "metadata" || tag === "title" || tag === "desc") {
      if (!selfClose && tag !== "svg") stack.push({ tag, matrix: parent });
      continue;
    }
    const attrs = parseAttrs(attrText ?? "");
    const own = attrs.transform ? parseTransform(attrs.transform) : null;
    const matrix = own ? (parent ? mulMat(parent, own) : own) : parent;
    let preserveTarget = null;
    if ("data-ent" in attrs || "data-rel" in attrs || "data-region-def" in attrs) {
      const rec = { tag, attrs, matrix, badTransform: attrs.transform !== undefined && own === null };
      if ("data-ent" in attrs && attrs["data-preserve"] === "true" && !selfClose) {
        preserveTarget = rec;
      }
      els.push(rec);
    } else if (collectUnannotated && UNANNOTATED_TAGS.has(tag) && !stack.some((s) => s.annotated)) {
      // 祖先带 data-ent 的内部视觉内容不算未覆盖（ADR-0029：实体内部随意）
      unannotated.push({ tag, attrs, matrix });
    }
    // 子元素线索：挂在最近的 data-ent 祖先上（keyframe 量出回填的定位用）
    const ownerEnt = [...stack].reverse().find((s) => s.entId)?.entId;
    if (ownerEnt && (SHAPE_TAGS.has(tag) || tag === "text")) recordHint(ownerEnt, tag, attrs, matrix);
    if (!selfClose) stack.push({
      tag, matrix,
      annotated: "data-ent" in attrs || stack.some((s) => s.annotated),
      entId: attrs["data-ent"] ?? (stack.length ? stack[stack.length - 1].entId : undefined),
      preserveTarget,
      innerStart: preserveTarget ? m.index + m[0].length : undefined,
    });
  }
  return { els, unannotated, childHints };
}

const parseJsonAttr = (value, where) => {
  try {
    const parsed = JSON.parse(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("必须是 JSON 对象");
    return parsed;
  } catch (e) {
    throw new Error(`${where}: ${e.message}`);
  }
};

/* --- [ADR-0030] storyboard 几何（精确；不做文字近似） --------------- */
const NUM_RE = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
const numbers = (s) => (String(s ?? "").match(NUM_RE) ?? []).map(Number);

function parseBbox(value, where, errors) {
  const n = numbers(value);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x)) || n[2] < 0 || n[3] < 0) {
    errors.push(`${where}: data-bbox 必须是 "x y w h"（w/h ≥ 0）`);
    return null;
  }
  return n;
}

function shapeBbox(tag, attrs) {
  const n = (k, d = NaN) => (attrs[k] === undefined ? d : Number(attrs[k]));
  if (tag === "rect") {
    const x = n("x", 0), y = n("y", 0), w = n("width"), h = n("height");
    return Number.isFinite(w) && Number.isFinite(h) && w >= 0 && h >= 0 ? [x, y, w, h] : null;
  }
  if (tag === "circle") {
    const cx = n("cx", 0), cy = n("cy", 0), r = n("r");
    return Number.isFinite(r) && r >= 0 ? [cx - r, cy - r, 2 * r, 2 * r] : null;
  }
  if (tag === "ellipse") {
    const cx = n("cx", 0), cy = n("cy", 0), rx = n("rx"), ry = n("ry");
    return Number.isFinite(rx) && Number.isFinite(ry) && rx >= 0 && ry >= 0 ? [cx - rx, cy - ry, 2 * rx, 2 * ry] : null;
  }
  if (tag === "line") {
    const x1 = n("x1", 0), y1 = n("y1", 0), x2 = n("x2", 0), y2 = n("y2", 0);
    return [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
  }
  if (tag === "polygon" || tag === "polyline") {
    const p = numbers(attrs.points);
    if (p.length < 4 || p.length % 2 !== 0) return null;
    const xs = p.filter((_, i) => i % 2 === 0);
    const ys = p.filter((_, i) => i % 2 === 1);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  }
  if (tag === "image") {
    const x = n("x", 0), y = n("y", 0), w = n("width"), h = n("height");
    return Number.isFinite(w) && Number.isFinite(h) && w >= 0 && h >= 0 ? [x, y, w, h] : null;
  }
  return null;
}

/* --- path：精确 bbox（曲线用控制点包络会偏大 → 采样求值）与折线提取 --- */

/** 解析 path d 为绝对坐标段序列。不支持的指令（A 等）返回 null → 显式报错。 */
function parsePath(d) {
  const tokens = String(d ?? "").match(/[MmLlHhVvCcSsQqTtZzAa]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens || !tokens.length) return null;
  const segs = [];
  let i = 0;
  let cmd = null;
  let cx = 0, cy = 0;      // 当前点
  let sx = 0, sy = 0;      // 子路径起点
  let prevC = null;        // 上一段三次控制点（S 反射用）
  let prevQ = null;        // 上一段二次控制点（T 反射用）
  const num = () => {
    const t = tokens[i++];
    const v = Number(t);
    if (!Number.isFinite(v)) throw new Error("path 数值非法");
    return v;
  };
  const isCmd = (t) => /^[A-Za-z]$/.test(t);
  try {
    while (i < tokens.length) {
      if (isCmd(tokens[i])) cmd = tokens[i++];
      if (!cmd) return null;
      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();
      const ox = rel ? cx : 0, oy = rel ? cy : 0;
      if (C === "M") {
        cx = num() + ox; cy = num() + oy;
        sx = cx; sy = cy;
        segs.push({ c: "M", p: [cx, cy] });
        cmd = rel ? "l" : "L"; // 后续隐含 lineto
        prevC = prevQ = null;
      } else if (C === "L") {
        cx = num() + ox; cy = num() + oy;
        segs.push({ c: "L", p: [cx, cy] });
        prevC = prevQ = null;
      } else if (C === "H") {
        cx = num() + ox;
        segs.push({ c: "L", p: [cx, cy] });
        prevC = prevQ = null;
      } else if (C === "V") {
        cy = num() + oy;
        segs.push({ c: "L", p: [cx, cy] });
        prevC = prevQ = null;
      } else if (C === "C") {
        const x1 = num() + ox, y1 = num() + oy, x2 = num() + ox, y2 = num() + oy;
        cx = num() + ox; cy = num() + oy;
        segs.push({ c: "C", p: [x1, y1, x2, y2, cx, cy] });
        prevC = [x2, y2]; prevQ = null;
      } else if (C === "S") {
        const x2 = num() + ox, y2 = num() + oy;
        cx = num() + ox; cy = num() + oy;
        const from = lastEnd(segs);
        const x1 = prevC ? 2 * from[0] - prevC[0] : from[0];
        const y1 = prevC ? 2 * from[1] - prevC[1] : from[1];
        segs.push({ c: "C", p: [x1, y1, x2, y2, cx, cy] });
        prevC = [x2, y2]; prevQ = null;
      } else if (C === "Q") {
        const x1 = num() + ox, y1 = num() + oy;
        cx = num() + ox; cy = num() + oy;
        segs.push({ c: "Q", p: [x1, y1, cx, cy] });
        prevQ = [x1, y1]; prevC = null;
      } else if (C === "T") {
        cx = num() + ox; cy = num() + oy;
        const from = lastEnd(segs);
        const x1 = prevQ ? 2 * from[0] - prevQ[0] : from[0];
        const y1 = prevQ ? 2 * from[1] - prevQ[1] : from[1];
        segs.push({ c: "Q", p: [x1, y1, cx, cy] });
        prevQ = [x1, y1]; prevC = null;
      } else if (C === "Z") {
        cx = sx; cy = sy;
        segs.push({ c: "Z", p: [sx, sy] });
        prevC = prevQ = null;
      } else {
        return null; // A（椭圆弧）等：显式不支持，要求 data-bbox
      }
    }
  } catch {
    return null;
  }
  return segs.length ? segs : null;
}

function lastEnd(segs) {
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    if (s.c === "M" || s.c === "L" || s.c === "Z") return s.p;
    if (s.c === "C") return [s.p[4], s.p[5]];
    if (s.c === "Q") return [s.p[2], s.p[3]];
  }
  return [0, 0];
}

/** 段上求值（t∈[0,1]） */
function evalSeg(from, s, t) {
  if (s.c === "L" || s.c === "M" || s.c === "Z") {
    return [from[0] + (s.p[0] - from[0]) * t, from[1] + (s.p[1] - from[1]) * t];
  }
  const u = 1 - t;
  if (s.c === "C") {
    const [x1, y1, x2, y2, x3, y3] = s.p;
    return [
      u * u * u * from[0] + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
      u * u * u * from[1] + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
    ];
  }
  const [x1, y1, x2, y2] = s.p;
  return [
    u * u * from[0] + 2 * u * t * x1 + t * t * x2,
    u * u * from[1] + 2 * u * t * y1 + t * t * y2,
  ];
}

/** path 的精确 bbox：直线段取端点，曲线段按 64 步采样（确定性；误差 < 0.1px 量级）。 */
function pathBbox(segs) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let from = [0, 0];
  const add = (x, y) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const s of segs) {
    if (s.c === "M") { from = s.p; add(from[0], from[1]); continue; }
    if (s.c === "L" || s.c === "Z") { add(s.p[0], s.p[1]); from = s.p; continue; }
    const STEPS = 64;
    for (let k = 0; k <= STEPS; k++) {
      const [x, y] = evalSeg(from, s, k / STEPS);
      add(x, y);
    }
    from = lastEnd([s]);
  }
  if (!Number.isFinite(minX)) return null;
  return [minX, minY, maxX - minX, maxY - minY];
}

/** path → 折线点列（connects 源 wire 用；曲线采样 16 步）。 */
function pathPoints(segs) {
  const pts = [];
  let from = [0, 0];
  const push = (p) => {
    const q = pts[pts.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) pts.push([p[0], p[1]]);
  };
  for (const s of segs) {
    if (s.c === "M") { from = s.p; push(from); continue; }
    if (s.c === "L" || s.c === "Z") { push(s.p); from = s.p; continue; }
    const STEPS = 16;
    for (let k = 1; k <= STEPS; k++) push(evalSeg(from, s, k / STEPS));
    from = lastEnd([s]);
  }
  return pts;
}

function mulMat(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function parseTransform(value) {
  let m = [1, 0, 0, 1, 0, 0];
  let found = false;
  const re = /([A-Za-z]+)\s*\(([^)]*)\)/g;
  let match;
  while ((match = re.exec(value))) {
    const fn = match[1].toLowerCase();
    const p = numbers(match[2]);
    let t;
    if (fn === "translate") t = [1, 0, 0, 1, p[0] ?? 0, p[1] ?? 0];
    else if (fn === "scale") t = [p[0] ?? 1, 0, 0, p[1] ?? p[0] ?? 1, 0, 0];
    else if (fn === "rotate") {
      const a = ((p[0] ?? 0) * Math.PI) / 180;
      const c = Math.cos(a), s = Math.sin(a);
      const cx = p[1] ?? 0, cy = p[2] ?? 0;
      t = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
    } else if (fn === "matrix" && p.length >= 6) t = p.slice(0, 6);
    else return null;
    m = mulMat(m, t);
    found = true;
  }
  return found ? m : null;
}

function transformBbox(bbox, m) {
  const [x, y, w, h] = bbox;
  const pts = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]
    .map(([px, py]) => [m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
}

const applyPoint = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

/** 形状/路径的局部折线点列（wire 提取用；不含 transform） */
function shapePoints(tag, attrs) {
  const n = (k, d = 0) => (attrs[k] === undefined ? d : Number(attrs[k]));
  if (tag === "line") return [[n("x1"), n("y1")], [n("x2"), n("y2")]];
  if (tag === "polyline" || tag === "polygon") {
    const p = numbers(attrs.points);
    if (p.length < 4 || p.length % 2 !== 0) return null;
    const pts = [];
    for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
    return pts;
  }
  if (tag === "path") {
    const segs = parsePath(attrs.d);
    return segs ? pathPoints(segs) : null;
  }
  return null;
}

const aspectOf = (v) => {
  const [a, b] = String(v ?? "16:9").split(":").map(Number);
  return a > 0 && b > 0 ? a / b : 16 / 9;
};

/**
 * @param {string} svgText
 * @returns {{scene: object, timeline: object, errors: string[]}}
 */
export function svg2scene(svgText, opts = {}) {
  const mode = opts.mode === "storyboard" || opts.mode === "keyframe" ? opts.mode : "declarative";
  // keyframe 与 storyboard 共用同一套摄取规则（ADR-0036）：几何精确解析 + unannotated 收集；
  // 差异只在**输出姿态**（meta.layout / 文字 bbox 豁免 / 起步时间轴）。
  const geometric = mode !== "declarative";
  const sourcePath = opts.sourcePath ?? null;
  const errors = [];
  const rootAttrs = (/<svg\b((?:\s+[^>]*?)?)>/i.exec(svgText) ?? [])[1] ?? "";
  const root = parseAttrs(rootAttrs);
  const canvas = root["data-canvas"] ?? "16:9";
  const theme = root["data-theme"];
  const title = root["data-title"];
  const viewBoxNums = numbers(root.viewBox);
  const viewBox = viewBoxNums.length === 4 && viewBoxNums[2] > 0 && viewBoxNums[3] > 0
    ? [viewBoxNums[2], viewBoxNums[3]]
    : null;
  const vbMin = viewBox ? [viewBoxNums[0], viewBoxNums[1]] : [0, 0];
  if (geometric) {
    const label = mode;
    if (!viewBox) errors.push(`${label}: 源 SVG 缺少 viewBox（无法精确归一化）`);
    else if (Math.abs(aspectOf(canvas) - viewBox[0] / viewBox[1]) > 1e-3) {
      errors.push(`${label}: viewBox ${viewBox[0]}x${viewBox[1]} 与 canvas ${canvas} 比例不一致`);
    }
  }

  const entities = [];
  const relations = [];
  const seen = new Set();
  const preserveById = new Map();
  const regions = {};
  const geom = new Map();

  const scan = scanElements(svgText, { collectUnannotated: geometric });
  const childHints = scan.childHints ?? new Map();
  for (const { tag, attrs, matrix, badTransform, preserveSvg } of scan.els) {
    const where = `${tag}${attrs["data-ent"] ? `#${attrs["data-ent"]}` : ""}`;

    if (attrs["data-region-def"]) {
      let defs;
      try { defs = JSON.parse(attrs["data-region-def"]); } catch (e) { errors.push(`${where}: data-region-def 不是合法 JSON：${e.message}`); continue; }
      if (!defs || typeof defs !== "object" || Array.isArray(defs)) { errors.push(`${where}: data-region-def 必须是 {区域名: 定义} 对象`); continue; }
      for (const [name, def] of Object.entries(defs)) {
        if (!/^[a-z][a-z0-9_-]*$/.test(name)) { errors.push(`${where}: 区域名非法「${name}」`); continue; }
        if (!def || typeof def !== "object" || Array.isArray(def) || !def.anchor) { errors.push(`${where}: 区域「${name}」缺少 anchor`); continue; }
        regions[name] = def;
      }
    }

    if (attrs["data-ent"]) {
      const id = attrs["data-ent"];
      if (!/^[a-z][a-z0-9_-]*$/.test(id)) { errors.push(`${where}: 实体 id 必须匹配 ^[a-z][a-z0-9_-]*$`); continue; }
      if (seen.has(id)) { errors.push(`${where}: 实体 id 重复`); continue; }
      seen.add(id);

      const type = attrs["data-type"] ?? TAG_TO_TYPE[tag] ?? "rect";
      if (!ENTITY_TYPES.has(type)) { errors.push(`${where}: 未知实体类型「${type}」`); continue; }

      let style = {};
      let content = {};
      if (attrs["data-style"]) style = parseJsonAttr(attrs["data-style"], `${where} data-style`);
      if (attrs["data-content"]) content = parseJsonAttr(attrs["data-content"], `${where} data-content`);

      const text = attrs["data-text"];
      if ((type === "text" || type === "badge") && text === undefined) errors.push(`${where}: ${type} 需要 data-text`);
      if (text !== undefined) content = { ...content, text };
      if (attrs["data-subtitle"]) content = { ...content, subtitle: attrs["data-subtitle"] };
      if (attrs["data-lines"]) {
        const rawLines = attrs["data-lines"].trim();
        content = {
          ...content,
          lines: rawLines.startsWith("[") ? JSON.parse(rawLines) : rawLines.split("|").map((s) => s.trim()).filter(Boolean),
        };
      }
      if (attrs["data-tag"]) content = { ...content, tag: attrs["data-tag"] };
      if (attrs["data-icon"]) content = { ...content, icon: attrs["data-icon"] };
      if (attrs["data-tone"]) content = { ...content, tone: attrs["data-tone"] };
      if (attrs["data-src"]) content = { ...content, src: attrs["data-src"] };
      if (attrs["data-orientation"]) content = { ...content, orientation: attrs["data-orientation"] };
      if (attrs["data-thickness"]) content = { ...content, thickness: attrs["data-thickness"] };
      if (attrs["data-dashed"] === "true") content = { ...content, dashed: true };
      if (attrs["data-label"]) content = { ...content, label: attrs["data-label"] };
      if (attrs["data-head"]) content = { ...content, head: attrs["data-head"] };
      if (attrs["data-children"]) content = { ...content, children: attrs["data-children"].split(",").map((s) => s.trim()).filter(Boolean) };
      if (attrs["data-fit"]) content = { ...content, fit: attrs["data-fit"] };

      if (attrs["data-variant"]) style = { ...style, variant: attrs["data-variant"] };
      if (attrs["data-valign"]) style = { ...style, valign: attrs["data-valign"] };
      if (attrs["data-stroke"]) style = { ...style, stroke: attrs["data-stroke"] };
      if (attrs["data-radius"]) style = { ...style, radius: attrs["data-radius"] };
      if (attrs["data-elevation"]) style = { ...style, elevation: attrs["data-elevation"] };
      if (attrs["data-weight"]) style = { ...style, weight: attrs["data-weight"] };
      if (attrs["data-align"]) style = { ...style, align: attrs["data-align"] };
      if (attrs["data-font-size"]) style = { ...style, font_size: attrs["data-font-size"] };
      else if (mode === "storyboard" && !style.font_size && attrs["font-size"] && viewBox) {
        const rawFs = Number(String(attrs["font-size"]).replace(/px$/i, ""));
        if (Number.isFinite(rawFs) && rawFs > 0) {
          const ch = canvasSize(canvas).h;
          style = { ...style, font_size: quantizeFontSize(rawFs * (ch / viewBox[1])) };
        }
      }

      const ent = { id, type, content };
      if (preserveSvg) preserveById.set(id, preserveSvg);
      if (Object.keys(style).length) ent.style = style;
      if (attrs["data-region"]) ent.region = attrs["data-region"];
      if (attrs["data-tags"]) ent.tags = attrs["data-tags"].split(",").map((s) => s.trim()).filter(Boolean);
      if (attrs["data-hidden"] === "true") ent.hidden = true;
      // [ADR-0036] keyframe 强调目标：data-focus="true" → entities[].focus。
      // 至多 1 个：多个声明取**声明序第一个**（起步轨只安排一次 emphasize，见计划 §4.2）。
      if (attrs["data-focus"] === "true" && !entities.some((x) => x.focus === true)) ent.focus = true;
      entities.push(ent);

      if (geometric) {
        const where = `${tag}#${id}`;
        let bbox = null;
        let bboxSource = null;
        let measured = false;
        let wire = null;
        if (attrs["data-bbox"] !== undefined) {
          // data-bbox 是**最终用户坐标**（含全部 transform 的结果），不再叠加矩阵
          bbox = parseBbox(attrs["data-bbox"], where, errors);
          bboxSource = "data-bbox";
        } else if (badTransform) {
          errors.push(`${where}: transform 不支持（skew 等；给 data-bbox）`);
        } else {
          if (tag === "path") {
            const segs = parsePath(attrs.d);
            if (!segs) {
              errors.push(`${where}: path 含不支持的指令（A 弧等；给 data-bbox）`);
            } else {
              bbox = pathBbox(segs);
              bboxSource = "path";
              wire = pathPoints(segs);
            }
          } else {
            bbox = shapeBbox(tag, attrs);
            if (bbox) {
              bboxSource = "shape";
              wire = shapePoints(tag, attrs);
            }
          }
          if (bbox && matrix) bbox = transformBbox(bbox, matrix);
          if (wire && matrix) wire = wire.map((p) => applyPoint(matrix, p));
        }
        // connects 源折线：data-wire="x1,y1 x2,y2 …" 显式优先（最终用户坐标）
        if (attrs["data-wire"] !== undefined) {
          const p = numbers(attrs["data-wire"]);
          if (p.length >= 4 && p.length % 2 === 0) {
            wire = [];
            for (let i = 0; i < p.length; i += 2) wire.push([p[i], p[i + 1]]);
          } else {
            errors.push(`${where}: data-wire 必须是偶数个数值（≥2 个点）`);
          }
        }
        if (bbox && viewBox) bbox = [bbox[0] - vbMin[0], bbox[1] - vbMin[1], bbox[2], bbox[3]];
        if (wire && viewBox) wire = wire.map(([x, y]) => [x - vbMin[0], y - vbMin[1]]);
        geom.set(id, { bbox, bboxSource, tag, wire, measured, attrs, matrix, childHints: childHints.get(id) ?? null });
      }
    }

    if (attrs["data-rel"]) {
      if (entities.length === 0 && !/[{"\[]/.test(attrs["data-rel"])) {
        // 容错：允许关系元素出现在实体之前（下面统一校验引用）
      }
      let rel;
      try { rel = JSON.parse(attrs["data-rel"]); } catch (e) { errors.push(`${where}: data-rel 不是合法 JSON：${e.message}`); continue; }
      if (!rel || typeof rel !== "object" || Array.isArray(rel)) { errors.push(`${where}: data-rel 必须是 JSON 对象`); continue; }
      relations.push(rel);
    }
  }

  if (entities.length === 0) errors.push("没有找到任何 data-ent 实体");
  if (entities.length > 24) errors.push(`实体数 ${entities.length} 超过上限 24`);

  // 引用完整性：subject / subjects / target 必须指向已声明实体
  const ids = new Set(entities.map((e) => e.id));
  relations.forEach((rel, i) => {
    const where = `relations[${i}]${rel.id ? `(${rel.id})` : ""}`;
    if (!rel.primitive) { errors.push(`${where}: 缺少 primitive`); return; }
    if (rel.subject && !ids.has(rel.subject)) errors.push(`${where}: subject 悬空「${rel.subject}」`);
    if (rel.target && !ids.has(rel.target)) errors.push(`${where}: target 悬空「${rel.target}」`);
    if (Array.isArray(rel.subjects)) for (const s of rel.subjects) if (!ids.has(s)) errors.push(`${where}: subjects 悬空「${s}」`);
    if (rel.primitive === "connects") {
      for (const key of ["from", "to"]) {
        const v = rel.params?.[key];
        const id = typeof v === "string" ? v.split(":")[0] : "";
        if (!ids.has(id)) errors.push(`${where}: params.${key} 悬空「${v ?? ""}」`);
      }
    }
  });

  const connectSubjectIds = new Set(relations.filter((r) => r.primitive === "connects" && r.subject).map((r) => r.subject));
  let sourceGeometry = null;
  if (geometric) {
    // [ADR-0032] 源覆盖率：未注解的可见图形逐条记录（装饰须 data-decor 显式豁免）。
    // 只记不报错 —— 由 fidelity 的 coverage 口径判红，导入仍成功（可先看差距再补注解）。
    const unannotated = [];
    const isTransparent = (v) => v === undefined || v === "none" || v === "transparent" || /^rgba\([^)]*,\s*0\)$/.test(v);
    const strokeWidth = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 1; };
    for (const { tag, attrs, matrix } of scan.unannotated) {
      if (attrs["data-decor"] === "true") continue;
      // SVG 缺省 fill=黑（未写 fill 的形状可见）；stroke 缺省 none（未写 stroke 即无描边）。
      // line/polyline 无面积，只有描边才算可见。
      const noArea = tag === "line" || tag === "polyline";
      const filled = !noArea && !(attrs.fill !== undefined && isTransparent(attrs.fill))
        && !(attrs["fill-opacity"] !== undefined && Number(attrs["fill-opacity"]) === 0);
      const stroked = attrs.stroke !== undefined && !isTransparent(attrs.stroke) && strokeWidth(attrs["stroke-width"]) > 0
        && !(attrs["stroke-opacity"] !== undefined && Number(attrs["stroke-opacity"]) === 0);
      const visible = tag === "text" || tag === "image" ? true : filled || stroked;
      if (!visible) continue;
      let bbox = null;
      if (tag === "path") {
        const segs = parsePath(attrs.d);
        if (segs) bbox = pathBbox(segs);
      } else {
        bbox = shapeBbox(tag, attrs);
      }
      if (bbox && matrix) bbox = transformBbox(bbox, matrix);
      if (bbox && viewBox) bbox = [bbox[0] - vbMin[0], bbox[1] - vbMin[1], bbox[2], bbox[3]];
      unannotated.push({ tag, bbox: bbox ? bbox.map((v) => Math.round(v * 1000) / 1000) : null });
    }
    const entitiesGeom = {};
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      const g = geom.get(e.id);
      const isConn = connectSubjectIds.has(e.id);
      // [ADR-0036] keyframe：文字/图像缺 bbox 已量出回填（measured）；仍缺几何的非连线实体
      // （如 g 容器带不支持的内容）照 storyboard 口径报错 —— 豁免只覆盖"能量出"的情形。
      if (!g?.bbox && mode === "keyframe" && !isConn) {
        // [ADR-0036 §2.2] keyframe 模式内豁免（对 ADR-0030 §2.3"文字不做近似"）：
        // text/badge/image 缺 data-bbox 时按实体固有尺寸量出近似 bbox 回填，标 measured:true。
        // storyboard 模式维持严格契约（缺即报错）。量出的几何用于构图评审，定稿以目检为准；
        // fidelity 报告点名 measured:N 提示"这些是近似值"。
        // 位置线索（确定性，依次取第一个命中的；线索已在最终用户坐标）：
        //   ① 子形状 bbox（g 容器内的 rect 等给出真实构图位置与尺寸 —— [T-052] w/h 也取形状的）；
        //   ② 子文字锚点（start→左缘=x；middle→左缘=x−w/2；y=基线→顶≈y−0.8h）；
        //   ③ 都没有 → viewBox 原点（几何是起草，构图评审不过时由 Agent 改图/回填）。
        const size = entitySize(e);
        const hint = g?.childHints ?? null;
        // [T-052] 子形状存在 → 整个 bbox 用形状的（位置 + 尺寸），标 bboxSource:"shape"、
        // 不标 measured（fidelity 的 measured:N 只数纯文字量出的实体）。
        if (hint?.shape && hint.shape[2] > 0 && hint.shape[3] > 0) {
          let sb = hint.shape;
          if (viewBox) sb = [sb[0] - vbMin[0], sb[1] - vbMin[1], sb[2], sb[3]];
          entitiesGeom[e.id] = {
            z: i,
            bbox: sb,
            bboxSource: "shape",
            derived: false,
          };
          continue;
        }
        if (size.w > 0 && size.h > 0) {
          const kx = viewBox ? viewBox[0] / canvasSize(canvas).w : 1;
          const ky = viewBox ? viewBox[1] / canvasSize(canvas).h : 1;
          const w = size.w * kx, h = size.h * ky;
          let left = 0, top = 0;
          if (hint?.text) {
            const t = hint.text;
            left = t.anchor === "middle" ? t.x - w / 2 : t.x;
            top = t.y - h * 0.8;
          }
          let mb = [left, top, w, h];
          if (viewBox) mb = [mb[0] - vbMin[0], mb[1] - vbMin[1], mb[2], mb[3]];
          entitiesGeom[e.id] = {
            z: i,
            bbox: mb,
            bboxSource: "measured",
            derived: false,
            measured: true,
          };
          continue;
        }
      }
      if (!g?.bbox && !isConn) {
        const kind = g?.tag === "text" ? "text-bbox-unresolved"
          : g?.tag === "path" ? "path-bbox-unresolved"
          : g?.tag === "g" ? "group-bbox-unresolved"
          : "bbox-unresolved";
        errors.push(`${mode}:${e.id}: ${kind}（给 data-bbox，或把文字转成 <path>）`);
        continue;
      }
      entitiesGeom[e.id] = {
        z: i,
        bbox: g?.bbox ?? null,
        bboxSource: g?.bboxSource ?? null,
        derived: !g?.bbox,
        ...(g?.measured ? { measured: true } : {}),
        ...(isConn && Array.isArray(g?.wire) && g.wire.length >= 2 ? { wire: g.wire } : {}),
      };
    }
    // [阶段B 修复] 无论 keyframe 是否经由子形状/measured 回填提前 continue，
    // 均统一挂载 data-preserve="true" 捕获的内联 SVG 与 svg_box。
    for (const e of entities) {
      if (preserveById.has(e.id) && entitiesGeom[e.id]?.bbox && e.type === "rect") {
        const bb = entitiesGeom[e.id].bbox;
        e.content = {
          ...e.content,
          svg: preserveById.get(e.id),
          svg_box: [bb[0] + vbMin[0], bb[1] + vbMin[1], bb[2], bb[3]],
        };
      }
    }
    sourceGeometry = {
      version: "0.1",
      source: {
        path: sourcePath ?? undefined,
        sha256: createHash("sha256").update(svgText).digest("hex"),
        viewBox,
      },
      entities: entitiesGeom,
      unannotated,
      unsupported: [],
    };
  }

  const scene = {
    version: "0.1",
    meta: { title: title ?? undefined, theme: theme ?? undefined },
    canvas: { aspect: canvas },
    entities,
    relations,
  };

  // 引用了未声明的区域 → 按区域名做确定性兜底（名字本身是锚点就用它，否则 top）
  const ANCHORS = new Set(["top", "bottom", "left", "right", "center", "top-left", "top-right", "bottom-left", "bottom-right"]);
  for (const e of entities) {
    if (e.region && !regions[e.region]) {
      regions[e.region] = { anchor: ANCHORS.has(e.region) ? e.region : "top", coverage: 0.25, capacity: 1, pad: "md" };
    }
  }
  for (const r of relations) {
    if (r.region && !regions[r.region]) {
      regions[r.region] = { anchor: ANCHORS.has(r.region) ? r.region : "top", coverage: 0.25, capacity: 1, pad: "md" };
    }
  }
  if (Object.keys(regions).length) scene.regions = regions;

  if (!scene.meta.title) delete scene.meta.title;
  if (!scene.meta.theme) delete scene.meta.theme;

  if (geometric && sourceGeometry) {
    scene.meta.source = {
      kind: "svg",
      path: sourcePath ?? undefined,
      sha256: sourceGeometry.source.sha256,
      viewBox,
      geometry: sourceGeometry,
    };
    // [ADR-0036] keyframe：mode/seed 标记起草姿态；`seed:"keyframe"` 表示几何来自
    // 关键帧摄取（可后续转 declarative 微调），fidelity 是**定稿期契约**而非长期契约。
    scene.meta.layout = mode === "keyframe"
      ? {
          mode: "keyframe",
          seed: "keyframe",
          fidelity: { align: 0.95, order: 1.0, centerDelta: 0.03 },
        }
      : {
          mode: "storyboard",
          fidelity: { align: 0.95, order: 1.0, centerDelta: 0.03 },
        };
  }

  // 起步时间轴：
  //   declarative / storyboard：实体按声明顺序错峰入场；连线用 draw 生长（ADR-0029 中性起步）。
  //   keyframe（[ADR-0036 §2.3]）：**带丰富默认动效**的分层起步轨 —— 派生即得一个
  //   "节奏完整、可直接看"的动画，Agent 只调度时机（配音对齐/叙事顺序），不补料。
  const connectSubjects = new Set(relations.filter((r) => r.primitive === "connects" && r.subject).map((r) => r.subject));
  const timeline = mode === "keyframe"
    ? keyframeTimeline(entities, relations, connectSubjects)
    : neutralTimeline(entities, connectSubjects);

  return { scene, timeline, errors };
}

/** 中性起步轨（declarative / storyboard，ADR-0029 行为逐字节不变）。 */
function neutralTimeline(entities, connectSubjects) {
  const tracks = [];
  let t = 0;
  for (const e of entities) {
    const step = connectSubjects.has(e.id) ? 0.6 : 0.25;
    tracks.push(connectSubjects.has(e.id)
      ? { subject: e.id, action: "draw", start: Number(t.toFixed(2)), duration: 0.6 }
      : { subject: e.id, action: "enter", start: Number(t.toFixed(2)), duration: 0.5 });
    t += step;
  }
  return { version: "0.1", duration: Number(Math.max(1, t + 0.6).toFixed(2)), fps: 60, loop: false, tracks };
}

/**
 * [ADR-0036 §2.3] keyframe 起步轨（ui 裁定 ①：派生即带丰富默认动效）。
 *
 *   title            enter from:above  t=0.0 · duration 0.6
 *   锚点实体*        enter from:scale  t=0.4 起，stagger 0.3
 *   其余实体         enter from:below  拓扑序（被依赖者先入场），stagger 0.25
 *   connects         draw              两端实体入场完成后 +0.3，duration 0.9
 *   强调实体**       emphasize pulse   全部入场后 +0.5
 *
 *   *锚点 = 无 incoming 关系的实体（relative_to/inside/… 的 target 不算 incoming）。
 *   **强调 = 源 SVG 里 data-focus="true" 的至多 1 个实体；未声明则不加 emphasize。
 *   硬不变量：结束态 = 构图（enter/draw/emphasize 终态中性，`fidelity --final` 强制）；
 *   enter 前不可见（opacity 0 起点，compileTimeline 的 hasEnter 语义）。
 *   拓扑序确定：同一层级按实体声明顺序（不引入任何随机性，AGENTS.md §2.4）。
 */
function keyframeTimeline(entities, relations, connectSubjects) {
  const ENTER_DUR = 0.5;
  const TITLE_DUR = 0.6;
  const DRAW_DUR = 0.9;
  const ANCHOR_START = 0.4;
  const ANCHOR_STAGGER = 0.3;
  const BODY_STAGGER = 0.25;

  // 关系图：subject → [targets]（有向：subject 依赖 target，被依赖者先入场）。
  // 锚点 = 纯"被依赖者"：从不出现在任何（非 connects）关系的 subject 位上，
  // 也不是 connects 主体（后者走 draw，不 enter）与 title。
  const subjectIds = new Set(
    relations.filter((r) => r.primitive !== "connects" && typeof r.subject === "string").map((r) => r.subject),
  );

  const idOf = (e) => e.id;
  const declared = entities.map(idOf);
  const isTitle = (e) => e.id === "title" || (e.tags ?? []).includes("heading");
  // 声明了 data-focus="true" 的强调目标（至多 1 个，取声明序第一个）
  let focusId = null;
  for (const e of entities) {
    if (e.focus === true) { focusId = e.id; break; }
  }

  const titleIds = entities.filter(isTitle).map(idOf);
  // 拓扑分层（Kahn 分层；同层按声明顺序）：
  //   依赖边 subject → target（subject 依赖 target）。target 在前、subject 在后。
  const deps = new Map(declared.map((id) => [id, new Set()])); // id → 它依赖的实体
  const rdeps = new Map(declared.map((id) => [id, new Set()])); // id → 依赖它的实体
  const addEdge = (a, b) => { // a 依赖 b（b 先入场）
    if (a === b || !deps.has(a) || !deps.has(b)) return;
    deps.get(a).add(b);
    rdeps.get(b).add(a);
  };
  for (const r of relations) {
    if (r.primitive === "connects") continue; // 连线不入拓扑（draw 单独调度）
    const subj = r.subject;
    const targets = [];
    if (typeof r.target === "string") targets.push(r.target);
    for (const s of Array.isArray(r.subjects) ? r.subjects : []) {
      // distributed 等多主体：链式相邻者互为前后（首者被依赖）
    }
    if (subj && targets.length) for (const tg of targets) addEdge(subj, tg);
  }
  // Kahn：无依赖者入队（保持声明序）；循环依赖兜底 → 按声明序补齐（确定性）
  const layer = [];
  const placed = new Set();
  let frontier = declared.filter((id) => deps.get(id).size === 0 && !placed.has(id));
  while (frontier.length) {
    layer.push(frontier.slice());
    for (const id of frontier) placed.add(id);
    const next = [];
    for (const id of frontier) {
      for (const dep of [...rdeps.get(id)].sort((a, b) => declared.indexOf(a) - declared.indexOf(b))) {
        const d = deps.get(dep);
        d.delete(id);
        if (d.size === 0 && !placed.has(dep)) next.push(dep);
      }
    }
    frontier = next;
  }
  for (const id of declared) if (!placed.has(id)) layer.push([id]); // 循环依赖兜底

  const flat = layer.flat();
  // 分层：title → 锚点（纯被依赖者）→ 其余（在拓扑序中依赖了别人的实体）。
  // connects 主体（w1/w2 等）不 enter，只 draw —— 排除在两波之外。
  const anchors = flat.filter((id) => !subjectIds.has(id) && !titleIds.includes(id) && !connectSubjects.has(id));
  const body = flat.filter((id) => subjectIds.has(id) && !titleIds.includes(id) && !connectSubjects.has(id));

  const tracks = [];
  // ① title：t=0.0 从上方入场
  for (const id of titleIds) {
    tracks.push({ subject: id, action: "enter", start: 0, duration: TITLE_DUR, params: { from: "above" } });
  }
  // ② 锚点实体：from:scale stagger 0.3
  anchors.forEach((id, i) => {
    tracks.push({ subject: id, action: "enter", start: Number((ANCHOR_START + i * ANCHOR_STAGGER).toFixed(2)), duration: ENTER_DUR, params: { from: "scale" } });
  });
  // ③ 其余实体：拓扑序 from:below stagger 0.25（紧跟锚点之后）
  const bodyStart = ANCHOR_START + Math.max(0, anchors.length) * ANCHOR_STAGGER;
  const enterEnd = (id) => {
    const tr = tracks.find((x) => x.subject === id);
    return tr ? tr.start + tr.duration : 0;
  };
  body.forEach((id, i) => {
    tracks.push({ subject: id, action: "enter", start: Number((bodyStart + i * BODY_STAGGER).toFixed(2)), duration: ENTER_DUR, params: { from: "below" } });
  });
  // ④ connects：两端实体入场完成后 +0.3，duration 0.9（端点缺失时用全体入场完成时刻兜底）
  const allEnterEnd = tracks.reduce((mx, tr) => Math.max(mx, tr.start + tr.duration), 0);
  for (const rel of relations) {
    if (rel.primitive !== "connects" || !rel.subject || !connectSubjects.has(rel.subject)) continue;
    const ends = ["from", "to"].map((k) => {
      const v = rel.params?.[k];
      const id = typeof v === "string" ? v.split(":")[0] : "";
      return enterEnd(id);
    }).filter((v) => v > 0);
    const t0 = (ends.length ? Math.max(...ends) : allEnterEnd) + 0.3;
    tracks.push({ subject: rel.subject, action: "draw", start: Number(t0.toFixed(2)), duration: DRAW_DUR, params: { from: 0, to: 1 } });
  }
  // ⑤ 强调：全部入场后 +0.5（data-focus="true" 的至多 1 个；未声明不加）
  const finalEnter = tracks.reduce((mx, tr) => Math.max(mx, tr.start + tr.duration), 0);
  if (focusId) {
    tracks.push({ subject: focusId, action: "emphasize", start: Number((finalEnter + 0.5).toFixed(2)), duration: 0.5, params: { kind: "pulse" } });
  }
  const duration = Number(Math.max(1, finalEnter + (focusId ? 1.0 : 0.6)).toFixed(2));
  return { version: "0.1", duration, fps: 60, loop: false, tracks };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function main(argv) {
  const args = argv.slice(2);
  const modeIdx = args.indexOf("--mode");
  const mode = modeIdx >= 0 ? args[modeIdx + 1] : "declarative";
  if (!["declarative", "storyboard", "keyframe"].includes(mode)) {
    console.error(`未知 --mode ${mode}（declarative | storyboard | keyframe）`);
    process.exit(2);
  }
  const check = args.includes("--check");
  const valueFlags = ["--out", "--mode"];
  const input = args.find((a, i) => !a.startsWith("--") && !valueFlags.includes(args[i - 1]));
  const outIdx = args.indexOf("--out");
  const out = outIdx >= 0 ? args[outIdx + 1] : null;
  if (!input) {
    console.error("用法：node packages/cli/bin/svg2scene.mjs <input.svg> [--out <dir>] [--mode declarative|storyboard|keyframe] [--check] [--force]");
    process.exit(2);
  }
  const src = resolve(input);
  if (!existsSync(src)) { console.error(`找不到输入：${src}`); process.exit(2); }
  const dir = out ? resolve(out) : join(dirname(src), `${basename(src, ".svg")}-scene`);
  const svgText = readFileSync(src, "utf8");

  const { scene, timeline, errors } = svg2scene(svgText, { mode, sourcePath: basename(src) });
  if (errors.length) {
    console.error(`svg2scene FAIL（${errors.length} 个注解错误）`);
    for (const e of errors) console.error(`  ✗ ${e}`);
    process.exit(1);
  }

  if (check) {
    const scenePath = join(dir, "scene.json");
    if (!existsSync(scenePath)) { console.error(`svg2scene CHECK：找不到 ${scenePath}`); process.exit(2); }
    let old;
    try { old = JSON.parse(readFileSync(scenePath, "utf8")); } catch (e) { console.error(`svg2scene CHECK：${scenePath} 不是合法 JSON`); process.exit(2); }
    const got = old?.meta?.source?.sha256;
    if (!got) { console.error("svg2scene CHECK：scene 没有 meta.source.sha256（不是 storyboard/keyframe 导入）"); process.exit(2); }
    const sha = createHash("sha256").update(svgText).digest("hex");
    if (got !== sha) {
      console.error(`svg2scene CHECK FAIL：source drift（scene ${got.slice(0, 12)} ≠ svg ${sha.slice(0, 12)}）`);
      process.exit(1);
    }
    console.log(`svg2scene CHECK ok：${scenePath}`);
    process.exit(0);
  }

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "scene.json"), JSON.stringify(scene, null, 2) + "\n", "utf8");
  writeFileSync(join(dir, "timeline.json"), JSON.stringify(timeline, null, 2) + "\n", "utf8");
  if (mode === "storyboard" || mode === "keyframe") {
    writeFileSync(join(dir, "source.geometry.json"), JSON.stringify(scene.meta.source.geometry, null, 2) + "\n", "utf8");
  }
  const geoms = Object.values(scene.meta.source.geometry.entities);
  const bboxCount = geoms.filter((g) => g.bbox).length;
  const measuredCount = geoms.filter((g) => g.measured === true).length;
  const bboxPart = mode === "declarative" ? "" : ` · bbox ${bboxCount}e`;
  const measuredPart = mode === "keyframe" && measuredCount > 0 ? ` · measured ${measuredCount}e` : "";
  console.log(`svg2scene OK ${scene.entities.length}e ${scene.relations.length}r${bboxPart}${measuredPart} · ${mode} → ${dir}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main(process.argv);
