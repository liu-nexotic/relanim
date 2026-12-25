// 骨架：scene + 布局盒 → 渲染层要画的东西（**静止几何 + 样式**，不含时间）。
//
// 分层边界（docs/design.md §2）：
//   布局层给坐标（layout.boxes）· 时间轴层给属性（sample(t)）· 渲染层只管画。
//   本文件不参与任何求解，也不读时间轴 —— 它只把"要画什么"整理成纯数据，
//   让 packages/render/src/svg.mjs 能对任意一帧做纯函数式渲染。

import { FONT_TOKENS } from "../../layout/index.mjs";
import { DEFAULTS } from "../../core/index.mjs";

const RADIUS_PX = { none: 0, sm: 6, md: 12, lg: 24 };

/**
 * @param {object} scene      scene.json
 * @param {object} layout     compile(scene) 的结果
 * @param {object} theme      packages/render/src/theme.mjs 的 DEFAULT_THEME
 */
export function skeleton(scene, layout, theme) {
  const boxes = layout.boxes ?? {};
  const order = (layout.order ?? Object.keys(boxes)).filter((id) => boxes[id]);
  const byId = new Map((scene?.entities ?? []).map((e) => [e.id, e]));
  const fontScale = Math.min(layout.canvas.w, layout.canvas.h) / 1080;

  const entities = [];
  for (const id of order) {
    const e = byId.get(id);
    if (!e || e.type === "group") continue; // group 无独立盒，只是结构
    const box = boxes[id];
    const style = e.style ?? {};
    const content = e.content ?? {};
    const baseFs = FONT_TOKENS[style.font_size] ?? FONT_TOKENS[DEFAULTS.style.fontSize];
    const fs = Math.round(baseFs * fontScale * 100) / 100;

    // 颜色：按实体类型决定"哪一个 token 是主色"
    let fillToken = style.fill ?? null;
    if (fillToken === null && (e.type === "badge")) fillToken = content.tone ?? DEFAULTS.content.tone;
    if (fillToken === null && (e.type === "rect" || e.type === "polygon" || e.type === "icon" || e.type === "image" || e.type === "chart")) fillToken = "muted";
    if (fillToken === null && e.type === "circle") fillToken = "primary";
    const strokeToken = style.stroke ?? ((e.type === "line" || e.type === "arrow") ? "fg" : null);
    const textToken = style.color ?? DEFAULTS.style.color;

    const radius = style.radius ?? DEFAULTS.style.radius;
    const radiusVal = radius === "full" ? -1 : (theme.radius?.[radius] ?? RADIUS_PX[radius] ?? 0);
    entities.push({
      id,
      kind: e.type,
      edge: layout.edges?.[id] ?? null,
      box: { x: box.x, y: box.y, w: box.w, h: box.h },
      tags: e.tags ?? [],
      content: {
        text: content.text ?? null,
        name: content.name ?? null,
        icon: content.icon ?? null,
        subtitle: content.subtitle ?? null,
        lines: Array.isArray(content.lines) ? content.lines : null,
        tag: content.tag ?? null,
        orientation: content.orientation ?? null,
        thickness: content.thickness ?? null,
        dashed: content.dashed === true,
        flow: content.flow === true,
        head: content.head ?? null,
        label: content.label ?? null,
        arrowStyle: content.style ?? null,
        fit: content.fit ?? null,
        src: content.src ?? null,
        alt: content.alt ?? null,
        svg: content.svg ?? null,
        svgBox: Array.isArray(content.svg_box) ? content.svg_box : null,
        children: content.children ?? null,
      },
      fill: fillToken,
      stroke: strokeToken,
      text: textToken,
      variant: style.variant ?? DEFAULTS.style.variant,
      valign: style.valign ?? DEFAULTS.style.valign,
      font: {
        size: fs,
        weight: theme.weight[style.weight] ?? theme.weight[DEFAULTS.style.weight],
        anchor: style.align === "center" ? "middle" : style.align === "right" ? "end" : "start",
        align: style.align ?? DEFAULTS.style.align,
        explicitAlign: style.align ?? null,
      },
      radius: radiusVal,
      elevation: theme.elevation[style.elevation] ?? theme.elevation[DEFAULTS.style.elevation],
      baseOpacity: typeof style.opacity === "number" ? style.opacity : DEFAULTS.style.opacity,
    });
  }

  return {
    canvas: { w: layout.canvas.w, h: layout.canvas.h },
    background: scene?.canvas?.background ?? DEFAULTS.canvas.background,
    entities,
    index: Object.fromEntries(entities.map((e) => [e.id, e])),
  };
}
