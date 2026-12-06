// Token 计量仪表（design.md §5.1 的"硬上限"必须可实测，否则预算就是空话）。
//
// [ADR-0014] 零依赖 + 可复现：不引入 tiktoken/BPE，用确定性的字符类估算器。
// 估算是**有意的上界偏保守**：宁可高估，也不让通道悄悄超出预算。
//
// 估算规则（可复现、与运行环境无关）：
//   · CJK / 全角字符（含 ①②③）        → 1 token / 字
//   · 每一段"非空白 ASCII"连续串         → max(1, ceil(len / 4)) token
//   · 空白（空格 / 换行 / 制表）         → 0 token（仅作分隔）
//
// 依据：主流 BPE 词表对英文约 4 字符/token，对 CJK 约 1 字/token。
// 实测对照见 `scripts/feedback-meter.mjs`（会打印每个通道的真实字符数与估算 token）。

const WIDE = (cp) =>
  (cp >= 0x1100 && cp <= 0x115f) || // 韩文字母
  (cp >= 0x2e80 && cp <= 0xa4cf) || // CJK 部首/汉字/假名
  (cp >= 0xac00 && cp <= 0xd7a3) || // 韩文音节
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe30 && cp <= 0xfe6f) ||
  (cp >= 0xff00 && cp <= 0xff60) || // 全角
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x2460 && cp <= 0x24ff) || // ①②③
  (cp >= 0x2000 && cp <= 0x206f);   // 通用标点（…—— 等中文常用）

/** 估算字符串的 token 数（确定性、零依赖） */
export function countTokens(text) {
  if (text === null || text === undefined) return 0;
  const s = String(text);
  let tokens = 0;
  let asciiRun = 0;
  const flush = () => {
    if (asciiRun > 0) {
      tokens += Math.max(1, Math.ceil(asciiRun / 4));
      asciiRun = 0;
    }
  };
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x20) { flush(); continue; }         // 空白：分隔
    if (WIDE(cp)) { flush(); tokens += 1; continue; } // 宽字符：1 字 1 token
    asciiRun += 1;
  }
  flush();
  return tokens;
}

/** 字符数（计量仪表里一并展示，便于人工核对估算器） */
export const charCount = (text) => (text ? [...String(text)].length : 0);

/**
 * 硬上限强制：超限则**自动摘要**（截断 + 省略号），保证返回值永不超预算。
 * 逃生口 `--verbose` 由调用方绕过本函数（见 index.mjs）。
 * @returns {{text:string, tokens:number, capped:boolean}}
 */
export function enforceBudget(text, budget) {
  const s = String(text ?? "");
  const t = countTokens(s);
  if (t <= budget) return { text: s, tokens: t, capped: false };
  // 逐字符剪，直到估算值落回预算内（留 0 余量，宁可少不可多）
  const chars = [...s];
  let cut = chars.length;
  while (cut > 0 && countTokens(chars.slice(0, cut).join("") + "…") > budget) cut -= 1;
  const out = chars.slice(0, cut).join("") + "…";
  return { text: out, tokens: countTokens(out), capped: true };
}

/** 各通道的 token 预算（design.md §5.1；AGENTS.md §2.5 的硬约束） */
export const BUDGET = {
  compile: { normal: 10, abnormal: 150 },
  layout: { normal: 15, abnormal: 200 },
  timeline: { normal: 10, abnormal: 150 },
  checks: { normal: 20, abnormal: 300 },
  diff: { normal: 30, abnormal: 50 },
};

export const CHANNEL_ORDER = ["compile", "layout", "timeline", "checks", "diff"];

/** 统一出口的通道前缀（异常态才出现，正常态整行只有 "ok N e"） */
export const PREFIX = { compile: "C", layout: "L", timeline: "T", checks: "K", diff: "D" };
