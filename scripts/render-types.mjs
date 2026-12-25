#!/usr/bin/env node
// 渲染类型闸门（T-030）：**12 种实体类型逐一**在渲染层做断言。
//
// 反面教材是 `scripts/layout-primitives.mjs` —— 它按**关系原语**铺开（9/9），
// 几何上只压到 `rect`/`text` 两种实体（12 种里的 2 种）。于是
// `line.orientation:"vertical"` 与 `circle`/`polygon`/`badge` 的 `stroke` 分支
// **从未被执行**，两个渲染 bug 一直活到「鹈鹕骑自行车」实测才暴露
// （证据：`docs/sessions/e2e-pelican-findings.md`）。
//
// 本闸门把**实体类型**作为覆盖维度：12 种每一种至少一条渲染断言，
// 其中 `circle`/`polygon`/`badge`/`line` 各有**只有 stroke、无 fill** 的用例
// （T-029a/T-029b 的回归靶心，见 ADR-0022）。
//
// 纯本地、零依赖、**不起浏览器**：布局 → 时间轴 → `renderFrameSVG(t)` → 断言 SVG 属性。
//   node scripts/render-types.mjs
// 退出码 0 = 全绿；1 = 逐条定位（含 2 条负向对照）。

import { compile } from "../packages/layout/index.mjs";
import { compileTimeline, createSampler } from "../packages/timeline/index.mjs";
import { prepare, renderFrameSVG, DEFAULT_THEME } from "../packages/render/index.mjs";

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

/** 断言里用到的主题色（唯一来源：渲染层的 DEFAULT_THEME） */
const FG = DEFAULT_THEME.colors.fg; // #e9edf7

/* ------------------------------------------------------------------ */
/* 脚手架                                                              */
/* ------------------------------------------------------------------ */

const r2 = (v) => { const x = Math.round((Number.isFinite(v) ? v : 0) * 100) / 100; return String(x === 0 ? 0 : x); };
const num = (s) => Number(s);

const okLines = [];
const failLines = [];
let counter = 0;

/** 被断言覆盖到的实体类型（由 check() 的 scope 自动累积 → 闭集完备性检查用它） */
const COVERED = new Set();

/** 一条断言：ok 为真入绿榜，否则入红榜并打印定位信息 */
function check(scope, name, ok, detail = "") {
  counter++;
  COVERED.add(scope);
  (ok ? okLines : failLines).push(`${scope}/${name} ${ok ? "✓" : "✗"} ${detail}`);
}

const BASE_TL = { version: "0.1", meta: { title: "render-types" }, duration: 1, fps: 60, loop: false, tracks: [] };
const REGIONS = { mid: { anchor: "center", coverage: 0.6, capacity: 6, pad: "md" } };
const onMid = (id) => ({ id: `rc-${id}`, primitive: "centered", subject: id, region: "mid", strength: "required", params: { axis: "both" } });

/** 编译一个场景并给出「某时刻的 SVG 字符串」*/
function make(entities, relations, tracks = []) {
  const scene = { version: "0.1", canvas: { aspect: "16:9", background: "bg", safe_area: "md" }, regions: REGIONS, entities, relations, checks: [] };
  const layout = compile(scene);
  const { program, diagnostics } = compileTimeline({ ...BASE_TL, tracks }, { layout, scene });
  if (!program) throw new Error(`时间轴编译失败: ${[...(diagnostics?.unsupported ?? []), ...(diagnostics?.errors ?? [])].join("; ")}`);
  const p = prepare({ scene, layout, program, sample: createSampler(program) });
  return { layout, boxes: layout.boxes ?? {}, at: (t) => renderFrameSVG(p, t) };
}

/** 取某实体渲染出的子树（从它的 <g data-id> 到 svg 末尾 —— 每个场景只放一个主实体） */
const segOf = (svg, id) => {
  const i = svg.indexOf(`<g class="ent" data-id="${id}"`);
  return i < 0 ? "" : svg.slice(i);
};
/** 取第一段匹配的标签字符串 */
const tag = (s, re) => (s.match(re) ?? [""])[0];
const count = (s, re) => (s.match(re) ?? []).length;

