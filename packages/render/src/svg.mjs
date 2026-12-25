// SVG 主后端：**一帧 = 纯函数 (骨架, 采样状态, 主题) → 元素树**。
//
// ⚠️ 本文件被 packages/render/src/html.mjs 原样内联进单文件 HTML（见 ADR-0008）。
//    因此它必须保持：零 import、零 DOM 依赖（只产出纯数据树）。
//    同一个 entityElement 同时服务 Node（→ 字符串）与浏览器（→ DOM）。
//
// [ADR-0008] 渲染主后端选 SVG：
//   矢量、可静态抽帧、DOM 可被断言、无需第三方渲染器、天然支持"任意 t 直接求值"。
//   动画的两条通道各自干净：几何来自布局层，属性来自时间轴层 sample(t)。

const r2 = (v) => {
  const x = Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
  return String(x === 0 ? 0 : x);
};

const el = (tag, attrs, rest = {}) => ({ tag, attrs, ...rest });

/* ------------------------------------------------------------------ */
/* 颜色                                                                */
/* ------------------------------------------------------------------ */

export function resolveColor(token, theme) {
  if (!token || token === "none") return "none";
  return theme.colors[token] ?? token;
}

function hex2rgb(hex) {
  const h = hex.replace("#", "");
  const s = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

/** 两个颜色 token 之间按 mix 线性插值（color 动作在渲染层的落点） */
export function blend(a, b, mix) {
  if (a === b) return a;
  if (a === "none") return mix >= 1 ? b : a;
  if (b === "none") return mix <= 0 ? a : b;
  if (!a.startsWith("#") || !b.startsWith("#")) return mix < 0.5 ? a : b;
  const A = hex2rgb(a);
  const B = hex2rgb(b);
  const m = Math.min(1, Math.max(0, mix));
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * m));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** 相对亮度（0–1）；用于决定"浅底上的文字该用 bg 还是 fg" */
export function luminance(hex) {
  if (!hex || hex === "none" || !hex.startsWith("#")) return 0;
  const [r, g, b] = hex2rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 表面底色（浅色主题为纯白，深色主题为略提亮的背景色） */
function surfaceColor(theme) {
  if (theme.colors?.surface) return theme.colors.surface;
  const bg = resolveColor("bg", theme);
  return luminance(bg) > 0.5 ? "#ffffff" : blend(bg, resolveColor("fg", theme), 0.08);
}

/** 正文色：按底色亮度在 fg/bg 之间二选一（纯函数，不引入任何状态） */
function onPaint(fill, prefer, theme) {
  const want = resolveColor(prefer, theme);
  const contrast = luminance(want);
  const back = luminance(fill);
  if (Math.abs(contrast - back) >= 0.25) return want;
  if (back > 0.5) {
    const fg = resolveColor("fg", theme);
    return luminance(fg) < 0.4 ? fg : "#111827";
  }
  const bg = resolveColor("bg", theme);
  return luminance(bg) > 0.6 ? bg : "#ffffff";
}

/** 主填充色：color 轨（state.tint）优先，否则实体自己的 token */
export function resolvePaint(ent, state, theme) {
  if (state.tint) {
    return blend(resolveColor(state.tint.from, theme), resolveColor(state.tint.to, theme), state.tint.mix);
  }
  return resolveColor(ent.fill === null ? ent.text : ent.fill, theme);
}

/* ------------------------------------------------------------------ */
/* 元素树                                                              */
/* ------------------------------------------------------------------ */

const W = (v) => r2(v);

function dashAttrs(len, p, dashed = false) {
  const L = Math.max(0.01, len);
  // [T-051] p=0 时 dashoffset 恰落在 dash/gap 边界上，round cap 会画出
  // 一个直径=线宽的零长度圆点（librsvg 实测）——加 opacity:0 彻底隐藏。
  // p>0 时不多出任何属性（产物逐字节不变）。
  if (p <= 0) return { "stroke-dasharray": W(L), "stroke-dashoffset": W(L), opacity: "0" };
  if (dashed) return { "stroke-dasharray": "8 5" };
  return { "stroke-dasharray": W(L), "stroke-dashoffset": W(L * (1 - Math.min(1, Math.max(0, p)))) };
}

/** 虚线在 0 < p < 1 生长阶段使用白色实线蒙版，避免覆盖 stroke-dasharray 导致实线撕裂 */
function wrapDashedDrawMask(id, tag, shapeAttrs, len, p, sw, mainEl) {
  const maskId = `dm-${id}`;
  const maskShape = el(tag, {
    ...shapeAttrs,
    fill: "none",
    stroke: "#ffffff",
    "stroke-width": W(sw + 4),
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    ...dashAttrs(len, p, false),
  });
  const maskEl = el("mask", { id: maskId }, { children: [maskShape] });
  const masked = { ...mainEl, attrs: { ...mainEl.attrs, mask: `url(#${maskId})` } };
  return [maskEl, masked];
}

function flowAttrs(t, dashed) {
  const period = dashed ? 13 : 24;
  const speed = dashed ? 45 : 72;
  const offset = -((t * speed) % period);
  return {
    "stroke-dasharray": dashed ? "8 5" : "10 14",
    "stroke-dashoffset": W(offset),
  };
}

function strokeWidthFor(thickness) {
  if (thickness === "thin") return 1.5;
  if (thickness === "thick") return 3.5;
  return 2;
}

/**
 * 形状描边属性（`circle` / `polygon` / `badge`）。
 * [ADR-0022] 只在场景真的声明了 `stroke` 时才出属性。
 */
function strokeAttrs(color, width = 2, dashed = false) {
  if (!color || color === "none") return {};
  return {
    stroke: color,
    "stroke-width": W(width),
    ...(dashed ? { "stroke-dasharray": "8 5" } : {}),
  };
}

function revealText(text, p) {
  if (p >= 1) return text;
  if (p <= 0) return "";
  const chars = Array.from(text);
  return chars.slice(0, Math.max(0, Math.round(chars.length * p))).join("");
}

/** 顶部双圆角矩形路径（card 变体的标题栏用） */
function topRoundedPath(w, h, r) {
  const rr = Math.min(r, w / 2, h);
  if (rr <= 0) return `M 0 0 H ${W(w)} V ${W(h)} H 0 Z`;
  return `M 0 ${W(rr)} Q 0 0 ${W(rr)} 0 H ${W(w - rr)} Q ${W(w)} 0 ${W(w)} ${W(rr)} V ${W(h)} H 0 Z`;
}

/** 箭头三角形（指向 (bx,by)，沿 (ax,ay)→(bx,by) 方向） */
// [T-051] 箭头头部随线体一起受 stroke_progress 门控（ADR-0036 追注 §5）：
// p=0 → 头部完全隐藏；p≥1 → 原样；0<p<1 → 头部只在已绘线长覆盖箭头落点后出现，
// 出现时长按剩余进度放大（确定性纯函数，无随机/时间）。
function arrowHeadScale(p) {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const APPEAR = 0.8; // 须实测：小于此值时头部会悬浮在未绘线段前方的空白里
  const u = (p - APPEAR) / (1 - APPEAR);
  return Math.min(1, Math.max(0, u));
}

/** 箭头三角形（指向 (bx,by)，沿 (ax,ay)→(bx,by) 方向；scale=0 时不渲染 —— [T-051] 门控） */
function arrowHeadPoly(ax, ay, bx, by, hl, hw, color, scale = 1) {
  if (scale <= 0) return null;
  if (scale < 1) {
    hl *= scale;
    hw *= scale;
  }
  const dx = bx - ax;
  const dy = by - ay;
  const d = Math.hypot(dx, dy) || 1;
  const ux = dx / d;
  const uy = dy / d;
  const px = -uy;
  const py = ux;
  return el("polygon", {
    points: `${W(bx)},${W(by)} ${W(bx - ux * hl + px * hw)},${W(by - uy * hl + py * hw)} ${W(bx - ux * hl - px * hw)},${W(by - uy * hl - py * hw)}`,
    fill: color,
  });
}

/** 文本宽度估算（用于连线标签底衬与角标胶囊，纯函数零 DOM） */
function estTextW(s, fs) {
  let em = 0;
  for (const ch of String(s ?? "")) {
    const cp = ch.codePointAt(0);
    em += cp === 0x20 ? 0.3 : cp >= 0x2e80 ? 1 : 0.56;
  }
  return em * fs;
}

/**
 * [ADR-0028 / ADR-0034] connects 折线：局部坐标点列 → polyline（可被 draw 动作沿长度生长）。
 * 支持 thickness（thin/md/thick）、dashed、head（end/both/none）、label。
 */
function edgeElement(ent, state, theme, stroke, headMode, t = 0) {
  const pts = ent.edge.points;
  const lineColor = stroke === "none" ? resolveColor("fg", theme) : stroke;
  const sw = strokeWidthFor(ent.content.thickness);
  const dashed = ent.content.dashed === true;
  const flow = ent.content.flow === true;
  let len = 0;
  let bestSeg = 0;
  let bestLen = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    len += d;
    if (d > bestLen) { bestLen = d; bestSeg = i; }
  }
  const p = Math.min(1, Math.max(0, state.stroke_progress ?? 1));
  const ptsStr = pts.map((pt) => `${W(pt[0])},${W(pt[1])}`).join(" ");
  const polyAttrs = {
    points: ptsStr,
    fill: "none",
    stroke: lineColor,
    "stroke-width": W(sw),
    "stroke-linejoin": "round",
    "stroke-linecap": "round",
  };
  let lineEls;
  if (dashed && p > 0 && p < 1) {
    lineEls = wrapDashedDrawMask(
      ent.id, "polyline", { points: ptsStr }, len, p, sw,
      el("polyline", { ...polyAttrs, ...dashAttrs(len, p, true) }),
    );
  } else if (flow && p >= 1 && !dashed) {
    lineEls = [
      el("polyline", { ...polyAttrs, opacity: "0.3" }),
      el("polyline", { ...polyAttrs, ...flowAttrs(t, false) }),
    ];
  } else if (flow && p >= 1 && dashed) {
    lineEls = [el("polyline", { ...polyAttrs, ...flowAttrs(t, true) })];
  } else {
    lineEls = [el("polyline", { ...polyAttrs, ...dashAttrs(len, state.stroke_progress, dashed) })];
  }
  const children = [...lineEls];
  const hl = sw >= 3 ? 13 : 9;
  const hw = sw >= 3 ? 6.5 : 5;
  // [T-051] 头部与线体共用 stroke_progress 门控（dashAttrs 用同一进度）
  const hs = arrowHeadScale(p);
  if (headMode === "end" || headMode === "both") {
    let i = pts.length - 1;
    while (i > 0 && Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) < 1e-6) i--;
    if (i > 0) {
      const head = arrowHeadPoly(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], hl, hw, lineColor, hs);
      if (head) children.push(head);
    }
  }
  if (headMode === "both") {
    let j = 0;
    while (j < pts.length - 1 && Math.hypot(pts[j + 1][0] - pts[j][0], pts[j + 1][1] - pts[j][1]) < 1e-6) j++;
    if (j < pts.length - 1) {
      const head = arrowHeadPoly(pts[j + 1][0], pts[j + 1][1], pts[j][0], pts[j][1], hl, hw, lineColor, hs);
      if (head) children.push(head);
    }
  } else if (headMode === "end" && sw >= 3 && pts.length >= 2) {
    // 起点圆点同样受门控（p=0 隐藏；出现节奏与头部一致，避免圆点独自漂浮）
    if (hs > 0) children.push(el("circle", { cx: W(pts[0][0]), cy: W(pts[0][1]), r: "4.5", fill: lineColor, opacity: W(hs) }));
  }
  if (ent.content.label && bestSeg > 0 && state.stroke_progress > 0.35) {
    const a = pts[bestSeg - 1];
    const b = pts[bestSeg];
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const horiz = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
    const lfs = Math.min(ent.font.size, 18);
    const lx = mx;
    const ly = horiz ? my - lfs * 0.85 : my;
    const lw = estTextW(ent.content.label, lfs) + 14;
    const lh = lfs * 1.35;
    children.push(el("rect", {
      x: W(lx - lw / 2), y: W(ly - lh / 2), width: W(lw), height: W(lh),
      rx: W(lh / 2), ry: W(lh / 2),
      fill: resolveColor("bg", theme), opacity: "0.88",
    }));
    children.push(el("text", {
      x: W(lx), y: W(ly), "dominant-baseline": "central", "text-anchor": "middle",
      "font-family": theme.fontFamily, "font-size": W(lfs), "font-weight": "600",
      fill: lineColor,
    }, { text: ent.content.label }));
  }
  return el("g", {}, { children });
}

