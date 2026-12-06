// 适配层·后处理：模型原始输出 → 可安全嵌入引擎页面的 HTML 片段。
//
// [ADR-0018] 本地模型是**加速项**，不在确定性核心链路上。本模块**只做减法与修补**，
// 从不"理解"模型输出：剥围栏、去外链、补闭合、限长。修不动的交给 `validate()`
// 判不合格，由上层 `synth()` 无感回退到引擎确定性渲染。
//
// 实测两个稳定特征（`ui-01` 复现 + `ranim-07` 复现，2026-10-17，WEBGEN-4B Q4_K_M）：
//   ① 输出裹 markdown 代码围栏，围栏前还有一段"当然可以！…"的寒暄
//   ② 长输出必然截断：`max_tokens=400` 时 `finish_reason=length`，`</html>` 不闭合

/** HTML 空元素（无闭合标签） */
const VOID = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

/** 一次扫完一个标签（含属性），或一段注释/文本 */
const TAG = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;

/** 唯一化并保持出现顺序 */
const uniq = (a) => [...new Set(a)];

/**
 * ① 剥围栏：去掉 markdown 代码围栏与围栏外的寒暄。
 * 围栏未闭合（模型被截断）时，取围栏之后到结尾的全部内容。
 * @returns {{text:string, fixes:string[]}}
 */
export function stripFence(raw) {
  const fixes = [];
  let text = String(raw ?? "");
  const lines = text.split("\n");
  const open = lines.findIndex((l) => /^[ \t]*(`{3,}|~{3,})/.test(l));
  if (open >= 0) {
    const marker = /^[ \t]*(`{3,}|~{3,})/.exec(lines[open])[1][0]; // ` 或 ~
    let close = -1;
    for (let i = lines.length - 1; i > open; i--) {
      const t = lines[i].trim();
      if (t.length >= 3 && [...t].every((c) => c === marker)) { close = i; break; }
    }
    if (lines.slice(0, open).join("\n").trim()) fixes.push("preamble-dropped");
    fixes.push(close < 0 ? "fence-unterminated" : "fence-stripped");
    return { text: lines.slice(open + 1, close < 0 ? lines.length : close).join("\n"), fixes };
  }
  // 没围栏，但开头有寒暄 → 从第一个真正的标签开始切
  const m = /<[a-zA-Z!/]/.exec(text);
  if (m && m.index > 0 && /[A-Za-z\u4e00-\u9fff]/.test(text.slice(0, m.index))) {
    fixes.push("preamble-dropped");
    text = text.slice(m.index);
  }
  return { text, fixes };
}

/**
 * ② 整页 → 片段：模型有时仍然吐一整个文档，这里只保留 `<body>` 里层。
 * @returns {{text:string, fixes:string[]}}
 */
export function extractFragment(text) {
  const fixes = [];
  let s = String(text ?? "");
  if (!/<!DOCTYPE|<html\b|<head\b|<body\b/i.test(s)) return { text: s, fixes };

  fixes.push("unwrapped-document");
  const bodyOpen = /<body\b[^>]*>/i.exec(s);
  if (bodyOpen) {
    const rest = s.slice(bodyOpen.index + bodyOpen[0].length);
    const close = /<\/body\s*>/i.exec(rest);
    if (!close) fixes.push("body-unterminated");
    return { text: close ? rest.slice(0, close.index) : rest, fixes };
  }
  const headClose = /<\/head\s*>/i.exec(s);
  // 模型在 <head> 里就被 max_tokens 截断 → 片段是垃圾，交给 validate 判不合格
  if (/<head\b/i.test(s) && !headClose) return { text: "", fixes: [...fixes, "document-truncated-in-head"] };
  return {
    text: s
      .replace(/<!DOCTYPE[^>]*>/gi, "")
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, "")
      .replace(/<\/?html\b[^>]*>/gi, "")
      .replace(/<\/?body\b[^>]*>/gi, ""),
    fixes,
  };
}

/**
 * ③ 去外链与危险构造：单文件自包含是本项目的硬约束（ADR-0008）。
 * __不删 `<style>`__ —— 模型的内联样式是它的"样式化输出"价值所在，
 * 但会剥掉其中的 `@import` / `url(http…)`。
 * @returns {{text:string, fixes:string[]}}
 */