/* ------------------------------------------------------------------ */
/* 12 种实体类型                                                       */
/* ------------------------------------------------------------------ */

/* 1. text —— 原子：字号/字重/对齐/正文色 */
{
  const id = "t";
  const { boxes, at } = make([{ id, type: "text", content: { text: "Hello 世界" }, style: { font_size: "lg", weight: "bold", align: "center", color: "primary" } }], [onMid(id)]);
  const g = segOf(at(0), id);
  const b = boxes[id];
  const el = tag(g, /<text\b[^>]*>/);
  check("text", "属性", g.startsWith(`<g class="ent" data-id="t" data-kind="text"`) && el.includes(`font-size="26"`) && el.includes(`font-weight="700"`)
    && el.includes(`text-anchor="middle"`) && el.includes(`fill="#4f8cff"`), el);
  check("text", "居中轴", el.includes(`x="${r2(b.w / 2)}"`) && el.includes(`y="${r2(b.h / 2)}"`), `x=${r2(b.w / 2)} y=${r2(b.h / 2)}（盒 ${b.w}×${b.h}）`);
  check("text", "正文", g.includes(">Hello 世界</text>"), "文本节点");
}

/* 2. rect —— 原子：填充 / 圆角 / 高度（+ elevation 滤镜 + 组 opacity） */
{
  const id = "r";
  const { boxes, at } = make([{ id, type: "rect", content: { rounding: "lg" }, style: { fill: "primary", radius: "lg", elevation: "md", opacity: 0.9 } }], [onMid(id)]);
  const g = segOf(at(0), id);
  const b = boxes[id];
  const el = tag(g, /<rect\b[^>]*>/);
  check("rect", "几何", el.includes(`width="${r2(b.w)}"`) && el.includes(`height="${r2(b.h)}"`), el);
  check("rect", "radius lg → rx=24", el.includes(`rx="24"`) && el.includes(`ry="24"`), el);
  check("rect", "fill primary", el.includes(`fill="#4f8cff"`), "fill 来自 style.fill");
  check("rect", "elevation md → 滤镜", el.includes(`filter="url(#elev-2)"`), "theme.elevation.md = 2");
  check("rect", "组 opacity", g.includes(`opacity="0.9"`), "style.opacity 作用在实体 <g> 上");
}

/* 3. circle —— 原子：① 纯填充 ② 空心圆环（fill:none + stroke）← T-029b 靶心 */
{
  const idA = "c";
  const a = make([{ id: idA, type: "circle", content: { ratio: 1 }, style: { fill: "accent" } }], [onMid(idA)]);
  const gA = segOf(a.at(0), idA);
  const elA = tag(gA, /<ellipse\b[^>]*>/);
  check("circle", "纯填充", elA.includes(`fill="#22d3ee"`) && !elA.includes("stroke="), elA);
  check("circle", "正圆（ratio:1）", (() => { const m = elA.match(/rx="([\d.]+)" ry="([\d.]+)"/); return m && num(m[1]) === num(m[2]) && num(m[1]) > 0; })(), elA);

  const idB = "ring";
  const b = make([{ id: idB, type: "circle", content: { ratio: 1 }, style: { fill: "none", stroke: "fg" } }], [onMid(idB)]);
  const gB = segOf(b.at(0), idB);
  const elB = tag(gB, /<ellipse\b[^>]*>/);
  check("circle", "空心圆环可见（fill:none + stroke:fg）", elB.includes(`fill="none"`) && elB.includes(`stroke="${FG}"`) && elB.includes(`stroke-width="2"`), elB);
}

