// 单位与几何基元：刻度、画布、区域盒、槽位、内容固有尺寸。
//
// 本文件是"关系量 → 像素"的唯一换算处。DSL 里出现的所有长度都是
// 刻度名（xs/sm/…）或**关系增量**（gap / margin / distance），不是坐标。

import { DEFAULTS } from "../../core/index.mjs";

export const SIZE_TOKENS = { none: 0, xs: 4, sm: 8, md: 16, lg: 24, xl: 40 };

// [ADR-0034] 1080p 基准字号刻度（1920×1080 下可读性校准）
export const FONT_TOKENS = {
  xs: 14, sm: 18, md: 22, lg: 26, xl: 32, "2xl": 42, "3xl": 54, "4xl": 68,
};

/** 画布基准边：长边固定 1080（1080p 基准），另一条边按比例取整 */
export const CANVAS_BASE = 1080;

const ASPECTS = {
  "16:9": 16 / 9, "9:16": 9 / 16, "4:3": 4 / 3, "3:2": 3 / 2, "1:1": 1, "21:9": 21 / 9,
};

/** 长度：数值直接用，刻度名查表，其它 → fallback */
export function length(value, fallback = SIZE_TOKENS.md) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && Object.hasOwn(SIZE_TOKENS, value)) return SIZE_TOKENS[value];
  return fallback;
}

export function canvasSize(aspect) {
  const r = ASPECTS[aspect] ?? ASPECTS["16:9"];
  if (r >= 1) return { w: Math.round(CANVAS_BASE * r), h: CANVAS_BASE };
  return { w: CANVAS_BASE, h: Math.round(CANVAS_BASE / r) };
}

/** 区域盒：anchor 决定贴哪条边/哪个角，coverage 决定沿各轴的覆盖率 */
export function regionBox(region, canvas) {
  const coverage = typeof region.coverage === "number" ? region.coverage : DEFAULTS.region.coverage;
  const cw = coverage * canvas.w;
  const ch = coverage * canvas.h;
  const W = canvas.w;
  const H = canvas.h;
  switch (region.anchor) {
    case "top": return { x: 0, y: 0, w: W, h: ch };
    case "bottom": return { x: 0, y: H - ch, w: W, h: ch };
    case "left": return { x: 0, y: 0, w: cw, h: H };
    case "right": return { x: W - cw, y: 0, w: cw, h: H };
    case "center": return { x: (W - cw) / 2, y: (H - ch) / 2, w: cw, h: ch };
    case "top-left": return { x: 0, y: 0, w: cw, h: ch };
    case "top-right": return { x: W - cw, y: 0, w: cw, h: ch };
    case "bottom-left": return { x: 0, y: H - ch, w: cw, h: ch };
    case "bottom-right": return { x: W - cw, y: H - ch, w: cw, h: ch };
    default: return { x: 0, y: 0, w: W, h: H };
  }
}

export function inset(box, pad) {
  return { x: box.x + pad, y: box.y + pad, w: Math.max(0, box.w - 2 * pad), h: Math.max(0, box.h - 2 * pad) };
}

/**
 * 把盒切成 cols×rows 网格，返回行优先的一维槽位数组。
 * 槽位是"建议位置"（内部 medium 档），不是硬约束。
 */
export function splitSlots(box, cols, rows) {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const cw = box.w / c;
  const ch = box.h / r;
  const out = [];
  for (let i = 0; i < c * r; i++) {
    const row = Math.floor(i / c);
    const col = i % c;
    out.push({ x: box.x + col * cw, y: box.y + row * ch, w: cw, h: ch });
  }
  return out;
}

/** 槽位下标 → 盒（越界则夹到最后一个槽） */
export function slotAt(slots, index) {
  if (slots.length === 0) return null;
  return slots[Math.min(Math.max(0, index), slots.length - 1)];
}

/* ------------------------------------------------------------------ */
/* 内容固有尺寸（确定性启发式，不含字体度量）                            */
/* ------------------------------------------------------------------ */

