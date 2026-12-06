#!/usr/bin/env node
// skill 技能包闸门（T-021/T-022）—— 离线、零依赖，进 `npm run check`。
//
// 断言什么（每条都对应一个真实的腐化方式）：
//   ① 元数据 ≤100 tok（渐进式披露的第一道门：宿主只会看到这一行）
//   ② SKILL.md ≤500 行 且 主体 ≤5000 tok（硬上限）
//   ③ 词表完备：docs/schema 里的**每个枚举值**都出现在 skill 文档里（不许漏词）
//      并反向禁止**已被合并掉的历史词**回流（ADR-0005/0006 的合并结论不得被推翻）
//   ④ 文档里出现的 `relanim <子命令>` 必须真存在（挡文档漂移）
//   ⑤ SKILL.md 路由表指向的 references/*.md 必须存在
//   ⑥ 4 个模板 / 3 个转场 / 3 个主题：都能 verify=ok 且能编译出字节不同的 HTML
//   ⑦ 5 个 demo：verify 输出与 expect.txt 逐字节一致，且能编译
//   ⑧ skill 下的 JSON 资产里没有带数值的绝对坐标键
//   ⑨ [T-024] 每套主题产出的 HTML 里 `color-scheme` 随背景色派生（浅底 → light）
//
// 用法：node scripts/skill-verify.mjs [--verbose]

