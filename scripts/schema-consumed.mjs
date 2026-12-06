#!/usr/bin/env node
// 第 18 道闸门：**schema 声明的 params 键必须真的被消费**（T-038 / ADR-0025）。
//
// 背景：`overlaps.min_overlap` 与 `morph.shape` 在 schema/文档里存在了三周，
// 实现从未读取。17 道闸门（枚举 / 默认值 / 产物字节 / 渲染类型）没有一道问：
// **"这个键到底有没有被用？"** 本闸门把 `CONSUMED`（packages/core/src/consumed.mjs）
// 与 schema 双向绑定，再加一条 grep 级的存在性断言：
//
//   A. schema 的 params_<name> 每个键 → CONSUMED 必须登记
//      （防：schema 加参数、没人声明消费 —— 新的假契约）
//   B. CONSUMED 的每个键 → schema 必须声明
//      （防：声明了一个不存在的键）
//   C. CONSUMED 的每个键 → packages/** 的 .mjs 里至少出现一次
//      （防：声明了消费、代码里根本没读）
//   D. 负向对照：删一项 / 加假项 / 加一个 packages 里不存在的键 → 必须判红
//
// [T-039] 通道维度（E/F）。`size` 漏网的教训：它不在 params_* 里，而在
// `$defs/scalarProperty` 的**通道名枚举**里，A–D 一条都管不到。
//
//   E. scalarProperty 的每个值 → 经 PROPERTY_CHANNEL 映到的通道，
//      必须在**消费集合**（svg.mjs / skeleton.mjs / runtime.mjs / expand.mjs）
//      任一文件里以 `state.<channel>`（视觉消费）或 `st.<channel>`（几何消费）出现
//      （防：采样到了、没有任何一层消费 —— 新的死通道）
//   F. 反向：svg.mjs 里出现的每个 `state.<name>`（几何量 x/y/w/h、token tint、
//      内部 flash 除外）→ 必须属于 scalarProperty 的通道集合
//      （防：渲染层读了一个 DSL 根本没有的通道）
//
// 纯本地、零依赖、不联网。接进 `npm run check`。

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { CONSUMED } from "../packages/core/index.mjs";
import { PROPERTY_CHANNEL } from "../packages/timeline/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const SCHEMA_FILES = {
  scene: join(ROOT, "docs/schema/scene.schema.json"),
  timeline: join(ROOT, "docs/schema/timeline.schema.json"),
};
const SVG_FILE = join(ROOT, "packages/render/src/svg.mjs");

// [T-040] E 的**消费集合**：消费点可以在任意一层，不能只扫 svg.mjs。
// `size` 的教训：它在 runtime.mjs 里以 `st.w = base.w * st.size` 消费（几何消费），
// 视觉层 svg.mjs 只读 `state.w`。只扫 svg.mjs 会把"几何消费"误判成"死通道"，
// 进而诱导人删掉一个能用的功能来让闸门变绿 —— 那是把工具当目的。
// 判据：四个文件里任一出现 `state.<channel>`（视觉消费）或 `st.<channel>`（几何消费）即算消费。
const CONSUME_FILES = {
  "packages/render/src/svg.mjs": "视觉消费",
  "packages/render/src/skeleton.mjs": "视觉消费",
  "packages/timeline/src/runtime.mjs": "几何消费",
  "packages/timeline/src/expand.mjs": "几何消费",
};

// F 的例外面：几何量由布局层给出（x/y/w/h），tint 是 color 动作的 token 通道，
// flash 是 emphasize 的内部通道 —— 三者都不是 scalarProperty 的成员。
const RENDER_ONLY_STATE = new Set(["x", "y", "w", "h", "tint", "flash"]);

const loadSchemas = () =>
  Object.fromEntries(Object.entries(SCHEMA_FILES).map(([k, p]) => [k, JSON.parse(readFileSync(p, "utf8"))]));

/** 递归收集 packages 下所有 .mjs 的文本（C 断言用；grep 级，不解析 AST） */
function readPackageSources(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) readPackageSources(p, out);
    else if (ent.isFile() && ent.name.endsWith(".mjs")) out.push(readFileSync(p, "utf8"));
  }
  return out;
}

const word = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const appears = (text, key) => new RegExp(`(?<![A-Za-z0-9_])${word(key)}(?![A-Za-z0-9_])`).test(text);

