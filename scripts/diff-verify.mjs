#!/usr/bin/env node
// 差异协议等价性闸门（roadmap.md 阶段 4 验收 #3）。
//
// 判据：**JSON Patch 应用后重编译 == 改写全量 DSL 后重编译（逐字节）**。
// 每个用例都要过五关：
//   ① jsonPatch(old, new) 产出 RFC 6902 补丁
//   ② applyPatch(old, patch) 深等于 new                —— 补丁可逆
//   ③ JSON.stringify(应用结果) === JSON.stringify(new) —— 序列化逐字节
//   ④ signature(应用后) === signature(new)             —— 重编译（坐标+矩阵+通道段）逐字节
//   ⑤ verify 的差异通道正常，且 token ≤ 该通道异常预算
//      [ADR-0017] 超预算时 D 通道必须为「写文件 + 一行指针」；指针文件同样要能应用
// 另带**负向对照**：篡改补丁 / 换对比场景必须让 ②/④ 立刻失败（否则闸门是假的）。
//
// 覆盖 scene 增量与 timeline 增量两类。
// 用法：node scripts/diff-verify.mjs [--verbose]
// 退出码：0 全过；1 有失败。

import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

import {
  jsonPatch, applyPatch, deepEqual, signature, verify, BUDGET,
} from "../packages/feedback/index.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERBOSE = process.argv.includes("--verbose");
const OUT = join(ROOT, "var", "diff");
mkdirSync(OUT, { recursive: true });
const clone = structuredClone;
const load = (b) => ({
  scene: JSON.parse(readFileSync(join(ROOT, `demos/${b}/scene.json`), "utf8")),
  timeline: JSON.parse(readFileSync(join(ROOT, `demos/${b}/timeline.json`), "utf8")),
});

const b1 = load("bench-01");
const b2 = load("bench-02");
const b3 = load("bench-03");

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);

/* ------------------------------------------------------------------ */
/* 用例：真实迭代中会出现的增量（scene 与 timeline 各若干）             */
/* ------------------------------------------------------------------ */

function caseTests() {
  const out = [];
  const sceneCase = (name, base, timeline, mutate) => {
    const next = clone(base);
    mutate(next);
    out.push({ name, kind: "scene", scene: base, timeline, old: clone(base), next });
  };
  const timelineCase = (name, scene, timeline, mutate) => {
    const next = clone(timeline);
    mutate(next);
    out.push({ name, kind: "timeline", scene, timeline: next, old: clone(timeline), next });
  };

  sceneCase("改一个关系参数（below→above）", b1.scene, b1.timeline,
    (s) => { s.relations[1].params.direction = "above"; });
  sceneCase("改实体字号（item2 lg→xl）", b1.scene, b1.timeline,
    (s) => { s.entities[2].style.font_size = "xl"; });
  sceneCase("加一个实体 + 一条关系", b1.scene, b1.timeline,
    (s) => {
      s.entities.push({ id: "item4", type: "text", content: { text: "④ 增量补丁" }, style: { font_size: "lg", color: "muted" }, tags: ["item"] });
      s.relations.find((r) => r.id === "r-stack").subjects.push("item4");
      s.checks.find((c) => c.id === "c-noverlap").subjects.push("item4");
    });
  sceneCase("删一条关系", b1.scene, b1.timeline,
    (s) => { s.relations = s.relations.filter((r) => r.id !== "r-align-3"); });
  sceneCase("改极坐标距离（200→260）", b2.scene, b2.timeline,
    (s) => { s.relations.find((r) => r.id === "r-n").params.distance = 260; });
  sceneCase("改胶囊文案", b2.scene, b2.timeline,
    (s) => { s.entities.find((e) => e.id === "chip-b").content.text = "对齐✓"; });
  sceneCase("加一条断言", b2.scene, b2.timeline,
    (s) => { s.checks.push({ id: "c-hub-within", type: "within", subject: "hub", region: "center" }); });
  sceneCase("改区域容量（6→8）", b3.scene, b3.timeline,
    (s) => { s.regions.compact.capacity = 8; });
  sceneCase("关系强度降级（required→strong）", b3.scene, b3.timeline,
    (s) => { s.relations.find((r) => r.id === "r-conflict-1").strength = "strong"; });

  timelineCase("时间轴加一条轨", b1.scene, b1.timeline,
    (t) => { t.tracks.push({ id: "t-item4", subject: "item1", action: "exit", start: 2.6, duration: 0.4 }); });
  timelineCase("时间轴改时长（3.2→4.0）", b1.scene, b1.timeline,
    (t) => { t.duration = 4.0; });

  return out;
}

/* ------------------------------------------------------------------ */

const tests = caseTests();
let pass = 0;
let pointerCases = 0;
let inlineCases = 0;
const total = tests.length + 3; // +3 负向对照
const fail = [];

console.log("差异协议等价性闸门  ·  JSON Patch 应用后重编译 == 全量重写重编译（逐字节）");
console.log("──────────────────────────────────────────────────────────────────────────");

