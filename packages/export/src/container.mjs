// 容器结构解析（纯 JS，不借 ffmpeg）—— 与 `ffprobe` **互为独立的第二实现**。
//
// 为什么值得写：`ffprobe` 复核固然是第三方，但它也只是一家之言。
// 这里按规范直接数：
//   · GIF：图像描述符块（0x2C）个数 + 图形控制扩展的延时合计 + NETSCAPE 循环标志
//   · MP4：ISO-BMFF 盒树里的 `stsz` 样本数 + `mvhd` 时长
// 两个实现的结果必须**一致**，否则说明产物不合规（或我们读错了）。
//
// 只覆盖本层产出的形态（单视频轨、无音频、无分片），不做通用解析器 —— 够用即止。

import { readFileSync } from "node:fs";

const u16 = (b, i) => b.readUInt16LE(i);
const u32be = (b, i) => b.readUInt32BE(i);
const u64be = (b, i) => Number(b.readBigUInt64BE(i));

/** GIF：帧数 / 延时合计（秒）/ 循环标志（0 = 无限）/ 逻辑屏幕尺寸 */
export function parseGif(file) {
  const d = readFileSync(file);
  const sig = d.subarray(0, 6).toString("latin1");
  if (!/^GIF8[79]a$/.test(sig)) return { ok: false, error: `不是 GIF（签名 ${JSON.stringify(sig)}）` };
  const width = u16(d, 6), height = u16(d, 8);
  const packed = d[10];
  let i = 13;
  if (packed & 0x80) i += 3 * 2 ** ((packed & 7) + 1);
  const skipSubBlocks = (p) => {
    while (d[p] !== 0) p += d[p] + 1;
    return p + 1;
  };
  let frames = 0, delay = 0, loop = null, background = null;
  while (i < d.length) {
    const b = d[i];
    if (b === 0x21) { // 扩展块
      const label = d[i + 1];
      i += 2;
      if (label === 0xf9) { // 图形控制：延时（1/100 秒）
        delay += u16(d, i + 2) / 100;
        i = skipSubBlocks(i);
      } else if (label === 0xff) { // 应用扩展（NETSCAPE2.0 → 循环次数，0 = 无限）
        const size = d[i];
        const app = d.subarray(i + 1, i + 1 + size).toString("latin1");
        i += 1 + size;
        if (app.startsWith("NETSCAPE")) loop = u16(d, i + 2);
        i = skipSubBlocks(i);
      } else i = skipSubBlocks(i);
    } else if (b === 0x2c) { // 图像描述符
      const lflags = d[i + 9];
      i += 10;
      if (lflags & 0x80) i += 3 * 2 ** ((lflags & 7) + 1);
      i = skipSubBlocks(i + 1); // +1 = LZW 最小码长
      frames += 1;
    } else if (b === 0x3b) break; // trailer
    else return { ok: false, error: `未知块 0x${b.toString(16)} @ ${i}` };
  }
  return { ok: true, signature: sig, width, height, frames, duration: delay, loop, bytes: d.length };
}

/** MP4：盒树里 `stsz` 的样本数 + `mvhd` 的时长（秒） */
export function parseMp4(file) {
  const d = readFileSync(file);
  if (d.length < 16) return { ok: false, error: "文件过短" };
  const brand = d.subarray(4, 8).toString("latin1");
  if (brand !== "ftyp") return { ok: false, error: `不是 ISO-BMFF（第 5–8 字节为 ${JSON.stringify(brand)}）` };

  const children = (start, end) => {
    const out = [];
    let i = start;
    while (i + 8 <= end) {
      let size = u32be(d, i);
      const type = d.subarray(i + 4, i + 8).toString("latin1");
      let hdr = 8;
      if (size === 1) { size = u64be(d, i + 8); hdr = 16; }
      else if (size === 0) size = end - i;
      if (size < hdr) return out;
      out.push({ type, start: i + hdr, end: i + size });
      i += size;
    }
    return out;
  };
  const descend = (start, end, path) => {
    let cur = { start, end };
    for (const name of path) {
      const hit = children(cur.start, cur.end).find((c) => c.type === name);
      if (!hit) return null;
      cur = hit;
    }
    return cur;
  };

  const stsz = descend(0, d.length, ["moov", "trak", "mdia", "minf", "stbl", "stsz"]);
  const mvhd = descend(0, d.length, ["moov", "mvhd"]);
  if (!stsz || !mvhd) return { ok: false, error: `盒树缺 ${!stsz ? "stsz" : "mvhd"}（不是普通 MP4？）` };
  const version = d[mvhd.start];
  const timescale = version === 1 ? u32be(d, mvhd.start + 20) : u32be(d, mvhd.start + 12);
  const rawDur = version === 1 ? u64be(d, mvhd.start + 24) : u32be(d, mvhd.start + 16);
  const frames = u32be(d, stsz.start + 8);
  return { ok: true, brand, frames, duration: rawDur / timescale, bytes: d.length };
}

/** 按扩展名选解析器 */
export function parseContainer(file) {
  return /\.gif$/i.test(file) ? parseGif(file) : /\.(mp4|m4v|mov)$/i.test(file) ? parseMp4(file) : { ok: false, error: "不支持的后缀" };
}
