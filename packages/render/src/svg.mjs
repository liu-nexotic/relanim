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

/** 正文色：按底色亮度在 fg/bg 之间二选一（纯函数，不引入任何状态） */
function onPaint(fill, prefer, theme) {
  const want = resolveColor(prefer, theme);
  const contrast = luminance(want);
  const back = luminance(fill);
  if (Math.abs(contrast - back) >= 0.25) return want;
  return back > 0.5 ? theme.colors.bg : theme.colors.fg;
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

function dashAttrs(len, p) {
  const L = Math.max(0.01, len);
  return { "stroke-dasharray": W(L), "stroke-dashoffset": W(L * (1 - Math.min(1, Math.max(0, p)))) };
}

/**
 * 形状描边属性（`circle` / `polygon` / `badge`）。
 *
 * [ADR-0022] `stroke` 是 `references/entity-catalog.md` 的**通用 style 键**，
 * 这三种类型必须能透传 —— 否则 `fill:"none"` + `stroke:"fg"` 的空心圆/圆环渲染成**完全不可见**。
 * 与 `fill` 可以同时存在（实心带描边）。
 *
 * 口径：**只在场景真的声明了 `stroke` 时才出属性**。未声明（null）或显式 `"none"`
 * 一律不出 —— 既有场景（实测 0 处给这三种类型写 stroke）的产物字节因此保持不变。
 * `line` 是另一条口径：骨架层给它的默认 stroke 是 `"fg"`（线无描边即无意义，见 skeleton.mjs）。
 */
function strokeAttrs(color) {
  if (!color || color === "none") return {};
  return { stroke: color, "stroke-width": "2" };
}

function revealText(text, p) {
  if (p >= 1) return text;
  if (p <= 0) return "";
  const chars = Array.from(text);
  return chars.slice(0, Math.max(0, Math.round(chars.length * p))).join("");
}

/**
 * [ADR-0028] connects 折线：局部坐标点列 → polyline（可被 draw 动作沿长度生长）。
 * `head` 为真时在末端画箭头三角（方向取最后一个非零段）。
 */
function edgeElement(ent, state, theme, stroke, head) {
  const pts = ent.edge.points;
  const lineColor = stroke === "none" ? resolveColor("fg", theme) : stroke;
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  const children = [
    el("polyline", {
      points: pts.map((p) => `${W(p[0])},${W(p[1])}`).join(" "),
      fill: "none",
      stroke: lineColor,
      "stroke-width": "2",
      "stroke-linejoin": "round",
      "stroke-linecap": "round",
      ...dashAttrs(len, state.stroke_progress),
    }),
  ];
  if (head) {
    let i = pts.length - 1;
    while (i > 0 && Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) < 1e-6) i--;
    if (i > 0) {
      const [ax, ay] = pts[i - 1];
      const [bx, by] = pts[i];
      const dx = bx - ax;
      const dy = by - ay;
      const d = Math.hypot(dx, dy) || 1;
      const ux = dx / d;
      const uy = dy / d;
      const hl = 9;
      const hw = 5;
      const px = -uy;
      const py = ux;
      children.push(el("polygon", {
        points: `${W(bx)},${W(by)} ${W(bx - ux * hl + px * hw)},${W(by - uy * hl + py * hw)} ${W(bx - ux * hl - px * hw)},${W(by - uy * hl - py * hw)}`,
        fill: lineColor,
      }));
    }
  }
  return el("g", {}, { children });
}

