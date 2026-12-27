#!/usr/bin/env node
// relanim retime —— 按配音 manifest.json 自动对齐 timeline.json（确定性音画同步）。
//
// 用法：
//   node packages/cli/bin/retime.mjs <场景目录|工程目录> --manifest <manifest.json>
//     [--id <sceneId>] [--adelay 0.25] [--tail 0.8] [--dry-run] [--json]
//
// 对齐规则（见 skill/references/storyboard-spec.md §4.3）：
//   1. 总时长 = audio_duration + adelay(0.25) + tail_pad(0.8)
//   2. 若 manifest 条目含 segments 且轨道带 anchor_text（或 meta 匹配），优先对齐句界起播时间
//   3. 否则按可用区间线性比例缩放，保持 0s 标题入场与最小错峰间隔
//   4. 因果守恒：draw 轨不早于两端实体 enter 结束时间 + 0.15s
//   5. 尾帧锁止：所有动作结束 <= newDuration - 0.4s
//
// 退出码：0 成功；1 参数或匹配失败；2 用法错误。

import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, join, basename } from "node:path";

const r2 = (v) => Math.round(v * 100) / 100;

export function retimeTimeline(timeline, audioEntry, opts = {}) {
  const adelay = typeof opts.adelay === "number" ? opts.adelay : 0.25;
  const tailPad = typeof opts.tail === "number" ? opts.tail : 0.8;
  const audioDur = Number(audioEntry?.duration);
  if (!Number.isFinite(audioDur) || audioDur <= 0) {
    throw new Error(`音频条目缺少合法 duration: ${JSON.stringify(audioEntry)}`);
  }

  const newDuration = r2(audioDur + adelay + tailPad);
  const oldDuration = Number(timeline?.duration) > 0 ? Number(timeline.duration) : 10;
  const oldUsable = Math.max(0.5, oldDuration - 0.6);
  const newUsable = Math.max(0.5, newDuration - adelay - tailPad);
  const scale = newUsable / oldUsable;
  const tailLimit = Math.max(0.4, newDuration - 0.4);
  const segs = Array.isArray(audioEntry?.segments) ? audioEntry.segments : [];

  const tracks = (timeline.tracks ?? []).map((tr) => {
    const out = { ...tr };
    const dur = Math.max(0.1, Number(tr.duration ?? 0.5));
    let start;
    const anchor = tr.anchor_text;
    const matchedSeg = anchor ? segs.find((s) => typeof s.text === "string" && s.text.includes(anchor)) : null;
    if (matchedSeg && typeof matchedSeg.start === "number") {
      start = r2(matchedSeg.start + adelay);
    } else if (Number(tr.start) === 0) {
      start = 0;
    } else {
      start = r2(adelay + Number(tr.start ?? 0) * scale);
    }
    if (start + dur > tailLimit) {
      start = r2(Math.max(0, tailLimit - dur));
    }
    out.start = start;
    out.duration = r2(Math.min(dur, Math.max(0.1, tailLimit - start)));
    delete out.anchor_text;
    return out;
  });

  // 因果守恒：若提供 scene.json，确保 connects 的 draw 不早于两端实体 enter 结束
  if (opts.scene && Array.isArray(opts.scene.relations)) {
    const enterEndById = new Map();
    for (const tr of tracks) {
      if (tr.action === "enter" && tr.subject) {
        const end = tr.start + tr.duration;
        const prev = enterEndById.get(tr.subject) ?? 0;
        if (end > prev) enterEndById.set(tr.subject, end);
      }
    }
    for (const rel of opts.scene.relations) {
      if (rel.primitive !== "connects" || !rel.subject) continue;
      const fromId = rel.params?.from?.split(":")[0];
      const toId = rel.params?.to?.split(":")[0];
      const depEnd = Math.max(enterEndById.get(fromId) ?? 0, enterEndById.get(toId) ?? 0);
      if (depEnd <= 0) continue;
      for (const tr of tracks) {
        if (tr.subject === rel.subject && tr.action === "draw" && tr.start < depEnd + 0.15) {
          tr.start = r2(Math.min(Math.max(0, tailLimit - tr.duration), depEnd + 0.15));
        }
      }
    }
  }

  tracks.sort((a, b) => a.start - b.start);

  let camera;
  if (Array.isArray(timeline.camera) && timeline.camera.length > 0) {
    camera = timeline.camera.map((c) => {
      const dur = Math.max(0.1, Number(c.duration ?? 0.8));
      let start = Number(c.start) === 0 ? 0 : r2(adelay + Number(c.start ?? 0) * scale);
      if (start + dur > newDuration - 0.2) {
        start = r2(Math.max(0, newDuration - 0.2 - dur));
      }
      return { ...c, start, duration: r2(Math.min(dur, Math.max(0.1, newDuration - 0.2 - start))) };
    });
  }

  return {
    ...timeline,
    duration: newDuration,
    tracks,
    ...(camera ? { camera } : {}),
  };
}

