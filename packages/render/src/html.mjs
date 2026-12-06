// 单文件 HTML 打包器（T-015 核心产物）。
//
// [ADR-0008] 渲染主后端 = SVG；打包形态 = **一个 .html 文件，零外链、零 CDN、离线可播**。
//
// 关键取舍（写在这里，因为接手者最容易在这里犯错）：
//   1. 用**经典 <script>** 而不是 <script type="module">。
//      Chromium 在 file:// 下会因 CORS 拒绝执行 module 脚本 —— 而"双击打开"是
//      本产物的主要用法，也是 Playwright 抽帧的加载方式。
//   2. 内联的是 packages/timeline/src/runtime.mjs 与 packages/render/src/svg.mjs
//      **源文件本身**（去掉 `export ` 前缀后包进 IIFE），不是复制的第二份实现。
//      → Node 抽帧与浏览器播放走的是同一段代码，不存在"两套实现漂移"。
//   3. 载荷（program / skeleton / theme）是纯 JSON，编译期已把所有歧义算完。
//
// 用途：`node packages/cli/bin/compile.mjs demos/bench-01 -o out.html`

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 读源文件并去掉 ESM 导出前缀（内联用）。同时断言它没有 import（否则内联会炸） */
function inlineSource(file) {
  const src = readFileSync(join(HERE, file), "utf8");
  if (/^\s*import\s/m.test(src)) {
    throw new Error(`${file} 含 import，无法内联进单文件 HTML（见 ADR-0008）`);
  }
  const out = src.replace(/^export\s+/gm, "");
  if (/<\/script/i.test(out)) throw new Error(`${file} 含 "</script"，会截断 HTML`);
  return out;
}

const escJson = (v) => JSON.stringify(v).replace(/</g, "\\u003c");

/**
 * [T-024] 从主题背景色派生 CSS `color-scheme` —— 浅底主题（paper-light / mono-print）
 * 下浏览器原生控件（滚动条、表单、选择高亮）走浅色，不再被写死的 dark 拉黑。
 * 主题显式给了 `scheme`（light|dark）则优先；背景非 hex（token 引用）时退回 dark。
 */
export function colorScheme(theme) {
  const s = theme?.scheme;
  if (s === "light" || s === "dark") return s;
  const hex = typeof theme?.colors?.bg === "string" ? theme.colors.bg.trim() : "";
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
  if (!m) return "dark";
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  // WCAG 相对亮度；> 0.5 视为浅色背景
  const lum = 0.2126 * lin(parseInt(h.slice(0, 2), 16))
    + 0.7152 * lin(parseInt(h.slice(2, 4), 16))
    + 0.0722 * lin(parseInt(h.slice(4, 6), 16));
  return lum > 0.5 ? "light" : "dark";
}

/**
 * @param {{program:object, skeleton:object, theme:object, title?:string,
 *          autoplay?:boolean, loopBar?:boolean, meta?:object}} input
 * @returns {string} 完整 HTML
 */
export function buildHtml(input) {
  const { program, skeleton: skel, theme } = input;
  const title = input.title ?? "relanim";
  const autoplay = input.autoplay !== false;
  const runtime = inlineSource("../../timeline/src/runtime.mjs");
  const svg = inlineSource("svg.mjs");
  const payload = {
    program,
    skeleton: { canvas: skel.canvas, background: skel.background, entities: skel.entities, index: skel.index },
    theme,
    autoplay,
    meta: input.meta ?? {},
  };

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: ${colorScheme(theme)}; }
  html, body { margin: 0; padding: 0; height: 100%; background: ${theme.colors.bg}; }
  body { display: flex; align-items: center; justify-content: center; font-family: ${theme.fontFamily}; }
  #stage { width: 100%; max-width: min(100vw, calc(100vh * ${(skel.canvas.w / skel.canvas.h).toFixed(6)})); }
  #stage svg { display: block; width: 100%; height: auto; }
</style>
</head>
<body>
<div id="stage" data-t="0"></div>
<script>
// ── 内联 1/2：时间轴运行时（packages/timeline/src/runtime.mjs，逐字节同源） ──
const RT = (function () {
${runtime}
return { EASINGS, EASING_NAMES, ease, valueAt, activeSegment, channelValue, createSampler };
})();