/** badge / text 的辅助多行列表 */
function extraLinesOf(content) {
  const out = [];
  if (content.subtitle) out.push(content.subtitle);
  if (Array.isArray(content.lines)) for (const l of content.lines) if (l) out.push(l);
  return out;
}

/** 右上角速率/状态小标签（badge.content.tag） */
function cornerTag(tagText, w, bgColor, theme) {
  const tfs = 13;
  const tw = Math.max(40, estTextW(tagText, tfs) + 18);
  const th = 24;
  const tx = w - tw - 14;
  const ty = 13;
  const isLight = luminance(resolveColor("bg", theme)) > 0.5;
  const surf = surfaceColor(theme);
  const pillFill = blend(surf, bgColor, isLight ? 0.14 : 0.28);
  const pillStroke = blend(surf, bgColor, isLight ? 0.35 : 0.55);
  const textFill = isLight ? blend(bgColor, "#0f172a", 0.25) : "#f8fafc";
  return el("g", {}, {
    children: [
      el("rect", {
        x: W(tx), y: W(ty), width: W(tw), height: W(th),
        rx: W(th / 2), ry: W(th / 2),
        fill: pillFill, stroke: pillStroke, "stroke-width": "1",
      }),
      el("text", {
        x: W(tx + tw / 2), y: W(ty + th / 2), "dominant-baseline": "central", "text-anchor": "middle",
        "font-family": theme.fontFamily, "font-size": W(tfs), "font-weight": "700",
        fill: textFill,
      }, { text: tagText }),
    ],
  });
}

