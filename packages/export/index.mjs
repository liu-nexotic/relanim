// 导出层公开出口（T-027 / ADR-0019）。外部（CLI / 闸门 / 技能包）只许 import 本文件。
//
// 两条用法：
//   ① `exportVideo({scene, timeline, out, format})` → GIF / MP4（ffmpeg 直吃 SVG）
//   ② `exportFrames({scene, timeline, times, outDir})` → SVG/PNG 帧序列
//
// 本层**不含几何、不含时间语义**：坐标来自布局层，属性来自时间轴层，像素交给 ffmpeg。

export {
  VIDEO_FORMATS, VIDEO_FORMAT_NAMES,
  exportVideo, exportFrames, encodeFrames, ffmpegStatus,
} from "./src/video.mjs";

export {
  frameTimes, frameName, writeFrames, scanFrames, buildPrepared,
} from "./src/frames.mjs";

export {
  findFFmpeg, findFFprobe, hasLibrsvg, toolVersion, probeFile, ffmpeg, ffprobe,
} from "./src/ffmpeg.mjs";

// 纯 JS 的容器解析（与 ffprobe **互为独立的第二实现**，互为交叉验证）
export { parseGif, parseMp4, parseContainer } from "./src/container.mjs";
