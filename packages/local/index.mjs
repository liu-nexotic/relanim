// 本地模型适配层公开出口（T-026 · 阶段 6）。
//
// 定位（ADR-0002 / ADR-0003 / **ADR-0018**）：本地模型是**加速项**，
// **不在确定性核心链路上**。引擎自带的确定性渲染才是兜底 ——
// 模型不可用或产物不合格时必须**无感回退**，且与纯引擎路径**逐字节一致**。
//
// 一句话契约：
//   引擎产物 →(toPrompt)→ 模型可理解的提示 →(chat)→ 原始 HTML
//   →(postprocess 剥围栏/去外链/补闭合/限长)→(validate)→(mergeIntoEngine)→ 整页 HTML
//   任一步失败 → 原样返回引擎 HTML。
//
//   const r = await synth({ scene, timeline, via: "local" });
//   r.html      // 最终 HTML（回退时与 via:"engine" 逐字节相同）
//   r.via       // "local" | "engine"
//   r.reason    // "ok" | "via=engine" | "endpoint ..." | "chat-failed: ..." | "invalid-..."
//   r.fixes     // 后处理做了哪些修补（剥围栏 / 补闭合 / …）

export { DEFAULT_BASE_URL, DEFAULT_MODEL, probe } from "./src/probe.mjs";
export { chat } from "./src/client.mjs";
export { buildEngineHtml, DEFAULT_THEME_NAME } from "./src/engine.mjs";
export { toPrompt, digestScene } from "./src/prompt.mjs";
export { postprocess, stripFence, extractFragment, sanitize, balance } from "./src/postprocess.mjs";
export { validate, validatePage, isBalanced, plainText } from "./src/validate.mjs";
export { mergeIntoEngine, overlayStyle, hexAlpha } from "./src/merge.mjs";
export { synth } from "./src/synth.mjs";
