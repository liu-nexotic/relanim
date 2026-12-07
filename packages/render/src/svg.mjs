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
  if (dashed && p >= 1) return { "stroke-dasharray": "8 5" };
  const L = Math.max(0.01, len);
  // [T-051] p=0 时 dashoffset 恰落在 dash/gap 边界上，round cap 会画出
  // 一个直径=线宽的零长度圆点（librsvg 实测）——加 opacity:0 彻底隐藏。
  // p>0 时不多出任何属性（产物逐字节不变）。
  if (p <= 0) return { "stroke-dasharray": W(L), "stroke-dashoffset": W(L), opacity: "0" };
  return { "stroke-dasharray": W(L), "stroke-dashoffset": W(L * (1 - Math.min(1, Math.max(0, p)))) };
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
function edgeElement(ent, state, theme, stroke, headMode) {
  const pts = ent.edge.points;
  const lineColor = stroke === "none" ? resolveColor("fg", theme) : stroke;
  const sw = strokeWidthFor(ent.content.thickness);
  const dashed = ent.content.dashed === true;
  let len = 0;
  let bestSeg = 0;
  let bestLen = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    len += d;
    if (d > bestLen) { bestLen = d; bestSeg = i; }
  }
  const children = [
    el("polyline", {
      points: pts.map((p) => `${W(p[0])},${W(p[1])}`).join(" "),
      fill: "none",
      stroke: lineColor,
      "stroke-width": W(sw),
      "stroke-linejoin": "round",
      "stroke-linecap": "round",
      ...dashAttrs(len, state.stroke_progress, dashed),
    }),
  ];
  const hl = sw >= 3 ? 13 : 9;
  const hw = sw >= 3 ? 6.5 : 5;
  // [T-051] 头部与线体共用 stroke_progress 门控（dashAttrs 用同一进度）
  const p = Math.min(1, Math.max(0, state.stroke_progress ?? 1));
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
  const tfs = 14;
  const tw = Math.max(40, estTextW(tagText, tfs) + 16);
  const th = 24;
  const tx = w - tw - 14;
  const ty = 12;
  return el("g", {}, {
    children: [
      el("rect", { x: W(tx), y: W(ty), width: W(tw), height: W(th), rx: W(th / 2), ry: W(th / 2), fill: bgColor }),
      el("text", {
        x: W(tx + tw / 2), y: W(ty + th / 2), "dominant-baseline": "central", "text-anchor": "middle",
        "font-family": theme.fontFamily, "font-size": W(tfs), "font-weight": "700",
        fill: onPaint(bgColor, "fg", theme),
      }, { text: tagText }),
    ],
  });
}

