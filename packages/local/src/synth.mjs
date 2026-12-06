// 适配层总编排（T-026 核心）。
//
// 契约（ADR-0018）：
//   synth({scene,timeline,via})
//     ① 永远先算出**引擎 HTML** —— 它就是回退产物，也是"同输入同输出"的基准
//     ② via === "engine"        → 直接返回引擎 HTML
//     ③ via === "local"         → 探测端点 → 不可用/超时/不合格 → **原样**返回引擎 HTML
//     ④ via === "local" 且成功  → 引擎 HTML + 模型叠层（模型只贡献样式与文案）
//
// 返回值的 `html` 在**任何回退情形**下都与 `via:"engine"` 逐字节相同。

import { buildEngineHtml } from "./engine.mjs";
import { probe, DEFAULT_BASE_URL, DEFAULT_MODEL } from "./probe.mjs";
import { chat } from "./client.mjs";
import { toPrompt } from "./prompt.mjs";
import { postprocess } from "./postprocess.mjs";
import { validate, validatePage } from "./validate.mjs";
import { mergeIntoEngine } from "./merge.mjs";

/**
 * @param {{scene:object, timeline:object, via?:"engine"|"local", title?:string,
 *          themeName?:string, autoplay?:boolean, target?:string,
 *          baseUrl?:string, model?:string, maxTokens?:number, temperature?:number,
 *          timeoutMs?:number, probeTimeoutMs?:number, maxChars?:number}} input
 * @returns {Promise<object>} 见文件头契约
 */
export async function synth(input) {
  const via = input.via ?? "engine";
  const built = buildEngineHtml(input);
  const engineHtml = built.html;
  const common = {
    html: engineHtml,
    via: "engine",
    reason: "via=engine",
    engineBytes: engineHtml.length,
    bytes: engineHtml.length,
    layout: built.layout,
    program: built.program,
    theme: built.theme,
    fixes: [],
    health: null,
    model: null,
    digest: null,
    fragment: null,
  };
  if (via !== "local") return common;

  const baseUrl = input.baseUrl ?? DEFAULT_BASE_URL;
  const modelId = input.model ?? DEFAULT_MODEL;

  // ① 健康闸门：短探测，不可用直接回退（不等生成超时）
  const health = await probe(baseUrl, { timeoutMs: input.probeTimeoutMs ?? 1500 });
  if (!health.ok) return { ...common, reason: `endpoint ${health.reason}`, health };

  // ② 翻译 → 推理（硬超时）
  const { system, user, digest } = toPrompt({ scene: input.scene, timeline: input.timeline, layout: built.layout, theme: built.theme });
  let r;
  try {
    r = await chat({
      baseUrl, model: modelId, system, user,
      maxTokens: input.maxTokens ?? 320,
      temperature: input.temperature ?? 0,
      timeoutMs: input.timeoutMs ?? 60000,
    });
  } catch (e) {
    return { ...common, reason: `chat-failed: ${e?.message ?? e}`, health, digest };
  }

  // ③ 后处理 → 校验片段
  const pp = postprocess(r.text, { maxChars: input.maxChars ?? 1200 });
  const v = validate(pp.fragment);
  if (!v.ok) {
    return { ...common, reason: `invalid-fragment: ${v.failures.join(",")}`, health, digest, model: r, raw: r.text, fixes: pp.fixes };
  }

  // ④ 合成 → 校验整页
  let merged;
  try {
    merged = mergeIntoEngine(engineHtml, pp.fragment, { theme: built.theme });
  } catch (e) {
    return { ...common, reason: `merge-failed: ${e?.message ?? e}`, health, digest, model: r, raw: r.text, fixes: pp.fixes };
  }
  const pv = validatePage(merged);
  if (!pv.ok) {
    return { ...common, reason: `invalid-page: ${pv.failures.join(",")}`, health, digest, model: r, raw: r.text, fixes: pp.fixes };
  }

  return {
    ...common,
    html: merged,
    via: "local",
    reason: "ok",
    bytes: merged.length,
    health,
    digest,
    model: r,
    raw: r.text,
    fragment: pp.fragment,
    truncated: pp.truncated,
    fixes: pp.fixes,
    fragmentCheck: v,
    pageCheck: pv,
  };
}
