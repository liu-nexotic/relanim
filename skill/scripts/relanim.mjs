#!/usr/bin/env node
// relanim skill CLI —— 技能包的唯一工具层入口（零依赖）。
//
// 设计原则（docs/design.md §1/§5）：
//   · 模型只出**关系与选择**，本 CLI 负责一切机械展开（骨架、默认值、渲染、反馈）。
//   · 反馈**不另起一套**：`verify` 直接打印 packages/feedback 的 verify().text
//     （五通道，正常态一行；异常态点名实体）。见 ADR-0014。
//   · 迭代**不重发全文**：`patch` / `--prev` 走 JSON Patch（ADR-0015）。
//
// 子命令：
//   doctor                          环境自检（node / 引擎根 / kiwi.js / 可选 playwright）
//   templates                       列出场景模板与转场
//   themes                          列出可用主题
//   new <dir> [--template T] [--theme N] [--transition X] [--force]
//                                   从模板生成一个**可编译**的场景目录
//   verify <dir|scene.json> [--prev <scene.json>] [--patch-out <path>] [--verbose]
//                                   五通道反馈文本（正常态极简）；
//                                   补丁超预算时写 <dir>/patch.json（缺省）并回一行指针（ADR-0017）
//   layout <dir|scene.json> [--matrix]
//                                   求解结果：状态 + 关系矩阵（实际）
//   patch <dir> --patch <p.json> [--target scene|timeline]
//                                   应用 JSON Patch 到场景/时间轴
//   diff <oldScene.json> <newScene.json>
//                                   打印两份场景之间的 JSON Patch
//   compile <dir|scene.json> -o out.html [--theme N] [--no-autoplay]
//   export <dir> [--format html|svg|times|gif|mp4] [-o <path>] [--at t | --times t1,t2]
//                                   html=单文件；svg=单帧；times=多帧到目录；
//                                   gif/mp4=成片（走 packages/export，系统 ffmpeg 直吃 SVG）
//   vlm <dir|scene.json> [--frames N] [--all] [--json] [--no-start]
//                                   VLM 渲染验收；端点未启动时按 vlm.config.json 的
//                                   localStart 拉起；服务端闲置 VLM_IDLE_SECONDS（默认 120s）自动退出
//   svg2scene <input.svg> [--out <dir>] [--mode declarative|storyboard|keyframe] [--check]
//                                   手绘 SVG 导入（ADR-0029/0030/0036）；storyboard = 精确几何摄取，
//                                   keyframe = 关键帧起草（量出回填 + 丰富起步轨）
//   fidelity <dir|scene.json> [--json] [--final]
//                                   storyboard/keyframe 几何保真度（ADR-0031）：
//                                   align/order/centerDelta；--final 验收最终帧 sample(duration)（含可见性/画完检查）
//
// 退出码：0 成功；1 编译/校验失败；2 用法错误。
// 引擎根解析顺序：--root · $RELANIM_ROOT · 从本文件向上找 packages/ · ~/relanim。

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, cpSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve, join, basename } from "node:path";
import { homedir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL = resolve(HERE, ".."); // skill/
const ASSETS = join(SKILL, "assets");

/* ────────── 引擎根 ────────── */
function findRoot(explicit) {
  const ok = (d) => d && existsSync(join(d, "packages", "layout", "index.mjs"));
  const cands = [
    explicit,
    process.env.RELANIM_ROOT,
    ...(() => { const a = []; let d = HERE; for (let i = 0; i < 6; i++) { a.push(d); d = dirname(d); } return a; })(),
    join(homedir(), "relanim"),
    join(homedir(), "文档", "relanim"),
  ];
  for (const c of cands) if (ok(c)) return resolve(c);
  return null;
}

const argv = process.argv.slice(2);
const flag = (name, dflt = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(name);
const positional = argv.filter((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--") && argv[i - 1] !== "--"));
const cmd = positional[0];

const HELP = `relanim <命令> [参数]     引擎根: $RELANIM_ROOT 或 ~/relanim
  doctor                                  环境自检
  templates                               列出模板与转场
  themes                                  列出主题
  new <dir> [--template T] [--theme N] [--transition X] [--force]
  verify <dir|scene.json> [--prev <f>] [--patch-out <p>] [--verbose]   五通道反馈
  layout <dir|scene.json> [--matrix]      求解状态 + 关系矩阵
  patch <dir> --patch <p.json> [--target scene|timeline]
  diff <旧场景.json> <新场景.json>         输出 JSON Patch
  compile <dir|scene.json> -o out.html [--theme N] [--no-autoplay]
  export <dir> [--format html|svg|times|gif|mp4] [-o <path>] [--at t] [--times t1,t2]
                                       gif/mp4 需要系统 ffmpeg（relanim export --doctor 自检）
  vlm <dir|scene.json> [--frames N] [--all] [--json] [--no-start]
                                       VLM 验收；未启动时按 localStart 拉起，闲置后自动退出
  svg2scene <input.svg> [--out <dir>] [--mode declarative|storyboard|keyframe] [--check]
                                       手绘 SVG 导入；storyboard = 精确几何（L4-A）· keyframe = 关键帧起草
  fidelity <dir|scene.json> [--json] [--final]   几何保真度（storyboard/keyframe；--final 验收最终帧）
  plan <storyboard.json> [--out <dir>] [--check] [--strict-lint] [--json]   结构化分镜校验、构图原型脚手架与审美 Lint
  retime <dir> --manifest <manifest.json> [--adelay 0.25] [--tail 0.8]   音画时长自动对齐`;

if (!cmd || has("--help") || has("-h")) { console.log(HELP); process.exit(cmd ? 0 : 2); }

const ROOT = findRoot(flag("--root", null));

/* ────────── 场景目录解析 ────────── */
function paths(target) {
  if (!target) { console.error("缺场景目录或 scene.json"); process.exit(2); }
  const p = resolve(target);
  const scene = p.endsWith(".json") ? p : join(p, "scene.json");
  const timeline = p.endsWith(".json") ? join(dirname(p), "timeline.json") : join(p, "timeline.json");
  if (!existsSync(scene)) { console.error(`找不到 ${scene}`); process.exit(2); }
  if (!existsSync(timeline)) { console.error(`找不到 ${timeline}`); process.exit(2); }
  return { scene, timeline, dir: dirname(scene) };
}
const load = (f) => JSON.parse(readFileSync(f, "utf8"));
const dump = (o) => JSON.stringify(o, null, 2) + "\n";

/* ────────── 主题（assets/themes/*.json 覆盖内置 DEFAULT_THEME） ────────── */
function themeDir() { return join(ASSETS, "themes"); }
function themeNames() {
  const custom = existsSync(themeDir())
    ? readdirSync(themeDir()).filter((f) => f.endsWith(".json")).map((f) => basename(f, ".json"))
    : [];
  return custom;
}
async function loadTheme(name) {
  const { DEFAULT_THEME } = await import(pathToFileURL(join(ROOT, "packages/render/src/theme.mjs")).href);
  if (!name || name === DEFAULT_THEME.name) return DEFAULT_THEME;
  const f = join(themeDir(), `${name}.json`);
  if (!existsSync(f)) return null;
  const t = load(f);
  return {
    ...DEFAULT_THEME, ...t,
    colors: { ...DEFAULT_THEME.colors, ...(t.colors ?? {}) },
    radius: { ...DEFAULT_THEME.radius, ...(t.radius ?? {}) },
    weight: { ...DEFAULT_THEME.weight, ...(t.weight ?? {}) },
    elevation: { ...DEFAULT_THEME.elevation, ...(t.elevation ?? {}) },
  };
}

/* ────────── 引擎只读复用 ────────── */
async function engine() {
  if (!ROOT) {
    console.error("找不到 relanim 引擎根：设 $RELANIM_ROOT 或在仓库内运行（见 doctor）");
    process.exit(2);
  }
  const imp = (p) => import(pathToFileURL(join(ROOT, p)).href);
  const [layout, timeline, render, feedback, exporter] = await Promise.all([
    imp("packages/layout/index.mjs"),
    imp("packages/timeline/index.mjs"),
    imp("packages/render/index.mjs"),
    imp("packages/feedback/index.mjs"),
    imp("packages/export/index.mjs"),
  ]);
  return { layout, timeline, render, feedback, exporter };
}

/* 求解 + 编译到程序（compile/export/layout/verify 共用） */
async function solve(scene, timeline) {
  const e = await engine();
  const lay = e.layout.compile(scene);
  const { program, diagnostics } = e.timeline.compileTimeline(timeline, { layout: lay, scene });
  return { e, lay, program, diagnostics };
}

/* ────────── 子命令 ────────── */
async function cmdDoctor() {
  const v = process.versions.node.split(".").map(Number);
  const rows = [];
  rows.push(["node", process.version, v[0] >= 22 ? "ok" : "需要 ≥22"]);
  rows.push(["引擎根", ROOT ?? "(未找到)", ROOT ? "ok" : "设 RELANIM_ROOT 或 clone 到 ~/relanim"]);
  const kiwi = ROOT ? existsSync(join(ROOT, "node_modules/kiwi.js")) : false;
  rows.push(["kiwi.js", kiwi ? "已安装" : "(未安装)", kiwi ? "ok" : `在引擎根跑 npm install`]);
  const pw = ["/home/user/.local/node/lib/node_modules/playwright"].some((p) => existsSync(p));
  rows.push(["playwright", pw ? "全局可用" : "未装", "可选：只影响 png 导出"]);
  // [ADR-0019] gif/mp4 走系统 ffmpeg（直吃 SVG），与 npm 依赖无关
  // [Windows] PATH 里放的是 ffmpeg.exe；只查 /usr/bin 会误报"未装"
  const ffCands = ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", process.env.RELANIM_FFMPEG];
  if (process.platform === "win32") {
    for (const d of (process.env.PATH ?? "").split(";")) ffCands.push(join(d, "ffmpeg.exe"));
  }
  const ff = ffCands.find((p) => p && existsSync(p));
  let librsvg = false;
  if (ff) {
    try {
      const { execFileSync } = await import("node:child_process");
      librsvg = /--enable-librsvg/.test(execFileSync(ff, ["-hide_banner", "-buildconf"], { encoding: "utf8", timeout: 8000 }));
    } catch { librsvg = false; }
  }
  rows.push(["ffmpeg", ff ? (librsvg ? "已装 + librsvg" : "已装，缺 librsvg") : "(未装)",
    ff && librsvg ? "ok（gif/mp4 可用）" : "可选：只影响 gif/mp4 导出"]);
  for (const [k, a, b] of rows) console.log(`${k.padEnd(10)} ${String(a).padEnd(24)} ${b}`);
  process.exit(rows.some((r) => r[2].startsWith("需要") || r[2].startsWith("设 ") || r[2].startsWith("在引擎根")) ? 1 : 0);
}

function cmdTemplates() {
  const td = join(ASSETS, "templates");
  const trd = join(ASSETS, "transitions");
  const list = (d) => existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".scene.json")).map((f) => basename(f, ".scene.json")) : [];
  const listT = (d) => existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => basename(f, ".json")) : [];
  console.log(`模板: ${list(td).join(" ") || "(无)"}`);
  console.log(`转场: ${listT(trd).join(" ") || "(无)"}`);
  console.log(`主题: ${["relanim-dark", ...themeNames()].join(" ")}`);
}

function cmdThemes() {
  console.log(["relanim-dark", ...themeNames()].join("\n"));
}

function cmdNew() {
  const dir = positional[1];
  if (!dir) { console.error("用法: relanim new <dir> [--template T] [--transition X]"); process.exit(2); }
  const tpl = flag("--template", "stack");
  const sd = join(ASSETS, "templates", `${tpl}.scene.json`);
  const td = join(ASSETS, "templates", `${tpl}.timeline.json`);
  if (!existsSync(sd) || !existsSync(td)) { console.error(`未知模板 ${tpl}（见 relanim templates）`); process.exit(2); }
  const out = resolve(dir);
  if (existsSync(join(out, "scene.json")) && !has("--force")) { console.error(`${out}/scene.json 已存在（加 --force 覆盖）`); process.exit(2); }
  mkdirSync(out, { recursive: true });
  const scene = load(sd);
  const timeline = load(td);
  const tr = flag("--transition", null);
  if (tr && tr !== "none") {
    const tf = join(ASSETS, "transitions", `${tr}.json`);
    if (!existsSync(tf)) { console.error(`未知转场 ${tr}`); process.exit(2); }
    const t = load(tf);
    timeline.tracks.push(...(t.tracks ?? []));
    timeline.duration = Math.max(timeline.duration, t.minDuration ?? timeline.duration);
    console.error(`transition ${tr} +${(t.tracks ?? []).length} tracks`);
  }
  const theme = flag("--theme", null);
  if (theme) { scene.meta = { ...(scene.meta ?? {}), theme }; }
  writeFileSync(join(out, "scene.json"), dump(scene));
  writeFileSync(join(out, "timeline.json"), dump(timeline));
  const ents = scene.entities.filter((e) => e.hidden !== true).map((e) => e.id);
  console.log(`${out} ← ${tpl} · ${ents.length}e ${scene.relations.length}r ${timeline.tracks.length}t · 下一步: relanim verify ${dir}`);
}

async function cmdVerify() {
  const { scene, timeline } = paths(positional[1]);
  const s = load(scene), t = load(timeline);
  const { e, lay } = await solve(s, t);
  const prev = flag("--prev", null);
  // [ADR-0017] 补丁超预算时写盘 + 回一行指针；缺省写 <dir>/patch.json。
  const patchOut = flag("--patch-out", prev ? join(dirname(scene), "patch.json") : null);
  const r = e.feedback.verify(s, t, {
    layout: lay,
    previousScene: prev ? load(resolve(prev)) : undefined,
    patchOut,
    verbose: has("--verbose"),
  });
  process.stdout.write(`${r.text}\n`);
  process.exit(0);
}

async function cmdLayout() {
  const { scene } = paths(positional[1]);
  const s = load(scene);
  const { e, lay } = await solve(s, load(paths(positional[1]).timeline));
  const order = lay.order ?? [];
  console.log(`${lay.status} · ${order.length}e · ${JSON.stringify(lay.diagnostics.stats)}`);
  if (has("--matrix")) {
    const { matrixFromBoxes, expectedMatrix } = e.layout;
    const act = matrixFromBoxes(lay.boxes, order);
    const exp = expectedMatrix(s).matrix;
    const cw = Math.max(3, ...order.map((o) => o.length + 1));
    const row = (a, m) => `${a.padEnd(cw)}${order.map((b) => String(m[a]?.[b] ?? "*").padEnd(cw)).join("")}`;
    console.log(`${"".padEnd(cw)}${order.map((o) => o.padEnd(cw)).join("")}  期望`);
    for (const a of order) console.log(`${row(a, act)}  ${row(a, exp).trimEnd()}`);
  }
  process.exit(0);
}

async function cmdPatch() {
  const t = paths(positional[1]);
  const pf = flag("--patch", null);
  if (!pf) { console.error("用法: relanim patch <dir> --patch <p.json> [--target scene|timeline]"); process.exit(2); }
  const target = flag("--target", "scene");
  const file = target === "timeline" ? t.timeline : t.scene;
  const e = await engine();
  const patched = e.feedback.applyPatch(load(file), load(resolve(pf)));
  writeFileSync(file, dump(patched));
  console.log(`${target} patched (${load(resolve(pf)).length} ops)`);
}

async function cmdDiff() {
  const [a, b] = [positional[1], positional[2]];
  if (!a || !b) { console.error("用法: relanim diff <旧.json> <新.json>"); process.exit(2); }
  const e = await engine();
  process.stdout.write(`${JSON.stringify(e.feedback.jsonPatch(load(resolve(a)), load(resolve(b))))}\n`);
}

async function cmdCompile() {
  const { scene, timeline } = paths(positional[1]);
  const s = load(scene), t = load(timeline);
  const { e, lay, program } = await solve(s, t);
  if (!Object.keys(lay.boxes ?? {}).length) { console.error(`layout: 无坐标可渲染`); process.exit(1); }
  if (lay.status !== "ok") console.error(`layout: ${e.layout.summary(lay)}`);
  const sample = e.timeline.createSampler(program);
  const theme = await loadTheme(flag("--theme", s.meta?.theme ?? null));
  const prepared = e.render.prepare({ scene: s, layout: lay, program, sample, theme });
  const out = resolve(flag("-o", "out.html"));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, e.render.build(prepared, {
    title: s.meta?.title ?? basename(dirname(out)),
    autoplay: !has("--no-autoplay"),
    meta: { scene: s.meta ?? {}, timeline: t.meta ?? {} },
  }));
  console.log(`html ${out} ${(readFileSync(out).length / 1024).toFixed(1)}KB theme=${theme.name}`);
}

