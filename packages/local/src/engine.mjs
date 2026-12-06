// 适配层·确定性侧：用现有四层编译出**引擎自带的 HTML**。
//
// 这是回退路径，也是"同输入同输出"的比较基准。
// 只读 import 上游（layout / timeline / render），复刻 `packages/cli/bin/compile.mjs`
// 的入参（title / autoplay / meta / theme），保证与 `relanim compile` 逐字节一致。

import { compile as layoutCompile } from "../../layout/index.mjs";
import { compileTimeline, createSampler } from "../../timeline/index.mjs";
import { prepare, build } from "../../render/index.mjs";
import { themeByName } from "../../render/src/theme.mjs";

export const DEFAULT_THEME_NAME = "relanim-dark";

/**
 * @param {{scene:object, timeline:object, title?:string, themeName?:string,
 *          autoplay?:boolean, target?:string}} input
 * @returns {{html:string, layout:object, program:object, theme:object, title:string}}
 */
export function buildEngineHtml({ scene, timeline, title, themeName, autoplay, target }) {
  const layout = layoutCompile(scene);
  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
  if (!program) throw new Error(`timeline: ${diagnostics?.unsupported?.join("; ") ?? "compile failed"}`);
  const theme = themeByName(themeName ?? DEFAULT_THEME_NAME);
  const prepared = prepare({ scene, layout, program, sample: createSampler(program), theme });
  const t = title ?? scene?.meta?.title ?? target ?? "relanim";
  return {
    html: build(prepared, {
      title: t,
      autoplay: autoplay !== false,
      meta: { scene: scene?.meta ?? {}, timeline: timeline?.meta ?? {} },
    }),
    layout,
    program,
    theme,
    title: t,
  };
}
