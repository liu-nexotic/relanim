#!/usr/bin/env node
// relanim plan —— 结构化分镜（storyboard.json）静态校验与 keyframe 脚手架生成器。
//
// 用法：
//   node packages/cli/bin/plan.mjs <storyboard.json> [--out <dir>] [--check] [--force] [--json]
//
// 校验规则（见 skill/references/storyboard-spec.md §3.2）：
//   1. scenes[].id 唯一且匹配 ^[a-z][a-z0-9_-]*$，goal 非空
//   2. 单镜 entities <= 24（ADR-0033），focus === true 至多 1 个
//   3. 实体声明的 tone 必须在 palette_semantics 中登记（none/fg/bg 除外）
//   4. relations / cues / camera.target 引用的实体必须在本镜存在（canvas 除外）
//
// 退出码：0 成功；1 校验失败；2 用法错误。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";

const ID_RE = /^[a-z][a-z0-9_-]*$/;
const NEUTRAL_TONES = new Set(["none", "fg", "bg"]);
const r2 = (v) => Math.round(v * 100) / 100;
const escXml = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function endpointId(ep) {
  if (typeof ep !== "string") return null;
  return ep.split(":")[0];
}

export function validateStoryboard(sb) {
  const errors = [];
  if (!sb || typeof sb !== "object" || Array.isArray(sb)) {
    return ["storyboard 根必须是 JSON 对象"];
  }
  if (sb.version !== "0.1") errors.push(`version 必须是 "0.1"（当前: ${sb.version}）`);
  if (!Array.isArray(sb.scenes) || sb.scenes.length === 0) {
    errors.push("scenes 必须是非空数组");
    return errors;
  }

  const palette = sb.palette_semantics && typeof sb.palette_semantics === "object"
    ? new Set(Object.keys(sb.palette_semantics))
    : null;
  const seenScenes = new Set();

  for (let si = 0; si < sb.scenes.length; si++) {
    const sc = sb.scenes[si];
    const sid = sc?.id;
    const prefix = `scenes[${si}]${sid ? `(${sid})` : ""}`;
    if (typeof sid !== "string" || !ID_RE.test(sid)) {
      errors.push(`${prefix}: id 必须匹配 ^[a-z][a-z0-9_-]*$`);
    } else if (seenScenes.has(sid)) {
      errors.push(`${prefix}: 场景 id 重复`);
    } else {
      seenScenes.add(sid);
    }

    if (typeof sc?.goal !== "string" || !sc.goal.trim()) {
      errors.push(`${prefix}: 缺少非空叙事目标 goal`);
    }

    const ents = Array.isArray(sc?.entities) ? sc.entities : [];
    if (ents.length === 0) {
      errors.push(`${prefix}: entities 不能为空`);
      continue;
    }
    if (ents.length > 24) {
      errors.push(`${prefix}: 实体数量 ${ents.length} > 24 上限（ADR-0033，请拆镜）`);
    }

    const entIds = new Set();
    let focusCount = 0;
    for (let ei = 0; ei < ents.length; ei++) {
      const e = ents[ei];
      const eid = e?.id;
      if (typeof eid !== "string" || !ID_RE.test(eid)) {
        errors.push(`${prefix}.entities[${ei}]: id 非法「${eid}」`);
        continue;
      }
      if (entIds.has(eid)) errors.push(`${prefix}: 实体 id 重复「${eid}」`);
      entIds.add(eid);
      if (e.focus === true) focusCount++;
      if (palette && e.tone && !NEUTRAL_TONES.has(e.tone) && !palette.has(e.tone)) {
        errors.push(`${prefix}.${eid}: tone "${e.tone}" 未在 palette_semantics 中登记`);
      }
    }
    if (focusCount > 1) {
      errors.push(`${prefix}: focus=true 实体有 ${focusCount} 个（每镜至多 1 个）`);
    }

    for (let ri = 0; ri < (sc.relations ?? []).length; ri++) {
      const rel = sc.relations[ri];
      const refs = [];
      if (rel?.subject) refs.push(rel.subject);
      if (rel?.target) refs.push(rel.target);
      if (Array.isArray(rel?.subjects)) refs.push(...rel.subjects);
      if (rel?.params?.from) refs.push(endpointId(rel.params.from));
      if (rel?.params?.to) refs.push(endpointId(rel.params.to));
      for (const ref of refs) {
        if (ref && !entIds.has(ref)) {
          errors.push(`${prefix}.relations[${ri}]: 引用了未声明实体 "${ref}"`);
        }
      }
    }

    for (let ci = 0; ci < (sc.cues ?? []).length; ci++) {
      const cue = sc.cues[ci];
      if (cue?.subject && !entIds.has(cue.subject)) {
        errors.push(`${prefix}.cues[${ci}]: subject "${cue.subject}" 不存在`);
      }
    }

    for (let ki = 0; ki < (sc.camera ?? []).length; ki++) {
      const cam = sc.camera[ki];
      if (cam?.target && cam.target !== "canvas" && !entIds.has(cam.target)) {
        errors.push(`${prefix}.camera[${ki}]: target "${cam.target}" 不存在`);
      }
    }
  }
  return errors;
}

