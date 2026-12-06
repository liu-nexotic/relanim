#!/usr/bin/env node
// T-026 闸门 —— 本地模型适配层（`packages/local/**`）。
//
//   npm run local:verify
//
// **离线可跑**（唯一网络是回环上的 mock 端点）：不依赖 WEBGEN-4B 是否在跑，
// 也不受配额影响。判据分四组：
//   A 后处理：围栏/寒暄/整页/外链/未闭合/超长 —— 每种都断言"剥干净 + 闭合"
//   B 校验：三组**负向对照**（围栏/外链/不平衡）必须被判不合格
//   C 回退：`via:local` 在端点不可达时与 `via:engine` **逐字节相同**，
//          且 `via:engine` 与 `relanim compile` 现有产物**逐字节相同**（无回归）
//   D mock 端点：真的走一遍 HTTP → 后处理 → 校验 → 合成，两次运行逐字节一致
//
// 注意：本闸门**刻意不进 `npm run check`** —— `check` 必须与网络/服务解耦，
// 13 道闸门保持确定性。T-026 的验收命令是 `npm run local:verify`。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import {
  postprocess, validate, validatePage, isBalanced, plainText,
  buildEngineHtml, synth, probe,
} from "../packages/local/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const VAR = join(ROOT, "var/local-verify");
mkdirSync(VAR, { recursive: true });

const BENCHES = ["bench-01", "bench-02", "bench-03"];
const sha = (s) => createHash("sha256").update(s).digest("hex");
const shaFile = (p) => sha(readFileSync(p));

let pass = 0;
const failures = [];
const ok = (cond, label) => { if (cond) pass++; else failures.push(label); };

/* ── A 后处理 ──────────────────────────────────────────────────────────── */