/** 形状几何（在 [0,w]×[0,h] 的局部坐标里） */
function body(ent, state, theme, fill, t = 0) {
  const { w, h } = state;
  const stroke = resolveColor(ent.stroke, theme);
  const fx = ent.elevation > 0 ? `url(#elev-${ent.elevation})` : undefined;
  const rr = ent.radius < 0 ? Math.min(w, h) / 2 : Math.min(ent.radius, Math.min(w, h) / 2);
  // morph：把 shape 0→1 解释为"圆角 → 胶囊"（ADR-0012 §4）
  const rx = state.shape > 0 ? rr + (Math.min(w, h) / 2 - rr) * state.shape : rr;
  const variant = ent.variant ?? "solid";
  const valign = ent.valign ?? "middle";

  switch (ent.kind) {
    case "text": {
      const tx = ent.font.align === "center" ? W(w / 2) : ent.font.align === "right" ? W(w) : "0";
      const extras = extraLinesOf(ent.content);
      if (extras.length === 0) {
        return el("text", {
          x: tx,
          y: W(h / 2),
          "dominant-baseline": "central",
          "text-anchor": ent.font.anchor,
          "font-family": theme.fontFamily,
          "font-size": W(ent.font.size),
          "font-weight": String(ent.font.weight),
          fill,
        }, { text: revealText(ent.content.text ?? "", state.text_reveal) });
      }
      const subFs = Math.max(13, Math.round(ent.font.size * 0.56));
      const subColor = resolveColor("muted", theme);
      const mainH = ent.font.size * 1.2;
      const gap = Math.max(6, subFs * 0.45);
      const totalH = mainH + extras.length * (subFs * 1.35 + gap * 0.4);
      const y0 = valign === "top" ? ent.font.size * 0.6 : Math.max(ent.font.size * 0.6, (h - totalH) / 2 + mainH / 2);
      const kids = [
        el("text", {
          x: tx, y: W(y0), "dominant-baseline": "central", "text-anchor": ent.font.anchor,
          "font-family": theme.fontFamily, "font-size": W(ent.font.size), "font-weight": String(ent.font.weight),
          fill,
        }, { text: revealText(ent.content.text ?? "", state.text_reveal) }),
      ];
      extras.forEach((line, idx) => {
        const ly = y0 + mainH * 0.55 + gap + idx * (subFs * 1.45) + subFs * 0.45;
        kids.push(el("text", {
          x: tx, y: W(ly), "dominant-baseline": "central", "text-anchor": ent.font.anchor,
          "font-family": theme.fontFamily, "font-size": W(subFs), "font-weight": "400",
          fill: subColor,
        }, { text: state.text_reveal >= 0.5 ? line : "" }));
      });
      return el("g", {}, { children: kids });
    }

    case "badge": {
      const extras = extraLinesOf(ent.content);
      const isLight = luminance(resolveColor("bg", theme)) > 0.5;
      const surf = surfaceColor(theme);
      const accent = fill === "none" ? (stroke !== "none" ? stroke : resolveColor("primary", theme)) : fill;

      // 1) card 变体：白底 + 柔和 1.2px 细边框 + 顶部浅色栏 & 4px 强调条
      if (variant === "card") {
        const headerH = Math.min(h * 0.36, Math.max(ent.font.size * 1.85, 52));
        const borderColor = stroke !== "none" ? stroke : accent;
        const cardStroke = blend(surf, borderColor, isLight ? 0.25 : 0.42);
        const headerBg = blend(surf, accent, isLight ? 0.09 : 0.22);
        const dividerColor = blend(surf, accent, isLight ? 0.18 : 0.34);
        const titleColor = isLight ? blend(accent, "#0f172a", 0.32) : "#f8fafc";
        const isLeft = ent.font.explicitAlign === "left";
        const padX = 20;
        const iconName = ent.content.icon;
        const hasIcon = Boolean(iconName && ICON_PATHS[iconName]);
        const iconSize = Math.min(26, Math.max(18, Math.round(ent.font.size * 0.95)));
        const titleX = isLeft ? (hasIcon ? padX + iconSize + 10 : padX) : w / 2;
        const titleAnchor = isLeft ? "start" : "middle";
        const kids = [
          el("rect", {
            x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx),
            fill: surf, stroke: cardStroke, "stroke-width": "1.2",
            ...(fx ? { filter: fx } : {}),
          }),
          el("path", { d: topRoundedPath(w, headerH, rx), fill: headerBg }),
          el("path", { d: topRoundedPath(w, Math.min(4, headerH), rx), fill: accent }),
          el("line", { x1: "0", y1: W(headerH), x2: W(w), y2: W(headerH), stroke: dividerColor, "stroke-width": "1" }),
        ];
        if (hasIcon) {
          const icx = isLeft ? padX + iconSize / 2 : padX + iconSize / 2;
          const icy = headerH / 2 + 1;
          kids.push(renderIconGlyph(iconName, icx, icy, iconSize, accent));
        }
        kids.push(el("text", {
          x: W(titleX), y: W(headerH / 2 + 1), "dominant-baseline": "central", "text-anchor": titleAnchor,
          "font-family": theme.fontFamily, "font-size": W(ent.font.size), "font-weight": String(Math.max(ent.font.weight, 700)),
          fill: titleColor,
        }, { text: revealText(ent.content.text ?? "", state.text_reveal) }));
        if (extras.length > 0) {
          const subFs = Math.max(14, Math.round(ent.font.size * 0.62));
          const fgColor = resolveColor("fg", theme);
          const subColor = resolveColor("muted", theme);
          const rowX = isLeft ? padX : w / 2;
          const rowAnchor = isLeft ? "start" : "middle";
          extras.forEach((line, idx) => {
            const ly = headerH + 24 + subFs * 0.5 + idx * (subFs * 1.48);
            const isLead = idx === 0 && Boolean(ent.content.subtitle);
            const shown = state.text_reveal >= 0.5 ? line : "";
            const kv = isLeft && !isLead ? shown.match(/^([^：:]+[：:])\s*(.+)$/) : null;
            if (kv) {
              kids.push(el("text", {
                x: W(rowX), y: W(ly), "dominant-baseline": "central", "text-anchor": rowAnchor,
                "font-family": theme.fontFamily, "font-size": W(subFs),
              }, {
                children: [
                  el("tspan", { fill: subColor, "font-weight": "400" }, { text: `${kv[1]} ` }),
                  el("tspan", { fill: fgColor, "font-weight": "600" }, { text: kv[2] }),
                ],
              }));
            } else {
              kids.push(el("text", {
                x: W(rowX), y: W(ly), "dominant-baseline": "central", "text-anchor": rowAnchor,
                "font-family": theme.fontFamily, "font-size": W(subFs), "font-weight": isLead ? "600" : "400",
                fill: isLead ? fgColor : subColor,
              }, { text: shown }));
            }
          });
        }
        if (ent.content.tag) kids.push(cornerTag(ent.content.tag, w, accent, theme));
        return el("g", {}, { children: kids });
      }

      // 2) solid / tinted / outline / dashed 变体
      let boxFill = fill;
      let boxStrokeAttrs = strokeAttrs(stroke);
      let textFill = onPaint(fill, ent.text, theme);
      if (variant === "tinted") {
        boxFill = blend(surf, accent, isLight ? 0.09 : 0.20);
        const tintedBorder = stroke !== "none" ? stroke : blend(surf, accent, isLight ? 0.34 : 0.48);
        boxStrokeAttrs = strokeAttrs(tintedBorder, 1.2);
        textFill = onPaint(boxFill, ent.text, theme);
      } else if (variant === "outline" || variant === "dashed") {
        boxFill = ent.fill === "none" ? "none" : surf;
        boxStrokeAttrs = strokeAttrs(stroke !== "none" ? stroke : accent, 1.8, variant === "dashed");
        textFill = onPaint(boxFill === "none" ? resolveColor("bg", theme) : boxFill, ent.text, theme);
      }

      const hasMulti = extras.length > 0 || valign !== "middle" || ent.content.tag || fx;
      if (!hasMulti && variant === "solid") {
        return el("g", {}, {
          children: [
            el("rect", { x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx), fill: boxFill, ...boxStrokeAttrs }),
            el("text", {
              x: W(w / 2), y: W(h / 2), "dominant-baseline": "central", "text-anchor": "middle",
              "font-family": theme.fontFamily, "font-size": W(ent.font.size), "font-weight": String(ent.font.weight),
              fill: textFill,
            }, { text: revealText(ent.content.text ?? "", state.text_reveal) }),
          ],
        });
      }

      const padX = 20;
      const textAnchor = ent.font.align === "left" && extras.length > 0 ? "start" : ent.font.align === "right" ? "end" : "middle";
      const textX = textAnchor === "start" ? padX : textAnchor === "end" ? w - padX : w / 2;
      const subFs = Math.max(14, Math.round(ent.font.size * 0.72));
      const subColor = variant === "solid" ? textFill : resolveColor("muted", theme);
      const lineStep = subFs * 1.42;
      const blockH = ent.font.size * 1.2 + (extras.length > 0 ? 8 + extras.length * lineStep : 0);
      let y0;
      if (valign === "top") y0 = Math.max(22, ent.font.size * 0.95);
      else if (valign === "bottom") y0 = h - blockH + ent.font.size * 0.55 - 12;
      else y0 = (h - blockH) / 2 + ent.font.size * 0.6;

      const kids = [
        el("rect", {
          x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx),
          fill: boxFill, ...boxStrokeAttrs, ...(fx ? { filter: fx } : {}),
        }),
        el("text", {
          x: W(textX), y: W(y0), "dominant-baseline": "central", "text-anchor": textAnchor,
          "font-family": theme.fontFamily, "font-size": W(ent.font.size), "font-weight": String(ent.font.weight),
          fill: textFill,
        }, { text: revealText(ent.content.text ?? "", state.text_reveal) }),
      ];
      extras.forEach((line, idx) => {
        const ly = y0 + ent.font.size * 0.65 + 8 + idx * lineStep + subFs * 0.45;
        kids.push(el("text", {
          x: W(textX), y: W(ly), "dominant-baseline": "central", "text-anchor": textAnchor,
          "font-family": theme.fontFamily, "font-size": W(subFs), "font-weight": "400",
          fill: subColor, opacity: variant === "solid" ? "0.85" : "1",
        }, { text: state.text_reveal >= 0.5 ? line : "" }));
      });
      if (ent.content.tag) kids.push(cornerTag(ent.content.tag, w, accent, theme));
      return el("g", {}, { children: kids });
    }

    case "circle":
      return el("ellipse", { cx: W(w / 2), cy: W(h / 2), rx: W(w / 2), ry: W(h / 2), fill, ...strokeAttrs(stroke) });

    case "polygon":
      return el("polygon", { points: `${W(w / 2)},0 ${W(w)},${W(h)} 0,${W(h)}`, fill, ...strokeAttrs(stroke) });

    case "line": {
      if (ent.edge && Array.isArray(ent.edge.points) && ent.edge.points.length >= 2) {
        return edgeElement(ent, state, theme, stroke, "none", t);
      }
      const vertical = ent.content.orientation === "vertical";
      const len = vertical ? h : w;
      const sw = strokeWidthFor(ent.content.thickness);
      const dashed = ent.content.dashed === true;
      const flow = ent.content.flow === true;
      const p = Math.min(1, Math.max(0, state.stroke_progress ?? 1));
      const lineColor = stroke === "none" ? resolveColor("fg", theme) : stroke;
      const geom = { x1: "0", y1: vertical ? "0" : W(h / 2), x2: vertical ? "0" : W(w), y2: vertical ? W(h) : W(h / 2) };
      const baseAttrs = { ...geom, stroke: lineColor, "stroke-width": W(sw), "stroke-linecap": "round" };
      if (dashed && p > 0 && p < 1) {
        return el("g", {}, {
          children: wrapDashedDrawMask(ent.id, "line", geom, len, p, sw, el("line", { ...baseAttrs, ...dashAttrs(len, p, true) })),
        });
      }
      if (flow && p >= 1 && !dashed) {
        return el("g", {}, {
          children: [
            el("line", { ...baseAttrs, opacity: "0.3" }),
            el("line", { ...baseAttrs, ...flowAttrs(t, false) }),
          ],
        });
      }
      if (flow && p >= 1 && dashed) {
        return el("line", { ...baseAttrs, ...flowAttrs(t, true) });
      }
      return el("line", { ...baseAttrs, ...dashAttrs(len, state.stroke_progress, dashed) });
    }

    case "arrow": {
      if (ent.edge && Array.isArray(ent.edge.points) && ent.edge.points.length >= 2) {
        return edgeElement(ent, state, theme, stroke, ent.content.head ?? "end", t);
      }
      const sw = strokeWidthFor(ent.content.thickness);
      const len = w - 12;
      const lineColor = stroke === "none" ? resolveColor("fg", theme) : stroke;
      const dashed = ent.content.dashed === true;
      const flow = ent.content.flow === true;
      // [T-051] 头部随线体受 stroke_progress 门控（progress=0 → 不渲染，ADR-0036 追注 §5）
      // p=1 时顶点串与修前逐字节相同（base-first、深度 12/半宽 6）
      const pr = Math.min(1, Math.max(0, state.stroke_progress ?? 1));
      const hs = arrowHeadScale(pr);
      const headEl = hs > 0 ? [el("polygon", {
        points: `${W(w - 12 * hs)},${W(h / 2 - 6 * hs)} ${W(w)},${W(h / 2)} ${W(w - 12 * hs)},${W(h / 2 + 6 * hs)}`,
        fill: lineColor,
      })] : [];
      const geom = { x1: "0", y1: W(h / 2), x2: W(w - 12), y2: W(h / 2) };
      const baseAttrs = { ...geom, stroke: lineColor, "stroke-width": W(sw), "stroke-linecap": "round" };
      let lineEls;
      if (dashed && pr > 0 && pr < 1) {
        lineEls = wrapDashedDrawMask(ent.id, "line", geom, len, pr, sw, el("line", { ...baseAttrs, ...dashAttrs(len, pr, true) }));
      } else if (flow && pr >= 1 && !dashed) {
        lineEls = [
          el("line", { ...baseAttrs, opacity: "0.3" }),
          el("line", { ...baseAttrs, ...flowAttrs(t, false) }),
        ];
      } else if (flow && pr >= 1 && dashed) {
        lineEls = [el("line", { ...baseAttrs, ...flowAttrs(t, true) })];
      } else {
        lineEls = [el("line", { ...baseAttrs, ...dashAttrs(len, state.stroke_progress, dashed) })];
      }
      return el("g", {}, { children: [...lineEls, ...headEl] });
    }

    case "progress":
      return el("g", {}, {
        children: [
          el("rect", { x: "0", y: "0", width: W(w), height: W(h), rx: W(h / 2), ry: W(h / 2), fill: resolveColor("muted", theme), opacity: "0.3" }),
          el("rect", { x: "0", y: "0", width: W(w * state.stroke_progress), height: W(h), rx: W(h / 2), ry: W(h / 2), fill }),
        ],
      });

    case "chart": {
      const heights = [0.45, 0.75, 0.3, 0.9, 0.6];
      const bw = w / (heights.length * 1.6);
      return el("g", {}, {
        children: [
          el("rect", { x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx), fill: resolveColor("bg", theme), stroke: resolveColor("muted", theme), "stroke-width": "1" }),
          ...heights.map((f, i) => el("rect", {
            x: W(bw * (0.6 + i * 1.6)), y: W(h * (1 - f)), width: W(bw), height: W(h * f - 2),
            fill: i === 3 ? fill : resolveColor("muted", theme),
          })),
        ],
      });
    }

    case "icon": {
      const r = Math.min(w, h) / 2;
      const circleEl = el("circle", { cx: W(w / 2), cy: W(h / 2), r: W(r), fill });
      if (!ICON_PATHS[ent.content.name]) return circleEl;
      return el("g", {}, {
        children: [
          circleEl,
          renderIconGlyph(ent.content.name, w / 2, h / 2, r * 1.15, onPaint(fill, "fg", theme)),
        ],
      });
    }

    case "image": {
      // [ADR-0025 §2.3] 单文件 HTML 不能外链（ADR-0008）→ 只渲染内联 data: URI。
      const src = ent.content.src;
      if (typeof src === "string" && src.startsWith("data:image/")) {
        const fit = ent.content.fit ?? "cover";
        const par = fit === "contain" ? "xMidYMid meet" : fit === "fill" ? "none" : "xMidYMid slice";
        return el("image", {
          x: "0", y: "0", width: W(w), height: W(h),
          href: src,
          preserveAspectRatio: par,
          ...(ent.content.alt ? { role: "img", "aria-label": ent.content.alt } : {}),
        });
      }
      return el("g", {}, {
        children: [
          el("rect", { x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx), fill: resolveColor("bg", theme), stroke: resolveColor("muted", theme), "stroke-width": "1" }),
          el("polygon", { points: `${W(w * 0.1)},${W(h * 0.75)} ${W(w * 0.42)},${W(h * 0.35)} ${W(w * 0.7)},${W(h * 0.75)}`, fill: resolveColor("muted", theme) }),
          el("circle", { cx: W(w * 0.72), cy: W(h * 0.3), r: W(Math.min(w, h) * 0.08), fill: resolveColor("accent", theme) }),
        ],
      });
    }

    default: {
      if (ent.content.svg) {
        const vb = Array.isArray(ent.content.svgBox) && ent.content.svgBox.length === 4
          ? ent.content.svgBox.map((v) => W(v)).join(" ")
          : `0 0 ${W(w)} ${W(h)}`;
        return el("svg", {
          x: "0", y: "0", width: W(w), height: W(h),
          viewBox: vb, overflow: "visible",
          ...(fx ? { filter: fx } : {}),
        }, { rawChildren: ent.content.svg });
      }
      const isLight = luminance(resolveColor("bg", theme)) > 0.5;
      const surf = surfaceColor(theme);
      const accent = fill === "none" ? (stroke !== "none" ? stroke : resolveColor("muted", theme)) : fill;
      let boxFill = fill;
      let boxStroke = strokeAttrs(stroke);
      if (variant === "tinted") {
        boxFill = blend(surf, accent, isLight ? 0.13 : 0.24);
        boxStroke = strokeAttrs(stroke !== "none" ? stroke : accent, 1.8);
      } else if (variant === "outline" || variant === "dashed" || variant === "card") {
        boxFill = ent.fill === "none" ? "none" : surf;
        boxStroke = strokeAttrs(stroke !== "none" ? stroke : accent, 2.2, variant === "dashed");
      }
      return el("rect", { x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx), fill: boxFill, ...boxStroke, ...(fx ? { filter: fx } : {}) });
    }
  }
}