function buildKeyframeSvg(sb, sc) {
  const theme = sb.theme || "datasheet-light";
  const safeBottom = typeof sb.canvas?.safe_area_bottom === "number" ? sb.canvas.safe_area_bottom : 130;
  const maxContentY = 1080 - safeBottom;
  const ents = sc.entities ?? [];
  const rels = sc.relations ?? [];
  const connIds = new Set(
    rels.filter((r) => r.primitive === "connects" && r.subject).map((r) => r.subject),
  );
  const titleEnt = ents.find((e) => e.id === "title" || e.id.startsWith("title"));
  const bodyEnts = ents.filter((e) => e !== titleEnt && !connIds.has(e.id));

  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!-- relanim plan generated: ${escXml(sc.id)} | goal: ${escXml(sc.goal)} -->`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" data-canvas="16:9" data-theme="${escXml(theme)}" data-title="${escXml(sc.title || sc.id)}">`,
  ];

  const emitEnt = (e, box) => {
    const attrs = [
      `data-ent="${escXml(e.id)}"`,
      `data-type="${escXml(e.type || "badge")}"`,
    ];
    if (e.text !== undefined) attrs.push(`data-text="${escXml(e.text)}"`);
    if (e.subtitle) attrs.push(`data-subtitle="${escXml(e.subtitle)}"`);
    if (Array.isArray(e.lines) && e.lines.length) attrs.push(`data-lines="${escXml(e.lines.join("|"))}"`);
    if (e.tone) attrs.push(`data-tone="${escXml(e.tone)}"`);
    if (e.icon) attrs.push(`data-icon="${escXml(e.icon)}"`);
    if (e.focus) attrs.push(`data-focus="true"`);
    if (e.preserve) attrs.push(`data-preserve="true"`);
    if (e.flow) attrs.push(`data-content='{"flow":true}'`);
    if (e.style && Object.keys(e.style).length) attrs.push(`data-style='${JSON.stringify(e.style)}'`);

    if (!box) {
      lines.push(`  <g ${attrs.join(" ")}/>`);
      return;
    }
    const [x, y, w, h] = box;
    if (e.type === "text") {
      lines.push(`  <g ${attrs.join(" ")}>`);
      lines.push(`    <text x="${r2(x + w / 2)}" y="${r2(y + h * 0.6)}" text-anchor="middle">${escXml(e.text || e.id)}</text>`);
      lines.push(`  </g>`);
    } else {
      lines.push(`  <g ${attrs.join(" ")}>`);
      lines.push(`    <rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" rx="12"/>`);
      if (e.text) lines.push(`    <text x="${r2(x + w / 2)}" y="${r2(y + h / 2)}" text-anchor="middle">${escXml(e.text)}</text>`);
      lines.push(`  </g>`);
    }
  };

  if (titleEnt) emitEnt(titleEnt, [360, 50, 1200, 110]);

  const cols = Math.min(3, Math.max(1, bodyEnts.length));
  const rows = Math.max(1, Math.ceil(bodyEnts.length / cols));
  const topY = titleEnt ? 220 : 120;
  const availH = Math.max(240, maxContentY - topY - 40);
  const gapX = 48;
  const gapY = 40;
  const cellW = Math.min(500, (1680 - gapX * (cols - 1)) / cols);
  const cellH = Math.min(300, (availH - gapY * (rows - 1)) / rows);
  const totalW = cols * cellW + (cols - 1) * gapX;
  const startX = (1920 - totalW) / 2;

  bodyEnts.forEach((e, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = startX + col * (cellW + gapX);
    const y = topY + row * (cellH + gapY);
    emitEnt(e, [x, y, cellW, cellH]);
  });

  for (const e of ents) {
    if (connIds.has(e.id)) emitEnt(e, null);
  }
  for (const r of rels) {
    lines.push(`  <g data-rel='${JSON.stringify(r)}'/>`);
  }
  lines.push(`</svg>\n`);
  return lines.join("\n");
}

