// 适配层·推理客户端（OpenAI 兼容的 /chat/completions，零依赖）。
//
// [ADR-0018] 一切阻塞调用必须可中断：本函数的 `timeoutMs` 是硬上限，
// 超时抛错 → 上层 `synth()` 无感回退。绝不把"等模型"塞进确定性链路。

const trimSlash = (s) => String(s).replace(/\/+$/, "");

/**
 * @param {{baseUrl:string, model:string, system?:string, user:string,
 *          maxTokens?:number, temperature?:number, timeoutMs?:number}} input
 * @returns {Promise<{text:string, model:string, finishReason:string|null,
 *                    usage:object|null, latencyMs:number, ttftMs:number|null}>}
 */
export async function chat({ baseUrl, model, system, user, maxTokens = 320, temperature = 0, timeoutMs = 60000 }) {
  const messages = [];
  if (system) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: user });

  const body = {
    model,
    messages,
    max_tokens: maxTokens,
    temperature,
    stream: false,
    // llama.cpp 扩展：让采样在最坏情况下也可复现（demo 用）
    seed: 0,
  };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new DOMException(`timeout>${timeoutMs}ms`, "TimeoutError")), timeoutMs);
  const t0 = performance.now();
  try {
    const res = await fetch(`${trimSlash(baseUrl)}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      throw new Error(`http-${res.status}${t ? `: ${t.slice(0, 160)}` : ""}`);
    }
    const json = await res.json();
    const choice = json?.choices?.[0] ?? {};
    const text = choice.message?.content ?? choice.text ?? "";
    if (!text) throw new Error("empty-completion");
    return {
      text,
      model: json?.model ?? model,
      finishReason: choice.finish_reason ?? null,
      usage: json?.usage ?? null,
      latencyMs: Math.round(performance.now() - t0),
      ttftMs: null,
    };
  } finally {
    clearTimeout(timer);
  }
}
