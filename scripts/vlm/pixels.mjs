// 本地像素传感器（T-036 / ADR-0023）—— **VLM 读不出的东西，别假装它读得出**。
//
// 实测（2026-12-06，5 次重复）：Qwen3-VL-8B 对 2px 宽的线/空心圆环**零检出或只报一个
// `point`**（见 docs/research/2026-12-06-vlm-render-verification.md 的限制表）。
// 而 line/orientation 与 hollow stroke 恰是鹈鹕教训里躲过 16 道闸门的两类 bug。
//
// 所以拆成两个感知通道：
//   - VLM：文字、块状元素的 bbox、相对位置（`table.prompt.txt`）
//   - 本文件：细长笔画 / 空心环（对 **PNG 像素**做确定性分析，不读 SVG）
// 判定仍然全部在 `evaluate.mjs`：像素传感器只补"图上有这个东西吗、它多长多宽"。
//
// 线的检测用**行/列长游程**而不是连通域：线上的圆点/卡片可能与线在 4-连通下粘成一块，
// 用连通域会把整块当成"胖形状"而漏掉。长游程只问"有没有一条细长的连续像素带"。
//
// PNG → RGB 用 ffmpeg 解成 rawvideo（零 npm 依赖，复用已装的 ffmpeg）。

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const readRgb = (pngPath) => {
  try {
    return execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-i", pngPath,
      "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ], { timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    throw new Error(`像素读取失败（ffmpeg）：${String(e.message ?? e).split("\n")[0]}`);
  }
};

const diff = (r, g, b, br, bgc, bb) => Math.abs(r - br) + Math.abs(g - bgc) + Math.abs(b - bb);

/**
 * 长游程检测：一条"细长像素带"= 若干相邻行（≤4）都含 ≥0.08*W 的连续非背景像素。
 * @returns {Array<{orientation,bbox,pixels}>}
 */
function detectLines(mask, W, H) {
  const out = [];
  const scan = (horizontal) => {
    const outer = horizontal ? H : W; // 行数 / 列数
    const inner = horizontal ? W : H;
    const minLen = Math.max(24, Math.floor(0.08 * inner));
    const runs = new Array(outer).fill(null); // 每行/列的最长游程
    for (let o = 0; o < outer; o++) {
      let best = 0, bestStart = 0, cur = 0, curStart = 0;
      for (let i = 0; i < inner; i++) {
        const idx = horizontal ? o * W + i : i * W + o;
        if (mask[idx]) {
          if (cur === 0) curStart = i;
          cur += 1;
          if (cur > best) { best = cur; bestStart = curStart; }
        } else cur = 0;
      }
      if (best >= minLen) runs[o] = { len: best, a: bestStart, b: bestStart + best - 1 };
    }
    let o = 0;
    while (o < outer) {
      if (!runs[o]) { o += 1; continue; }
      let e = o;
      while (e + 1 < outer && runs[e + 1]) e += 1;
      const span = e - o + 1;
      if (span <= 4) {
        let a = inner, b = -1;
        for (let k = o; k <= e; k++) { a = Math.min(a, runs[k].a); b = Math.max(b, runs[k].b); }
        if (horizontal) out.push({ orientation: "horizontal", bbox: [a / W, o / H, (b + 1) / W, (e + 1) / H], pixels: (b - a + 1) * span });
        else out.push({ orientation: "vertical", bbox: [o / W, a / H, (e + 1) / W, (b + 1) / H], pixels: (b - a + 1) * span });
      }
      o = e + 1;
    }
  };
  scan(true);
  scan(false);
  return out;
}

/**
 * @returns {{width:number,height:number,bg:[number,number,number],lines:Array,rings:Array,components:number}}
 */
