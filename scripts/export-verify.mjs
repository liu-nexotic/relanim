#!/usr/bin/env node
// T-027 闸门 A —— **导出**（`packages/export/**` + `relanim export` CLI）。
//
//   npm run export:verify
//
// 离线、零依赖（唯一外部程序是**系统** ffmpeg/ffprobe）。判据分五组：
//   A 环境：ffmpeg / ffprobe / librsvg 三件套齐 + CLI `--doctor` 退出码 0
//   B GIF ：ffprobe（-count_frames）复核编码/分辨率/帧数/时长 + 全片解码无错
//           ＋**自实现 GIF 解析**（纯 JS 数字节）交叉验证
//   C MP4 ：同上，另加 pix_fmt=yuv420p（浏览器与播放器通吃的前提）＋自实现 ISO-BMFF 解析
//   D 参数：`--frames` / `--width` / `--theme` / PNG 帧路径各自生效
//   E 幂等：同输入两次导出**逐字节相同**；重导更少帧不留旧帧
//   F 负向：未知格式 / 帧数不足 / **帧序列有洞** / 目录不存在 / 后缀不认识
//          —— 每一条都必须**判失败**（否则"成功"就是骗人的）
//   G 技能包：`relanim export --format gif|doctor` 真的通；禁用 ffmpeg 时**明确失败**
//          且离线替代路（`--format times`）仍然可用
//
// 设计原则与其它闸门一致：**每条正向断言都配一条会破坏它的负向对照**（共 8 条）。