/* 4. polygon —— 原子：① 默认 fill（muted） ② 只有 stroke ← T-029b 靶心 */
{
  const idA = "poly";
  const a = make([{ id: idA, type: "polygon", content: { sides: 3 }, style: {} }], [onMid(idA)]);
  const bA = a.boxes[idA];
  const elA = tag(segOf(a.at(0), idA), /<polygon\b[^>]*>/);
  check("polygon", "默认 fill muted + 三点几何", elA.includes(`points="${r2(bA.w / 2)},0 ${r2(bA.w)},${r2(bA.h)} 0,${r2(bA.h)}"`) && elA.includes(`fill="#94a3b8"`), elA);

  const idB = "tri";
  const b = make([{ id: idB, type: "polygon", content: { sides: 3 }, style: { fill: "none", stroke: "danger" } }], [onMid(idB)]);
  const elB = tag(segOf(b.at(0), idB), /<polygon\b[^>]*>/);
  check("polygon", "只有 stroke", elB.includes(`fill="none"`) && elB.includes(`stroke="#f87171"`) && elB.includes(`stroke-width="2"`), elB);
}

/* 5. line —— 原子：① 水平（默认） ② 竖直 ← T-029a 靶心（曾画成 2px 水平点） */
{
  const idH = "h";
  const h = make([{ id: idH, type: "line", content: { orientation: "horizontal", thickness: "md" }, style: { stroke: "accent" } }], [onMid(idH)]);
  const bh = h.boxes[idH];
  const elH = tag(segOf(h.at(0), idH), /<line\b[^>]*>/);
  check("line", "水平：x 走满 w、y 居中", elH.includes(`x1="0" y1="${r2(bh.h / 2)}" x2="${r2(bh.w)}" y2="${r2(bh.h / 2)}"`) && elH.includes(`stroke="#22d3ee"`), elH);

  const idV = "v";
  const v = make([{ id: idV, type: "line", content: { orientation: "vertical", thickness: "md" }, style: { stroke: "accent" } }], [onMid(idV)]);
  const bv = v.boxes[idV];
  const elV = tag(segOf(v.at(0), idV), /<line\b[^>]*>/);
  const m = elV.match(/x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/);
  const vertical = !!m && num(m[0].match(/x1="([\d.]+)"/)[1]) === num(m[3]) && num(m[2]) === 0 && num(m[4]) === num(bv.h);
  check("line", "竖直：y 走满 h、x 不动（曾是 x1=0 y1=120 x2=2 y2=120）", vertical, `${elV} · 盒 w=${bv.w} h=${bv.h}`);
  check("line", "虚线长度用竖直长度 h", elV.includes(`stroke-dasharray="${r2(bv.h)}"`), `dasharray=${r2(bv.h)}`);
}

