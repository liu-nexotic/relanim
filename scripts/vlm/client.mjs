// OpenAI 兼容视觉端点客户端（T-036 / T-041 · ADR-0023 / ADR-0026）。
//
// **不绑定具体模型或端口**：端点、模型、key 全部由 `backend.mjs` 的 resolveBackend() 给出。
// 本地回环端点可以没有 key；云端端点带 `Authorization: Bearer <key>`。
// managed=true 时（仅本机 + 显式开启）才由本工具 `vl start|stop`；远端永远不管理。
// 失败策略：单次失败只重试 1 次 —— 本机曾被 10 秒重试循环把桌面打崩过。

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const RETRY = 1;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function headersFor(backend, extra = {}) {
  const h = { ...extra };
  if (backend?.apiKey) h.authorization = `Bearer ${backend.apiKey}`;
  return h;
}

/** 本机端点探活（/health）；远端端点没有这个约定，由 probe() 走 /models。 */
export async function health(backend, timeoutMs = 1500) {
  try {
    const res = await fetch(backend.healthURL, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const j = await res.json().catch(() => ({}));
    return j.status ? j.status === "ok" : true;
  } catch {
    return false;
  }
}

/** 鉴权/可达性预检：不烧 token，失败能直接说清是 401 还是连不上。
 *  200 → ok；401/403 → 鉴权失败；其它（含 404，部分兼容服务没有 /models）→ unknown，继续跑。 */
export async function probe(backend, timeoutMs = 8000) {
  if (backend.managed && (await health(backend, timeoutMs))) return { ok: true, status: 200, hint: "本机端点 /health 可访问" };
  try {
    const res = await fetch(`${backend.baseURL}/models`, {
      method: "GET",
      headers: headersFor(backend),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return { ok: true, status: res.status, hint: "GET /models 可访问" };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: res.status, hint: res.status === 401 ? "鉴权失败（API key 错误或未配置）" : "无权访问该端点" };
    }
    return { ok: true, status: res.status, hint: `GET /models 返回 ${res.status}，继续尝试补全接口`, unknown: true };
  } catch (e) {
    return { ok: false, status: 0, hint: `连不上 ${backend.baseURL}：${String(e.message ?? e).split("\n")[0]}` };
  }
}

/** 启动端点并轮询到 ready；最多等 30s。**只对本机 managed 后端有意义。** */
export async function start(backend, { log = () => {} } = {}) {
  if (!backend.managed) return { started: false, ready: true, skipped: "远端后端不管理端点" };
  if (await health(backend)) return { started: false, ready: true };
  try {
    execFileSync("vl", ["start"], { timeout: 30_000, stdio: "pipe" });
    log("端点: 启动中");
  } catch (e) {
    return { started: false, ready: false, error: `vl start 失败：${String(e.message ?? e).split("\n")[0]}` };
  }
  for (let i = 0; i < 30; i++) {
    if (await health(backend)) return { started: true, ready: true };
    await sleep(1000);
  }
  return { started: true, ready: false, error: "端点启动后 30s 内未就绪" };
}

/** 结束端点（只在本次调用启动过它、且 managed 时才调用） */
export function stop(backend, { log = () => {} } = {}) {
  if (!backend.managed) return false;
  try {
    execFileSync("vl", ["stop"], { timeout: 30_000, stdio: "pipe" });
    log("端点: 已停止（释放显存）");
    return true;
  } catch {
    return false;
  }
}

/** 常见"半个 JSON"修补：bbox 用 `}` 结尾、尾逗号、未闭合的数组/对象。
 *  只在严格 `JSON.parse` 失败后使用；不做语义猜测（坏 bbox 仍会被 cleanElements 丢掉）。 */
function repairJson(s) {
  let x = s;
  x = x.replace(/"bbox"\s*:\s*\[([^\]]*?)\}/g, (_m, inner) => `"bbox":[${inner}]`);
  // 模型有时漏掉元素对象的 `}`：`...],{` / `...],"key"`
  x = x.replace(/\]\s*,\s*\{/g, "]},{");
  x = x.replace(/\]\s*,\s*"/g, "]},");
  x = x.replace(/,\s*([}\]])/g, "$1");
  const count = (ch) => (x.match(new RegExp(`\\${ch}`, "g")) ?? []).length;
  if (count("[") > count("]")) x += "]".repeat(count("[") - count("]"));
  if (count("{") > count("}")) x += "}".repeat(count("{") - count("}"));
  return x;
}

/** 从可能带围栏/前后缀的文本里抠出 JSON */
export function extractJson(text) {
  if (typeof text !== "string") return null;
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const a = cleaned.indexOf("{");
  const b = cleaned.lastIndexOf("}");
  const c = cleaned.indexOf("[");
  const d = cleaned.lastIndexOf("]");
  const candidates = [];
  if (a >= 0 && b > a) candidates.push(cleaned.slice(a, b + 1));
  if (c >= 0 && d > c) candidates.push(cleaned.slice(c, d + 1));
  for (const s of candidates) {
    try { return JSON.parse(s); } catch { /* 试修补 */ }
    try { return JSON.parse(repairJson(s)); } catch { /* 试下一个 */ }
  }
  return null;
}

function normalizeReply(parsed) {
  if (!parsed) return null;
  if (Array.isArray(parsed)) return { elements: parsed };
  if (Array.isArray(parsed.elements)) return parsed;
  // 有些模型会包一层 {"result": {...}}
  for (const v of Object.values(parsed)) {
    if (v && Array.isArray(v.elements)) return v;
  }
  return null;
}

/**
 * 一次图像 → 元素表。
 * @param {string} pngPath
 * @param {string} prompt
 * @param {{backend:object, timeoutMs?:number}} opts
 * @returns {{ok:true, elements:Array, usage:object, ms:number, retried:boolean}|{ok:false, error:string, ms:number, usage?:object}}
 */
export async function observe(pngPath, prompt, { backend, timeoutMs = 120_000 } = {}) {
  const b64 = readFileSync(pngPath).toString("base64");
  const t0 = Date.now();
  let lastError = "";
  let usage = null;
  for (let attempt = 0; attempt <= RETRY; attempt++) {
    const sys = attempt === 0
      ? prompt
      : `${prompt}\n\nYour previous answer was not valid JSON. Reply with ONLY the JSON object, nothing else.`;
    const body = {
      model: backend.model,
      messages: [
        { role: "system", content: sys },
        {
          role: "user",
          content: [
            { type: "text", text: "List every visible element in this image." },
            { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
          ],
        },
      ],
      temperature: 0,
      max_tokens: 1536,
    };
    try {
      const res = await fetch(backend.chatURL, {
        method: "POST",
        headers: headersFor(backend, { "content-type": "application/json" }),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        lastError = `HTTP ${res.status} ${(await res.text()).slice(0, 160)}`;
        continue;
      }
      const j = await res.json();
      usage = j.usage ?? usage;
      const content = j.choices?.[0]?.message?.content ?? "";
      const parsed = normalizeReply(extractJson(content));
      if (parsed) {
        return { ok: true, elements: parsed.elements, usage, ms: Date.now() - t0, retried: attempt > 0 };
      }
      lastError = `JSON 解析失败：${String(content).replace(/\s+/g, " ").slice(0, 120)}`;
    } catch (e) {
      lastError = `请求失败：${String(e.message ?? e).split("\n")[0]}`;
    }
  }
  return { ok: false, error: lastError, ms: Date.now() - t0, usage };
}