/**
 * 一个实体在一帧上的元素树。**纯函数**：(骨架项, 采样状态, 主题) → 树。
 * 不可见（opacity≈0 且无 flash）时返回 null —— 这也是纯函数的一部分。
 */
export function entityElement(ent, state, theme, t = 0) {
  if (!ent || !state) return null;
  const o = state.opacity;
  const flash = state.flash;
  if (o <= 1e-4 && !(flash > 1e-4)) return null;

  const cx = state.x + state.w / 2;
  const cy = state.y + state.h / 2;
  const tf = `translate(${W(cx)} ${W(cy)}) rotate(${W(state.rotate)}) scale(${W(state.scale)}) translate(${W(-state.w / 2)} ${W(-state.h / 2)})`;

  const fill = resolvePaint(ent, state, theme);
  const children = [body(ent, state, theme, fill, t)];
  if (flash > 1e-4) {
    const ringPad = (1 - flash) * 10 + 2;
    const ringColor = resolveColor(
      ent.fill && ent.fill !== "none" ? ent.fill : (ent.stroke && ent.stroke !== "none" ? ent.stroke : "accent"),
      theme,
    );
    const baseRx = ent.radius < 0 ? Math.min(state.w, state.h) / 2 : Math.min(ent.radius, Math.min(state.w, state.h) / 2);
    const ringRx = baseRx > 0 ? baseRx + ringPad * 0.5 : 8;
    children.push(el("rect", {
      x: W(-ringPad), y: W(-ringPad),
      width: W(state.w + ringPad * 2), height: W(state.h + ringPad * 2),
      rx: W(ringRx), ry: W(ringRx),
      fill: ringColor, "fill-opacity": W(flash * 0.08),
      stroke: ringColor, "stroke-width": "3", opacity: W(flash * 0.8),
    }));
  }

  return el("g", {
    class: "ent",
    "data-id": ent.id,
    "data-kind": ent.kind,
    transform: tf,
    opacity: W(o),
  }, { children });
}