/** 收集 schema 里每个 `params_<name>` 的键集合 */
function collectParams(schemas) {
  const groups = new Map();
  for (const [file, root] of Object.entries(schemas)) {
    for (const [def, node] of Object.entries(root.$defs ?? {})) {
      if (!def.startsWith("params_")) continue;
      const name = def.slice("params_".length);
      const props = Object.keys(node?.properties ?? {});
      if (groups.has(name)) groups.get(name).push({ file, def, props });
      else groups.set(name, [{ file, def, props }]);
    }
  }
  return groups;
}

function evaluate({ schemas, consumed, sources, svgSource, consumeTexts, propertyChannel }) {
  const failures = [];
  const groups = collectParams(schemas);
  const text = sources.join("\n");

  /** 通道是否在消费集合里被读过（视觉层 `state.x` 或时间轴层 `st.x`） */
  const consumedBy = (channel) => {
    const re = new RegExp(`(?<![A-Za-z0-9_])(?:state|st)\\.${word(channel)}(?![A-Za-z0-9_])`);
    return Object.entries(consumeTexts).filter(([, src]) => re.test(src)).map(([f]) => f);
  };

  // A. schema → CONSUMED
  for (const [name, defs] of groups) {
    const list = consumed[name];
    if (!Array.isArray(list)) {
      failures.push(`A: schema 有 params_${name}，但 CONSUMED.${name} 不存在`);
      continue;
    }
    for (const { file, def, props } of defs) {
      for (const key of props) {
        if (!list.includes(key)) failures.push(`A: ${file}:${def}.${key} 未在 CONSUMED.${name} 声明消费`);
      }
    }
  }

  // B. CONSUMED → schema
  for (const [name, list] of Object.entries(consumed)) {
    if (!groups.has(name)) {
      failures.push(`B: CONSUMED.${name} 在 schema 里没有对应的 params_${name}`);
      continue;
    }
    const props = new Set(groups.get(name).flatMap((g) => g.props));
    for (const key of list) {
      if (!props.has(key)) failures.push(`B: CONSUMED.${name}.${key} 未在 schema 的 params_${name} 声明`);
    }
  }

  // C. CONSUMED → packages/** 源码
  for (const [name, list] of Object.entries(consumed)) {
    for (const key of list) {
      if (!appears(text, key)) failures.push(`C: CONSUMED.${name}.${key} 在 packages/** 里从未出现（声明了消费但没读）`);
    }
  }

  // E. scalarProperty（通道名枚举）→ 消费集合里必须读到该通道
  const scalarProps = schemas.timeline?.$defs?.scalarProperty?.enum ?? [];
  if (scalarProps.length === 0) failures.push("E: 找不到 timeline.$defs/scalarProperty.enum");
  const channels = new Set();
  for (const prop of scalarProps) {
    const channel = propertyChannel[prop];
    if (!channel) {
      failures.push(`E: scalarProperty "${prop}" 没有通道映射（expand.mjs 的 PROPERTY_CHANNEL）`);
      continue;
    }
    channels.add(channel);
    const where = consumedBy(channel);
    if (where.length === 0) {
      failures.push(
        `E: scalarProperty "${prop}" → 通道 "${channel}"，但 ${Object.keys(CONSUME_FILES).join(" / ")} ` +
          `里都没有 state.${channel} 或 st.${channel}（采样到了、没有任何一层消费）`,
      );
    }
  }

  // F. svg.mjs 的 state.<name> → 必须属于 scalarProperty 通道集合
  const usedState = new Set(
    [...svgSource.matchAll(/state\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]),
  );
  for (const name of usedState) {
    if (RENDER_ONLY_STATE.has(name) || channels.has(name)) continue;
    failures.push(`F: svg.mjs 读了 state.${name}，但它不在 scalarProperty 的通道集合里`);
  }

  return { failures, groupCount: groups.size, keyCount: Object.values(consumed).reduce((n, l) => n + l.length, 0) };
}

/* ------------------------------------------------------------------ */
/* 负向对照（证明闸门有牙齿）                                           */
/* ------------------------------------------------------------------ */