/* 6. arrow —— 原子：杆（line）+ 头（polygon），两段同色 */
{
  const id = "ar";
  const { boxes, at } = make([{ id, type: "arrow", content: { head: "end", style: "straight" }, style: { stroke: "muted" } }], [onMid(id)]);
  const b = boxes[id];
  // [T-051] 用 draw 轨分别采 progress=0 / progress=1 两帧，验证头部随线体门控
  const gate = make(
    [{ id: "ag", type: "arrow", content: { head: "end", style: "straight" }, style: { stroke: "muted" } }],
    [onMid("ag")],
    [{ subject: "ag", action: "draw", start: 0, duration: 1 }],
  );
  const g1 = segOf(gate.at(0), "ag"); // draw 未开始：progress=0
  const g2 = segOf(gate.at(1), "ag"); // draw 结束：progress=1
  const g0 = segOf(at(0), id); // 无 draw 轨：progress 恒 1
  const line = tag(g0, /<line\b[^>]*>/);
  const head = tag(g0, /<polygon\b[^>]*>/);
  check("arrow", "杆走到 w-12", line.includes(`x2="${r2(b.w - 12)}"`) && line.includes(`stroke="#94a3b8"`) && line.includes(`stroke-dasharray="${r2(b.w - 12)}"`), line);
  check("arrow", "箭头三角形与杆同色", head.startsWith(`<polygon points="${r2(b.w - 12)},`) && head.includes(`fill="#94a3b8"`), head);
  check("arrow", "T-051 门控：progress=0 → 头部 polygon 不渲染", count(g1, /<polygon\b/g) === 0, g1.match(/<polygon\b[^>]*>/)?.[0] ?? "（无 polygon）");
  check("arrow", "T-051 门控：progress=1 → 头部渲染且与静态一致", (() => {
    const h1 = tag(g2, /<polygon\b[^>]*>/);
    return !!h1 && h1 === head;
  })(), `${tag(g2, /<polygon\b[^>]*>/)} vs 静态 ${head}`);

  // 虚线 draw 蒙版防撕裂 + flow 流动动效
  const dashedDraw = make(
    [{ id: "ad", type: "arrow", content: { head: "end", style: "straight", dashed: true }, style: { stroke: "accent" } }],
    [onMid("ad")],
    [{ subject: "ad", action: "draw", start: 0, duration: 1 }],
  );
  const gdHalf = segOf(dashedDraw.at(0.5), "ad");
  check("arrow", "dashed + draw 半程用 <mask> 保持虚线不撕裂",
    gdHalf.includes('<mask id="dm-ad">') && gdHalf.includes('stroke-dasharray="8 5"'), gdHalf);

  const flowArrow = make(
    [{ id: "af", type: "arrow", content: { head: "end", style: "straight", flow: true }, style: { stroke: "accent" } }],
    [onMid("af")],
  );
  const gf1 = segOf(flowArrow.at(0.25), "af");
  const gf2 = segOf(flowArrow.at(0.5), "af");
  check("arrow", "flow:true 随时间推进产生流动 dashoffset",
    gf1.includes('stroke-dasharray="10 14"') && gf1 !== gf2, "t=0.25 vs t=0.5 dashoffset 不同");
}

/* 7. image —— ① 非 data: src → 占位框 + 山形 + 太阳 ② data: URI → <image>（ADR-0025 §2.3） */
{
  const id = "im";
  const { boxes, at } = make([{ id, type: "image", content: { src: "x.png", fit: "cover" } }], [onMid(id)]);
  const g = segOf(at(0), id);
  const b = boxes[id];
  check("image", "非 data: src → 三件套（框 + 山 + 太阳）",
    count(g, /<rect\b/g) === 1 && count(g, /<polygon\b/g) === 1 && count(g, /<circle\b/g) === 1
    && g.includes(`fill="#0f1220"`) && g.includes(`fill="#94a3b8"`) && g.includes(`fill="#22d3ee"`),
    `rect×${count(g, /<rect\b/g)} polygon×${count(g, /<polygon\b/g)} circle×${count(g, /<circle\b/g)} · 盒 ${b.w}×${b.h}`);
}
{
  // 1×1 透明 PNG —— 只验证属性映射，不验证像素
  const IMG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const render = (fit, alt) => {
    const { boxes, at } = make([{ id: "im", type: "image", content: { src: IMG, fit, ...(alt ? { alt } : {}) } }], [onMid("im")]);
    return { g: segOf(at(0), "im"), b: boxes.im };
  };
  const cover = render("cover", "封面");
  const elCover = tag(cover.g, /<image\b[^>]*>/);
  check("image", "data: URI → <image href>（不再画占位三件套）",
    elCover.includes(`href="${IMG}"`) && count(cover.g, /<polygon\b/g) === 0 && count(cover.g, /<circle\b/g) === 0,
    elCover.slice(0, 90) + "…");
  check("image", "fit cover → preserveAspectRatio=slice",
    elCover.includes(`preserveAspectRatio="xMidYMid slice"`) && elCover.includes(`width="${cover.b.w}"`),
    `盒 ${cover.b.w}×${cover.b.h}`);
  check("image", "alt → role=img + aria-label", elCover.includes(`role="img"`) && elCover.includes(`aria-label="封面"`), "无障碍属性");
  const contain = render("contain");
  const elContain = tag(contain.g, /<image\b[^>]*>/);
  check("image", "fit contain → meet + 固有盒 240×180",
    elContain.includes(`preserveAspectRatio="xMidYMid meet"`) && contain.b.w === 240 && contain.b.h === 180,
    `盒 ${contain.b.w}×${contain.b.h}`);
  const fill = render("fill");
  check("image", "fit fill → preserveAspectRatio=none",
    tag(fill.g, /<image\b[^>]*>/).includes(`preserveAspectRatio="none"`), "拉伸铺满");
}