for (const c of tests) {
  const problems = [];
  let patch = [];
  try {
    patch = jsonPatch(c.old, c.next);
    const applied = applyPatch(c.old, patch);
    if (!deepEqual(applied, c.next)) problems.push("applyPatch(old, patch) 与 new 深比较不等");
    if (JSON.stringify(applied) !== JSON.stringify(c.next)) problems.push("序列化不逐字节相等");

    // ④ 重编译签名逐字节：
    //    scene 用例 —— 固定 timeline；timeline 用例 —— 固定 scene
    const sigApplied = c.kind === "scene"
      ? signature(applied, c.timeline)
      : signature(c.scene, applied);
    c._sigOld = c.kind === "scene" ? signature(c.old, c.timeline) : signature(c.scene, c.old);
    c._sigNew = c.kind === "scene" ? signature(c.next, c.timeline) : signature(c.scene, c.next);
    if (sigApplied !== c._sigNew) problems.push("重编译签名不逐字节相等");

    // ⑤ 差异通道（只对 scene 用例；timeline 用例的通道在 timeline 审计里）
    //    [ADR-0017] 预算内 → 内联补丁；超预算 → 写文件 + 指针，**两者都必须可用**。
    if (c.kind === "scene") {
      const patchOut = join(OUT, `case-${tests.indexOf(c)}.patch.json`);
      const v = verify(c.next, c.timeline, { previousScene: c.old, patchOut });
      const d = v.byId.diff;
      if (!d.ok) problems.push(`差异通道异常（应恒为可用）：${String(d.text).slice(0, 60)}`);
      if (d.tokens > BUDGET.diff.abnormal) problems.push(`差异通道 token ${d.tokens} > ${BUDGET.diff.abnormal}`);
      if (d.pointer) {
        // 指针形式：文本必须是 `<N> ops → <path>`，且该文件应用后等于 new
        if (!/^\d+ ops → .+$/.test(d.text)) problems.push(`指针形式不可解析：${d.text}`);
        if (!existsSync(d.patchRef)) problems.push(`指针文件不存在：${d.patchRef}`);
        else {
          try {
            if (!deepEqual(applyPatch(c.old, JSON.parse(readFileSync(d.patchRef, "utf8"))), c.next)) {
              problems.push("指针补丁文件应用后与 new 不等");
            }
          } catch (e) { problems.push(`指针补丁文件不可应用：${e.message}`); }
        }
        pointerCases++; c._form = "pointer";
      } else if (d.inline) { inlineCases++; c._form = "inline"; }
    }
    c._patch = patch;
  } catch (e) {
    problems.push(`抛错：${e.message}`);
  }
  const ok = problems.length === 0;
  if (ok) pass++; else fail.push({ c, problems });
  const oldSig = c._sigOld ? sha(c._sigOld) : "?";
  const newSig = c._sigNew ? sha(c._sigNew) : "?";
  const verdict = c.kind === "scene" || oldSig !== newSig ? "  相等" : "  不变";
  console.log(`  ${ok ? "✓" : "✗"} ${c.name.padEnd(24)} ${c.kind.padEnd(8)} ops=${String(patch.length).padStart(2)}  ${oldSig}→${newSig}${verdict}${c._form ? `  D=${c._form}` : ""}`);
  if (!ok) for (const p of problems) console.log(`      ↳ ${p}`);
  if (VERBOSE) console.log(`      patch: ${JSON.stringify(patch).slice(0, 170)}`);
}

/* --- 负向对照：闸门必须能抓住"不等价" --------------------------- */

function control(label, fn) {
  const ok = fn();
  if (ok) pass++; else fail.push({ c: { name: label }, problems: ["负向对照未抓住"] });
  console.log(`  ${ok ? "✓" : "✗"} ${label.padEnd(24)} 期望失败 → ${ok ? "已抓住" : "漏报"}`);
}

control("负向对照 A：篡改补丁值", () => {
  const next = clone(b1.scene);
  next.relations[1].params.direction = "above";
  const patch = clone(jsonPatch(b1.scene, next));
  const op = patch.find((o) => o.op === "replace") ?? patch[0];
  op.value = typeof op.value === "string" ? `${op.value}__tampered` : 12345;
  return !deepEqual(applyPatch(b1.scene, patch), next);
});

control("负向对照 B：改 new 值签名不同", () => {
  const a = clone(b1.scene);
  a.relations[1].params.direction = "above";
  const b = clone(a);
  b.relations[1].params.gap = b.relations[1].params.gap === "xl" ? "sm" : "xl";
  return signature(a, b1.timeline) !== signature(b, b1.timeline);
});

control("负向对照 C：删实体也会改变签名", () => {
  const a = clone(b1.scene);
  a.entities = a.entities.filter((e) => e.id !== "item3");
  return signature(a, b1.timeline) !== signature(b1.scene, b1.timeline);
});

console.log("");
if (fail.length > 0) {
  console.log(`DIFF FAIL · ${pass}/${total}`);
  for (const { c, problems } of fail) console.log(`  ${c.name}: ${problems.join("; ")}`);
  process.exit(1);
}
if (pointerCases === 0 || inlineCases === 0) {
  console.log(`DIFF FAIL · ${pass}/${total} · D 通道两种形式未都被覆盖（内联 ${inlineCases} / 指针 ${pointerCases}）`);
  process.exit(1);
}
console.log(`DIFF OK ${pass}/${total} · 补丁应用后重编译与全量重写逐字节一致（含 3 个负向对照）`);
console.log(`D 通道两形式均可用：内联 ${inlineCases} 例（≤${BUDGET.diff.normal} tok）· 指针 ${pointerCases} 例（超预算→文件+一行指针，ADR-0017）`);
process.exit(0);
