#!/usr/bin/env node
// T-022 端到端验收：**陌生 Agent 仅凭技能包**完成「3 场景动画」，并计量 token。
//
// 为什么需要一个脚本而不是手跑一遍：
//   ① "陌生"必须是**可复现**的 —— 每次新建一个空沙箱目录 + 新开一个 OpenCode 会话，
//      除了一句任务以外不给任何上下文（技能靠 SKILL.md 的 frontmatter 被宿主发现）。
//   ② token 计量必须**预注册**（见 docs/adr/0016），否则就是挑一个好看的数。
//
// ── 计量口径（预注册，ADR-0016）───────────────────────────────
//   E2E = Σ countTokens(模型写出的**内容载荷**) + Σ countTokens(引擎**五通道反馈**)
//
//   · 内容载荷 = `write` / `edit` 工具里模型真正写出的新字节（scene.json / timeline.json 的增量）。
//     用 `relanim new` 拿模板**不计**内容载荷 —— 那是引擎产物，正是本项目的立项目的
//     （design.md §1：把重复的代码合成下沉到确定性计算）。
//   · 五通道反馈 = 引擎回答里的**协议行**：`ok Ne` / `C:` / `L:` / `T:` / `K:` / `D:` / `html …`。
//   · **不进预算**：模型自己的叙述、命令行字符串、doctor/templates/ls 等操作性输出、
//     以及模型的上下文读取（读 SKILL.md 与 references）。这些由宿主与模型风格决定，
//     不是本引擎协议的成本。三者会**如实打印**，不藏。
//
// 用法：
//   node scripts/skill-e2e.mjs [--keep] [--model <provider/model>] [--prompt "..."]
//   SKILL_E2E_MODEL=opencode/xxx-free node scripts/skill-e2e.mjs
//
// 退出码：0 = 3 场景全部 verify=ok、全部编译成功、且 E2E 落在 80–200；否则 1。

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";
import { homedir, tmpdir } from "node:os";

import { countTokens } from "../packages/feedback/src/tokens.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "skill", "scripts", "relanim.mjs");
const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : process.env[`SKILL_E2E_${name.replace(/^--/, "").toUpperCase().replace(/-/g, "_")}`] ?? dflt;
};
const MODEL = arg("--model", "opencode/deepseek-v4.1-flash-free");
const PROMPT = arg("--prompt", "用 relanim 做一个 3 场景动画：在**当前目录**下建 3 个场景目录（不要写到其它目录，也不要碰 relanim 引擎仓库），每个场景都要能编译成 HTML。做完汇报每场的 verify 结果。");
const KEEP = process.argv.includes("--keep");
const TIMEOUT = Number(arg("--timeout", "900"));
const SANDBOX = resolve(arg("--dir", join(tmpdir(), "opencode", `skill-e2e-${Date.now()}`)));

const OC = (() => {
  const cands = [
    join(homedir(), ".config/ai.opencode.desktop/cli/2.0.26/opencode-cli"),
    join(homedir(), ".local/bin/opencode"),
    "/usr/local/bin/opencode",
  ];
  for (const c of cands) if (existsSync(c)) return c;
  const w = spawnSync("bash", ["-lc", "command -v opencode-cli || command -v opencode"], { encoding: "utf8" });
  return w.stdout.trim() || null;
})();

console.log(`沙箱      ${SANDBOX}`);
console.log(`会话模型  ${MODEL}（全新会话，只给一句任务）`);
console.log(`任务      ${PROMPT}\n`);

const REPLAY = arg("--replay", null);
if (!OC && !REPLAY) { console.error("找不到 opencode CLI：先装 OpenCode 或手工跑一次"); process.exit(1); }
if (!REPLAY && existsSync(SANDBOX)) rmSync(SANDBOX, { recursive: true, force: true });
mkdirSync(SANDBOX, { recursive: true });

/* 越界守卫：陌生会话可能 "cd 到引擎仓库" 里干活 —— 那会污染真源，必须抓出来。
   跑前记录引擎仓库的工作树，跑后对比并把越界产物还原。 */
const git = (...a) => spawnSync("git", ["-C", ROOT, ...a], { encoding: "utf8" }).stdout.trim();
const dirtyBefore = new Set(git("status", "--porcelain").split("\n").filter(Boolean));

/* ── 1. 真起一个陌生会话 ───────────────────────────── */
const t0 = Date.now();
let rawOut = "", rawErr = "", status = 0;
if (REPLAY) {
  // 审计模式：不跑会话，只对已有 transcript 复算计量口径（口径改了要能回溯重算）
  rawOut = readFileSync(resolve(REPLAY), "utf8");
  console.log(`（replay：不跑会话，只对 ${REPLAY} 复算；沙箱 ${SANDBOX}）`);
} else {
  // 注意：`opencode run` 的会话工作目录取的是 **$PWD**，不是子进程真实 cwd
  // （实测：只设 cwd 时，陌生会话的 shell 会落在父进程的仓库里）。所以两个都设。
  const r = spawnSync(OC, ["run", "--auto", "--format", "json", "-m", MODEL, PROMPT], {
    cwd: SANDBOX,
    env: { ...process.env, PWD: SANDBOX },
    encoding: "utf8", timeout: TIMEOUT * 1000, maxBuffer: 64 * 1024 * 1024,
  });
  rawOut = r.stdout ?? ""; rawErr = r.stderr ?? ""; status = r.status ?? 1;
}
const secs = ((Date.now() - t0) / 1000).toFixed(0);
const transcript = String(rawOut).split("\n").filter((l) => l.startsWith("{"));
const events = transcript.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
console.log(`会话结束  退出码 ${status} · ${secs}s · ${events.length} 个事件${rawErr ? ` · stderr ${rawErr.trim().slice(0, 200)}` : ""}`);
if (events.length === 0) {
  console.error("没有拿到任何事件 —— 会话没跑起来，无法验收。");
  process.exit(1);
}
if (KEEP) writeFileSync(join(SANDBOX, "transcript.jsonl"), transcript.join("\n"));