/* 8. icon —— 原子：圆形底（<circle>）+ 矢量路径（<path>） */
{
  const id = "ic";
  const { boxes, at } = make([{ id, type: "icon", content: { name: "star", set: "outline" }, style: { fill: "warning" } }], [onMid(id)]);
  const g = segOf(at(0), id);
  const b = boxes[id];
  const el = tag(g, /<circle\b[^>]*>/);
  check("icon", "圆心/半径 + fill", el.includes(`cx="${r2(b.w / 2)}" cy="${r2(b.h / 2)}" r="${r2(Math.min(b.w, b.h) / 2)}"`) && el.includes(`fill="#fbbf24"`), el);
  check("icon", "内置图标名渲染出矢量 <path>", g.includes("<path "), g);
  const rt = make([{ id: "rt", type: "icon", content: { name: "router" }, style: { fill: "primary" } }], [onMid("rt")]);
  check("icon", "扩展图标名 router 渲染出矢量 <path>", segOf(rt.at(0), "rt").includes("<path "), "router");
}

/* 9. badge —— 复合：胶囊 rect + 正文（onPaint） ② 只有 stroke ← T-029b 靶心 */
{
  const idA = "chip";
  const a = make([{ id: idA, type: "badge", content: { text: "新" }, style: { radius: "full" } }], [onMid(idA)]);
  const gA = segOf(a.at(0), idA);
  const bA = a.boxes[idA];
  const rectA = tag(gA, /<rect\b[^>]*>/);
  const textA = tag(gA, /<text\b[^>]*>/);
  check("badge", "胶囊（radius:full → rx=h/2）+ 默认 tone=muted", rectA.includes(`fill="#94a3b8"`) && rectA.includes(`rx="${r2(bA.h / 2)}"`), rectA);
  check("badge", "正文按底色选对比色", !!textA && /fill="#[0-9a-f]{6}"/.test(textA) && gA.includes(">新</text>"), textA);

  const idB = "tag2";
  const b = make([{ id: idB, type: "badge", content: { text: "PASS" }, style: { fill: "none", stroke: "success" } }], [onMid(idB)]);
  const gB = segOf(b.at(0), idB);
  const rectB = tag(gB, /<rect\b[^>]*>/);
  check("badge", "只有 stroke", rectB.includes(`fill="none"`) && rectB.includes(`stroke="#34d399"`) && rectB.includes(`stroke-width="2"`), rectB);

  // 默认圆角口径（T-033 裁定：保持直角，见 ADR-0022「后果」）—— 把当前行为钉住，防未来无意改掉
  const idC = "plain";
  const c = make([{ id: idC, type: "badge", content: { text: "直角" } }], [onMid(idC)]);
  const rectC = tag(segOf(c.at(0), idC), /<rect\b[^>]*>/);
  check("badge", "未声明 radius → 默认直角（rx=0 ry=0）", rectC.includes(`rx="0"`) && rectC.includes(`ry="0"`), rectC);
  check("badge", "radius:full → rx=ry=短边/2", rectA.includes(`rx="${r2(bA.h / 2)}"`) && rectA.includes(`ry="${r2(bA.h / 2)}"`), rectA);

  // [ADR-0034] Route A 表面变体与结构化文字
  const cardRes = make([{
    id: "soc", type: "badge",
    content: { text: "MT7988A", subtitle: "四核 A73", tag: "10G" },
    style: { variant: "card", radius: "lg", elevation: "sm" },
  }], [onMid("soc")]);
  const gCard = segOf(cardRes.at(0), "soc");
  check("badge", "variant:card → 顶部标题栏 <path> + 副标题 + 角标",
    gCard.includes("<path ") && gCard.includes(">MT7988A</text>") && gCard.includes(">四核 A73</text>") && gCard.includes(">10G</text>"),
    "card 标题栏 + subtitle + tag");

  const outRes = make([{
    id: "io", type: "badge",
    content: { text: "SFP+", lines: ["万兆光口", "直出"] },
    style: { variant: "dashed", valign: "top" },
  }], [onMid("io")]);
  const gOut = segOf(outRes.at(0), "io");
  check("badge", "variant:dashed + lines → 虚线描边与多行文本",
    gOut.includes('stroke-dasharray="8 5"') && gOut.includes(">万兆光口</text>") && gOut.includes(">直出</text>"),
    "dashed + lines");

  // [T-053 / ADR-0037] 大写拉丁 + 数字 + bold 字重估宽不再偏小
  const boldBadge = make([{ id: "b_bold", type: "badge", content: { text: "MT7988A" }, style: { font_size: "lg", weight: "bold" } }], [onMid("b_bold")]);
  const regBadge = make([{ id: "b_reg", type: "badge", content: { text: "MT7988A" }, style: { font_size: "lg", weight: "regular" } }], [onMid("b_reg")]);
  check("badge", "T-053 bold lg MT7988A 估宽充足 (>150px 且大于 regular)",
    boldBadge.boxes.b_bold.w > 150 && boldBadge.boxes.b_bold.w > regBadge.boxes.b_reg.w,
    `bold=${r2(boldBadge.boxes.b_bold.w)} regular=${r2(regBadge.boxes.b_reg.w)}`);

  // [阶段C] card 变体内嵌 icon + 左对齐 Key-Value 排版
  const kvCard = make([{
    id: "kvc", type: "badge",
    content: { text: "CPU", icon: "cpu", lines: ["主频: 1.8 GHz"] },
    style: { variant: "card", align: "left", radius: "md" },
  }], [onMid("kvc")]);
  const gKv = segOf(kvCard.at(0), "kvc");
  check("badge", "阶段C card 内嵌 icon + 左对齐 Key-Value <tspan>",
    gKv.includes("<path ") && gKv.includes('text-anchor="start"') && gKv.includes("<tspan") && gKv.includes(">1.8 GHz</tspan>"),
    "icon + start + tspan");
}