function buildInitialTimeline(sc) {
  const estDuration = typeof sc.duration === "number" && sc.duration > 0 ? sc.duration : 10;
  const cues = Array.isArray(sc.cues) && sc.cues.length > 0 ? sc.cues : null;
  const tracks = [];
  if (cues) {
    for (const c of cues) {
      const rawAt = Number(c.at ?? 0);
      const start = rawAt >= 0 && rawAt <= 1 && c.at !== undefined && String(c.at).includes(".") && rawAt < 1
        ? r2(rawAt * (estDuration - 1.2))
        : r2(Math.max(0, rawAt));
      tracks.push({
        subject: c.subject,
        action: c.action || "enter",
        start,
        duration: typeof c.duration === "number" ? c.duration : 0.55,
        ...(c.params ? { params: c.params } : {}),
        ...(c.easing ? { easing: c.easing } : {}),
      });
    }
  } else {
    (sc.entities ?? []).forEach((e, idx) => {
      tracks.push({
        subject: e.id,
        action: "enter",
        start: r2(idx * 0.4),
        duration: 0.55,
        params: { from: idx === 0 ? "above" : "below" },
      });
    });
  }
  const camera = Array.isArray(sc.camera) && sc.camera.length > 0
    ? sc.camera.map((c) => {
        const rawAt = Number(c.at ?? c.start ?? 0);
        const start = rawAt >= 0 && rawAt <= 1 && rawAt < 1 && c.start === undefined
          ? r2(rawAt * (estDuration - 1.2))
          : r2(Math.max(0, rawAt));
        return {
          start,
          duration: typeof c.duration === "number" ? c.duration : 0.8,
          ...(c.target ? { target: c.target } : {}),
          ...(typeof c.zoom === "number" ? { zoom: c.zoom } : {}),
          ...(c.easing ? { easing: c.easing } : {}),
        };
      })
    : null;

  return {
    version: "0.1",
    duration: estDuration,
    fps: 25,
    loop: false,
    tracks,
    ...(camera ? { camera } : {}),
  };
}

export function runPlan(sb, { outDir = null, checkOnly = false } = {}) {
  const errors = validateStoryboard(sb);
  if (errors.length > 0) return { ok: false, errors, scenes: [] };
  if (checkOnly) {
    return { ok: true, errors: [], scenes: sb.scenes.map((s) => ({ id: s.id, entities: s.entities.length })) };
  }
  const targetDir = resolve(outDir || "storyboard-out");
  const svgDir = join(targetDir, "svg");
  const scenesDir = join(targetDir, "scenes");
  mkdirSync(svgDir, { recursive: true });
  mkdirSync(scenesDir, { recursive: true });

  const outputs = [];
  for (const sc of sb.scenes) {
    const svgPath = join(svgDir, `${sc.id}.svg`);
    const scDir = join(scenesDir, sc.id);
    mkdirSync(scDir, { recursive: true });
    const tlPath = join(scDir, "timeline.json");
    writeFileSync(svgPath, buildKeyframeSvg(sb, sc), "utf8");
    writeFileSync(tlPath, JSON.stringify(buildInitialTimeline(sc), null, 2) + "\n", "utf8");
    outputs.push({ id: sc.id, entities: sc.entities.length, svg: svgPath, timeline: tlPath });
  }
  return { ok: true, errors: [], outDir: targetDir, scenes: outputs };
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("plan.mjs")) {
  const argv = process.argv.slice(2);
  const flag = (name, dflt = null) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
  };
  const has = (name) => argv.includes(name);
  const input = argv.find((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--") && argv[i - 1] !== "--"));
  if (!input || has("--help") || has("-h")) {
    console.error("用法：node packages/cli/bin/plan.mjs <storyboard.json> [--out <dir>] [--check] [--json]");
    process.exit(has("--help") || has("-h") ? 0 : 2);
  }
  const sbPath = resolve(input);
  if (!existsSync(sbPath)) {
    console.error(`找不到 ${sbPath}`);
    process.exit(2);
  }
  let sb;
  try {
    sb = JSON.parse(readFileSync(sbPath, "utf8"));
  } catch (e) {
    console.error(`${sbPath} 不是合法 JSON：${e.message}`);
    process.exit(2);
  }
  const res = runPlan(sb, {
    outDir: flag("--out", join(dirname(sbPath), "plan-out")),
    checkOnly: has("--check"),
  });
  if (has("--json")) {
    process.stdout.write(`${JSON.stringify(res)}\n`);
  } else if (!res.ok) {
    console.error(`PLAN FAIL (${res.errors.length} 项错误):`);
    for (const err of res.errors) console.error(`  ✗ ${err}`);
  } else if (has("--check")) {
    console.log(`PLAN OK ${res.scenes.length} 镜校验通过`);
  } else {
    console.log(`PLAN OK ${res.scenes.length} 镜 → ${res.outDir}`);
  }
  process.exit(res.ok ? 0 : 1);
}