/** 形状几何（在 [0,w]×[0,h] 的局部坐标里） */
function body(ent, state, theme, fill) {
  const { w, h } = state;
  const stroke = resolveColor(ent.stroke, theme);
  const fx = ent.elevation > 0 ? `url(#elev-${ent.elevation})` : undefined;
  const rr = ent.radius < 0 ? Math.min(w, h) / 2 : Math.min(ent.radius, Math.min(w, h) / 2);
  // morph：把 shape 0→1 解释为"圆角 → 胶囊"（ADR-0012 §4）
  const rx = state.shape > 0 ? rr + (Math.min(w, h) / 2 - rr) * state.shape : rr;

  switch (ent.kind) {
    case "text":
      return el("text", {
        x: ent.font.align === "center" ? W(w / 2) : ent.font.align === "right" ? W(w) : "0",
        y: W(h / 2),
        "dominant-baseline": "central",
        "text-anchor": ent.font.anchor,
        "font-family": theme.fontFamily,
        "font-size": W(ent.font.size),
        "font-weight": String(ent.font.weight),
        fill,
      }, { text: revealText(ent.content.text ?? "", state.text_reveal) });

    case "badge": {
      return el("g", {}, {
        children: [
          el("rect", { x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx), fill, ...strokeAttrs(stroke) }),
          el("text", {
            x: W(w / 2), y: W(h / 2), "dominant-baseline": "central", "text-anchor": "middle",
            "font-family": theme.fontFamily, "font-size": W(ent.font.size), "font-weight": String(ent.font.weight),
            fill: onPaint(fill, ent.text, theme),
          }, { text: revealText(ent.content.text ?? "", state.text_reveal) }),
        ],
      });
    }

    case "circle":
      return el("ellipse", { cx: W(w / 2), cy: W(h / 2), rx: W(w / 2), ry: W(h / 2), fill, ...strokeAttrs(stroke) });

    case "polygon":
      return el("polygon", { points: `${W(w / 2)},0 ${W(w)},${W(h)} 0,${W(h)}`, fill, ...strokeAttrs(stroke) });

    case "line": {
      if (ent.edge && Array.isArray(ent.edge.points) && ent.edge.points.length >= 2) {
        return edgeElement(ent, state, theme, stroke, false);
      }
      // 方向决定几何：竖直 = 沿 y 走满 h（布局给 lines 的盒是 2×240 / 240×2，
      // 见 packages/layout/src/units.mjs）。水平分支保持原样（既有产物字节不变）。
      const vertical = ent.content.orientation === "vertical";
      const len = vertical ? h : w;
      return el("line", {
        x1: "0",
        y1: vertical ? "0" : W(h / 2),
        x2: vertical ? "0" : W(w),
        y2: vertical ? W(h) : W(h / 2),
        stroke: stroke === "none" ? resolveColor("fg", theme) : stroke,
        "stroke-width": "2", "stroke-linecap": "round",
        ...dashAttrs(len, state.stroke_progress),
      });
    }

    case "arrow": {
      if (ent.edge && Array.isArray(ent.edge.points) && ent.edge.points.length >= 2) {
        return edgeElement(ent, state, theme, stroke, (ent.content.head ?? "end") !== "none");
      }
      const len = w - 12;
      return el("g", {}, {
        children: [
          el("line", {
            x1: "0", y1: W(h / 2), x2: W(w - 12), y2: W(h / 2),
            stroke: stroke === "none" ? resolveColor("fg", theme) : stroke,
            "stroke-width": "2", "stroke-linecap": "round",
            ...dashAttrs(len, state.stroke_progress),
          }),
          el("polygon", {
            points: `${W(w - 12)},${W(h / 2 - 6)} ${W(w)},${W(h / 2)} ${W(w - 12)},${W(h / 2 + 6)}`,
            fill: stroke === "none" ? resolveColor("fg", theme) : stroke,
          }),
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
      // 非 data: 的 src 走占位图标；布局层会同时写一条清晰诊断，不静默失败。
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

    default:
      return el("rect", { x: "0", y: "0", width: W(w), height: W(h), rx: W(rx), ry: W(rx), fill, ...(fx ? { filter: fx } : {}) });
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

function defs() {
  const shadow = (id, dy, dev, op) => el("filter", { id, x: "-30%", y: "-30%", width: "160%", height: "160%" }, {
    children: [el("feDropShadow", { dx: "0", dy: String(dy), stdDeviation: String(dev), "flood-color": "#000", "flood-opacity": String(op) })],
  });
  return el("defs", {}, {
    children: [shadow("elev-1", 2, 3, 0.35), shadow("elev-2", 4, 6, 0.45), shadow("elev-3", 8, 12, 0.55)],
  });
}

/** 整帧：背景 + 全部实体（按 order 顺序） */
export function sceneElement(skel, theme, frame) {
  const { w, h } = skel.canvas;
  const children = [
    defs(),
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
