// 渲染层公开出口。外部（CLI / 验证脚本）只许 import 本文件。
//
// [ADR-0008] SVG 主后端 + 单文件 HTML。两条用法：
//   ① 整片：`build(prepared)` → 一个 .html 字符串（可播放、离线自包含）
//   ② 抽任一帧：`renderFrameSVG(prepared, t)` → SVG 字符串（Node 侧，纯函数）
// 两者共用同一个 packages/render/src/svg.mjs：**不存在第二份渲染实现**。

import { skeleton } from "./src/skeleton.mjs";
import { sceneElement, toSvgString } from "./src/svg.mjs";
import { buildHtml } from "./src/html.mjs";
import { DEFAULT_THEME } from "./src/theme.mjs";

export { skeleton } from "./src/skeleton.mjs";
export { buildHtml } from "./src/html.mjs";
export { sceneElement, entityElement, toSvgString, mountElement, resolveColor, blend } from "./src/svg.mjs";
export { DEFAULT_THEME, DATASHEET_LIGHT, THEMES, TOKENS, themeByName, mergeTheme } from "./src/theme.mjs";

/**
 * 组装渲染所需的一切（纯数据 + 采样器）。
 * @param {{scene:object, layout:object, program:object, theme?:object, sample:function}} input
 */
export function prepare({ scene, layout, program, sample, theme }) {
  return {
    theme: theme ?? DEFAULT_THEME,
    skeleton: skeleton(scene, layout, theme ?? DEFAULT_THEME),
    program,
    sample,
  };
}

/** 任意 t 的一帧 → SVG 字符串（纯函数：同样的入参永远得到同样的字节） */
export function renderFrameSVG(prepared, t) {
  return `${toSvgString(sceneElement(prepared.skeleton, prepared.theme, prepared.sample(t)))}\n`;
}

/** 展开成完整 HTML（可播放的单文件） */
export function build(prepared, options = {}) {
  return buildHtml({
    program: prepared.program,
    skeleton: prepared.skeleton,
    theme: prepared.theme,
    title: options.title,
    autoplay: options.autoplay,
    meta: options.meta,
  });
}