import { readFileSync, existsSync, readdirSync, mkdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

import { countTokens } from "../packages/feedback/src/tokens.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const SKILL = join(ROOT, "skill");
const CLI = join(SKILL, "scripts", "relanim.mjs");
const OUT = join(ROOT, "var", "skill");
const VERBOSE = process.argv.includes("--verbose");

let pass = 0;
const fail = [];
const ok = (label) => { pass += 1; if (VERBOSE) console.log(`  ✓ ${label}`); };
const bad = (label, why) => { fail.push(`${label}: ${why}`); console.log(`  ✗ ${label}: ${why}`); };

const read = (p) => readFileSync(p, "utf8");
const cli = (args, opts = {}) =>
  execFileSync(process.execPath, [CLI, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });

/* ── ① 元数据 + ② 主体上限 ───────────────────────────── */
const skillMd = read(join(SKILL, "SKILL.md"));
const fmMatch = skillMd.match(/^---\n([\s\S]*?)\n---\n/);
if (!fmMatch) bad("frontmatter", "SKILL.md 缺 YAML frontmatter");
else {
  const fmTok = countTokens(fmMatch[1]);
  const body = skillMd.slice(fmMatch[0].length);
  const bodyLines = body.split("\n").length;
  const bodyTok = countTokens(body);
  fmTok <= 100 ? ok(`元数据 ${fmTok} tok ≤ 100`) : bad("元数据预算", `${fmTok} tok > 100`);
  bodyLines <= 500 ? ok(`SKILL.md 主体 ${bodyLines} 行 ≤ 500`) : bad("SKILL.md 行数", `${bodyLines} > 500`);
  bodyTok <= 5000 ? ok(`SKILL.md 主体 ${bodyTok} tok ≤ 5000`) : bad("SKILL.md token", `${bodyTok} > 5000`);
  console.log(`  · 元数据 ${fmTok} tok · 主体 ${bodyLines} 行 / ${bodyTok} tok`);
}

/* ── ③ 词表完备 + 历史词禁回流 ──────────────────────── */
const docs = [
  read(join(SKILL, "SKILL.md")),
  ...readdirSync(join(SKILL, "references")).filter((f) => f.endsWith(".md")).map((f) => read(join(SKILL, "references", f))),
].join("\n");

const enums = new Set();
const walk = (node) => {
  if (Array.isArray(node)) return node.forEach(walk);
  if (!node || typeof node !== "object") return;
  for (const [k, v] of Object.entries(node)) {
    if (k === "enum" && Array.isArray(v)) v.forEach((x) => typeof x === "string" && enums.add(x));
    else walk(v);
  }
};
for (const f of ["scene.schema.json", "timeline.schema.json"]) walk(JSON.parse(read(join(ROOT, "docs", "schema", f))));

const SKIP = new Set(["0.1", "none"]); // 非词表性的字面量
const missing = [...enums].filter((v) => !SKIP.has(v) && !docs.includes(v)).sort();
missing.length === 0
  ? ok(`词表完备：schema 的 ${enums.size} 个枚举值全部出现在 skill 文档`)
  : bad("词表漏词", `schema 里有但 skill 文档没写：${missing.join(", ")}`);

// 已被 ADR-0005/0006 合并掉的名字不得回流（否则模型会写出引擎不认识的原语/动作）
const LEGACY = ["left_of", "right_of", "centered_on", "centered_in", "evenly_spaced",
  "slide_in", "pop_in", "zoom_in", "slide_out", "pop_out", "align_left", "align_center"];
const leaked = LEGACY.filter((w) => docs.includes(w));
leaked.length === 0 ? ok("历史词未回流") : bad("历史词回流", leaked.join(", "));

/* ── ④ 文档里的子命令必须存在 ───────────────────────── */
const cmds = new Set();
for (const m of docs.replace(/^---\n[\s\S]*?\n---\n/, "").matchAll(/relanim[ ]+([a-z][a-z-]{1,14})\b/g)) cmds.add(m[1]);
cmds.delete("N"); // 「N 场景动画」这种占位
const cliSrc = read(CLI);
const unknownCmd = [...cmds].filter((c) => !new RegExp(`(^|\\s)${c}:`).test(cliSrc));
unknownCmd.length === 0 ? ok(`文档里的 ${cmds.size} 个子命令都存在`) : bad("文档写了不存在的子命令", unknownCmd.join(", "));

/* ── ⑤ 路由表指向的 references 必须存在 ─────────────── */
const refFiles = new Set(readdirSync(join(SKILL, "references")));
const routed = [...skillMd.matchAll(/references\/([a-z-]+\.md)/g)].map((m) => m[1]);
const brokenRoutes = [...new Set(routed)].filter((f) => !refFiles.has(f));
brokenRoutes.length === 0 ? ok(`路由表 ${new Set(routed).size} 个 references 都存在`) : bad("路由悬空", brokenRoutes.join(", "));

/* ── ⑥⑦⑧ 资产与 demo 真跑 ───────────────────────────── */
mkdirSync(OUT, { recursive: true });
const run = (args) => {
  try { return { code: 0, out: cli(args) }; }
  catch (e) { return { code: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` }; }
};
const compileTo = (dir, out, extra = []) => {
  const r = run(["compile", dir, "-o", out, ...extra]);
  if (r.code !== 0) return `退出码 ${r.code}: ${r.out.trim().split("\n").slice(-2).join(" ")}`;
  return existsSync(out) ? readFileSync(out).length : "产物未生成";
};

const templates = readdirSync(join(SKILL, "assets", "templates")).filter((f) => f.endsWith(".scene.json")).map((f) => f.replace(".scene.json", ""));
for (const t of templates) {
  const dir = join(OUT, `tpl-${t}`);
  const r = run(["new", dir, "--template", t, "--force"]);
  if (r.code !== 0) { bad(`模板 ${t}`, `new 失败`); continue; }
  const v = run(["verify", dir]);
  v.out.trim() === "ok 4e" || /^ok \d+e$/.test(v.out.trim())
    ? ok(`模板 ${t} verify ${v.out.trim()}`)
    : bad(`模板 ${t}`, `verify 输出 ${v.out.trim()} 不是 ok`);
  const b = compileTo(dir, join(dir, "out.html"));
  typeof b === "number" ? ok(`模板 ${t} 编译 ${b}B`) : bad(`模板 ${t}`, b);
}

/* 主题 ≥3，且必须真的改变字节（只改名的假主题会被抓住） */
const themes = readdirSync(join(SKILL, "assets", "themes")).filter((f) => f.endsWith(".json")).map((f) => f.replace(".json", ""));
themes.length >= 3 ? ok(`主题 ${themes.length} 套（≥3）`) : bad("主题数量", `${themes.length} < 3`);
const themeBytes = new Map();
for (const name of themes) {
  const out = join(OUT, `theme-${name}.html`);
  const b = compileTo(join(OUT, "tpl-stack"), out, ["--theme", name]);
  typeof b === "number" ? themeBytes.set(name, b) : bad(`主题 ${name}`, b);
}
const sizes = [...themeBytes.values()];
// 主题只换颜色 → 字节数可能相同，所以比对内容哈希
const hashes = themes.map((t) => {
  try { return createHash("sha1").update(readFileSync(join(OUT, `theme-${t}.html`))).digest("hex"); } catch { return null; }
});
new Set(hashes.filter(Boolean)).size === themes.length
  ? ok(`每套主题产出不同 HTML（${sizes.length} 份）`)
  : bad("主题未生效", `sha1 重复：${hashes.join(",")}`);

/* [T-024] color-scheme 必须随主题背景色派生，不得写死 dark */
{
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const wantScheme = (name) => {
    const bg = JSON.parse(read(join(SKILL, "assets", "themes", `${name}.json`))).colors?.bg ?? "";
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(bg.trim());
    if (!m) return "dark";
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    const lum = 0.2126 * lin(parseInt(h.slice(0, 2), 16)) + 0.7152 * lin(parseInt(h.slice(2, 4), 16)) + 0.0722 * lin(parseInt(h.slice(4, 6), 16));
    return lum > 0.5 ? "light" : "dark";
  };
  const mismatched = [];
  for (const name of themes) {
    const p = join(OUT, `theme-${name}.html`);
    const got = existsSync(p) ? (readFileSync(p, "utf8").match(/color-scheme:\s*([a-z]+)/) ?? [])[1] : null;
    if (got !== wantScheme(name)) mismatched.push(`${name}: ${got}≠${wantScheme(name)}`);
  }
  mismatched.length === 0
    ? ok(`color-scheme 随主题派生（${themes.map((t) => `${t}=${wantScheme(t)}`).join(" ")}）`)
    : bad("color-scheme 未派生", mismatched.join(", "));
}

/* 转场：叠加到模板上仍然 ok */
const transitions = readdirSync(join(SKILL, "assets", "transitions")).filter((f) => f.endsWith(".json")).map((f) => f.replace(".json", ""));
for (const x of transitions) {
  const dir = join(OUT, `trans-${x}`);
  const r = run(["new", dir, "--template", "stack", "--transition", x, "--force"]);
  if (r.code !== 0) { bad(`转场 ${x}`, "new 失败"); continue; }
  const v = run(["verify", dir]);
  /^ok \d+e$/.test(v.out.trim()) ? ok(`转场 ${x} verify ${v.out.trim()}`) : bad(`转场 ${x}`, `verify 输出 ${v.out.trim()}`);
}

/* demo：expect.txt 逐字节 + 可编译 */
const demoDir = join(SKILL, "demos");
const demos = readdirSync(demoDir).filter((d) => statSync(join(demoDir, d)).isDirectory());
for (const d of demos) {
  const dir = join(demoDir, d);
  const v = run(["verify", dir]);
  const got = v.out.trim();
  const want = existsSync(join(dir, "expect.txt")) ? read(join(dir, "expect.txt")).trim() : null;
  if (want === null) bad(`demo ${d}`, "缺 expect.txt");
  else if (got !== want) bad(`demo ${d}`, `verify 输出「${got}」≠ expect.txt「${want}」`);
  else ok(`demo ${d} ${got}`);
  const b = compileTo(dir, join(OUT, `demo-${d}.html`));
  typeof b === "number" ? ok(`demo ${d} 编译 ${b}B`) : bad(`demo ${d}`, b);
}

/* ⑧ skill 下 JSON 资产零绝对坐标（数值型禁用键） */
const FORBIDDEN = ["x", "y", "px", "width", "height"];
const coordHits = [];
const scanJson = (node, where) => {
  if (Array.isArray(node)) return node.forEach((v, i) => scanJson(v, `${where}[${i}]`));
  if (!node || typeof node !== "object") return;
  for (const [k, v] of Object.entries(node)) {
    if (FORBIDDEN.includes(k.toLowerCase()) && typeof v === "number") coordHits.push(`${where}/${k}=${v}`);
    scanJson(v, `${where}/${k}`);
  }
};
const walkJson = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkJson(p);
    else if (e.name.endsWith(".json")) scanJson(JSON.parse(read(p)), p.replace(ROOT + "/", ""));
  }
};
walkJson(join(SKILL, "assets"));
walkJson(demoDir);
coordHits.length === 0 ? ok("资产/demo 里零绝对坐标") : bad("出现绝对坐标", coordHits.join(", "));

/* ── 汇总 ──────────────────────────────────────────── */
const total = pass + fail.length;
if (fail.length) {
  console.log(`SKILL FAIL ${total - fail.length}/${total}`);
  for (const f of fail) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`SKILL OK ${pass}/${total}（元数据 ≤100tok · 主体 ≤500 行/≤5000tok · 词表完备 · 模板/转场/主题/demo 全跑通）`);