async function cmdExport() {
  const target = positional[1];
  const format0 = flag("--format", "html");
  // `--format doctor`：不需要场景，只自检 ffmpeg/librsvg（ADR-0019）
  if (format0 === "doctor") {
    const e = await engine();
    const st = e.exporter.ffmpegStatus();
    console.log(`ffmpeg ${st.ffmpeg ?? "(未找到)"} ${st.version ?? ""} · librsvg ${st.librsvg ? "可用" : "不可用"} · ffprobe ${st.ffprobe ? "有" : "无"}`);
    process.exit(st.ok ? 0 : 1);
  }
  const { scene, timeline, dir } = paths(target);
  const s = load(scene), t = load(timeline);
  const { e, lay, program } = await solve(s, t);
  const sample = e.timeline.createSampler(program);
  const theme = await loadTheme(flag("--theme", s.meta?.theme ?? null));
  const prepared = e.render.prepare({ scene: s, layout: lay, program, sample, theme });
  const format = flag("--format", "html");
  if (format === "html") {
    const out = resolve(flag("-o", join(dir, "out.html")));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, e.render.build(prepared, { title: s.meta?.title ?? "relanim", autoplay: !has("--no-autoplay") }));
    console.log(`html ${out} ${(readFileSync(out).length / 1024).toFixed(1)}KB`);
  } else if (format === "svg") {
    const at = Number(flag("--at", 0));
    const svg = e.render.renderFrameSVG(prepared, at);
    const out = flag("-o", null);
    if (out) { mkdirSync(dirname(resolve(out)), { recursive: true }); writeFileSync(resolve(out), svg); console.log(`svg ${resolve(out)} t=${at}`); }
    else process.stdout.write(svg);
  } else if (format === "times") {
    const ts = String(flag("--times", "")).split(",").filter(Boolean).map(Number);
    const outDir = resolve(flag("-o", join(dir, "frames")));
    mkdirSync(outDir, { recursive: true });
    let n = 0;
    for (const x of ts) { writeFileSync(join(outDir, `f-${x}.svg`), e.render.renderFrameSVG(prepared, x)); n++; }
    console.log(`svg ×${n} → ${outDir}`);
  } else if (format === "gif" || format === "mp4") {
    // [ADR-0019] 成片：系统 ffmpeg **直吃 SVG**（不需要浏览器）。缺 ffmpeg 就明说怎么绕。
    const st = e.exporter.ffmpegStatus();
    if (!st.ok) {
      console.error(`--format ${format} 需要带 librsvg 的系统 ffmpeg（当前：${st.ffmpeg ?? "无 ffmpeg"}${
        st.ffmpeg && !st.librsvg ? "，但缺 librsvg" : ""}）。
  离线替代：relanim export ${target} --format times --times 0,0.5,1 -o frames/ 然后自行合成
  自检：relanim export --doctor`);
      process.exit(2);
    }
    const out = resolve(flag("-o", join(dir, `out.${format}`)));
    const r = e.exporter.exportVideo({
      scene: s, timeline: t, out, format, theme,
      fps: Number(flag("--fps", 25)),
      count: flag("--frames", null) ? Number(flag("--frames")) : null,
      width: flag("--width", null) ? Number(flag("--width")) : null,
      timeoutMs: Number(flag("--timeout", 180000)),
    });
    if (!r.ok) { console.error(`export 失败: ${r.error}`); process.exit(1); }
    console.log(`${r.format} ${r.out} ${(r.bytes / 1024).toFixed(1)}KB · ${r.width}x${r.height} · ${
      r.frames}f · ${r.duration.toFixed(2)}s · ${r.codec} · theme=${r.theme}`);
  } else if (format === "doctor") {
    const st = e.exporter.ffmpegStatus();
    console.log(`ffmpeg ${st.ffmpeg ?? "(未找到)"} ${st.version ?? ""} · librsvg ${st.librsvg ? "可用" : "不可用"} · ffprobe ${st.ffprobe ? "有" : "无"}`);
    process.exit(st.ok ? 0 : 1);
  } else { console.error(`未知 --format ${format}`); process.exit(2); }
}