export function scanPixels(pngPath) {
  const buf = readRgb(pngPath);
  const head = readFileSync(pngPath).subarray(0, 33); // PNG IHDR：bytes 16..24 大端宽高
  const W = head.readUInt32BE(16), H = head.readUInt32BE(20);
  if (buf.length < W * H * 3) throw new Error(`像素缓冲不完整：${buf.length} < ${W * H * 3}`);

  const br = buf[0], bgc = buf[1], bb = buf[2]; // 画布背景是均匀色，左上角即可
  const n = W * H;
  const mask = new Uint8Array(n);
  const TH = 60;
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    if (diff(buf[p], buf[p + 1], buf[p + 2], br, bgc, bb) > TH) mask[i] = 1;
  }

  const lines = detectLines(mask, W, H);

  /* 空心环：连通域 + bbox 近方 + 低填充率 + 中心是背景 */
  const seen = new Uint8Array(n);
  const queue = new Int32Array(n);
  const comps = [];
  for (let start = 0; start < n; start++) {
    if (!mask[start] || seen[start]) continue;
    let qh = 0, qt = 0;
    queue[qt++] = start; seen[start] = 1;
    let x0 = W, x1 = -1, y0 = H, y1 = -1, count = 0;
    while (qh < qt) {
      const idx = queue[qh++];
      const x = idx % W, y = (idx - x) / W;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      count += 1;
      // 4-连通：避免抗锯齿把相邻文字/线条粘在一起
      if (x > 0) { const k = idx - 1; if (mask[k] && !seen[k]) { seen[k] = 1; queue[qt++] = k; } }
      if (x + 1 < W) { const k = idx + 1; if (mask[k] && !seen[k]) { seen[k] = 1; queue[qt++] = k; } }
      if (y > 0) { const k = idx - W; if (mask[k] && !seen[k]) { seen[k] = 1; queue[qt++] = k; } }
      if (y + 1 < H) { const k = idx + W; if (mask[k] && !seen[k]) { seen[k] = 1; queue[qt++] = k; } }
    }
    if (count < 16) continue;
    comps.push({ x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, count });
  }

  const norm = (c) => [c.x0 / W, c.y0 / H, (c.x1 + 1) / W, (c.y1 + 1) / H];
  const rings = [];
  const blobs = [];
  const minBlob = Math.max(8, Math.floor(0.045 * Math.min(W, H)));
  for (const c of comps) {
    const minSide = Math.min(c.w, c.h);
    if (minSide < 0.04 * Math.min(W, H)) continue;
    const aspect = Math.max(c.w, c.h) / Math.max(1, minSide);
    const fill = c.count / (c.w * c.h);
    // 块状实体（实心圆 / 矩形）：只做"大块"，小字与细线不进来
    if (minSide >= minBlob && fill >= 0.45 && aspect <= 4) {
      let cornerBg = 0;
      for (const [x, y] of [[c.x0 + 1, c.y0 + 1], [c.x1 - 1, c.y0 + 1], [c.x0 + 1, c.y1 - 1], [c.x1 - 1, c.y1 - 1]]) {
        const p = (y * W + x) * 3;
        if (diff(buf[p], buf[p + 1], buf[p + 2], br, bgc, bb) <= TH) cornerBg += 1;
      }
      blobs.push({
        kind: aspect <= 1.33 && cornerBg >= 3 ? "circle" : "rect",
        bbox: norm(c), pixels: c.count, fill: Math.round(fill * 100) / 100,
      });
    }
    if (aspect > 1.6) continue;
    if (fill > 0.35) continue;
    const cx = Math.round((c.x0 + c.x1) / 2), cy = Math.round((c.y0 + c.y1) / 2);
    let bgHits = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const p = (y * W + x) * 3;
      if (diff(buf[p], buf[p + 1], buf[p + 2], br, bgc, bb) <= TH) bgHits += 1;
    }
    if (bgHits >= 6) rings.push({ bbox: norm(c), pixels: c.count, fill: Math.round(fill * 100) / 100 });
  }

  return { width: W, height: H, bg: [br, bgc, bb], lines, rings, blobs, components: comps.length };
}