function collectTargets(targetPath, explicitId) {
  const tlHere = join(targetPath, "timeline.json");
  if (existsSync(tlHere)) {
    return [{ id: explicitId || basename(targetPath), dir: targetPath, timelinePath: tlHere }];
  }
  const scenesDir = existsSync(join(targetPath, "scenes")) ? join(targetPath, "scenes") : targetPath;
  const out = [];
  for (const ent of readdirSync(scenesDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const tl = join(scenesDir, ent.name, "timeline.json");
    if (existsSync(tl)) out.push({ id: ent.name, dir: join(scenesDir, ent.name), timelinePath: tl });
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("retime.mjs")) {
  const argv = process.argv.slice(2);
  const flag = (name, dflt = null) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
  };
  const has = (name) => argv.includes(name);
  const target = argv.find((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--") && argv[i - 1] !== "--"));
  const manifestArg = flag("--manifest");
  if (!target || !manifestArg || has("--help") || has("-h")) {
    console.error("用法：node packages/cli/bin/retime.mjs <场景目录|工程目录> --manifest <manifest.json> [--adelay 0.25] [--tail 0.8] [--dry-run] [--json]");
    process.exit(has("--help") || has("-h") ? 0 : 2);
  }

  const targetPath = resolve(target);
  const manifestPath = resolve(manifestArg);
  if (!existsSync(targetPath) || !existsSync(manifestPath)) {
    console.error("找不到目标目录或 manifest.json");
    process.exit(2);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const byId = new Map((Array.isArray(manifest) ? manifest : []).map((m) => [m.id, m]));
  const items = collectTargets(targetPath, flag("--id"));
  if (items.length === 0) {
    console.error(`在 ${targetPath} 下未找到任何 timeline.json`);
    process.exit(1);
  }

  const adelay = Number(flag("--adelay", "0.25"));
  const tail = Number(flag("--tail", "0.8"));
  const dryRun = has("--dry-run");
  const results = [];

  for (const item of items) {
    const audio = byId.get(item.id);
    if (!audio) {
      console.error(`RETIME SKIP ${item.id}: manifest.json 中无对应条目`);
      continue;
    }
    const tl = JSON.parse(readFileSync(item.timelinePath, "utf8"));
    const scPath = join(item.dir, "scene.json");
    const sc = existsSync(scPath) ? JSON.parse(readFileSync(scPath, "utf8")) : null;
    const next = retimeTimeline(tl, audio, { adelay, tail, scene: sc });
    if (!dryRun) {
      writeFileSync(item.timelinePath, JSON.stringify(next, null, 2) + "\n", "utf8");
    }
    results.push({ id: item.id, oldDuration: tl.duration, newDuration: next.duration, tracks: next.tracks.length });
  }

  if (results.length === 0) {
    console.error("RETIME FAIL: 没有任何场景匹配到 manifest.json");
    process.exit(1);
  }
  if (has("--json")) {
    process.stdout.write(`${JSON.stringify({ ok: true, dryRun, results })}\n`);
  } else {
    for (const r of results) {
      console.log(`RETIME OK ${r.id}: ${r.oldDuration}s → ${r.newDuration}s (${r.tracks}t)`);
    }
  }
  process.exit(0);
}
