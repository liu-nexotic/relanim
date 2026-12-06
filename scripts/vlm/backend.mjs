// VLM 后端解析（T-041 / ADR-0026）—— **没有隐式默认端点**。
//
// 为什么：框架只依赖"一个 OpenAI 兼容的视觉端点"，本地 8B / 云端 flash 都只是配置。
// 静默假设 127.0.0.1:8082 = 换台机器就变成神秘的 ECONNREFUSED。
//
// 优先级（后者覆盖前者）：内置默认（无） ← 配置文件 ← 环境变量 ← CLI 参数
//
// 安全：apiKey 只在本进程内使用；任何日志/错误只显示"已配置（长度 N）"。

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);
const SOURCE_RANK = { default: 0, file: 1, env: 2, flag: 3 };

/** 规整 baseURL：既接受"到 /v1"，也接受完整到 /chat/completions。返回不带尾斜杠的根。 */
export function normalizeBase(raw) {
  let s = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (/\/chat\/completions$/i.test(s)) s = s.slice(0, -"/chat/completions".length).replace(/\/+$/, "");
  if (/\/v1$/i.test(s)) return s;
  return `${s}/v1`;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function readConfigFile() {
  const path = process.env.VLM_CONFIG || join(ROOT, "vlm.config.json");
  if (!existsSync(path)) return { file: null, path };
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return { file: j && typeof j === "object" ? j : null, path };
  } catch (e) {
    return { file: null, path, error: `${path} 不是合法 JSON：${e.message}` };
  }
}

/** 单次失败重试 1 次的策略留在 client；这里只做配置合并。 */
export function resolveBackend({ flags = {} } = {}) {
  const errors = [];
  const { file, path: configPath, error: fileError } = readConfigFile();
  if (fileError) errors.push(fileError);

  const pick = ({ env, file: fileKey, flag }) => {
    const chain = [
      ["flag", flags[flag]],
      ["env", process.env[env]],
      ["file", file?.[fileKey]],
      ["default", undefined],
    ];
    for (const [source, v] of chain) {
      if (v !== undefined && v !== null && String(v).trim() !== "") return { value: String(v).trim(), source };
    }
    return { value: undefined, source: "default" };
  };

  const base = pick({ env: "VLM_BASE_URL", file: "baseURL", flag: "baseURL" });
  const model = pick({ env: "VLM_MODEL", file: "model", flag: "model" });
  const apiKeyEnv = pick({ env: "VLM_API_KEY_ENV", file: "apiKeyEnv", flag: "apiKeyEnv" });
  const apiKeyDirect = file?.apiKey ? { value: String(file.apiKey).trim(), source: "file" } : { value: undefined, source: "default" };

  // 环境变量里直接给 key 的最高优先级；--api-key-env 指向的变量次之；文件 apiKey 兜底（仅调试）。
  let apiKey;
  if (process.env.VLM_API_KEY) apiKey = { value: process.env.VLM_API_KEY.trim(), source: "env" };
  else if (apiKeyDirect.value) apiKey = apiKeyDirect;

  if (!base.value) {
    const err = new Error(
      missingBackendMessage(configPath) +
        (errors.length ? `\n（读取配置时：${errors.join("；")}）` : ""),
    );
    err.code = "VLM_NO_BACKEND";
    throw err;
  }
  if (!model.value) {
    const err = new Error(
      "VLM 未配置 model —— 端点必须显式指定模型名（不猜默认值）。\n" +
        "  本地：VLM_MODEL=qwen3-vl-8b（或任意本地服务暴露的模型名）\n" +
        "  云端：VLM_MODEL=qwen3.8-flash（必须真吃图；qwen3.7-max 不吃图）\n" +
        "  也可以写在 vlm.config.json 的 \"model\" 字段，或用 --model 覆盖。",
    );
    err.code = "VLM_NO_MODEL";
    throw err;
  }

  const baseURL = normalizeBase(base.value);
  const host = hostOf(baseURL);
  const isLocal = LOCAL_HOSTS.has(host);

  // managed = 本工具负责 start/stop。只有"本机端点 + 显式开启"才成立；远端永远不管理。
  const manageFlag = pick({ env: "VLM_MANAGE", file: "manage", flag: "manage" });
  const manageRequested = ["1", "true", "yes", "on"].includes(String(manageFlag.value ?? "").toLowerCase());
  const managed = isLocal && manageRequested;

  // apiKeyEnv 指向的变量存在则取它（覆盖文件里的 apiKey）。
  if (!apiKey?.value && apiKeyEnv.value) {
    const v = process.env[apiKeyEnv.value];
    if (v && v.trim()) apiKey = { value: v.trim(), source: "env" };
  }

  const source = [base.source, model.source, apiKey?.source, managed ? manageFlag.source : "default"]
    .reduce((a, b) => (SOURCE_RANK[b] > SOURCE_RANK[a] ? b : a), "default");

  return {
    baseURL,
    chatURL: `${baseURL}/chat/completions`,
    healthURL: `${baseURL.replace(/\/v1$/i, "")}/health`,
    apiKey: apiKey?.value,
    apiKeyConfigured: Boolean(apiKey?.value),
    apiKeyLength: apiKey?.value?.length ?? 0,
    model: model.value,
    managed,
    isLocal,
    manageRequested,
    source,
    configPath,
    warnings: errors,
  };
}

/** 缺配置时的报错：给出两条可复制示例，而不是让人猜。 */
function missingBackendMessage(configPath) {
  return [
    "VLM 未配置后端 —— 本工具没有内置默认端点（不静默假设 localhost）。",
    "",
    "给一个 OpenAI 兼容的视觉端点，任选一种：",
    "",
    "  1) 本地（仅当本机有 `vl` 命令时；需要显式开启管理）",
    "     VLM_BASE_URL=http://127.0.0.1:8082 VLM_MODEL=qwen3-vl-8b VLM_MANAGE=1 \\",
    "       npm run vlm:check -- demos/bench-01",
    "",
    "  2) 云端（Token Plan / 任意 OpenAI 兼容服务，需 Bearer key）",
    "     VLM_BASE_URL=https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1 \\",
    "     VLM_API_KEY=<key> VLM_MODEL=qwen3.8-flash \\",
    "       npm run vlm:check -- demos/bench-01 --no-start",
    "",
    `  或复制 vlm.config.example.json 为 vlm.config.json 并填好（当前查找：${configPath}）。`,
  ].join("\n");
}

/** 输出用的后端摘要 —— **不含 key 本身**。 */
export function describeBackend(b) {
  return `${b.source} · ${b.model} · managed=${b.managed ? "yes" : "no"}`;
}
