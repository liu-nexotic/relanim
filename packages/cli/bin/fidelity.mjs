#!/usr/bin/env node
// [ADR-0031] relanim fidelity —— storyboard/keyframe 场景的几何级保真度验收（L4-A）。
//
//   node packages/cli/bin/fidelity.mjs <场景目录|scene.json> [--json] [--final]
//
// 口径：align（声明关系满足率）/ order（实体对方位一致率）/
//       centerDelta / sizeDelta（画布对角线归一）。**不是像素比对**。
// 阈值来自 scene.meta.layout.fidelity（缺省 align≥0.95 · order=1 · centerDelta≤0.03）。
// --final：验收**最终帧**（sample(duration)）而非静态布局 —— 时间轴若把实体
//          移走/隐藏/未画完，最终帧口径会逐条点名（分镜契约：动画结束必须呈现完整分镜）。
// [ADR-0036] keyframe 场景同样适用（定稿期契约）；量出回填实体在报告里点名 measured:N。
//
// 退出码：0 通过；1 未达标（逐条点名）；2 用法错误 / 不是 storyboard/keyframe 场景。

import { readFileSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";

import { compile, fidelity, frameFidelity, fidelitySummary, checkTextFit } from "../../layout/index.mjs";
import { compileTimeline, createSampler } from "../../timeline/index.mjs";

const argv = process.argv.slice(2);
const target = argv.find((a) => !a.startsWith("--"));
if (!target) {
  console.error("用法：node packages/cli/bin/fidelity.mjs <场景目录|scene.json> [--json] [--final]");
  process.exit(2);
}
const scenePath = target.endsWith(".json") ? resolve(target) : resolve(target, "scene.json");
if (!existsSync(scenePath)) { console.error(`找不到 ${scenePath}`); process.exit(2); }

let scene;
try { scene = JSON.parse(readFileSync(scenePath, "utf8")); } catch (e) {
  console.error(`${scenePath} 不是合法 JSON：${e.message}`);
  process.exit(2);
}
const mode = scene?.meta?.layout?.mode;
if ((mode !== "storyboard" && mode !== "keyframe") || !scene?.meta?.source?.geometry) {
  console.error("fidelity：不是 storyboard/keyframe 场景（缺 meta.layout.mode=storyboard|keyframe / meta.source.geometry）");
  process.exit(2);
}

const layout = compile(scene);
if (layout.status !== "ok") {
  console.error(`fidelity：布局未通过 —— ${layout.diagnostics.unsupported.join("；") || layout.status}`);
  process.exit(1);
}
const r = argv.includes("--final") ? finalFidelity(scene, layout) : fidelity(scene, layout);
if (r.usageError) { console.error(r.usageError); process.exit(2); }
let fitOk = true;
let fitResult = null;
if (argv.includes("--fit") || argv.includes("--subtitle-safe")) {
  fitResult = checkTextFit(scene, layout, {
    subtitleSafeBottom: argv.includes("--subtitle-safe") ? 130 : 0,
  });
  fitOk = fitResult.ok;
}
if (argv.includes("--json")) {
  process.stdout.write(`${JSON.stringify(fitResult ? { ...r, fit: fitResult } : r)}\n`);
} else {
  console.log(fidelitySummary(r));
  if (fitResult) {
    if (fitResult.ok) console.log("fit ok");
    else for (const p of fitResult.problems) console.error(`fit fail: ${p.id}.${p.label} ${p.detail}`);
  }
}
process.exit(r.ok && fitOk ? 0 : 1);

/** --final：timeline.json → program → sample(duration) → frameFidelity。 */
function finalFidelity(scene, layout) {
  const timelinePath = join(dirname(scenePath), "timeline.json");
  if (!existsSync(timelinePath)) return { usageError: `fidelity --final：找不到 ${timelinePath}` };
  let timeline;
  try { timeline = JSON.parse(readFileSync(timelinePath, "utf8")); } catch (e) {
    return { usageError: `${timelinePath} 不是合法 JSON：${e.message}` };
  }
  const { program, diagnostics } = compileTimeline(timeline, { layout, scene });
  if (!program) return { usageError: `fidelity --final：时间轴未通过 —— ${diagnostics.unsupported.join("；")}` };
  const frame = createSampler(program)(program.duration);
  return frameFidelity(scene, layout, frame);
}