import { existsSync, readFileSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import {
  exportVideo, exportFrames, encodeFrames, ffmpegStatus, probeFile, ffmpeg, frameTimes,
  parseGif, parseMp4,
} from "../packages/export/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const OUT = join(ROOT, "var/export-verify");
const CLI = join(ROOT, "packages/cli/bin/export.mjs");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const load = (d) => ({
  scene: JSON.parse(readFileSync(join(ROOT, `demos/${d}/scene.json`), "utf8")),
  timeline: JSON.parse(readFileSync(join(ROOT, `demos/${d}/timeline.json`), "utf8")),
});

let pass = 0;
const failures = [];
const ok = (cond, label) => { if (cond) pass += 1; else failures.push(label); };
const near = (a, b, tol = 0.12) => a != null && Math.abs(a - b) <= tol;
const section = (s) => console.log(`  · ${s}`);

const b1 = load("bench-01");
const b3 = load("bench-03");
const TIMEOUT = 60000;

/* ── A 环境 ─────────────────────────────────────────────────────────── */
const st = ffmpegStatus();
console.log(`  ffmpeg ${st.ffmpeg ?? "(缺)"} ${st.version ?? ""}`);
ok(Boolean(st.ffmpeg), "A1 找不到 ffmpeg");
ok(Boolean(st.ffprobe), "A2 找不到 ffprobe");
ok(Boolean(st.librsvg), "A3 本机 ffmpeg 不带 librsvg（ADR-0019 的前置）");
{
  const r = execFileSync(process.execPath, [CLI, "--doctor"], { encoding: "utf8" });
  ok(/EXPORT DOCTOR ok/.test(r), `A4 export --doctor 没有给 ok（输出：${r.trim().split("\n").pop()}）`);
}

/* ── B GIF ──────────────────────────────────────────────────────────── */
const GIF_N = 24, GIF_W = 320, GIF_FPS = 25;
const gif1 = join(OUT, "b1.gif");
const rg = exportVideo({ scene: b1.scene, timeline: b1.timeline, out: gif1, format: "gif", fps: GIF_FPS, count: GIF_N, width: GIF_W, timeoutMs: TIMEOUT });
console.log(`  GIF ${rg.ok ? `${(rg.bytes / 1024).toFixed(1)}KB ${rg.width}x${rg.height} ${rg.frames}f ${rg.duration?.toFixed(2)}s ${rg.codec} ${rg.encodeMs}ms` : rg.error}`);
ok(rg.ok, `B1 GIF 导出失败：${rg.error ?? ""}`);
if (rg.ok) {
  ok(rg.codec === "gif", `B2 编码应为 gif，实际 ${rg.codec}`);
  ok(rg.frames === GIF_N, `B3 帧数应为 ${GIF_N}，ffprobe 数到 ${rg.frames}`);
  ok(near(rg.duration, GIF_N / GIF_FPS), `B4 时长应 ≈ ${(GIF_N / GIF_FPS).toFixed(2)}s，实际 ${rg.duration}`);
  ok(rg.width === GIF_W && rg.height % 2 === 0, `B5 尺寸应为宽 ${GIF_W} 高偶数，实际 ${rg.width}x${rg.height}`);
  ok(rg.bytes > 512 && rg.bytes < 8 * 1024 * 1024, `B6 体积异常：${rg.bytes} 字节`);
  ok(rg.framesDir && existsSync(join(rg.framesDir, "f-00000.svg")), "B7 帧序列没有落盘");
  // 第三方工具**整片解码**（不只是读头）：能从头解到尾才算"能被打开"
  const dec = ffmpeg(["-hide_banner", "-loglevel", "error", "-i", gif1, "-f", "null", "-"], { timeoutMs: TIMEOUT });
  ok(dec.ok, `B8 GIF 全片解码失败：${dec.err.trim().slice(0, 160)}`);
  // 与 ffprobe **互相独立的第二实现**（纯 JS 按 GIF 规范数字节）必须得出同一个结论
  const gp = parseGif(gif1);
  ok(gp.ok && gp.frames === rg.frames && near(gp.duration, rg.duration, 0.02),
    `B9 自实现 GIF 解析与 ffprobe 不一致：${gp.ok ? `${gp.frames} 帧 / ${gp.duration}s` : gp.error} vs ${rg.frames} 帧 / ${rg.duration}s`);
  ok(gp.ok && gp.width === GIF_W && gp.loop === 0, `B10 GIF 逻辑屏幕/循环标志不符（${gp.width}x${gp.height} loop=${gp.loop}）`);
}

/* ── C MP4 ──────────────────────────────────────────────────────────── */
const MP4_N = 12, MP4_W = 480;
const mp4 = join(OUT, "b3.mp4");
const rm = exportVideo({ scene: b3.scene, timeline: b3.timeline, out: mp4, format: "mp4", fps: 30, count: MP4_N, width: MP4_W, crf: 20, timeoutMs: TIMEOUT });
console.log(`  MP4 ${rm.ok ? `${(rm.bytes / 1024).toFixed(1)}KB ${rm.width}x${rm.height} ${rm.frames}f ${rm.codec}/${rm.pixFmt} ${rm.encodeMs}ms` : rm.error}`);
ok(rm.ok, `C1 MP4 导出失败：${rm.error ?? ""}`);
if (rm.ok) {
  ok(rm.codec === "h264", `C2 编码应为 h264，实际 ${rm.codec}`);
  ok(rm.frames === MP4_N, `C3 帧数应为 ${MP4_N}，ffprobe 数到 ${rm.frames}`);
  ok(near(rm.duration, MP4_N / 30), `C4 时长应 ≈ ${(MP4_N / 30).toFixed(2)}s，实际 ${rm.duration}`);
  const p = probeFile(mp4, { timeoutMs: TIMEOUT });
  ok(p.ok && p.pixFmt === "yuv420p", `C5 像素格式应为 yuv420p，实际 ${p.pixFmt}`);
  ok(rm.width === MP4_W, `C6 宽度应为 ${MP4_W}，实际 ${rm.width}`);
  const dec = ffmpeg(["-hide_banner", "-loglevel", "error", "-i", mp4, "-f", "null", "-"], { timeoutMs: TIMEOUT });
  ok(dec.ok, `C7 MP4 全片解码失败：${dec.err.trim().slice(0, 160)}`);
  // 独立第二实现：按 ISO-BMFF 盒树数样本、读 mvhd 时长
  const mp = parseMp4(mp4);
  ok(mp.ok && mp.frames === rm.frames && near(mp.duration, rm.duration, 0.02),
    `C8 自实现 MP4 解析与 ffprobe 不一致：${mp.ok ? `${mp.frames} 样本 / ${mp.duration}s` : mp.error} vs ${rm.frames} 帧 / ${rm.duration}s`);
  // 布局有冲突的场景（bench-03）也必须能出片：导出不因 layout.status != ok 而拒绝
  ok(Boolean(rm.out), "C9 导出没有给出产物路径");
}

/* ── D 参数生效 ─────────────────────────────────────────────────────── */
const n8 = join(OUT, "n8.gif");
const r8 = exportVideo({ scene: b1.scene, timeline: b1.timeline, out: n8, format: "gif", count: 8, width: 200, timeoutMs: TIMEOUT });
ok(r8.ok && r8.frames === 8, `D1 --frames 生效失败：期望 8 帧，得到 ${r8.frames ?? r8.error}`);
ok(r8.ok && r8.width === 200, `D2 --width 生效失败：期望 200，得到 ${r8.width ?? r8.error}`);

// 主题：同一场景换主题 → 帧字节必须变（证明导出真的走了渲染层）
const themeDir = join(ROOT, "skill/assets/themes");
const darkFrames = exportFrames({ scene: b1.scene, timeline: b1.timeline, times: [0.5], outDir: join(OUT, "th-dark") });
const neon = JSON.parse(readFileSync(join(themeDir, "neon-night.json"), "utf8"));
const { DEFAULT_THEME } = await import("../packages/render/src/theme.mjs");
const neonTheme = { ...DEFAULT_THEME, ...neon, colors: { ...DEFAULT_THEME.colors, ...neon.colors } };
const neonFrames = exportFrames({ scene: b1.scene, timeline: b1.timeline, times: [0.5], outDir: join(OUT, "th-neon"), theme: neonTheme });
ok(darkFrames.ok && neonFrames.ok, "D3 主题帧导出失败");
if (darkFrames.ok && neonFrames.ok) {
  ok(readFileSync(join(OUT, "th-dark/f-00000.svg"), "utf8") !== readFileSync(join(OUT, "th-neon/f-00000.svg"), "utf8"),
    "D4 换主题后帧字节不变（主题没生效）");
  ok(neonFrames.theme === "neon-night", `D5 报告里的主题名应为 neon-night，实际 ${neonFrames.theme}`);
}

// PNG 帧路径：仍然不起浏览器 —— ffmpeg 把 SVG 转 PNG，再编码
const pngMp4 = join(OUT, "png.mp4");
const rp = exportVideo({ scene: b1.scene, timeline: b1.timeline, out: pngMp4, format: "mp4", count: 6, width: 160, frameFormat: "png", timeoutMs: TIMEOUT });
ok(rp.ok && rp.frames === 6, `D6 PNG 帧路径失败：${rp.error ?? `帧数 ${rp.frames}`}`);
{
  const pn = join(OUT, "png-frames/f-00000.png");
  let magic = null;
  try { magic = readFileSync(pn).subarray(0, 8).toString("hex"); } catch { /* 缺文件 */ }
  ok(magic === "89504e470d0a1a0a", `D7 PNG 帧魔数不对（${magic ?? "缺文件"}）—— 不是真 PNG`);
}

/* ── E 幂等 / 无残留 ────────────────────────────────────────────────── */
{
  const a = join(OUT, "det-a.gif"), b = join(OUT, "det-b.gif");
  const ra = exportVideo({ scene: b3.scene, timeline: b3.timeline, out: a, format: "gif", count: 10, width: 240, timeoutMs: TIMEOUT });
  const rb = exportVideo({ scene: b3.scene, timeline: b3.timeline, out: b, format: "gif", count: 10, width: 240, timeoutMs: TIMEOUT });
  ok(ra.ok && rb.ok, "E1 确定性对照导出失败");
  if (ra.ok && rb.ok) ok(sha(a) === sha(b), "E2 同输入两次 GIF 导出字节不同（破坏可复现性）");

  const c = join(OUT, "det-c.mp4"), d = join(OUT, "det-d.mp4");
  const rc = exportVideo({ scene: b3.scene, timeline: b3.timeline, out: c, format: "mp4", count: 10, width: 240, timeoutMs: TIMEOUT });
  const rd = exportVideo({ scene: b3.scene, timeline: b3.timeline, out: d, format: "mp4", count: 10, width: 240, timeoutMs: TIMEOUT });
  ok(rc.ok && rd.ok, "E3 确定性对照导出失败（mp4）");
  if (rc.ok && rd.ok) ok(sha(c) === sha(d), "E4 同输入两次 MP4 导出字节不同（破坏可复现性）");

  // 重导更少帧：必须清掉上一轮的尾巴，否则产物帧数骗人
  const sm = join(OUT, "shrink.gif");
  exportVideo({ scene: b1.scene, timeline: b1.timeline, out: sm, format: "gif", count: 20, width: 160, framesDir: join(OUT, "shrink-frames"), timeoutMs: TIMEOUT });
  const rs = exportVideo({ scene: b1.scene, timeline: b1.timeline, out: sm, format: "gif", count: 6, width: 160, framesDir: join(OUT, "shrink-frames"), timeoutMs: TIMEOUT });
  ok(rs.ok && rs.frames === 6, `E5 重导更少帧后产物帧数应 6，实际 ${rs.frames ?? rs.error}`);
  ok(readdirSync(join(OUT, "shrink-frames")).filter((f) => f.endsWith(".svg")).length === 6,
    "E6 帧目录里残留了上一轮的旧帧（stale frames）");
}

/* ── F 负向对照（每条都必须判失败） ─────────────────────────────────── */
{
  const bad1 = exportVideo({ scene: b1.scene, timeline: b1.timeline, out: join(OUT, "x.webm"), format: "webm", timeoutMs: TIMEOUT });
  ok(!bad1.ok && /未知格式/.test(bad1.error ?? ""), `F1 未知格式竟然被接受：${bad1.error}`);

  const bad2 = exportVideo({ scene: b1.scene, timeline: b1.timeline, out: join(OUT, "one.gif"), format: "gif", count: 1, timeoutMs: TIMEOUT });
  ok(!bad2.ok, "F2 只有 1 帧竟然导出成功");

  // 帧序列**中间挖掉一帧** → 编码必须被发现（ffmpeg 只警告，靠帧数不变量兜住）
  const holeDir = join(OUT, "hole-frames");
  exportFrames({ scene: b1.scene, timeline: b1.timeline, times: frameTimes({ duration: 0.4, fps: 25 }), outDir: holeDir });
  const n = readdirSync(holeDir).filter((f) => f.endsWith(".svg")).length;
  rmSync(join(holeDir, "f-00005.svg"), { force: true });
  const hole = encodeFrames({ framesDir: holeDir, pattern: "f-%05d.svg", fps: 25, format: "mp4", out: join(OUT, "hole.mp4"), expectFrames: n, timeoutMs: TIMEOUT });
  ok(!hole.ok, `F3 帧序列有洞（挖掉 1 帧）却"导出成功"（ffprobe 数到 ${hole.probe?.frames} 帧）`);

  const bad4 = encodeFrames({ framesDir: join(OUT, "no-such-dir"), pattern: "f-%05d.svg", fps: 25, format: "gif", out: join(OUT, "nope.gif"), expectFrames: 5, timeoutMs: TIMEOUT });
  ok(!bad4.ok, "F4 帧目录不存在竟然导出成功");

  const bad5 = (() => {
    try { execFileSync(process.execPath, [CLI, "demos/bench-01", "-o", join(OUT, "y.webm"), "--format", "png"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); return null; }
    catch (e) { return e; }
  })();
  ok(bad5 !== null && bad5.status === 2, `F5 后缀不认识的 --format png 应退出码 2，实际 ${bad5 === null ? "退出码 0" : bad5.status}`);

  // 产物不得进版本树（var/ 是 .gitignore 覆盖的）
  let ignored = false;
  try { execFileSync("git", ["check-ignore", "-q", gif1], { cwd: ROOT }); ignored = true; } catch { ignored = false; }
  ok(ignored, "F6 产物不在 .gitignore 覆盖范围（会污染工作树）");
}

/* ── G 技能包路径（真正给用户的那条路） ─────────────────────────────── */
{
  const SKILL_CLI = join(ROOT, "skill/scripts/relanim.mjs");
  const runSkill = (args, env = {}) => {
    try {
      const out = execFileSync(process.execPath, [SKILL_CLI, ...args], {
        encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...env },
      });
      return { code: 0, out };
    } catch (e) { return { code: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` }; }
  };

  const doc = runSkill(["export", "--format", "doctor"]);
  ok(doc.code === 0, `G1 skill CLI 的 export --format doctor 退出码 ${doc.code}（应为 0）`);

  const sgif = join(OUT, "skill.gif");
  const sg = runSkill(["export", join(ROOT, "demos/bench-02"), "--format", "gif", "-o", sgif, "--width", "240", "--frames", "10"]);
  ok(sg.code === 0, `G2 skill CLI 出 GIF 失败（退出码 ${sg.code}）：${sg.out.trim().slice(0, 200)}`);
  const sp = probeFile(sgif, { timeoutMs: TIMEOUT });
  ok(sp.ok && sp.frames === 10, `G3 skill CLI 产物不可被 ffprobe 复核：${sp.error ?? `帧数 ${sp.frames}`}`);

  // 负向：故意禁用 ffmpeg → 必须**明确失败**（不静默降级、不回退浏览器），
  //       但 `--format times` 这条离线替代路必须仍然通
  const noFf = { RELANIM_FFMPEG: "none", RELANIM_FFPROBE: "none" };
  const fail1 = (() => {
    process.env.RELANIM_FFMPEG = "none";
    const r = exportVideo({ scene: b1.scene, timeline: b1.timeline, out: join(OUT, "nope.gif"), format: "gif", count: 6, timeoutMs: TIMEOUT });
    delete process.env.RELANIM_FFMPEG;
    return r;
  })();
  ok(!fail1.ok && /找不到 ffmpeg/.test(fail1.error ?? ""), `G4 禁用 ffmpeg 时竟然没明确失败：${fail1.error}`);

  const fail2 = runSkill(["export", join(ROOT, "demos/bench-01"), "--format", "gif", "-o", join(OUT, "nope2.gif")], noFf);
  ok(fail2.code === 2, `G5 禁用 ffmpeg 时 skill CLI 退出码应 2（缺依赖），实际 ${fail2.code}`);

  const alt = runSkill(["export", join(ROOT, "demos/bench-01"), "--format", "times", "--times", "0,0.5", "-o", join(OUT, "alt-frames")], noFf);
  ok(alt.code === 0 && existsSync(join(OUT, "alt-frames/f-0.svg")), `G6 禁用 ffmpeg 时离线替代路（--format times）也不通了（退出码 ${alt.code}）`);
}

/* ── 汇总 ───────────────────────────────────────────────────────────── */
const total = pass + failures.length;
if (failures.length) {
  console.log("EXPORT FAIL");
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`EXPORT OK ${pass}/${total}（ffprobe 逐帧复核 × 自实现容器解析 · 技能包路径可用 · 8 条负向对照）`);
console.log(`  产物：var/export-verify/（不进 git）· ffmpeg ${st.version}`);
process.exit(0);