// 全角判定：CJK / 全角标点 / 圈号等 → 1em；空格 0.3em；
// ASCII 宽大写（M/W）0.82em、其余大写 0.68em、数字 0.58em、其余 0.55em
function charWidth(cp) {
  if (cp === 0x20 || cp === 0x3000) return 0.3;
  if (cp >= 0x1100 && cp <= 0x115f) return 1;
  if (cp >= 0x2e80 && cp <= 0xa4cf) return 1;
  if (cp >= 0xac00 && cp <= 0xd7a3) return 1;
  if (cp >= 0xf900 && cp <= 0xfaff) return 1;
  if (cp >= 0xfe30 && cp <= 0xfe6f) return 1;
  if (cp >= 0xff00 && cp <= 0xff60) return 1;
  if (cp >= 0xffe0 && cp <= 0xffe6) return 1;
  if (cp >= 0x2460 && cp <= 0x24ff) return 1; // ①②③
  if (cp === 0x4d || cp === 0x57) return 0.82; // M, W
  if (cp >= 0x41 && cp <= 0x5a) return 0.68; // A-Z
  if (cp >= 0x30 && cp <= 0x39) return 0.58; // 0-9
  return 0.55;
}

const WEIGHT_WIDTH_FACTOR = {
  light: 1,
  regular: 1,
  medium: 1.05,
  bold: 1.12,
};

export function textWidth(text, fontSize, weight = "regular") {
  let em = 0;
  for (const ch of String(text ?? "")) em += charWidth(ch.codePointAt(0));
  const factor = WEIGHT_WIDTH_FACTOR[weight] ?? 1;
  return em * fontSize * factor;
}

/** 内容固有尺寸：只依赖实体声明（type / content / style），与求解无关 */
export function entitySize(entity) {
  const style = entity.style || {};
  const fs = FONT_TOKENS[style.font_size] ?? FONT_TOKENS[DEFAULTS.style.fontSize];
  const weight = style.weight ?? DEFAULTS.style.weight;
  const content = entity.content || {};
  switch (entity.type) {
    case "text": {
      const subFs = Math.max(12, Math.round(fs * 0.62));
      const extraLines = (content.subtitle ? [content.subtitle] : []).concat(Array.isArray(content.lines) ? content.lines : []);
      const maxW = Math.max(textWidth(content.text, fs, weight), ...extraLines.map((l) => textWidth(l, subFs, "regular")));
      const h = fs * 1.4 + extraLines.length * (subFs * 1.45);
      return { w: maxW, h };
    }
    case "badge": {
      const pad = SIZE_TOKENS.md;
      const badgeWeight = style.variant === "card" ? "bold" : weight;
      const subFs = Math.max(14, Math.round(fs * 0.72));
      const extraLines = (content.subtitle ? [content.subtitle] : []).concat(Array.isArray(content.lines) ? content.lines : []);
      const maxW = Math.max(textWidth(content.text, fs, badgeWeight), ...extraLines.map((l) => textWidth(l, subFs, "regular")));
      const h = fs * 1.4 + (extraLines.length > 0 ? 8 + extraLines.length * (subFs * 1.45) : 0) + 2 * SIZE_TOKENS.sm;
      return { w: maxW + 2 * pad, h };
    }
    case "rect":
      return { w: 160, h: 100 };
    case "circle": {
      const ratio = typeof content.ratio === "number" ? content.ratio : 1;
      const d = 160 * Math.min(Math.max(ratio, 0.2), 2);
      return { w: d, h: d };
    }
    case "polygon":
      return { w: 140, h: 140 };
    case "line":
      return content.orientation === "vertical" ? { w: 2, h: 240 } : { w: 240, h: 2 };
    case "arrow":
      return content.style === "elbow" ? { w: 160, h: 120 } : { w: 240, h: 2 };
    case "image": {
      // [ADR-0025 §2.3] image 固有尺寸：fit=contain/fill 时可声明 `ratio`（宽高比，
      // 数值型比例值，与 circle.ratio / progress.value 同类，不违反零坐标）。
      // 未声明 ratio → 维持 240×180 历史缺省（既有场景字节级零回归）。
      const fit = content.fit ?? DEFAULTS.content.fit;
      const ratio = typeof content.ratio === "number" && Number.isFinite(content.ratio)
        ? Math.min(Math.max(content.ratio, 0.2), 5)
        : null;
      if (ratio !== null) {
        const h = 180;
        return { w: Math.round(180 * ratio), h };
      }
      return fit === "contain" ? { w: 240, h: 180 } : { w: 320, h: 180 };
    }
    case "icon":
      return { w: 32, h: 32 };
    case "progress":
      return { w: 240, h: 12 };
    case "chart":
      return { w: 320, h: 200 };
    case "group":
      return { w: 0, h: 0 }; // group 尺寸由子实体并集推导（求解后）
    default:
      return { w: 100, h: 60 };
  }
}
