// 适配层·校验：后处理产物必须"能被现有验证链接受"才能进最终页面。
//
// 判据与 `scripts/e2e-verify.mjs` 的自包含清单**同源**（本地模型是加速项，
// 产物不能比引擎产物更宽松）：无围栏 / 标签闭合 / 无外链 / 无脚本。

/** 与 scripts/e2e-verify.mjs 的 FORBIDDEN 同源 —— **片段**判据（不许出现任何脚本） */
const FORBIDDEN_FRAGMENT = [
  [/```|~~~/, "code-fence"],
  [/<script\b/i, "script"],
  [/<link\b/i, "link"],
  [/<iframe\b/i, "iframe"],
  [/@import/i, "at-import"],
  [/url\(\s*["']?\s*(?:https?:)?\/\//i, "url-external"],
  [/\bfetch\s*\(/, "fetch("],
  [/XMLHttpRequest/, "XMLHttpRequest"],
  [/javascript:/i, "javascript:"],
];

/// **整页**判据：引擎页面自带内联 `<script>`（合法），故只禁外链脚本。
const FORBIDDEN_PAGE = [
  [/```|~~~/, "code-fence"],
  [/<script[^>]+src=/i, "script-src"],
  [/<link\b/i, "link"],
  [/<iframe\b/i, "iframe"],
  [/@import/i, "at-import"],
  [/url\(\s*["']?\s*(?:https?:)?\/\//i, "url-external"],
  [/\bfetch\s*\(/, "fetch("],
  [/XMLHttpRequest/, "XMLHttpRequest"],
];

/** 标签是否配平（与 postprocess.balance 同一套空元素表）。
 *  `<script>` / `<style>` 是 raw-text 元素：其内容里的 `<` 不是标签，先挖空再扫。 */
export function isBalanced(html) {
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  const s = String(html ?? "")
    .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script\s*>)/gi, "$1$2")
    .replace(/(<style\b[^>]*>)[\s\S]*?(<\/style\s*>)/gi, "$1$2");
  const re = /<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  const stack = [];
  let m;
  while ((m = re.exec(s))) {
    if (m[1]) {
      const name = m[1].toLowerCase();
      if (stack[stack.length - 1] !== name) return false; // 严格：必须与栈顶配平
      stack.pop();
    } else if (!(m[3] === "/" || VOID.has(m[2].toLowerCase()))) {
      stack.push(m[2].toLowerCase());
    }
  }
  return stack.length === 0;
}

/** 纯文本视图（去标签），用于"确实有内容"的判据 */
export function plainText(html) {
  return String(html ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * 校验模型片段是否可用。
 * @returns {{ok:boolean, failures:string[], textLength:number, bytes:number}}
 */
export function validate(fragment, { minText = 6, minBytes = 24 } = {}) {
  const s = String(fragment ?? "");
  const failures = [];
  for (const [re, name] of FORBIDDEN_FRAGMENT) if (re.test(s)) failures.push(name);
  if (!isBalanced(s)) failures.push("unbalanced");
  if (!/<[a-zA-Z!]/.test(s)) failures.push("no-elements");
  const text = plainText(s);
  if (text.length < minText) failures.push(`too-little-text:${text.length}`);
  if (s.trim().length < minBytes) failures.push("too-short");
  return { ok: failures.length === 0, failures, textLength: text.length, bytes: s.length };
}

/**
 * 校验**合并后的整页**（比片段更严：必须自包含 + 带播放入口）。
 * @returns {{ok:boolean, failures:string[]}}
 */
export function validatePage(html) {
  const s = String(html ?? "");
  const failures = [];
  for (const [re, name] of FORBIDDEN_PAGE) if (re.test(s)) failures.push(name);
  if (!/^<!DOCTYPE html>/i.test(s.trim())) failures.push("no-doctype");
  if (!/<\/html>\s*$/i.test(s.trim())) failures.push("html-unclosed");
  if (!s.includes("window.relanim")) failures.push("no-window.relanim");
  if (!isBalanced(s)) failures.push("unbalanced");
  return { ok: failures.length === 0, failures };
}