/* ------------------------------------------------------------------ */
/* 整帧                                                               */
/* ------------------------------------------------------------------ */

/** 内置矢量图标路径（24×24 viewBox，32 项工程/网络/UI 常用图标） */
const ICON_PATHS = {
  star: "M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z",
  check: "M20 6L9 17l-5-5",
  x: "M18 6L6 18M6 6l12 12",
  bolt: "M13 2L3 14h9l-1 8 10-12h-9l1-8z",
  cpu: "M9 3v2m6-2v2M9 19v2m6-2v2M3 9h2m-2 6h2m14-6h2m-2 6h2M7 5h10a2 2 0 012 2v10a2 2 0 01-2 2H7a2 2 0 01-2-2V7a2 2 0 012-2zm2 4h6v6H9V9z",
  chip: "M9 3v2m6-2v2M9 19v2m6-2v2M3 9h2m-2 6h2m14-6h2m-2 6h2M7 5h10a2 2 0 012 2v10a2 2 0 01-2 2H7a2 2 0 01-2-2V7a2 2 0 012-2zm2 4h6v6H9V9z",
  memory: "M6 4h12v16H6V4zm-2 4h2m-2 4h2m-2 4h2m12-8h2m-2 4h2m-2 4h2M9 8h6v8H9V8z",
  storage: "M4 6h16v4H4V6zm0 8h16v4H4v-4zm3-6h.01M7 16h.01",
  database: "M12 3c4.97 0 9 1.34 9 3s-4.03 3-9 3-9-1.34-9-3 4.03-3 9-3zm9 6c0 1.66-4.03 3-9 3s-9-1.34-9-3m18 6c0 1.66-4.03 3-9 3s-9-1.34-9-3v-6m18 0v6",
  shield: "M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z",
  lock: "M5 11h14v10H5V11zm3 0V7a4 4 0 018 0v4",
  key: "M21 2l-2 2m-7.61 7.61a5.5 5.5 0 11-7.778 7.778 5.5 5.5 0 017.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4",
  network: "M12 5a2 2 0 100-4 2 2 0 000 4zm-7 14a2 2 0 100-4 2 2 0 000 4zm14 0a2 2 0 100-4 2 2 0 000 4zM12 5v6m0 0l-6 4m6-4l6 4",
  router: "M3 14h18v5H3v-5zm4 2.5h.01M11 16.5h.01M17 16.5h.01M7 14V9m10 5V9M12 14V6",
  switch: "M4 6h16v12H4V6zm3 4h4m-4 4h4m4-4h2m-2 4h2",
  server: "M4 5h16v5H4V5zm0 9h16v5H4v-5zm3-6.5h.01M7 16.5h.01",
  port: "M4 7h16v10H4V7zm4 4v2m4-2v2m4-2v2",
  wifi: "M5 12.55a11 11 0 0114.08 0M8.53 16.11a6 6 0 016.95 0M12 20h.01",
  antenna: "M12 12v9m0-9l-4-4m4 4l4-4M5 5a9.9 9.9 0 0114 0M8 8a5.6 5.6 0 018 0",
  cable: "M4 12h6m4 0h6M10 9h4v6h-4V9z",
  fiber: "M3 12c4-6 8 6 12 0s4 0 6 0",
  cloud: "M18 10h-1.26A8 8 0 109 20h9a5 5 0 000-10z",
  globe: "M12 2a10 10 0 100 20 10 10 0 000-20zm-9.5 10h19M12 2a15 15 0 014 10 15 15 0 01-4 10 15 15 0 01-4-10 15 15 0 014-10z",
  terminal: "M4 17l6-6-6-6m8 14h8",
  code: "M16 18l6-6-6-6M8 6l-6 6 6 6",
  layers: "M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5",
  gauge: "M12 14l4-4M3.34 19a10 10 0 1117.32 0",
  activity: "M22 12h-4l-3 9L9 3l-3 9H2",
  clock: "M12 2a10 10 0 100 20 10 10 0 000-20zm0 5v5l4 2",
  eye: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zm11-3a3 3 0 100 6 3 3 0 000-6z",
  alert: "M12 2a10 10 0 100 20 10 10 0 000-20zm0 6v5m0 4h.01",
  settings: "M12 15a3 3 0 100-6 3 3 0 000 6zm7.4-2.5a1 1 0 00.2 1.1l.1.1a2 2 0 01-2.8 2.8l-.1-.1a1 1 0 00-1.1-.2 1 1 0 00-.6.9V18a2 2 0 01-4 0v-.1a1 1 0 00-.7-.9 1 1 0 00-1.1.2l-.1.1a2 2 0 01-2.8-2.8l.1-.1a1 1 0 00.2-1.1 1 1 0 00-.9-.6H6a2 2 0 010-4h.1a1 1 0 00.9-.7 1 1 0 00-.2-1.1l-.1-.1a2 2 0 012.8-2.8l.1.1a1 1 0 001.1.2H11a1 1 0 00.6-.9V6a2 2 0 014 0v.1a1 1 0 00.6.9 1 1 0 001.1-.2l.1-.1a2 2 0 012.8 2.8l-.1.1a1 1 0 00-.2 1.1V11a1 1 0 00.9.6H18a2 2 0 010 4h-.1a1 1 0 00-.5.9z",
};

