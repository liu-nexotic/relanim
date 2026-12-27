#!/usr/bin/env node
// 第 21 道闸门：relanim plan + relanim retime 端到端与正负向对照校验。

import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { validateStoryboard, runPlan } from "../packages/cli/bin/plan.mjs";
import { retimeTimeline } from "../packages/cli/bin/retime.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const oks = [];
const fails = [];
const check = (name, cond, detail = "") => {
  if (cond) oks.push(`${name} ✓ ${detail}`.trim());
  else fails.push(`${name} ✗ ${detail}`.trim());
};

const sampleSb = {
  version: "0.1",
  title: "测试样片",
  theme: "datasheet-light",
  canvas: { aspect: "16:9", safe_area: "md", safe_area_bottom: 130 },
  palette_semantics: { primary: "主控", accent: "高速链路" },
  scenes: [
    {
      id: "sc01-demo",
      goal: "展示主控与高速接口连接",
      entities: [
        { id: "title", type: "text", text: "核心架构" },
        { id: "soc", type: "badge", text: "MT7988A", tone: "primary", icon: "cpu", focus: true, style: { variant: "card", align: "left" } },
        { id: "sfp", type: "badge", text: "10G SFP+", tone: "accent", style: { variant: "tinted" } },
        { id: "w1", type: "arrow", flow: true, style: { stroke: "accent" } },
      ],
      relations: [
        { primitive: "connects", subject: "w1", params: { from: "soc:right", to: "sfp:left", via: "elbow" } },
      ],
      cues: [
        { at: 0, subject: "title", action: "enter", params: { from: "above" } },
        { at: 0.2, subject: "soc", action: "enter", params: { from: "left" } },
        { at: 0.5, subject: "sfp", action: "enter", params: { from: "right" }, anchor_text: "万兆接口" },
        { at: 0.3, subject: "w1", action: "draw" },
      ],
    },
  ],
};

// P1: 合法分镜校验通过
const okErrs = validateStoryboard(sampleSb);
check("P1 合法 storyboard.json 校验通过", okErrs.length === 0, JSON.stringify(okErrs));

// P2: 负向对照 —— >24 实体 / 未登记 tone / 悬空引用
const tooMany = structuredClone(sampleSb);
tooMany.scenes[0].entities = Array.from({ length: 25 }, (_, i) => ({ id: `e${i}`, type: "badge", text: "x" }));
const eMany = validateStoryboard(tooMany);
check("P2a 负向对照：超 24 实体拦截", eMany.some((e) => e.includes("> 24")), eMany[0] ?? "");

const badTone = structuredClone(sampleSb);
badTone.scenes[0].entities[1].tone = "danger";
const eTone = validateStoryboard(badTone);
check("P2b 负向对照：未登记 tone 拦截", eTone.some((e) => e.includes("palette_semantics")), eTone[0] ?? "");

const badRef = structuredClone(sampleSb);
badRef.scenes[0].cues.push({ at: 0.8, subject: "ghost", action: "fade" });
const eRef = validateStoryboard(badRef);
check("P2c 负向对照：悬空 cue.subject 拦截", eRef.some((e) => e.includes("ghost")), eRef[0] ?? "");

// P3: runPlan 生成 SVG + timeline，且生成的 SVG 可被 svg2scene --mode keyframe 直接摄取
const tmp = mkdtempSync(join(tmpdir(), "relanim-plan-retime-"));
try {
  const planOut = join(tmp, "proj");
  const pRes = runPlan(sampleSb, { outDir: planOut });
  const svgFile = join(planOut, "svg", "sc01-demo.svg");
  const tlFile = join(planOut, "scenes", "sc01-demo", "timeline.json");
  check("P3 plan 生成 keyframe SVG 与初始 timeline.json", pRes.ok && existsSync(svgFile) && existsSync(tlFile));

  const scOutDir = join(planOut, "scenes", "sc01-demo");
  const s2s = spawnSync(process.execPath, [
    join(ROOT, "packages/cli/bin/svg2scene.mjs"),
    svgFile, "--out", scOutDir, "--mode", "keyframe", "--force",
  ], { encoding: "utf8" });
  check("P4 生成的 SVG 可直接被 svg2scene --mode keyframe 摄取", s2s.status === 0, s2s.stdout.trim());

  // R1: retimeTimeline 按 manifest 重算 + anchor_text 匹配 + 因果守恒
  const tlBefore = JSON.parse(readFileSync(tlFile, "utf8"));
  const sceneJson = JSON.parse(readFileSync(join(scOutDir, "scene.json"), "utf8"));
  const manifest = [
    {
      id: "sc01-demo",
      duration: 14.0,
      segments: [
        { start: 1.5, end: 5.0, text: "核心架构介绍" },
        { start: 6.0, end: 10.0, text: "接入万兆接口" },
      ],
    },
  ];
  const manifestPath = join(tmp, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest), "utf8");

  // 直接给其中一条轨加 anchor_text 验证精准对齐
  tlBefore.tracks[2].anchor_text = "万兆接口";
  const retimed = retimeTimeline(tlBefore, manifest[0], { adelay: 0.25, tail: 0.8, scene: sceneJson });
  const sfpTrack = retimed.tracks.find((t) => t.subject === "sfp");
  const drawTrack = retimed.tracks.find((t) => t.subject === "w1");
  check("R1 retime 总时长 = audio + 0.25 + 0.8", retimed.duration === 15.05, `duration=${retimed.duration}`);
  check("R2 retime anchor_text 精准对齐句界 + adelay", sfpTrack?.start === 6.25, `sfp.start=${sfpTrack?.start}`);
  check("R3 retime 因果守恒：draw 不早于两端 enter 完成", drawTrack && drawTrack.start >= sfpTrack.start + sfpTrack.duration + 0.15 - 0.01,
    `draw.start=${drawTrack?.start} sfp.end=${sfpTrack.start + sfpTrack.duration}`);

  // R4: CLI 端到端 retime
  const rtCli = spawnSync(process.execPath, [
    join(ROOT, "packages/cli/bin/retime.mjs"),
    planOut, "--manifest", manifestPath,
  ], { encoding: "utf8" });
  check("R4 retime CLI 多场景目录执行退出码 0", rtCli.status === 0, rtCli.stdout.trim());
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (fails.length) {
  console.log(`PLAN-RETIME FAIL ${oks.length}/${oks.length + fails.length}`);
  for (const f of fails) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`PLAN-RETIME OK ${oks.length}/${oks.length}（分镜校验 + 脚手架 + 音画对齐 + 负向对照）`);
for (const o of oks) console.log(`  ${o}`);