/* 10. progress —— 复合：底槽 + 进度条，宽度**由时间轴驱动**（draw 动作） */
{
  const id = "pr";
  const { boxes, at } = make(
    [{ id, type: "progress", content: { value: 0.5 }, style: { fill: "success" } }],
    [onMid(id)],
    [{ subject: id, action: "draw", start: 0, duration: 1, params: { from: 0, to: 1 } }],
  );
  const b = boxes[id];
  const g0 = segOf(at(0), id);
  const g1 = segOf(at(1), id);
  const rects0 = g0.match(/<rect\b[^>]*>/g) ?? [];
  const rects1 = g1.match(/<rect\b[^>]*>/g) ?? [];
  check("progress", "底槽（muted + opacity 0.3）", (rects1[0] ?? "").includes(`fill="#94a3b8"`) && (rects1[0] ?? "").includes(`opacity="0.3"`), rects1[0] ?? "");
  check("progress", "条宽 = w×stroke_progress（t=0 → 0）", (rects0[1] ?? "").includes(`width="0"`), rects0[1] ?? "");
  check("progress", "条宽 = w×stroke_progress（t=1 → w）", (rects1[1] ?? "").includes(`width="${r2(b.w)}"`) && (rects1[1] ?? "").includes(`fill="#34d399"`), rects1[1] ?? "");
}

