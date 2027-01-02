#!/usr/bin/env node
// 第 21 道闸门：relanim plan + relanim retime 端到端与正负向对照校验。

import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { validateStoryboard, lintStoryboard, runPlan, LAYOUT_ARCHETYPES } from "../packages/cli/bin/plan.mjs";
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

  // P5: 非法 layout 原型拦截
  const badLayout = structuredClone(sampleSb);
  badLayout.scenes[0].layout = "carousel";
  const eLayout = validateStoryboard(badLayout);
  check("P5 负向对照：非法 layout 原型拦截", eLayout.some((e) => e.includes("layout")), eLayout[0] ?? "");

  // P6: 6 种构图原型均生成合法且彼此空间不同的 SVG，且可被 svg2scene --mode keyframe 摄取
  const archSb = {
    version: "0.1",
    theme: "datasheet-light",
    canvas: { aspect: "16:9", safe_area: "md", safe_area_bottom: 130 },
    palette_semantics: { primary: "主控", accent: "亮点" },
    scenes: LAYOUT_ARCHETYPES.map((lay, i) => ({
      id: `sc0${i + 1}-${lay}`,
      layout: lay,
      goal: `验证 ${lay} 原型`,
      entities: [
        { id: "title", type: "text", text: `原型 ${lay}` },
        { id: "hero", type: "badge", text: "主节点", tone: "primary", focus: true, style: { variant: "card" } },
        { id: "sub1", type: "badge", text: "节点 A", tone: "accent", style: { variant: "tinted" } },
        { id: "sub2", type: "progress", text: "72%", tone: "accent" },
      ],
    })),
  };
  const archOut = join(tmp, "arch");
  const archRes = runPlan(archSb, { outDir: archOut });
  const svgRects = archRes.scenes.map((sc) => {
    const txt = readFileSync(sc.svg, "utf8");
    return [...txt.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)]
      .map((m) => m.slice(1).join(",")).join("|");
  });
  const distinctLayouts = new Set(svgRects).size;
  let allIngestOk = true;
  for (const sc of archRes.scenes) {
    const r = spawnSync(process.execPath, [
      join(ROOT, "packages/cli/bin/svg2scene.mjs"),
      sc.svg, "--out", join(archOut, "scenes", sc.id), "--mode", "keyframe", "--force",
    ], { encoding: "utf8" });
    if (r.status !== 0) allIngestOk = false;
  }
  check("P6 6 大 layout 原型产出互异空间骨架并可摄取", archRes.ok && distinctLayouts === 6 && allIngestOk,
    `distinct=${distinctLayouts}/6 ingest=${allIngestOk}`);

  // P7: lintStoryboard 负向（重复 layout / 纯同类型 / 长镜稀疏 cue / 单一 easing）
  const noisySb = {
    version: "0.1",
    scenes: [
      {
        id: "sc01-a",
        layout: "split",
        duration: 12,
        goal: "a",
        entities: [
          { id: "title", type: "text", text: "T" },
          { id: "b1", type: "badge", text: "1" },
          { id: "b2", type: "badge", text: "2" },
          { id: "b3", type: "badge", text: "3" },
        ],
        cues: [
          { at: 0, subject: "b1", action: "enter" },
          { at: 1, subject: "b2", action: "enter" },
        ],
      },
      {
        id: "sc02-b",
        layout: "split",
        duration: 10,
        goal: "b",
        entities: [
          { id: "title", type: "text", text: "T" },
          { id: "x1", type: "badge", text: "1" },
          { id: "x2", type: "progress", text: "50%" },
        ],
        cues: [
          { at: 0, subject: "x1", action: "enter", easing: "ease_out_cubic" },
          { at: 2, subject: "x2", action: "enter", easing: "ease_out_cubic" },
          { at: 4, subject: "x1", action: "emphasize", easing: "ease_out_cubic" },
          { at: 6, subject: "x2", action: "fade", easing: "ease_out_cubic" },
        ],
      },
    ],
  };
  const ws = lintStoryboard(noisySb);
  const hitDup = ws.some((w) => w.includes("连续使用同一构图原型"));
  const hitMono = ws.some((w) => w.includes("全部为同类型"));
  const hitDead = ws.some((w) => w.includes("可能出现死帧"));
  const hitEase = ws.some((w) => w.includes("显式 easing"));
  check("P7 审美/动效 Lint 命中 4 类风险", hitDup && hitMono && hitDead && hitEase, `warnings=${ws.length}`);

  // P8: 干净异构分镜零 Lint 警告 + strictLint 通过
  const cleanSb = {
    version: "0.1",
    scenes: [
      {
        id: "sc01-hero",
        layout: "hero",
        duration: 10,
        goal: "开场",
        entities: [
          { id: "title", type: "text", text: "主标题" },
          { id: "img", type: "image", text: "实拍" },
          { id: "k1", type: "badge", text: "KPI" },
          { id: "p1", type: "progress", text: "80%" },
        ],
        cues: [
          { at: 0, subject: "title", action: "enter", easing: "ease_out_cubic" },
          { at: 2.5, subject: "img", action: "enter", easing: "ease_in_out_cubic" },
          { at: 5.0, subject: "k1", action: "enter", easing: "ease_out_back" },
          { at: 7.5, subject: "p1", action: "emphasize", easing: "ease_out_bounce" },
        ],
      },
      {
        id: "sc02-dash",
        layout: "dashboard",
        duration: 6,
        goal: "指标",
        entities: [
          { id: "title", type: "text", text: "性能" },
          { id: "k2", type: "badge", text: "10G" },
          { id: "ch", type: "chart", text: "吞吐" },
        ],
        cues: [
          { at: 0, subject: "title", action: "enter", easing: "ease_out_cubic" },
          { at: 1.5, subject: "k2", action: "enter", easing: "ease_out_back" },
          { at: 3.0, subject: "ch", action: "enter", easing: "ease_out_quad" },
        ],
      },
    ],
  };
  const strictOk = runPlan(cleanSb, { outDir: join(tmp, "clean"), checkOnly: true, strictLint: true });
  const strictFail = runPlan(noisySb, { outDir: join(tmp, "noisy"), checkOnly: true, strictLint: true });
  check("P8 strictLint 干净分镜通过且风险分镜拦截", strictOk.ok && strictOk.warnings.length === 0 && !strictFail.ok,
    `clean=${strictOk.ok}/${strictOk.warnings.length} noisy=${strictFail.ok}/${strictFail.warnings.length}`);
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