// ── 内联 2/2：SVG 后端（packages/render/src/svg.mjs，逐字节同源） ──────────
const SVG = (function () {
${svg}
return { entityElement, sceneElement, resolveColor, resolvePaint, blend, toSvgString, mountElement };
})();

// ── 载荷（编译期算好的纯数据；浏览器不做任何语义推断） ────────────────────
const PAYLOAD = ${escJson(payload)};

// ── 驱动：sample(t) → 整棵 <svg> 重建 ────────────────────────────────────
(function () {
  const P = PAYLOAD;
  const SVGNS = "http://www.w3.org/2000/svg";
  const host = document.getElementById("stage");
  const sample = RT.createSampler(P.program);
  const canvas = P.skeleton.canvas;

  let raf = 0;
  let playing = false;
  let startedAt = 0;
  let baseT = 0;
  let frames = 0;
  let rebuildMs = 0;
  let lastState = null;

  function renderAt(t) {
    const t0 = performance.now();
    const s = P.program.loop ? ((t % P.program.duration) + P.program.duration) % P.program.duration : t;
    const frame = sample(s);
    const svgEl = SVG.mountElement(document, SVG.sceneElement(P.skeleton, P.theme, frame));
    host.replaceChildren(svgEl);
    host.dataset.t = String(frame.t);
    frames++;
    rebuildMs += performance.now() - t0;
    lastState = frame;
  }

  function tick(now) {
    if (!playing) return;
    if (startedAt === 0) startedAt = now;
    const t = baseT + (now - startedAt) / 1000;
    if (!P.program.loop && t >= P.program.duration) {
      renderAt(P.program.duration);
      playing = false;
      host.dataset.playing = "0";
      return;
    }
    renderAt(t);
    raf = requestAnimationFrame(tick);
  }

  function play() {
    if (playing) return;
    playing = true;
    startedAt = 0;
    host.dataset.playing = "1";
    raf = requestAnimationFrame(tick);
  }

  function pause() {
    playing = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    host.dataset.playing = "0";
  }

  function seek(t) {
    pause();
    baseT = Number(t) || 0;
    renderAt(baseT);
    return lastState;
  }

  // 像素级自证：把当前 SVG 光栅化，返回非背景像素占比（供抽帧验证断言"真的画出来了"）
  function probe() {
    const svgEl = host.querySelector("svg");
    if (!svgEl) return Promise.resolve({ ok: false, reason: "no svg" });
    const clone = svgEl.cloneNode(true);
    clone.setAttribute("width", String(canvas.w));
    clone.setAttribute("height", String(canvas.h));
    const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(clone));
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = canvas.w;
          c.height = canvas.h;
          const ctx = c.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, canvas.w, canvas.h);
          const bg = SVG.resolveColor(P.skeleton.background, P.theme);
          const ref = hexToRgb(bg);
          const d = ctx.getImageData(0, 0, canvas.w, canvas.h).data;
          let nonBg = 0;
          let alpha = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] > 0) alpha++;
            if (Math.abs(d[i] - ref[0]) + Math.abs(d[i + 1] - ref[1]) + Math.abs(d[i + 2] - ref[2]) > 12) nonBg++;
          }
          resolve({ ok: true, nonBg, painted: alpha, total: canvas.w * canvas.h, ratio: nonBg / (canvas.w * canvas.h) });
        } catch (e) {
          resolve({ ok: false, reason: String(e) });
        }
      };
      img.onerror = () => resolve({ ok: false, reason: "svg rasterize failed" });
      img.src = src;
    });
  }

  function hexToRgb(hex) {
    const h = String(hex).replace("#", "");
    const s = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }

  // 对外 API（抽帧验证用；也是"任意 t 直接求值"的入口）
  window.relanim = {
    duration: P.program.duration,
    fps: P.program.fps,
    canvas,
    meta: P.meta,
    sample,
    seek,
    play,
    pause,
    probe,
    stats: () => ({ frames, avgRebuildMs: frames ? rebuildMs / frames : 0 }),
    isPlaying: () => playing,
  };

  // 首帧：立刻画 t=0，保证"未播放也看得见"
  renderAt(0);
  document.documentElement.dataset.relanimReady = "1";
  // 可播放：默认自动起播；抽帧验证会先 seek()（内部 pause）再截图，结果与起播无关
  if (P.autoplay) play();
})();
</script>
</body>
</html>
`;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