function negativeControl(baseline) {
  const results = [];
  const clone = (v) => JSON.parse(JSON.stringify(v));

  {
    // 1. 从 CONSUMED 删一项 → A 必须红
    const consumed = clone(baseline.consumed);
    consumed.overlaps = consumed.overlaps.filter((k) => k !== "min_overlap");
    const r = evaluate({ ...baseline, consumed });
    results.push({ name: "删 CONSUMED 一项", ok: r.failures.some((f) => f.startsWith("A:")) });
  }

  {
    // 2. 给 CONSUMED 加一个 schema 没有的键 → B 必须红
    const consumed = clone(baseline.consumed);
    consumed.overlaps = [...consumed.overlaps, "not_a_real_param"];
    const r = evaluate({ ...baseline, consumed });
    results.push({ name: "加不存在的键", ok: r.failures.some((f) => f.startsWith("B:")) });
  }

  {
    // 3. schema 与 CONSUMED 同时加一个代码里没有的键 → B 通过、C 必须红
    const schemas = clone(baseline.schemas);
    const consumed = clone(baseline.consumed);
    const name = "__synthetic";
    const key = "definitely_not_in_packages_xyz";
    schemas.scene.$defs[`params_${name}`] = { type: "object", properties: { [key]: { type: "number" } } };
    consumed[name] = [key];
    const r = evaluate({ ...baseline, schemas, consumed });
    results.push({ name: "加代码没读的键", ok: r.failures.some((f) => f.startsWith("C:")) });
  }

  {
    // 4. 从 scalarProperty 删掉 scale（svg.mjs 读 state.scale）→ F 必须红
    const schemas = clone(baseline.schemas);
    schemas.timeline.$defs.scalarProperty.enum = schemas.timeline.$defs.scalarProperty.enum.filter((p) => p !== "scale");
    const r = evaluate({ ...baseline, schemas });
    results.push({ name: "删通道 scale", ok: r.failures.some((f) => f.startsWith("F:")) });
  }

  {
    // 5. 给 scalarProperty 加一个**没有任何一层消费**的通道（同时补上映射）→ E 必须红
    const schemas = clone(baseline.schemas);
    const propertyChannel = { ...baseline.propertyChannel, ghost: "ghost" };
    schemas.timeline.$defs.scalarProperty.enum = [...schemas.timeline.$defs.scalarProperty.enum, "ghost"];
    const r = evaluate({ ...baseline, schemas, propertyChannel });
    results.push({ name: "加死通道 ghost", ok: r.failures.some((f) => f.startsWith("E:")) });
  }

  {
    // 5b. 把 runtime.mjs 里 size 的几何消费抹掉 → E 仍然要对 size 判红
    //     （证明 size 变绿是因为"真的被 runtime 消费"，不是闸门放水）
    const consumeTexts = clone(baseline.consumeTexts);
    consumeTexts["packages/timeline/src/runtime.mjs"] =
      consumeTexts["packages/timeline/src/runtime.mjs"].replace(/\bst\.size\b/g, "").replace(/"size"/g, "");
    const r = evaluate({ ...baseline, consumeTexts });
    results.push({ name: "抹掉 size 的消费点", ok: r.failures.some((f) => f.includes('通道 "size"')) });
  }

  {
    // 6. svg.mjs 读一个 DSL 没有的 state.foo → F 必须红
    const svgSource = `${baseline.svgSource}\nconst ghost = state.foo;\n`;
    const r = evaluate({ ...baseline, svgSource });
    results.push({ name: "渲染层读未知通道", ok: r.failures.some((f) => f.startsWith("F:")) });
  }

  return results;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

const baseline = {
  schemas: loadSchemas(),
  consumed: CONSUMED,
  sources: readPackageSources(join(ROOT, "packages")),
  svgSource: readFileSync(SVG_FILE, "utf8"),
  consumeTexts: Object.fromEntries(
    Object.keys(CONSUME_FILES).map((rel) => [rel, readFileSync(join(ROOT, rel), "utf8")]),
  ),
  propertyChannel: PROPERTY_CHANNEL,
};

const real = evaluate(baseline);

if (real.failures.length > 0) {
  console.error(`SCHEMA-CONSUMED FAIL ✗ ${real.failures.length} 条`);
  for (const f of real.failures) console.error(`  ${f}`);
  process.exit(1);
}

const neg = negativeControl(baseline);
const negBad = neg.filter((r) => !r.ok);
if (negBad.length > 0) {
  console.error(`SCHEMA-CONSUMED FAIL ✗ 负向对照失效 ${negBad.length}/${neg.length}`);
  for (const r of negBad) console.error(`  ${r.name}：改了却仍然判绿`);
  process.exit(1);
}

console.log(
  `SCHEMA-CONSUMED OK ${real.groupCount}/${real.groupCount} groups · ${real.keyCount}/${real.keyCount} keys · ` +
    `双向一致 · 通道 E/F · 负向对照 ${neg.length}/${neg.length}`,
);
