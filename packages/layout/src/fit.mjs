// 文字溢出与底部字幕安全区数值预检（纯函数，无外部依赖）。
// 复算 text / badge 在最终布局盒下的横向与纵向范围，在无图/无 VLM 时提前拦截溢出。

import { DEFAULTS } from "../../core/index.mjs";
import { FONT_TOKENS, textWidth } from "./units.mjs";

/**
 * 检查场景中每个 text / badge 实体在 layout.boxes 中是否发生文字溢出。
 * 可选 subtitleSafeBottom（如 130）：检查实体底边是否侵入画布底部字幕安全带。
 * @returns {{ ok: boolean, problems: Array<{id:string, label:string, detail:string}> }}
 */
export function checkTextFit(scene, layout, options = {}) {
  const boxes = layout?.boxes ?? {};
  const canvas = layout?.canvas ?? { w: 1920, h: 1080 };
  const fontScale = Math.min(canvas.w, canvas.h) / 1080;
  const subtitleMargin = typeof options.subtitleSafeBottom === "number" ? options.subtitleSafeBottom : 0;
  const problems = [];

  for (const e of scene?.entities ?? []) {
    if (e.hidden === true) continue;
    const box = boxes[e.id];
    if (!box) continue;
    const { y, w, h } = box;
    if (subtitleMargin > 0 && y + h > canvas.h - subtitleMargin + 0.5) {
      problems.push({
        id: e.id,
        label: "subtitle_safe",
        detail: `底边 y=${Math.round(y + h)} > 字幕安全上限 ${Math.round(canvas.h - subtitleMargin)}`,
      });
    }

    const kind = e.type;
    if (kind !== "text" && kind !== "badge") continue;
    const style = e.style ?? {};
    const content = e.content ?? {};
    const baseFs = FONT_TOKENS[style.font_size] ?? FONT_TOKENS[DEFAULTS.style.fontSize];
    const fs = baseFs * fontScale;
    const weight = style.weight ?? DEFAULTS.style.weight;
    const variant = style.variant ?? DEFAULTS.style.variant;
    const valign = style.valign ?? DEFAULTS.style.valign;
    const extras = [];
    if (content.subtitle) extras.push(content.subtitle);
    if (Array.isArray(content.lines)) {
      for (const l of content.lines) if (l) extras.push(l);
    }

    const rows = [];
    let availW = w;
    if (kind === "text") {
      const subFs = Math.max(13, Math.round(fs * 0.56));
      const mainH = fs * 1.2;
      const gap = Math.max(6, subFs * 0.45);
      const totalH = mainH + extras.length * (subFs * 1.35 + gap * 0.4);
      const y0 = valign === "top" ? fs * 0.6 : Math.max(fs * 0.6, (h - totalH) / 2 + mainH / 2);
      rows.push(["text", textWidth(content.text, fs, weight), y0, fs]);
      extras.forEach((line, i) => {
        const ly = y0 + mainH * 0.55 + gap + i * (subFs * 1.45) + subFs * 0.45;
        rows.push([`extra${i}`, textWidth(line, subFs, "regular"), ly, subFs]);
      });
    } else if (kind === "badge" && variant === "card") {
      const headerH = Math.min(h * 0.36, Math.max(fs * 1.85, 52));
      const subFs = Math.max(14, Math.round(fs * 0.62));
      rows.push(["header", textWidth(content.text, fs, "bold"), headerH / 2 + 1, fs]);
      extras.forEach((line, i) => {
        const ly = headerH + 24 + subFs * 0.5 + i * (subFs * 1.48);
        rows.push([`extra${i}`, textWidth(line, subFs, "regular"), ly, subFs]);
      });
      availW = w - 24;
    } else {
      const hasMulti = extras.length > 0 || valign !== "middle" || Boolean(content.tag);
      const padX = hasMulti ? 20 : 16;
      const subFs = Math.max(14, Math.round(fs * 0.72));
      const lineStep = subFs * 1.42;
      const blockH = fs * 1.2 + (extras.length > 0 ? 8 + extras.length * lineStep : 0);
      let y0;
      if (valign === "top") y0 = Math.max(22, fs * 0.95);
      else if (valign === "bottom") y0 = h - blockH + fs * 0.55 - 12;
      else y0 = (h - blockH) / 2 + fs * 0.6;
      rows.push(["text", textWidth(content.text, fs, weight), y0, fs]);
      extras.forEach((line, i) => {
        const ly = y0 + fs * 0.65 + 8 + i * lineStep + subFs * 0.45;
        rows.push([`extra${i}`, textWidth(line, subFs, "regular"), ly, subFs]);
      });
      availW = w - 2 * padX;
    }

    for (const [label, tw, ly, fpx] of rows) {
      if (tw > availW + 0.5) {
        problems.push({
          id: e.id,
          label,
          detail: `横向溢出 ${Math.round(tw)}px > ${Math.round(availW)}px`,
        });
      }
      if (ly + fpx / 2 > h + 0.5) {
        problems.push({
          id: e.id,
          label,
          detail: `纵向溢出底边 y=${Math.round(ly + fpx / 2)} > h=${Math.round(h)}`,
        });
      }
      if (ly - fpx / 2 < -0.5) {
        problems.push({
          id: e.id,
          label,
          detail: `纵向溢出顶边 y=${Math.round(ly - fpx / 2)} < 0`,
        });
      }
    }
  }

  return { ok: problems.length === 0, problems };
}