/* ────────── VLM：按需拉起 + 服务端闲置退出（ADR-0027） ────────── */
function vlmConfig() {
  let file = {};
  const p = join(ROOT, "vlm.config.json");
  if (existsSync(p)) {
    try { file = JSON.parse(readFileSync(p, "utf8")); }
    catch (e) { console.error(`vlm.config.json 不是合法 JSON：${e.message}`); process.exit(2); }
  }
  const pick = (env, key) => process.env[env] ?? file[key];
  const idle = Number(pick("VLM_IDLE_SECONDS", "idleSeconds"));
  return {
    baseURL: pick("VLM_BASE_URL", "baseURL"),
    model: pick("VLM_MODEL", "model"),
    localStart: pick("VLM_LOCAL_START", "localStart"),
    localStop: pick("VLM_LOCAL_STOP", "localStop"),
    idleSeconds: Number.isFinite(idle) && idle > 0 ? idle : 120,
  };
}

function vlmHealthURL(base) {
  return String(base).replace(/\/+$/, "")
    .replace(/\/chat\/completions$/i, "")
    .replace(/\/v1$/i, "") + "/health";
}

async function vlmUp(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}

async function cmdVlm() {
  if (!ROOT) { console.error("找不到 relanim 引擎根；设 RELANIM_ROOT 或 clone 到 ~/relanim"); process.exit(2); }
  const cfg = vlmConfig();
  const baseURL = flag("--base-url", cfg.baseURL);
  const model = flag("--model", cfg.model);
  if (!baseURL || !model) {
    console.error("VLM 未配置 baseURL/model —— 在 vlm.config.json 里填，或设 VLM_BASE_URL / VLM_MODEL（ADR-0026：没有内置默认端点）。");
    process.exit(2);
  }

  const url = vlmHealthURL(baseURL);
  const noStart = has("--no-start");

  // localStart 必须幂等：已健康就立即返回、正在加载就等、没起才拉起。
  // 每次调用都走它，避免 wrapper 自己探活与 server 加载之间的竞态（ADR-0027）。
  if (!noStart && cfg.localStart) {
    console.log(`[relanim vlm] localStart：${cfg.localStart}`);
    const r = spawnSync(cfg.localStart, {
      shell: true, stdio: "inherit",
      env: { ...process.env, VLM_IDLE_SECONDS: String(cfg.idleSeconds) },
    });
    if (r.status !== 0) { console.error(`localStart 失败（退出码 ${r.status ?? "?"}）`); process.exit(2); }
  }

  if (!(await vlmUp(url))) {
    console.error(`VLM 端点未就绪：${url}${noStart ? "（--no-start）" : "（且没有配置 localStart）"}`);
    process.exit(2);
  }

  const pass = [];
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--root") { i++; continue; }
    pass.push(argv[i]);
  }
  const env = {
    ...process.env,
    VLM_BASE_URL: baseURL,
    VLM_MODEL: model,
    VLM_IDLE_SECONDS: String(cfg.idleSeconds),
  };
  const r = spawnSync(process.execPath, [join(ROOT, "scripts/vlm/check.mjs"), ...pass], { stdio: "inherit", env });
  process.exit(r.status ?? 1);
}