export function sanitize(html) {
  const fixes = [];
  let s = String(html ?? "");
  const rules = [
    [/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "", "script-removed"],
    [/<script\b[^>]*\/?>/gi, "", "script-removed"],
    [/<link\b[^>]*\/?>/gi, "", "link-removed"],
    [/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, "", "iframe-removed"],
    [/<iframe\b[^>]*\/?>/gi, "", "iframe-removed"],
    [/<base\b[^>]*\/?>/gi, "", "base-removed"],
    [/<meta\b[^>]*\/?>/gi, "", "meta-removed"],
    [/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, "", "title-removed"],
    [/@import[^;]*;/gi, "", "at-import-removed"],
    [/\son[a-z]+\s*=\s*"[^"]*"/gi, "", "inline-handler-removed"],
    [/\son[a-z]+\s*=\s*'[^']*'/gi, "", "inline-handler-removed"],
    [/\son[a-z]+\s*=\s*[^\s>]+/gi, "", "inline-handler-removed"],
  ];
  for (const [re, to, tag] of rules) {
    const b = s;
    s = s.replace(re, to);
    if (s !== b) fixes.push(tag);
  }
  const b = s;
  s = s.replace(/url\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, "none");
  if (s !== b) fixes.push("url-external-removed");
  const b2 = s;
  s = s.replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, "$1=$2#$2");
  if (s !== b2) fixes.push("javascript-url-neutered");
  return { text: s, fixes };
}

/**
 * ④ 补闭合 + 限长。一次线性扫描：
 *   - 未闭合的开标签按栈逆序补 `</tag>`（截断的输出在这里被修好）
 *   - 多余的闭标签丢弃
 *   - 长到 `maxChars` 且恰好回到顶层时停手（"限制它只出片段"，
 *     见 ADR-0018：与其放大预算等它写完，不如只取前一个语义块）
 * @returns {{text:string, fixes:string[], truncated:boolean}}
 */
export function balance(html, { maxChars = 1200 } = {}) {
  const fixes = [];
  const out = [];
  const stack = [];
  let len = 0;
  let last = 0;
  let truncated = false;

  const push = (s) => { out.push(s); len += s.length; };

  TAG.lastIndex = 0;
  let m;
  while ((m = TAG.exec(html))) {
    push(html.slice(last, m.index));
    last = TAG.lastIndex;
    let boundary = false;

    if (m[0].startsWith("<!--")) { fixes.push("comment-dropped"); }
    else if (m[1]) { // 闭标签
      const name = m[1].toLowerCase();
      const idx = stack.lastIndexOf(name);
      if (idx < 0) fixes.push(`stray-closer-dropped:${name}`);
      else {
        for (let i = stack.length - 1; i > idx; i--) push(`</${stack[i]}>`);
        stack.length = idx;
        push(`</${name}>`);
        boundary = stack.length === 0;
      }
    } else {
      const name = m[2].toLowerCase();
      const selfClosing = m[3] === "/" || VOID.has(name);
      push(m[0]); // 开标签原样保留（属性不动）
      if (selfClosing) boundary = stack.length === 0;
      else stack.push(name);
    }

    // 只在**顶层边界**截断（ADR-0018「限制它只出片段」）：此刻栈必为空，产物天然闭合
    if (boundary && len >= maxChars) { truncated = true; break; }
  }

  if (truncated) fixes.push(`truncated@${maxChars}`);
  else {
    // 模型常在 token 边界被切断 → 末尾可能留一个**没闭合的标签**（`<span style="…`）。
    // 它会让浏览器把后面所有内容吞进属性值里（连引擎的 <script> 一起），必须丢掉。
    const tail = html.slice(last);
    const cleaned = tail.replace(/<[a-zA-Z/][^>]*$/, "");
    if (cleaned !== tail) fixes.push("dangling-tag-dropped");
    push(cleaned);
    if (stack.length) fixes.push(`unclosed-closed:${stack.join("+")}`);
    for (let i = stack.length - 1; i >= 0; i--) push(`</${stack[i]}>`);
  }
  return { text: out.join("").trim(), fixes: uniq(fixes), truncated };
}

/**
 * 后处理总入口：原始模型输出 → 干净片段。
 * @param {string} raw 模型返回的 message.content
 * @param {{maxChars?:number}} [opts]
 * @returns {{fragment:string, fixes:string[], truncated:boolean}}
 */
export function postprocess(raw, opts = {}) {
  const fixes = [];
  const a = stripFence(raw); fixes.push(...a.fixes);
  const b = extractFragment(a.text); fixes.push(...b.fixes);
  const c = sanitize(b.text); fixes.push(...c.fixes);
  const d = balance(c.text, opts); fixes.push(...d.fixes);
  return { fragment: d.text, fixes: uniq(fixes), truncated: d.truncated };
}