function renderIconGlyph(name, cx, cy, boxSize, color) {
  const iconPath = ICON_PATHS[name];
  if (!iconPath) return null;
  const scale = boxSize / 24;
  const ox = cx - 12 * scale;
  const oy = cy - 12 * scale;
  return el("g", { transform: `translate(${W(ox)} ${W(oy)}) scale(${W(scale)})` }, {
    children: [
      el("path", {
        d: iconPath,
        fill: "none",
        stroke: color,
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    ],
  });
}

function defs(theme) {
  const light = luminance(resolveColor("bg", theme)) > 0.5;
  const fc = light ? "#0f172a" : "#000000";
  const ops = light ? [0.06, 0.1, 0.15] : [0.3, 0.42, 0.55];
  const shadow = (id, dy, dev, op) => el("filter", { id, x: "-30%", y: "-30%", width: "160%", height: "160%" }, {
    children: [el("feDropShadow", { dx: "0", dy: String(dy), stdDeviation: String(dev), "flood-color": fc, "flood-opacity": String(op) })],
  });
  const dotColor = light ? "#0f172a" : "#e2e8f0";
  const dotPattern = el("pattern", { id: "bg-dots", width: "24", height: "24", patternUnits: "userSpaceOnUse" }, {
    children: [el("circle", { cx: "12", cy: "12", r: "1", fill: dotColor, opacity: light ? "0.06" : "0.07" })],
  });
  const glowColor = light ? "#ffffff" : resolveColor("primary", theme);
  const bgGlow = el("radialGradient", { id: "bg-glow", cx: "50%", cy: "12%", r: "70%" }, {
    children: [
      el("stop", { offset: "0%", "stop-color": glowColor, "stop-opacity": light ? "0.75" : "0.10" }),
      el("stop", { offset: "100%", "stop-color": glowColor, "stop-opacity": "0" }),
    ],
  });
  return el("defs", {}, {
    children: [
      shadow("elev-1", 2, 4, ops[0]),
      shadow("elev-2", 6, 10, ops[1]),
      shadow("elev-3", 12, 18, ops[2]),
      dotPattern,
      bgGlow,
    ],
  });
}

/** 整帧：背景 + 全部实体（按 order 顺序） */
export function sceneElement(skel, theme, frame) {
  const { w, h } = skel.canvas;
  let stageTf;
  if (frame.camera) {
    const { cx, cy, zoom } = frame.camera;
    if (zoom !== 1 || cx !== w / 2 || cy !== h / 2) {
      stageTf = `translate(${W(w / 2)} ${W(h / 2)}) scale(${W(zoom)}) translate(${W(-cx)} ${W(-cy)})`;
    }
  }
  const children = [
    defs(theme),
    el("rect", { id: "bg", x: "0", y: "0", width: W(w), height: W(h), fill: resolveColor(skel.background, theme) }),
    el("rect", { x: "0", y: "0", width: W(w), height: W(h), fill: "url(#bg-glow)", "pointer-events": "none" }),
    el("rect", { x: "0", y: "0", width: W(w), height: W(h), fill: "url(#bg-dots)", "pointer-events": "none" }),
    el("g", { id: "stage", ...(stageTf ? { transform: stageTf } : {}) }, {
      children: frame.order
        .map((id) => entityElement(skel.index[id], frame.byId[id], theme, frame.t))
        .filter((t) => t !== null),
    }),
  ];
  return el("svg", {
    xmlns: "http://www.w3.org/2000/svg",
    viewBox: `0 0 ${w} ${h}`,
    width: String(w),
    height: String(h),
    "data-t": r2(frame.t),
  }, { children });
}

/* ------------------------------------------------------------------ */
/* 序列化（Node）/ 挂载（浏览器）                                       */
/* ------------------------------------------------------------------ */

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const VOID_TAGS = new Set(["feDropShadow"]);

export function toSvgString(tree, indent = 0) {
  const pad = "  ".repeat(indent);
  const attrs = Object.entries(tree.attrs ?? {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` ${k}="${esc(v)}"`)
    .join("");
  if (tree.text !== undefined && tree.text !== null) {
    return `${pad}<${tree.tag}${attrs}>${esc(tree.text)}</${tree.tag}>`;
  }
  if (tree.rawChildren !== undefined && tree.rawChildren !== null) {
    return `${pad}<${tree.tag}${attrs}>\n${tree.rawChildren}\n${pad}</${tree.tag}>`;
  }
  const kids = tree.children ?? [];
  if (kids.length === 0) {
    return VOID_TAGS.has(tree.tag) ? `${pad}<${tree.tag}${attrs}/>` : `${pad}<${tree.tag}${attrs}/>`;
  }
  const inner = kids.map((c) => toSvgString(c, indent + 1)).join("\n");
  return `${pad}<${tree.tag}${attrs}>\n${inner}\n${pad}</${tree.tag}>`;
}

/** 浏览器侧：把元素树挂进 DOM（与 toSvgString 同源，绝不各写一份） */
export function mountElement(doc, tree) {
  const node = doc.createElementNS("http://www.w3.org/2000/svg", tree.tag);
  for (const [k, v] of Object.entries(tree.attrs ?? {})) {
    if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  if (tree.text !== undefined && tree.text !== null) node.textContent = tree.text;
  if (tree.rawChildren !== undefined && tree.rawChildren !== null) {
    node.innerHTML = tree.rawChildren;
    return node;
  }
  for (const c of tree.children ?? []) node.appendChild(mountElement(doc, c));
  return node;
}