async function cmdSvg2scene() {
  const input = positional[1];
  if (!input) { console.error("用法: relanim svg2scene <input.svg> [--out <dir>] [--mode declarative|storyboard|keyframe] [--check]"); process.exit(2); }
  if (!ROOT) { console.error("找不到 relanim 引擎根：设 $RELANIM_ROOT 或在仓库内运行"); process.exit(2); }
  const r = spawnSync(process.execPath, [join(ROOT, "packages/cli/bin/svg2scene.mjs"), ...argv.slice(1)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

async function cmdFidelity() {
  const { scene, timeline } = paths(positional[1]);
  const s = load(scene);
  const m = s?.meta?.layout?.mode;
  if ((m !== "storyboard" && m !== "keyframe") || !s?.meta?.source?.geometry) {
    console.error("fidelity：不是 storyboard/keyframe 场景（先 svg2scene --mode storyboard|keyframe 导入）");
    process.exit(2);
  }
  const e = await engine();
  const lay = e.layout.compile(s);
  if (lay.status !== "ok") {
    console.error(`fidelity：布局未通过 —— ${lay.diagnostics.unsupported.join("；") || lay.status}`);
    process.exit(1);
  }
  let r;
  if (has("--final")) {
    const t = load(timeline);
    const { program, diagnostics } = e.timeline.compileTimeline(t, { layout: lay, scene: s });
    if (!program) { console.error(`fidelity --final：时间轴未通过 —— ${diagnostics.unsupported.join("；")}`); process.exit(2); }
    const frame = e.timeline.createSampler(program)(program.duration);
    r = e.layout.frameFidelity(s, lay, frame);
  } else {
    r = e.layout.fidelity(s, lay);
  }
  if (has("--json")) process.stdout.write(`${JSON.stringify(r)}\n`);
  else console.log(e.layout.fidelitySummary(r));
  process.exit(r.ok ? 0 : 1);
}

async function cmdPlan() {
  const input = positional[1];
  if (!input) { console.error("用法: relanim plan <storyboard.json> [--out <dir>] [--check] [--json]"); process.exit(2); }
  if (!ROOT) { console.error("找不到 relanim 引擎根：设 $RELANIM_ROOT 或在仓库内运行"); process.exit(2); }
  const r = spawnSync(process.execPath, [join(ROOT, "packages/cli/bin/plan.mjs"), ...argv.slice(1)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

async function cmdRetime() {
  const target = positional[1];
  if (!target) { console.error("用法: relanim retime <dir> --manifest <manifest.json> [--adelay 0.25] [--tail 0.8]"); process.exit(2); }
  if (!ROOT) { console.error("找不到 relanim 引擎根：设 $RELANIM_ROOT 或在仓库内运行"); process.exit(2); }
  const r = spawnSync(process.execPath, [join(ROOT, "packages/cli/bin/retime.mjs"), ...argv.slice(1)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

const CMDS = {
  doctor: cmdDoctor, templates: cmdTemplates, themes: cmdThemes, new: cmdNew,
  verify: cmdVerify, layout: cmdLayout, patch: cmdPatch, diff: cmdDiff,
  compile: cmdCompile, export: cmdExport, vlm: cmdVlm,
  svg2scene: cmdSvg2scene, fidelity: cmdFidelity,
  plan: cmdPlan, retime: cmdRetime,
};
const fn = CMDS[cmd];
if (!fn) { console.error(`未知命令 ${cmd}\n${HELP}`); process.exit(2); }
await fn();
