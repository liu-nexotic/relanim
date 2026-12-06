// 适配层·端点健康检查（gate）。
//
// [ADR-0018] 端点不是 systemd 服务（需要 `webgen start`），随时可能不在。
// **闸门必须先探测、且探测本身要短**：不可用就直接走回退，绝不等生成超时。

export const DEFAULT_BASE_URL = process.env.WEBGEN_ENDPOINT ?? "http://127.0.0.1:8081/v1";
export const DEFAULT_MODEL = process.env.WEBGEN_MODEL ?? "webgen-4b";

const trimSlash = (s) => String(s).replace(/\/+$/, "");

/**
 * 探测 `GET {base}/models`。
 * @param {string} [baseUrl]
 * @param {{timeoutMs?:number}} [opts]  默认 1500ms —— 端点在本机，超过就是没在跑
 * @returns {Promise<{ok:boolean, baseUrl:string, status:number|null, ids:string[],
 *                    model:string|null, latencyMs:number, reason:string}>}
 */
export async function probe(baseUrl = DEFAULT_BASE_URL, { timeoutMs = 1500 } = {}) {
  const base = trimSlash(baseUrl);
  const t0 = performance.now();
  const done = (o) => ({ baseUrl: base, status: null, ids: [], model: null, ...o, latencyMs: Math.round(performance.now() - t0) });
  try {
    const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(timeoutMs) });
    let ids = [];
    try {
      const body = await res.json();
      ids = (body?.data ?? []).map((m) => m?.id).filter(Boolean);
    } catch { /* 非 JSON 也算可达，但没有模型清单 */ }
    return done({ ok: res.ok, status: res.status, ids, model: ids[0] ?? null, reason: res.ok ? "ok" : `http-${res.status}` });
  } catch (e) {
    const name = e?.name ?? "";
    const reason = name === "TimeoutError" || name === "AbortError"
      ? `timeout>${timeoutMs}ms`
      : `unreachable:${e?.cause?.code ?? e?.code ?? e?.message ?? e}`;
    return done({ ok: false, reason });
  }
}
