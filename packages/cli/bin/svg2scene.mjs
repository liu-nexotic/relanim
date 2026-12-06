#!/usr/bin/env node
// [ADR-0029] svg2scene —— 手写 SVG 概念图 → relanim 场景（约定驱动，零坐标推断）。
//
// 用法：
//   node packages/cli/bin/svg2scene.mjs <input.svg> [--out <dir>] [--force]
//
// 约定（写在 SVG 元素的 data-* 属性里，几何属性 x/y/width/height 一律忽略）：
//
//   <svg data-canvas="16:9" data-theme="neon-night" data-title="示例">
//     <rect data-ent="soc" data-type="badge" data-text="MT7988A"
//           data-tone="primary" data-region="left" data-tags="chip,primary"
//           data-style='{"font_size":"lg"}' data-content='{}'/>
//     <g data-rel='{"primitive":"relative_to","subject":"soc","target":"title",
//                   "params":{"direction":"below","gap":"xl"}}'/>
//   </svg>
//
// 输出：<out>/scene.json + <out>/timeline.json（可直接 verify / compile）。
// 原则（方案 2a）：**只映射声明，不猜坐标**。图上画在哪不影响产物；
// 排列由关系代数求解。缺 data-ent 的图形视为纯装饰，忽略。
//
// 退出码：0 = 成功；1 = 注解错误（悬空引用 / 非法 JSON / 无实体）。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve, basename } from "node:path";

const ENTITY_TYPES = new Set(["text", "rect", "circle", "polygon", "line", "arrow", "image", "icon", "badge", "progress", "chart", "group"]);
const TAG_TO_TYPE = { text: "text", rect: "rect", circle: "circle", ellipse: "circle", polygon: "polygon", line: "line", image: "image" };

const XML_ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s) =>
  s.replace(/&(amp|lt|gt|quot|apos);/g, (_m, k) => XML_ENT[k]).replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)));

function parseAttrs(text) {
  const out = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(text))) out[m[1]] = unescapeXml(m[2] ?? m[3] ?? "");
  return out;
}

/** 扫出所有带 data-ent / data-rel 的元素（按文档顺序） */
function scanElements(svg) {
  const els = [];
  const re = /<([A-Za-z][\w:-]*)((?:\s+[^>]*?)?)\/?>/g;
  let m;
  while ((m = re.exec(svg))) {
    const tag = m[1].toLowerCase();
    if (tag === "svg" || tag === "defs" || tag === "style" || tag === "metadata") continue;
    const attrs = parseAttrs(m[2] ?? "");
    if ("data-ent" in attrs || "data-rel" in attrs || "data-region-def" in attrs) els.push({ tag, attrs });
  }
  return els;
}

