// ffmpeg / ffprobe 定位与调用。
//
// [ADR-0019] 导出后端 = **系统 ffmpeg 直吃 SVG**（本机 `--enable-librsvg`）。
//   因此本模块是 `packages/export` 唯一的"外部依赖"，而它是**系统包**，
//   不是 npm 依赖 → 新增依赖仍然为 0（见 HANDOFF §4 坑 ㉗：Playwright 不进 package.json）。
//
// 所有会阻塞的调用**必须带超时**（CONVENTIONS §8.6 第 5 条）。

import { existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";

/** 在 PATH 里找一个可执行文件（不依赖 shell） */
function which(bin) {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  // [Windows] PATH 里放的是 ffmpeg.exe，裸名 existsSync 找不到；非 Windows 仍只试裸名
  const exts = process.platform === "win32" ? ["", ".exe"] : [""];
  for (const d of dirs) {
    for (const ext of exts) {
      const p = join(d, bin + ext);
      try {
        if (existsSync(p) && statSync(p).isFile()) return p;
      } catch { /* 忽略不可读目录 */ }
    }
  }
  return null;
}

/**
 * 定位工具。候选顺序：显式 env → 标准绝对路径 → PATH。
 * `RELANIM_FFMPEG=none`（或 `RELANIM_FFPROBE=none`）表示**故意禁用** ——
 * 供闸门做"环境缺失"的负向对照（证明缺 ffmpeg 时不会静默降级）。
 * @param {"ffmpeg"|"ffprobe"} kind
 */
export function findTool(kind) {
  const env = kind === "ffmpeg" ? process.env.RELANIM_FFMPEG : process.env.RELANIM_FFPROBE;
  if (env === "none") return null;
  const cands = [env, `/usr/bin/${kind}`, `/usr/local/bin/${kind}`, `/bin/${kind}`, which(kind)].filter(Boolean);
  for (const c of cands) {
    try {
      if (existsSync(c)) return c;
    } catch { /* 继续 */ }
  }
  return null;
}

export const findFFmpeg = () => findTool("ffmpeg");
export const findFFprobe = () => findTool("ffprobe");

/** 当前 ffmpeg 是否带 librsvg（能直接解 SVG 的前提） */
export function hasLibrsvg(bin = findFFmpeg()) {
  if (!bin) return false;
  const r = spawnSync(bin, ["-hide_banner", "-buildconf"], { encoding: "utf8", timeout: 10000 });
  return /--enable-librsvg/.test(`${r.stdout ?? ""}${r.stderr ?? ""}`);
}

export function toolVersion(bin) {
  if (!bin) return null;
  const r = spawnSync(bin, ["-version"], { encoding: "utf8", timeout: 10000 });
  const m = /^(ffmpeg|ffprobe) version (\S+)/m.exec(r.stdout ?? "");
  return m ? m[2] : null;
}

/**
 * 跑一条命令（同步 + 超时）。退出码非 0 / 超时都返回 `ok:false`，**不抛异常**。
 * @returns {{ok:boolean, code:number|null, out:string, err:string, timedOut:boolean, ms:number}}
 */
export function run(bin, args, { timeoutMs = 120000, label = "ffmpeg" } = {}) {
  const t0 = Date.now();
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  const timedOut = r.error?.code === "ETIMEDOUT" || r.signal === "SIGTERM";
  const out = r.stdout ?? "";
  const err = r.stderr ?? "";
  const code = r.status;
  return {
    ok: code === 0 && !timedOut,
    code,
    out,
    err,
    timedOut,
    ms: Date.now() - t0,
    label,
    error: r.error ? String(r.error.message ?? r.error) : null,
  };
}

/** ffmpeg 执行（超时必给） */
export const ffmpeg = (args, opts = {}) => run(findFFmpeg(), args, { label: "ffmpeg", ...opts });
/** ffprobe 执行 */
export const ffprobe = (args, opts = {}) => run(findFFprobe(), args, { label: "ffprobe", ...opts });

/**
 * 用第三方工具（ffprobe）打开产物 —— **这不是自证**：它解码容器并**真的数帧**。
 * @returns {{ok:boolean, error?:string, codec?, width?, height?, frames?, duration?, fps?, format?, bytes?}}
 */
export function probeFile(file, { timeoutMs = 60000 } = {}) {
  const bin = findFFprobe();
  if (!bin) return { ok: false, error: "找不到 ffprobe" };
  const r = run(
    bin,
    ["-v", "error", "-count_frames", "-select_streams", "v:0",
     "-show_entries", "stream=codec_name,profile,width,height,pix_fmt,nb_read_frames,avg_frame_rate,duration,nb_frames",
     "-show_entries", "format=format_name,duration,size",
     "-of", "json", file],
    { timeoutMs, label: "ffprobe" },
  );
  if (!r.ok) return { ok: false, error: r.timedOut ? "ffprobe 超时" : (r.err.trim() || `退出码 ${r.code}`), raw: r };
  let j;
  try {
    j = JSON.parse(r.out);
  } catch (e) {
    return { ok: false, error: `ffprobe 输出不是 JSON: ${e.message}` };
  }
  const s = (j.streams ?? [])[0];
  if (!s) return { ok: false, error: "ffprobe 里没有视频流（文件不是可解码视频）" };
  const [num, den] = String(s.avg_frame_rate ?? "0/1").split("/").map(Number);
  let bytes = null;
  try { bytes = statSync(file).size; } catch { bytes = Number(j.format?.size) || null; }
  return {
    ok: true,
    codec: s.codec_name,
    profile: s.profile,
    pixFmt: s.pix_fmt,
    width: s.width,
    height: s.height,
    frames: Number(s.nb_read_frames ?? s.nb_frames) || null,
    duration: Number(j.format?.duration ?? s.duration) || null,
    fps: den ? num / den : null,
    format: j.format?.format_name ?? null,
    bytes,
    probeMs: r.ms,
  };
}