// A1 裹围栏的整页（ui-01 复现的那份形态：寒暄 + ```html + 完整文档）
const A1 = `当然可以！下面是一份完整的页面。

\`\`\`html
<!DOCTYPE html>
<html lang="zh">
<head><meta charset="utf-8"><title>demo</title></head>
<body>
<link rel="stylesheet" href="https://cdn.example.com/x.css">
<style>@import url(https://fonts.example.com/f.css); .hero { color: #fff; }</style>
<script src="https://cdn.tailwindcss.com"></script>
<h1 onclick="alert(1)">关系代数动画</h1>
<p>模型只说关系，坐标交给确定性求解器，绝不输出像素。</p>
</body>
</html>
\`\`\``;
{
  const pp = postprocess(A1);
  ok(!/```/.test(pp.fragment), "A1 围栏未剥净");
  ok(pp.fixes.includes("fence-stripped"), "A1 未记录 fence-stripped");
  ok(pp.fixes.includes("preamble-dropped"), "A1 未记录 preamble-dropped");
  ok(pp.fixes.includes("unwrapped-document"), "A1 未记录 unwrapped-document");
  ok(pp.fixes.includes("script-removed"), "A1 未剥 <script src>");
  ok(pp.fixes.includes("link-removed"), "A1 未剥 <link>");
  ok(pp.fixes.includes("at-import-removed"), "A1 未剥 @import");
  ok(pp.fixes.includes("inline-handler-removed"), "A1 未剥 onclick");
  ok(!/<script|<link\b|@import|onclick|https?:\/\//i.test(pp.fragment), "A1 片段仍含外链/脚本");
  ok(isBalanced(pp.fragment), "A1 片段未闭合");
  ok(validate(pp.fragment).ok, `A1 片段未通过校验：${validate(pp.fragment).failures.join(",")}`);
  ok(pp.fragment.includes("<h1") && pp.fragment.includes("关系代数动画"), "A1 正文丢了");
  ok(!/<!DOCTYPE|<html|<body|<head/i.test(pp.fragment), "A1 文档壳没剥掉");
}

// A2 大页面在 <head> 里就被截断 → 片段是垃圾，必须判不合格（→ 回退）
{
  const A2 = "```html\n<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\">\n<style>:root{--a:rgb(1,2,3);--b:rgb(";
  const pp = postprocess(A2);
  ok(pp.fixes.includes("document-truncated-in-head"), "A2 未识别 head 内截断");
  ok(!validate(pp.fragment).ok, "A2 垃圾片段竟通过校验");
}

// A3 片段模式：未闭合的 <p>/<li> 必须被补齐
{
  const A3 = "<h1>标题</h1>\n<p>第一行\n<ul>\n<li>甲\n<li>乙\n";
  const pp = postprocess(A3);
  ok(pp.fixes.includes("unclosed-closed:ul+li+li") || pp.fixes.some((f) => f.startsWith("unclosed-closed")), "A3 未记录补闭合");
  ok(isBalanced(pp.fragment), `A3 未闭合：${pp.fragment}`);
  ok(pp.fragment.trim().endsWith("</p>"), "A3 闭合位置不对");
  ok(validate(pp.fragment).ok, "A3 未通过校验");
}

// A4 超长片段：在顶层边界截断，且截断后仍闭合
{
  const many = Array.from({ length: 60 }, (_, i) => `<p>段落 ${i} —— 这一行故意写长一点把字符预算吃满。</p>`).join("\n");
  const pp = postprocess(many, { maxChars: 200 });
  ok(pp.truncated, "A4 未触发截断");
  ok(pp.fixes.includes("truncated@200"), "A4 未记录截断阈值");
  ok(isBalanced(pp.fragment), "A4 截断后未闭合");
  ok(pp.fragment.length < many.length, "A4 未真的变短");
}

// A5 无围栏但有寒暄前缀
{
  const pp = postprocess("好的，我来生成这段 HTML：\n<h1>Hello</h1>\n<p>x</p>");
  ok(pp.fixes.includes("preamble-dropped"), "A5 未剥寒暄");
  ok(pp.fragment.startsWith("<h1>"), "A5 前缀未被切掉");
}

// A6 token 边界切断：末尾留半个标签（bench-03 真实形态）
// 不处理的话浏览器会把后面的一切（含引擎 <script>）吞进属性值里
{
  const A6 = '<h1>关系代数动画</h1>\n<ul>\n  <li><span style="background:#4f8cff;color:#0f1220;padding:0.25rem 0.5rem;border-radius:4px;"';
  const pp = postprocess(A6);
  ok(pp.fixes.includes("dangling-tag-dropped"), `A6 未丢半截标签：${pp.fixes.join(",")}`);
  ok(!/<span/.test(pp.fragment), "A6 半截 <span 仍在");
  ok(pp.fragment.trim().endsWith("</ul>"), `A6 收尾不对：${JSON.stringify(pp.fragment.slice(-40))}`);
  ok(isBalanced(pp.fragment), "A6 未闭合");
  ok(validate(pp.fragment).ok, "A6 未通过校验");
}

/* ── B 校验负向对照 ────────────────────────────────────────────────────── */

ok(!validate("```html\n<h1>x</h1>\n```").ok, "B1 带围栏竟通过");
ok(!validate('<h1>x</h1><script src="https://a.b/c.js"></script>').ok, "B2 外链脚本竟通过");
ok(!validate("<h1>x</h1><p>没闭合").ok, "B3 未闭合竟通过");
ok(!validate("<h1>x</h1>").ok, "B4 内容过少竟通过");
ok(!validate("抱歉，我不能生成 HTML。").ok, "B4b 纯文本竟通过");
ok(validate("<h1>关系代数动画</h1><p>坐标交给确定性求解器，模型只说关系。</p>").ok, "B5 正常片段被误判");
ok(!isBalanced("<div><span></div>"), "B6 isBalanced 漏判错配");

/* ── C 回退一致性（与现有 compile CLI 对齐） ──────────────────────────── */

const loaded = BENCHES.map((b) => {
  const dir = join(ROOT, "demos", b);
  return {
    b, dir,
    scene: JSON.parse(readFileSync(join(dir, "scene.json"), "utf8")),
    timeline: JSON.parse(readFileSync(join(dir, "timeline.json"), "utf8")),
  };
});

const DEAD = "http://127.0.0.1:9/v1"; // 本机不会监听的端口
for (const t of loaded) {
  const engineHtml = buildEngineHtml({ scene: t.scene, timeline: t.timeline, target: t.b }).html;

  // C1 via:engine === 本地 buildEngineHtml
  const rEngine = await synth({ scene: t.scene, timeline: t.timeline, via: "engine", target: t.b });
  ok(rEngine.html === engineHtml, `${t.b} via:engine 与 buildEngineHtml 不一致`);

  // C2 via:local + 端点不可达 === via:engine（逐字节）
  const rDead = await synth({ scene: t.scene, timeline: t.timeline, via: "local", target: t.b, baseUrl: DEAD, probeTimeoutMs: 500 });
  ok(rDead.via === "engine", `${t.b} 端点不可达时未回退（via=${rDead.via}）`);
  ok(rDead.html === engineHtml, `${t.b} 回退产物与引擎产物不一致`);
  ok(/unreachable|timeout/.test(rDead.reason), `${t.b} 回退原因未记录端点故障：${rDead.reason}`);

  // C3 与 `relanim compile` 现有产物逐字节相同（不引入回归）
  const cliOut = join(VAR, `${t.b}-compile.html`);
  execFileSync(process.execPath, [join(ROOT, "packages/cli/bin/compile.mjs"), t.dir, "-o", cliOut], { encoding: "utf8", timeout: 120000 });
  ok(shaFile(cliOut) === sha(engineHtml), `${t.b} 引擎 HTML 与 compile CLI 产物不一致`);

  // C4 引擎路径可复现（两次相同）
  const again = buildEngineHtml({ scene: t.scene, timeline: t.timeline, target: t.b }).html;
  ok(again === engineHtml, `${t.b} 引擎 HTML 两次不一致`);
}

/* ── D mock 端点：真的走一遍 HTTP ──────────────────────────────────────── */

const MOCK_BODY = `当然可以！这是精简后的幻灯片块。

\`\`\`html
<link rel="stylesheet" href="https://cdn.example.com/a.css">
<style>.hero { color: #e9edf7; }</style>
<h1 class="hero" style="color:#e9edf7">关系代数动画</h1>
<p style="color:#94a3b8">模型只说关系，坐标交给确定性的约束求解器
<ul>
  <li style="color:#4f8cff">① 只描述关系
  <li style="color:#8b5cf6">② 坐标交给求解器
\`\`\``;

const server = createServer((req, res) => {
  if (req.url.startsWith("/v1/models")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "mock-4b" }] }));
    return;
  }
  if (req.url.startsWith("/v1/chat/completions")) {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        model: "mock-4b",
        choices: [{ index: 0, finish_reason: "length", message: { role: "assistant", content: MOCK_BODY } }],
        usage: { prompt_tokens: 42, completion_tokens: 77, total_tokens: 119 },
      }));
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const MOCK_URL = `http://127.0.0.1:${server.address().port}/v1`;
try {
  const t = loaded[0];

  // D1 健康检查
  const h = await probe(MOCK_URL, { timeoutMs: 2000 });
  ok(h.ok && h.model === "mock-4b", `D1 mock 端点探测失败：${JSON.stringify(h)}`);

  // D2 全链路
  const r = await synth({ scene: t.scene, timeline: t.timeline, via: "local", target: t.b, baseUrl: MOCK_URL, maxTokens: 256 });
  ok(r.via === "local", `D2 mock 下未走本地路径：${r.reason}`);
  ok(!/```/.test(r.html), "D2 整页仍有围栏");
  ok(r.fixes.includes("link-removed"), "D2 未剥 <link>");
  ok(r.fixes.some((f) => f.startsWith("unclosed-closed")), "D2 未记录补闭合");
  ok(isBalanced(r.fragment), "D2 片段未闭合");
  ok(validatePage(r.html).ok, `D2 整页校验失败：${validatePage(r.html).failures.join(",")}`);
  ok(r.html.includes('id="relanim-poster"'), "D2 未注入叠层");
  ok(r.html.includes("window.relanim"), "D2 丢了播放入口");
  ok(r.html.indexOf('id="relanim-model-style"') < r.html.indexOf("<style>\n"), "D2 模型样式应在引擎样式之前");
  ok(r.raw.includes("当然可以"), "D2 未保留原始输出用于取证");

  // D3 两次运行逐字节一致（确定性：同一入参 + 同一模型输出）
  const r2 = await synth({ scene: t.scene, timeline: t.timeline, via: "local", target: t.b, baseUrl: MOCK_URL, maxTokens: 256 });
  ok(r2.html === r.html, "D3 mock 下两次产物不一致");

  // D4 模型返回不合格内容 → 回退，且与引擎一致
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    if (req.url.startsWith("/v1/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-4b" }] }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: "mock-4b", choices: [{ finish_reason: "stop", message: { content: "抱歉，我不能生成 HTML。" } }] }));
  });
  const engineHtml = buildEngineHtml({ scene: t.scene, timeline: t.timeline, target: t.b }).html;
  const rBad = await synth({ scene: t.scene, timeline: t.timeline, via: "local", target: t.b, baseUrl: MOCK_URL, maxTokens: 256 });
  ok(rBad.via === "engine", `D4 不合格产物未回退：${rBad.reason}`);
  ok(rBad.html === engineHtml, "D4 回退产物与引擎产物不一致");
  ok(rBad.reason.startsWith("invalid-fragment:"), `D4 回退原因不可读：${rBad.reason}`);

  // D5 生成一个可人工查看的证据页
  writeFileSync(join(VAR, "mock-local.html"), r.html);
} finally {
  await new Promise((r) => server.close(r));
}

/* ── 报告 ──────────────────────────────────────────────────────────────── */

const total = pass + failures.length;
if (failures.length) {
  console.log(`LOCAL FAIL ${pass}/${total}`);
  for (const f of failures.slice(0, 20)) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`LOCAL OK ${pass}/${total} · 后处理/校验/回退/mock 端点四组全过`);
console.log(`  ✓ 回退：${BENCHES.join(" / ")} 端点不可达 → 与 --via engine 逐字节相同（且与 compile CLI 一致）`);
console.log(`  ✓ mock：剥围栏 + 补闭合 + 去外链 → 自包含整页（含 window.relanim），两次运行一致`);
console.log(`  ✓ 负向对照：围栏 / 外链 / 未闭合 / 内容过少 均被判不合格 → 回退`);
console.log(`  证据：var/local-verify/mock-local.html`);
process.exit(0);