/** 形状几何（在 [0,w]×[0,h] 的局部坐标里） */
function body(ent, state, theme, fill) {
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

      // 1) card 变体：白底 + 顶部主题色标题栏 + 描边（工程芯片/模块容器）
      if (variant === "card") {
        const headerH = Math.min(h * 0.36, Math.max(ent.font.size * 1.85, 52));
        const borderColor = stroke !== "none" ? stroke : accent;
        const kids = [
          el("rect", {
            x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx),
            fill: surf, stroke: borderColor, "stroke-width": "2.5",
            ...(fx ? { filter: fx } : {}),
          }),
          el("path", { d: topRoundedPath(w, headerH, rx), fill: accent }),
          el("text", {
            x: W(w / 2), y: W(headerH / 2), "dominant-baseline": "central", "text-anchor": "middle",
            "font-family": theme.fontFamily, "font-size": W(ent.font.size), "font-weight": String(Math.max(ent.font.weight, 700)),
            fill: onPaint(accent, "fg", theme),
          }, { text: revealText(ent.content.text ?? "", state.text_reveal) }),
        ];
        if (extras.length > 0) {
          const subFs = Math.max(14, Math.round(ent.font.size * 0.62));
          const subColor = resolveColor("muted", theme);
          extras.forEach((line, idx) => {
            const ly = headerH + 22 + subFs * 0.5 + idx * (subFs * 1.45);
            kids.push(el("text", {
              x: W(w / 2), y: W(ly), "dominant-baseline": "central", "text-anchor": "middle",
              "font-family": theme.fontFamily, "font-size": W(subFs), "font-weight": "400",
              fill: subColor,
            }, { text: state.text_reveal >= 0.5 ? line : "" }));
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
        boxFill = blend(surf, accent, isLight ? 0.13 : 0.24);
        boxStrokeAttrs = strokeAttrs(stroke !== "none" ? stroke : accent, 1.8);
        textFill = onPaint(boxFill, ent.text, theme);
      } else if (variant === "outline" || variant === "dashed") {
        boxFill = ent.fill === "none" ? "none" : surf;
        boxStrokeAttrs = strokeAttrs(stroke !== "none" ? stroke : accent, 2.2, variant === "dashed");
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
        return edgeElement(ent, state, theme, stroke, "none");
      }
      const vertical = ent.content.orientation === "vertical";
      const len = vertical ? h : w;
      const sw = strokeWidthFor(ent.content.thickness);
      return el("line", {
        x1: "0",
        y1: vertical ? "0" : W(h / 2),
        x2: vertical ? "0" : W(w),
        y2: vertical ? W(h) : W(h / 2),
        stroke: stroke === "none" ? resolveColor("fg", theme) : stroke,
        "stroke-width": W(sw), "stroke-linecap": "round",
        ...dashAttrs(len, state.stroke_progress, ent.content.dashed === true),
      });
    }

    case "arrow": {
      if (ent.edge && Array.isArray(ent.edge.points) && ent.edge.points.length >= 2) {
        return edgeElement(ent, state, theme, stroke, ent.content.head ?? "end");
      }
      const sw = strokeWidthFor(ent.content.thickness);
      const len = w - 12;
      const lineColor = stroke === "none" ? resolveColor("fg", theme) : stroke;
      // [T-051] 头部随线体受 stroke_progress 门控（progress=0 → 不渲染，ADR-0036 追注 §5）
      // p=1 时顶点串与修前逐字节相同（base-first、深度 12/半宽 6）
      const pr = Math.min(1, Math.max(0, state.stroke_progress ?? 1));
      const hs = arrowHeadScale(pr);
      const headEl = hs > 0 ? [el("polygon", {
        points: `${W(w - 12 * hs)},${W(h / 2 - 6 * hs)} ${W(w)},${W(h / 2)} ${W(w - 12 * hs)},${W(h / 2 + 6 * hs)}`,
        fill: lineColor,
      })] : [];
      return el("g", {}, {
        children: [
          el("line", {
            x1: "0", y1: W(h / 2), x2: W(w - 12), y2: W(h / 2),
            stroke: lineColor,
            "stroke-width": W(sw), "stroke-linecap": "round",
            ...dashAttrs(len, state.stroke_progress, ent.content.dashed === true),
          }),
          ...headEl,
        ],
      });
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

    case "icon":
      return el("circle", { cx: W(w / 2), cy: W(h / 2), r: W(Math.min(w, h) / 2), fill });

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
export function entityElement(ent, state, theme) {
  if (!ent || !state) return null;
  const o = state.opacity;
  const flash = state.flash;
  if (o <= 1e-4 && !(flash > 1e-4)) return null;

  const cx = state.x + state.w / 2;
  const cy = state.y + state.h / 2;
  const tf = `translate(${W(cx)} ${W(cy)}) rotate(${W(state.rotate)}) scale(${W(state.scale)}) translate(${W(-state.w / 2)} ${W(-state.h / 2)})`;

  const fill = resolvePaint(ent, state, theme);
  const children = [body(ent, state, theme, fill)];
  if (flash > 1e-4) {
    children.push(el("rect", {
      x: "0", y: "0", width: W(state.w), height: W(state.h),
      rx: W(Math.min(state.w, state.h) / 2), ry: W(Math.min(state.w, state.h) / 2),
      fill: "#ffffff", opacity: W(flash * 0.85),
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

function defs(theme) {
  const light = luminance(resolveColor("bg", theme)) > 0.5;
  const fc = light ? "#1a3a55" : "#000";
  const ops = light ? [0.14, 0.2, 0.28] : [0.35, 0.45, 0.55];
  const shadow = (id, dy, dev, op) => el("filter", { id, x: "-30%", y: "-30%", width: "160%", height: "160%" }, {
    children: [el("feDropShadow", { dx: "0", dy: String(dy), stdDeviation: String(dev), "flood-color": fc, "flood-opacity": String(op) })],
  });
  return el("defs", {}, {
    children: [shadow("elev-1", 2, 3, ops[0]), shadow("elev-2", 4, 6, ops[1]), shadow("elev-3", 8, 12, ops[2])],
  });
}

/** 整帧：背景 + 全部实体（按 order 顺序） */
export function sceneElement(skel, theme, frame) {
  const { w, h } = skel.canvas;
  const children = [
    defs(theme),
    el("rect", { id: "bg", x: "0", y: "0", width: W(w), height: W(h), fill: resolveColor(skel.background, theme) }),
    el("g", { id: "stage" }, {
      children: frame.order
        .map((id) => entityElement(skel.index[id], frame.byId[id], theme))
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
  for (const c of tree.children ?? []) node.appendChild(mountElement(doc, c));
  return node;
}