/* 11. chart —— 复合：底板（带 muted 描边）+ 5 根柱，只有第 4 根用主题色 */
{
  const id = "ch";
  const { boxes, at } = make([{ id, type: "chart", content: { kind: "bar", data: [1, 2, 3, 4, 5] }, style: { fill: "accent" } }], [onMid(id)]);
  const g = segOf(at(0), id);
  const b = boxes[id];
  const rects = g.match(/<rect\b[^>]*>/g) ?? [];
  check("chart", "底板带描边", (rects[0] ?? "").includes(`stroke="#94a3b8"`) && (rects[0] ?? "").includes(`stroke-width="1"`), rects[0] ?? "");
  check("chart", "5 根柱 + 只高亮第 4 根", rects.length === 6 && count(g, /fill="#22d3ee"/g) === 1 && count(g, /fill="#94a3b8"/g) === 4,
    `rect 数=${rects.length} · accent 柱 ${count(g, /fill="#22d3ee"/g)} · muted 柱 ${count(g, /fill="#94a3b8"/g)} · 盒 ${b.w}×${b.h}`);
  check("chart", "柱高随数据（第 4 根最高）", (() => {
    const hs = rects.slice(1).map((r) => num(r.match(/height="([\d.]+)"/)?.[1] ?? 0));
    return hs.length === 5 && hs[3] === Math.max(...hs);
  })(), rects.slice(1).map((r) => r.match(/height="([\d.]+)"/)?.[1]).join("/"));
}

/* 12. group —— 容器：本身**无元素**，只有子实体（但盒是子实体并集） */
{
  const ids = ["k1", "k2"];
  const { boxes, at } = make(
    [
      { id: "gset", type: "group", content: { children: ids } },
      { id: ids[0], type: "rect", content: {}, style: { fill: "primary" } },
      { id: ids[1], type: "rect", content: {}, style: { fill: "secondary" } },
    ],
    [onMid(ids[0]), { id: "r-spread", primitive: "relative_to", subject: ids[1], target: ids[0], strength: "required", params: { direction: "right", gap: "xl" } }],
  );
  const svg = at(0);
  check("group", "本身不产出元素", !svg.includes(`data-kind="group"`) && !svg.includes('data-id="gset"'), `svg 里 group 元素数 ${count(svg, /data-kind="group"/g)}`);
  check("group", "子实体照常渲染", segOf(svg, ids[0]).startsWith(`<g class="ent" data-id="k1" data-kind="rect"`) && segOf(svg, ids[1]).startsWith(`<g class="ent" data-id="k2" data-kind="rect"`), "两个子 rect 都在");
  check("group", "盒 = 子实体并集（布局层导出）", (() => {
    const a = boxes[ids[0]], c = boxes[ids[1]], g = boxes.gset;
    return g && Math.abs(g.x - Math.min(a.x, c.x)) < 0.01 && Math.abs(g.x + g.w - Math.max(a.x + a.w, c.x + c.w)) < 0.01;
  })(), `gset=${boxes.gset?.w}×${boxes.gset?.h}`);
}

/* ------------------------------------------------------------------ */
/* 闭集完备性：schema 的实体类型枚举必须**每一个**都有渲染断言           */
/* （防"新类型没人测" —— 与 T-027 的原语/动作矩阵同一个纪律）            */
/* ------------------------------------------------------------------ */

{
  const schema = JSON.parse(readFileSync(join(ROOT, "docs/schema/scene.schema.json"), "utf8"));
  const declared = schema.$defs.entity.properties.type.enum;
  const missing = declared.filter((t) => !COVERED.has(t));
  const extra = [...COVERED].filter((t) => !declared.includes(t) && t !== "负向对照" && t !== "覆盖");
  check("覆盖", `schema 实体类型 ${declared.length}项逐一有断言`, missing.length === 0 && extra.length === 0,
    missing.length ? `缺: ${missing.join(", ")}` : extra.length ? `多: ${extra.join(", ")}` : declared.join(" · "));
}

