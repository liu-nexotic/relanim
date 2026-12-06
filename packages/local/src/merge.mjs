// 适配层·合成：把模型片段**叠加**到引擎页面上。
//
// [ADR-0018] 分层不变：
//   引擎页面 = 动画本体（确定性、可播放、window.relanim 播放入口）
//   模型片段 = 样式化的"说明叠层"（加速项，只贡献文案与样式）
// 因此模型再离谱也**动不了动画核心**：叠层被放在 `#stage` 之前，只占左下角。

const STYLE_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;

/** #rrggbb → rgba(r,g,b,a)；非 hex（token 引用）退回中性黑 */
export function hexAlpha(hex, alpha) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return `rgba(0,0,0,${alpha})`;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/** 叠层样式：全部由主题派生（确定性），并给叠层元素建立独立命名空间 */
export function overlayStyle(theme, id = "relanim-poster") {
  const c = theme?.colors ?? {};
  const fg = c.fg ?? "#e9edf7";
  const accent = c.accent ?? c.primary ?? "#4f8cff";
  const bg = c.bg ?? "#0f1220";
  const font = theme?.fontFamily ?? "system-ui, sans-serif";
  return `  /* [ADR-0018] relanim local adapter —— 模型片段叠层（由主题派生，确定性） */
  #${id} { position: fixed; left: 0; bottom: 0; z-index: 2; margin: 0;
    box-sizing: border-box; max-width: min(46ch, 46vw); max-height: 62vh; overflow: hidden;
    padding: 18px 22px; border-left: 3px solid ${accent};
    background: ${hexAlpha(bg, 0.86)}; color: ${fg}; font-family: ${font};
    font-size: 15px; line-height: 1.5; }
  #${id} h1 { margin: 0 0 6px; font-size: 1.3em; line-height: 1.25; }
  #${id} h2 { margin: 0 0 6px; font-size: 1.1em; }
  #${id} p { margin: 0 0 8px; }
  #${id} ul, #${id} ol { margin: 0; padding-left: 1.2em; }
  #${id} li { margin: 2px 0; }
  #${id} img { max-width: 100%; height: auto; }
  @media (max-width: 720px) { #${id} { max-width: 92vw; max-height: 40vh; } }`;
}

/**
 * 把模型片段合并进引擎页面。
 * @param {string} engineHtml `buildEngineHtml()` 的产物
 * @param {string} fragment   `postprocess()` 的产物
 * @param {{theme?:object, id?:string}} [opts]
 * @returns {string} 新的整页 HTML
 */
export function mergeIntoEngine(engineHtml, fragment, { theme, id = "relanim-poster" } = {}) {
  const anchors = [
    ["\n</style>\n</head>", "引擎 <style> 结束锚点"],
    ["<style>\n", "引擎 <style> 起始锚点"],
    ['<div id="stage" data-t="0"></div>', "舞台 div 锚点"],
  ];
  for (const [a, what] of anchors) {
    if (!engineHtml.includes(a)) throw new Error(`引擎页面缺少${what}（渲染层产物变了？）`);
  }

  const modelCss = [...fragment.matchAll(STYLE_RE)].map((m) => m[1]).join("\n").trim();
  const body = fragment.replace(STYLE_RE, "").trim();
  if (!body) throw new Error("模型片段去掉 <style> 后为空");

  let out = engineHtml;
  // 1) 叠层规则追加在引擎 <style> 末尾
  out = out.replace("\n</style>\n</head>", `\n${overlayStyle(theme, id)}\n</style>\n</head>`);
  // 2) 模型内联样式插在引擎 <style> **之前**：同特异性时引擎规则胜出，
  //    模型改不动引擎的 html/body/#stage 布局（这是"模型动不了动画核心"的机制保证）
  if (modelCss) {
    out = out.replace("<style>\n", `<style id="relanim-model-style">\n${modelCss}\n</style>\n<style>\n`);
  }
  // 3) 片段本体作为叠层插在舞台之前
  out = out.replace(
    '<div id="stage" data-t="0"></div>',
    `<div id="${id}">\n${body}\n</div>\n<div id="stage" data-t="0"></div>`,
  );
  return out;
}