const parseJsonAttr = (value, where) => {
  try {
    const parsed = JSON.parse(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("必须是 JSON 对象");
    return parsed;
  } catch (e) {
    throw new Error(`${where}: ${e.message}`);
  }
};

/**
 * @param {string} svgText
 * @returns {{scene: object, timeline: object, errors: string[]}}
 */
export function svg2scene(svgText) {
  const errors = [];
  const rootAttrs = (/<svg\b((?:\s+[^>]*?)?)>/i.exec(svgText) ?? [])[1] ?? "";
  const root = parseAttrs(rootAttrs);
  const canvas = root["data-canvas"] ?? "16:9";
  const theme = root["data-theme"];
  const title = root["data-title"];

  const entities = [];
  const relations = [];
  const seen = new Set();
  const regions = {};

  for (const { tag, attrs } of scanElements(svgText)) {
    const where = `${tag}${attrs["data-ent"] ? `#${attrs["data-ent"]}` : ""}`;

    if (attrs["data-region-def"]) {
      let defs;
      try { defs = JSON.parse(attrs["data-region-def"]); } catch (e) { errors.push(`${where}: data-region-def 不是合法 JSON：${e.message}`); continue; }
      if (!defs || typeof defs !== "object" || Array.isArray(defs)) { errors.push(`${where}: data-region-def 必须是 {区域名: 定义} 对象`); continue; }
      for (const [name, def] of Object.entries(defs)) {
        if (!/^[a-z][a-z0-9_-]*$/.test(name)) { errors.push(`${where}: 区域名非法「${name}」`); continue; }
        if (!def || typeof def !== "object" || Array.isArray(def) || !def.anchor) { errors.push(`${where}: 区域「${name}」缺少 anchor`); continue; }
        regions[name] = def;
      }
    }

    if (attrs["data-ent"]) {
      const id = attrs["data-ent"];
      if (!/^[a-z][a-z0-9_-]*$/.test(id)) { errors.push(`${where}: 实体 id 必须匹配 ^[a-z][a-z0-9_-]*$`); continue; }
      if (seen.has(id)) { errors.push(`${where}: 实体 id 重复`); continue; }
      seen.add(id);

      const type = attrs["data-type"] ?? TAG_TO_TYPE[tag] ?? "rect";
      if (!ENTITY_TYPES.has(type)) { errors.push(`${where}: 未知实体类型「${type}」`); continue; }

      let style = {};
      let content = {};
      if (attrs["data-style"]) style = parseJsonAttr(attrs["data-style"], `${where} data-style`);
      if (attrs["data-content"]) content = parseJsonAttr(attrs["data-content"], `${where} data-content`);

      const text = attrs["data-text"];
      if ((type === "text" || type === "badge") && text === undefined) errors.push(`${where}: ${type} 需要 data-text`);
      if (text !== undefined) content = { ...content, text };
      if (attrs["data-tone"]) content = { ...content, tone: attrs["data-tone"] };
      if (attrs["data-src"]) content = { ...content, src: attrs["data-src"] };
      if (attrs["data-orientation"]) content = { ...content, orientation: attrs["data-orientation"] };
      if (attrs["data-head"]) content = { ...content, head: attrs["data-head"] };
      if (attrs["data-children"]) content = { ...content, children: attrs["data-children"].split(",").map((s) => s.trim()).filter(Boolean) };
      if (attrs["data-fit"]) content = { ...content, fit: attrs["data-fit"] };

      const ent = { id, type, content };
      if (Object.keys(style).length) ent.style = style;
      if (attrs["data-region"]) ent.region = attrs["data-region"];
      if (attrs["data-tags"]) ent.tags = attrs["data-tags"].split(",").map((s) => s.trim()).filter(Boolean);
      if (attrs["data-hidden"] === "true") ent.hidden = true;
      entities.push(ent);
    }

    if (attrs["data-rel"]) {
      if (entities.length === 0 && !/[{"\[]/.test(attrs["data-rel"])) {
        // 容错：允许关系元素出现在实体之前（下面统一校验引用）
      }
      let rel;
      try { rel = JSON.parse(attrs["data-rel"]); } catch (e) { errors.push(`${where}: data-rel 不是合法 JSON：${e.message}`); continue; }
      if (!rel || typeof rel !== "object" || Array.isArray(rel)) { errors.push(`${where}: data-rel 必须是 JSON 对象`); continue; }
      relations.push(rel);
    }
  }

  if (entities.length === 0) errors.push("没有找到任何 data-ent 实体");
  if (entities.length > 12) errors.push(`实体数 ${entities.length} 超过上限 12`);

  // 引用完整性：subject / subjects / target 必须指向已声明实体
  const ids = new Set(entities.map((e) => e.id));
  relations.forEach((rel, i) => {
    const where = `relations[${i}]${rel.id ? `(${rel.id})` : ""}`;
    if (!rel.primitive) { errors.push(`${where}: 缺少 primitive`); return; }
    if (rel.subject && !ids.has(rel.subject)) errors.push(`${where}: subject 悬空「${rel.subject}」`);
    if (rel.target && !ids.has(rel.target)) errors.push(`${where}: target 悬空「${rel.target}」`);
    if (Array.isArray(rel.subjects)) for (const s of rel.subjects) if (!ids.has(s)) errors.push(`${where}: subjects 悬空「${s}」`);
    if (rel.primitive === "connects") {
      for (const key of ["from", "to"]) {
        const v = rel.params?.[key];
        const id = typeof v === "string" ? v.split(":")[0] : "";
        if (!ids.has(id)) errors.push(`${where}: params.${key} 悬空「${v ?? ""}」`);
      }
    }
  });

  const scene = {
    version: "0.1",
    meta: { title: title ?? undefined, theme: theme ?? undefined },
    canvas: { aspect: canvas },
    entities,
    relations,
  };

  // 引用了未声明的区域 → 按区域名做确定性兜底（名字本身是锚点就用它，否则 top）
  const ANCHORS = new Set(["top", "bottom", "left", "right", "center", "top-left", "top-right", "bottom-left", "bottom-right"]);
  for (const e of entities) {
    if (e.region && !regions[e.region]) {
      regions[e.region] = { anchor: ANCHORS.has(e.region) ? e.region : "top", coverage: 0.25, capacity: 1, pad: "md" };
    }
  }
  for (const r of relations) {
    if (r.region && !regions[r.region]) {
      regions[r.region] = { anchor: ANCHORS.has(r.region) ? r.region : "top", coverage: 0.25, capacity: 1, pad: "md" };
    }
  }
  if (Object.keys(regions).length) scene.regions = regions;

  if (!scene.meta.title) delete scene.meta.title;
  if (!scene.meta.theme) delete scene.meta.theme;

  // 起步时间轴：实体按声明顺序错峰入场；连线用 draw 生长
  const connectSubjects = new Set(relations.filter((r) => r.primitive === "connects" && r.subject).map((r) => r.subject));
  const tracks = [];
  let t = 0;
  for (const e of entities) {
    const step = connectSubjects.has(e.id) ? 0.6 : 0.25;
    tracks.push(connectSubjects.has(e.id)
      ? { subject: e.id, action: "draw", start: Number(t.toFixed(2)), duration: 0.6 }
      : { subject: e.id, action: "enter", start: Number(t.toFixed(2)), duration: 0.5 });
    t += step;
  }
  const timeline = { version: "0.1", duration: Number(Math.max(1, t + 0.6).toFixed(2)), fps: 60, loop: false, tracks };

  return { scene, timeline, errors };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function main(argv) {
  const args = argv.slice(2);
  const input = args.find((a) => !a.startsWith("--"));
  const outIdx = args.indexOf("--out");
  const out = outIdx >= 0 ? args[outIdx + 1] : null;
  if (!input) {
    console.error("用法：node packages/cli/bin/svg2scene.mjs <input.svg> [--out <dir>] [--force]");
    process.exit(2);
  }
  const src = resolve(input);
  if (!existsSync(src)) { console.error(`找不到输入：${src}`); process.exit(2); }
  const dir = out ? resolve(out) : join(dirname(src), `${basename(src, ".svg")}-scene`);

  const { scene, timeline, errors } = svg2scene(readFileSync(src, "utf8"));
  if (errors.length) {
    console.error(`svg2scene FAIL（${errors.length} 个注解错误）`);
    for (const e of errors) console.error(`  ✗ ${e}`);
    process.exit(1);
  }

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "scene.json"), JSON.stringify(scene, null, 2) + "\n", "utf8");
  writeFileSync(join(dir, "timeline.json"), JSON.stringify(timeline, null, 2) + "\n", "utf8");
  console.log(`svg2scene OK ${scene.entities.length}e ${scene.relations.length}r → ${dir}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main(process.argv);