/* ------------------------------------------------------------------ */
/* 阶段 B：原生矢量透传（content.svg）与全局 camera 运镜轨              */
/* ------------------------------------------------------------------ */
{
  const scene = {
    version: "0.1",
    canvas: { aspect: "16:9", safe_area: "md" },
    entities: [
      {
        id: "chip",
        type: "rect",
        content: { svg: '<circle cx="50" cy="50" r="20" fill="#22d3ee"/>', svg_box: [0, 0, 100, 100] },
      },
    ],
    relations: [{ id: "r", primitive: "centered", subject: "chip", region: "canvas", params: { axis: "both" } }],
  };
  const layout = compile(scene);
  const timeline = {
    version: "0.1",
    duration: 2,
    tracks: [{ subject: "chip", action: "fade", start: 0, duration: 0.5, params: { from: 1, to: 1 } }],
    camera: [{ start: 0, duration: 1, target: "chip", zoom: 2 }],
  };
  const { program } = compileTimeline(timeline, { layout, scene });
  const sample = createSampler(program);
  const skel = prepare({ scene, layout, program, sample });
  const f1 = sample(1);
  const svg1 = renderFrameSVG(skel, 1);
  check("rect", "阶段B 原生矢量透传 content.svg 渲染内嵌 <svg> 与子元素",
    svg1.includes('<svg x="0" y="0" width="160" height="100" viewBox="0 0 100 100"') && svg1.includes('<circle cx="50" cy="50" r="20" fill="#22d3ee"/>'),
    "内嵌 <svg> + <circle>");
  check("rect", "阶段B 全局 camera 运镜轨驱动 #stage transform scale(2)",
    f1.camera?.zoom === 2 && svg1.includes('<g id="stage" transform="translate(960 540) scale(2) translate(-960 -540)">'),
    `camera=${JSON.stringify(f1.camera)}`);
}

/* ------------------------------------------------------------------ */
/* 负向对照：把断言喂给「修前的渲染结果」，必须判红                      */
/* ------------------------------------------------------------------ */

const NEG = [
  ["N1 竖直 line（T-029a 修前口径）", (() => {
    const id = "v";
    const { boxes, at } = make([{ id, type: "line", content: { orientation: "vertical" }, style: { stroke: "accent" } }], [onMid(id)]);
    const el = tag(segOf(at(0), id), /<line\b[^>]*>/);
    // 修前：坐标写死水平（x1=0 y1=h/2 x2=w y2=h/2）
    const before = el.replace(/x1="[^"]*" y1="[^"]*" x2="[^"]*" y2="[^"]*"/, `x1="0" y1="${r2(boxes[id].h / 2)}" x2="${r2(boxes[id].w)}" y2="${r2(boxes[id].h / 2)}"`);
    const m = before.match(/x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/);
    const vertical = !!m && num(m[1]) === num(m[3]) && num(m[2]) === 0 && num(m[4]) === num(boxes[id].h);
    return { caught: !vertical, detail: `修前 ${before.match(/<line[^>]*>/)[0]} → 判红 ✓` };
  })()],
  ["N2 空心圆（T-029b 修前口径）", (() => {
    const id = "ring";
    const { at } = make([{ id, type: "circle", content: { ratio: 1 }, style: { fill: "none", stroke: "fg" } }], [onMid(id)]);
    const el = tag(segOf(at(0), id), /<ellipse\b[^>]*>/);
    // 修前：只有 fill，无 stroke
    const before = el.replace(/ stroke="[^"]*" stroke-width="[^"]*"/, "");
    const visible = before.includes(`stroke="${FG}"`) && before.includes(`stroke-width="2"`);
    return { caught: !visible, detail: `修前 ${before} → 判红 ✓` };
  })()],
];

for (const [name, r] of NEG) check("负向对照", name, r.caught, r.detail);

/* ------------------------------------------------------------------ */

for (const l of okLines) console.log(`  ${l}`);
for (const l of failLines) console.log(`  ${l}`);
if (failLines.length) {
  console.log(`RENDER-TYPES FAIL ${okLines.length}/${counter}`);
  process.exit(1);
}
console.log(`RENDER-TYPES OK ${okLines.length}/${counter}（12 种实体类型逐一渲染断言 + ${NEG.length} 条负向对照）`);
process.exit(0);
