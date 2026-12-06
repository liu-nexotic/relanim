#!/usr/bin/env node
// T-027 闸门 B —— **场景级回归快照**（`scripts/regression-scenes.mjs` + `scripts/snapshots/scenes.json`）。
//
//   npm run regression:verify            # 比对（默认）
//   npm run regression:verify -- --update  # 重写基准（**只在确认是"有意变更"时用**）
//   npm run regression:verify -- --list    # 列出场景与指纹前缀
//
// 为什么要有它：阶段 0–7 的所有闸门都是**局部**的（布局只看布局、时间轴只看时间轴），
// 没有人守"整条链的输出长什么样"。任何一个上游改动（换主题实现、调缓动、改 SVG 结构）
// 都可能悄悄改变每一帧，而既有闸门全绿。这个闸门就是那道**场景级**的网：
//
//   35 个场景 × 5 个采样点，把「布局坐标 + 关系矩阵 + 时间轴审计 + 每帧 SVG + 五通道反馈」
//   一起哈希成**一个 digest**（ADR-0020）。digest 变了 = 产物变了，就要有人解释为什么。
//
// 场景来源见 `scripts/regression-scenes.mjs`：仓库现有场景（demos/skill）+ 程序化矩阵
// （3 主题 / 9 原语 / 11 动作），闭集扩容会自动多出场景。
//
// **负向对照是内建的**（5 条）：改方向 / 换主题 / 改时长 / 换实体顺序 / 改样式数值
// —— 每一条都必须让 digest 变。否则"全绿"没有意义。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { buildScenes, fingerprint, coverageReport, loadTheme, SAMPLE_FRACTIONS } from "./regression-scenes.mjs";
import { compile as layoutCompile } from "../packages/layout/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const BASE = join(HERE, "snapshots/scenes.json");
const UPDATE = process.argv.includes("--update");
const LIST = process.argv.includes("--list");

const deepCopy = (o) => JSON.parse(JSON.stringify(o));
let pass = 0;
const failures = [];
const ok = (cond, label) => { if (cond) pass += 1; else failures.push(label); };

const scenes = buildScenes();

/* ── 列出模式（给人看） ─────────────────────────────────────────────── */
if (LIST) {
  for (const s of scenes) {
    const f = fingerprint(s);
    console.log(`${f.ok ? f.digest.slice(0, 12) : "      FAIL  "}  ${s.id.padEnd(24)} ${f.detail?.status ?? ""} ${f.detail?.entities ?? ""}e ${f.detail?.duration ?? ""}s  ${f.detail?.feedback ?? f.error ?? ""}`);
  }
  process.exit(0);
}

/* ── 覆盖率：闭集每个取值都要有场景 ─────────────────────────────────── */
const cov = coverageReport();
const ids = scenes.map((s) => s.id);
const src = (s) => s.source;
ok(scenes.length >= 20, `场景数 ${scenes.length} < 20（roadmap 阶段 7 要求 20+）`);
for (const p of cov.primitives) ok(ids.includes(`primitive/${p}`), `关系原语 ${p} 没有回归场景`);
for (const a of cov.actionCatalog) ok(ids.includes(`action/${a}`), `动作 ${a} 没有回归场景（时间轴闭集扩容了？）`);

/* ── 计算指纹 ───────────────────────────────────────────────────────── */
const current = [];
for (const s of scenes) {
  const f = fingerprint(s);
  ok(f.ok, `${s.id}: 指纹算不出来 —— ${f.error}`);
  if (!f.ok) continue;
  ok(f.detail.frameHashes.length === SAMPLE_FRACTIONS.length, `${s.id}: 采样帧数不是 ${SAMPLE_FRACTIONS.length}`);
  ok(f.detail.frameHashes.every((h) => typeof h === "string" && h.length === 64), `${s.id}: 帧哈希缺失`);
  current.push({
    id: s.id,
    source: src(s),
    digest: f.digest,
    status: f.detail.status,
    entities: f.detail.entities,
    duration: f.detail.duration,
    frames: f.detail.frameHashes.length,
    feedback: f.detail.feedback,
    audit: f.detail.audit,
  });
}

/* ── 写入 / 比对基准 ────────────────────────────────────────────────── */
if (UPDATE) {
  mkdirSync(dirname(BASE), { recursive: true });
  const payload = {
    version: 1,
    note: "场景级回归基准（T-027 / ADR-0020）。digest = 布局坐标 + 关系矩阵 + 时间轴审计 + 每帧 SVG 归一化哈希 + 五通道反馈文本。**改动它 = 承认产物变了**，必须能在 PROGRESS 里解释。",
    sampleFractions: SAMPLE_FRACTIONS,
    scenes: current,
  };
  writeFileSync(BASE, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`REGRESSION UPDATE · 写入 ${current.length} 个场景 → ${BASE.slice(ROOT.length + 1)}`);
  for (const c of current) if (c.feedback !== `ok ${c.entities}e` && !c.feedback.startsWith("ok ")) console.log(`  ⚠ ${c.id}: ${c.feedback}`);
  process.exit(0);
}

if (!existsSync(BASE)) {
  console.log("REGRESSION FAIL: 基准文件不存在 —— 先跑 `npm run regression:verify -- --update`");
  process.exit(1);
}
const base = JSON.parse(readFileSync(BASE, "utf8"));
const baseById = new Map(base.scenes.map((s) => [s.id, s]));