/* ── 2a. 越界检查：引擎仓库必须干净如初 ─────────────── */
const dirtyAfter = git("status", "--porcelain").split("\n").filter(Boolean);
const escaped = dirtyAfter.filter((l) => !dirtyBefore.has(l));
let escapedNames = [];
if (escaped.length) {
  escapedNames = escaped.map((l) => l.slice(3).trim().replace(/\/$/, ""));
  for (const n of escapedNames) rmSync(join(ROOT, n), { recursive: true, force: true });
}
console.log(`\n越界检查  引擎仓库 ${escaped.length ? `被写入 ${escaped.length} 项（已还原：${escapedNames.join(", ")}）` : "干净未被动过"}`);

/* ── 2b. 客观核验产物（不信模型自己的汇报） ─────────── */
const findScenes = (base, depth = 0) => {
  const out = [];
  for (const e of readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = join(base, e.name);
    if (existsSync(join(dir, "scene.json"))) out.push(dir);
    else if (depth < 2) out.push(...findScenes(dir, depth + 1));
  }
  return out;
};
const sceneDirs = findScenes(SANDBOX).sort();
const scenes = [];
for (const dir of sceneDirs) {
  const sh = (args) => {
    const q = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
    return { code: q.status, out: `${q.stdout ?? ""}${q.stderr ?? ""}` };
  };
  const v = sh(["verify", dir]);
  const c = sh(["compile", dir, "-o", join(dir, "out.html")]);
  scenes.push({ d: dir.replace(`${SANDBOX}/`, ""), verify: v.out.trim(), ok: /^ok \d+e$/.test(v.out.trim()), compile: c.code, bytes: existsSync(join(dir, "out.html")) ? readFileSync(join(dir, "out.html")).length : 0 });
}
console.log(`\n产物核验（用 CLI 独立复跑，不看模型汇报）`);
for (const s of scenes) console.log(`  ${s.d.padEnd(14)} verify=${s.verify.padEnd(8)} compile=${s.compile === 0 ? `ok ${(s.bytes / 1024).toFixed(1)}KB` : `FAIL(${s.compile})`}`);

/* ── 3. token 计量（预注册口径） ───────────────────── */
const authored = [];
const protocol = [];
const noise = [];
let apiOut = 0;
// 判定用**行形状**而不是命令行文本：陌生会话可能写 `R=...relanim.mjs; node "$R" verify`，
// 那样命令串里并不出现 "relanim verify"。协议行的形状本身足够独特（`ok 4e` / `C: …` / `html …`）。
const PROTOCOL_RE = /^(ok \d+e|ok \d+|[CLTKD]: |html |\d+e \d+t )/;
for (const e of events) {
  const p = e.part ?? {};
  if (e.type === "tool_use") {
    const st = p.state ?? {};
    const inp = st.input ?? {};
    const tool = p.tool;
    if (tool === "edit" || tool === "write" || tool === "patch") {
      for (const k of ["newString", "content", "fileText"]) if (typeof inp[k] === "string") authored.push(inp[k]);
    }
    const out = String(st.output ?? "");
    if (tool === "shell") {
      for (const line of out.split("\n")) (PROTOCOL_RE.test(line.trim()) ? protocol : noise).push(line);
      if (typeof inp.command === "string") noise.push(inp.command);
    } else {
      noise.push(out);
    }
  } else if (e.type === "text") {
    noise.push(p.text ?? "");
  } else if (e.type === "step_finish") {
    apiOut += (p.tokens?.output ?? 0);
  }
}

const A = countTokens(authored.join("\n"));    // 内容载荷（进预算）
const B = countTokens(protocol.join("\n"));    // 五通道反馈（进预算）
const N = countTokens(noise.join("\n"));       // 叙述/命令/操作输出（不进预算，仅参考）
const E2E = A + B;

console.log(`
token 计量（countTokens · packages/feedback）
  A 内容载荷（模型写出的 scene/timeline 增量）   ${A} tok
  B 五通道反馈（引擎协议行）                    ${B} tok
  ────────────────────────────────────────────────
  E2E = A + B                                  ${E2E} tok   （验收区间 80–200）
  ─ 不进预算（如实报告）────────────────────────
  C 叙述 + 命令行 + 操作性输出                  ${N} tok
  D 宿主 API 实测 output tokens                ${apiOut} tok`);

/* ── 4. 判定 ───────────────────────────────────────── */
const good = scenes.filter((s) => s.ok && s.compile === 0).length;
const problems = [];
if (escaped.length) problems.push(`陌生会话越界写进了引擎仓库（${escapedNames.join(", ")}，已还原）`);
if (scenes.length < 3) problems.push(`沙箱内只产出 ${scenes.length} 个场景（需要 3）`);
if (good < 3) problems.push(`${3 - good} 个场景没做到 verify=ok + 编译成功`);
if (E2E < 80 || E2E > 200) problems.push(`E2E ${E2E} tok 不在 80–200`);
if (problems.length) {
  console.log(`\nSKILL E2E FAIL —— ${problems.join("；")}`);
  if (!KEEP) console.log(`（沙箱保留在 ${SANDBOX}，可人工查看）`);
  process.exit(1);
}
console.log(`\nSKILL E2E OK —— 陌生会话（${MODEL}）自主完成 3/3 场景，E2E ${E2E} tok ∈ [80,200]`);
console.log(`沙箱：${SANDBOX}`);