// 基准必须**在版本控制里**：否则"只读基准"无从谈起（改了没人看得见）
let tracked = true;
try { execFileSync("git", ["ls-files", "--error-unmatch", "scripts/snapshots/scenes.json"], { cwd: ROOT, stdio: "ignore" }); }
catch { tracked = false; }
ok(tracked, "基准文件未被 git 跟踪（回归基准必须进版本树）");

for (const c of current) {
  const b = baseById.get(c.id);
  ok(Boolean(b), `${c.id}: 基准里没有这个场景（新场景？跑 --update 并说明原因）`);
  if (!b) continue;
  ok(c.digest === b.digest, `${c.id}: 指纹不匹配（基准 ${b.digest.slice(0, 12)}… 实际 ${c.digest.slice(0, 12)}…）`);
  ok(c.feedback === b.feedback, `${c.id}: 五通道反馈变了（基准「${b.feedback}」实际「${c.feedback}」）`);
  ok(c.status === b.status, `${c.id}: 布局状态变了（基准 ${b.status} 实际 ${c.status}）`);
}
// 反向：基准里的场景不许凭空消失（少了场景 = 悄悄缩小覆盖）
for (const b of base.scenes) ok(ids.includes(b.id), `基准里的场景 ${b.id} 在当前集合里消失了（覆盖缩小）`);

/* ── 负向对照：5 条"改坏一个"必须被抓 ──────────────────────────────── */
const NEG = [];
{
  const pick = (id) => scenes.find((s) => s.id === id);
  const orig = fingerprint(pick("primitive/relative_to"));

  // N1 改关系方向（布局层）
  {
    const s = deepCopy(pick("primitive/relative_to"));
    s.scene.relations.find((r) => r.id === "p-relative_to").params.direction = "right";
    const f = fingerprint(s);
    NEG.push(["N1 关系方向 below→right", f.ok && f.digest !== orig.digest]);
  }
  // N2 换主题（渲染层：颜色变，几何不变）
  {
    const s = deepCopy(pick("theme/paper-light"));
    const f = fingerprint({ ...s, theme: loadTheme("neon-night") });
    const base0 = fingerprint(s);
    NEG.push(["N2 主题 paper-light→neon-night", f.ok && f.digest !== base0.digest && f.detail.frameHashes.join() !== base0.detail.frameHashes.join()]);
  }
  // N3 改时长（时间轴层）
  {
    const s = deepCopy(pick("demo/bench-01"));
    s.timeline.duration = s.timeline.duration / 2;
    const f = fingerprint(s);
    NEG.push(["N3 时长减半", f.ok && f.digest !== fingerprint(pick("demo/bench-01")).digest]);
  }
  // N4 换两个实体的声明顺序（布局层 order）
  {
    const s = deepCopy(pick("template/stack"));
    [s.scene.entities[1], s.scene.entities[2]] = [s.scene.entities[2], s.scene.entities[1]];
    const f = fingerprint(s);
    NEG.push(["N4 实体声明顺序交换", f.ok && f.digest !== fingerprint(pick("template/stack")).digest]);
  }
  // N5 改一个**纯渲染**样式（颜色）：几何必须不变，但帧哈希必须变
  //    —— 用来证明"帧哈希"这一段真的在 digest 里（只改样式、布局不动）
  {
    const s = deepCopy(pick("demo/bench-02"));
    const target = s.scene.entities.find((e) => e.type === "text") ?? s.scene.entities[0];
    const before = layoutCompile(s.scene).boxes;
    target.style = { ...(target.style ?? {}), color: (target.style?.color ?? "fg") === "accent" ? "primary" : "accent" };
    const after = layoutCompile(s.scene).boxes;
    const geomSame = JSON.stringify(before) === JSON.stringify(after);
    const f = fingerprint(s);
    const b0 = fingerprint(pick("demo/bench-02"));
    NEG.push([`N5 ${target.id} color→${target.style.color}（几何不变、只动渲染）`,
      geomSame && f.ok && f.digest !== b0.digest && f.detail.frameHashes.join() !== b0.detail.frameHashes.join()]);
  }
}
for (const [label, good] of NEG) ok(good, `负向对照 ${label}：digest 没有被撼动（快照抓不到这类回归）`);

/* ── 汇总 ───────────────────────────────────────────────────────────── */
if (failures.length) {
  console.log("REGRESSION FAIL");
  for (const f of failures) console.log(`  ✗ ${f}`);
  console.log("  提示：确认是有意变更后，跑 `npm run regression:verify -- --update` 并在 PROGRESS 里说明原因。");
  process.exit(1);
}
const frames = current.reduce((n, c) => n + c.frames, 0);
const total = pass + failures.length;
console.log(`REGRESSION OK ${pass}/${total} · ${current.length} 场景 × ${SAMPLE_FRACTIONS.length} 帧 = ${frames} 帧 · ${NEG.length} 条负向对照`);
const bySource = {};
for (const c of current) bySource[c.source] = (bySource[c.source] ?? 0) + 1;
console.log(`  来源：${Object.entries(bySource).map(([k, v]) => `${k} ×${v}`).join(" · ")}`);
process.exit(0);
