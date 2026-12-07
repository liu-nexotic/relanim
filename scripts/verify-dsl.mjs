#!/usr/bin/env node
// relanim DSL 校验器 —— 零依赖（不 npm install）
//
// 用法：node scripts/verify-dsl.mjs
//   全部通过 → 退出码 0，最后一行输出 "OK 3/3"
//   任一失败 → 退出码 1，逐条输出「文件 + JSON 指针 + 原因」
//
// 覆盖：
//   1. JSON 合法
//   2. 内置最小 JSON Schema（draft 2020-12 子集）校验 scene/timeline
//   3. 本项目硬约束：实体 ≤24（ADR-0033）、原语 ≤10、动作 ≤12（含 catalog ↔ schema 同步）
//   4. 零绝对坐标：禁用键扫描（x/y/width/height/px …）
//   5. 语义：id 唯一、引用不悬空、区域存在、时间轴不越界、关键帧 t 单调
//
// [ADR-0004] DSL 用 JSON；本脚本是它的看门人。

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, relative } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const SCENE_SCHEMA = join(ROOT, "docs/schema/scene.schema.json");
const TIMELINE_SCHEMA = join(ROOT, "docs/schema/timeline.schema.json");
const CATALOGS = {
  entity: join(ROOT, "references/entity-catalog.md"),
  primitive: join(ROOT, "references/relation-primitives.md"),
  action: join(ROOT, "references/action-catalog.md"),
};
const BENCHES = ["bench-01", "bench-02", "bench-03"];

// 禁用键：DSL 一旦出现即视为绝对坐标 bug（AGENTS.md §2.3 / design.md §3.3）
const FORBIDDEN_KEYS = new Set([
  "x", "y", "w", "h", "px", "width", "height",
  "left", "top", "right", "bottom", "position", "inset",
  "translate", "coord", "offsetx", "offsety", "dpi",
]);

/* ------------------------------------------------------------------ */
/* 极小 JSON Schema 校验器（draft 2020-12 子集）                        */
/* ------------------------------------------------------------------ */

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number" && Number.isInteger(v)) return "integer";
  return typeof v;
}

function matchesType(v, t) {
  switch (t) {
    case "object": return v !== null && typeof v === "object" && !Array.isArray(v);
    case "array": return Array.isArray(v);
    case "number": return typeof v === "number";
    case "integer": return typeof v === "number" && Number.isInteger(v);
    case "string": return typeof v === "string";
    case "boolean": return typeof v === "boolean";
    case "null": return v === null;
    default: return true;
  }
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function resolvePointer(root, ref) {
  if (!ref.startsWith("#")) throw new Error(`仅支持本地 $ref：${ref}`);
  const parts = ref.slice(1).split("/").filter(Boolean)
    .map((p) => decodeURIComponent(p).replace(/~1/g, "/").replace(/~0/g, "~"));
  let node = root;
  for (const p of parts) {
    if (node == null) throw new Error(`$ref 无法解析：${ref}`);
    node = node[p];
  }
  return node;
}

function push(errors, path, message) {
  errors.push({ path: path || "/", message });
}

function validate(schema, data, root, path, errors) {
  if (!schema || typeof schema !== "object") return;

  if (schema.$ref) {
    validate(resolvePointer(root, schema.$ref), data, root, path, errors);
    return;
  }

  if (schema.if !== undefined) {
    const cond = [];
    validate(schema.if, data, root, path, cond);
    if (cond.length === 0) {
      if (schema.then) validate(schema.then, data, root, path, errors);
    } else if (schema.else) {
      validate(schema.else, data, root, path, errors);
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const s of schema.allOf) validate(s, data, root, path, errors);
  }

  if (Array.isArray(schema.anyOf)) {
    const ok = schema.anyOf.some((s) => {
      const e = [];
      validate(s, data, root, path, e);
      return e.length === 0;
    });
    if (!ok) push(errors, path, `anyOf 无候选匹配`);
  }

  if (Array.isArray(schema.oneOf)) {
    let matches = 0;
    let best = null;
    for (const s of schema.oneOf) {
      const e = [];
      validate(s, data, root, path, e);
      if (e.length === 0) matches++;
      else if (!best || e.length < best.length) best = e;
    }
    if (matches === 0) {
      push(errors, path, "oneOf 无候选匹配");
      if (best) errors.push(...best.slice(0, 2));
    } else if (matches > 1) {
      push(errors, path, `oneOf 有 ${matches} 个候选同时匹配（应恰好 1 个）`);
    }
  }

  if (schema.not) {
    const e = [];
    validate(schema.not, data, root, path, e);
    if (e.length === 0) push(errors, path, "命中 not 分支");
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((x) => deepEqual(x, data))) {
    push(errors, path, `取值 ${JSON.stringify(data)} 不在枚举内`);
  }
  if (schema.const !== undefined && !deepEqual(schema.const, data)) {
    push(errors, path, `应为常量 ${JSON.stringify(schema.const)}，实际 ${JSON.stringify(data)}`);
  }

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(data, t))) {
      push(errors, path, `类型应为 ${types.join("|")}，实际 ${typeOf(data)}`);
      return;
    }
  }

  if (typeof data === "string") {
    if (schema.minLength !== undefined && data.length < schema.minLength)
      push(errors, path, `长度 ${data.length} < minLength ${schema.minLength}`);
    if (schema.maxLength !== undefined && data.length > schema.maxLength)
      push(errors, path, `长度 ${data.length} > maxLength ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(data))
      push(errors, path, `"${data}" 不匹配 /${schema.pattern}/`);
  }

  if (typeof data === "number") {
    if (schema.minimum !== undefined && data < schema.minimum)
      push(errors, path, `${data} < minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && data > schema.maximum)
      push(errors, path, `${data} > maximum ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && data <= schema.exclusiveMinimum)
      push(errors, path, `${data} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
    if (schema.exclusiveMaximum !== undefined && data >= schema.exclusiveMaximum)
      push(errors, path, `${data} >= exclusiveMaximum ${schema.exclusiveMaximum}`);
  }

  if (Array.isArray(data)) {
    if (schema.minItems !== undefined && data.length < schema.minItems)
      push(errors, path, `元素 ${data.length} < minItems ${schema.minItems}`);
    if (schema.maxItems !== undefined && data.length > schema.maxItems)
      push(errors, path, `元素 ${data.length} > maxItems ${schema.maxItems}`);
    if (schema.uniqueItems === true) {
      const seen = new Set();
      data.forEach((item, i) => {
        const k = JSON.stringify(item);
        if (seen.has(k)) push(errors, `${path}/${i}`, "数组元素重复（uniqueItems）");
        seen.add(k);
      });
    }
    if (schema.items && typeof schema.items === "object") {
      data.forEach((item, i) => validate(schema.items, item, root, `${path}/${i}`, errors));
    }
  }

  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in data)) push(errors, path, `缺少必填字段「${key}」`);
      }
    }
    const props = schema.properties || {};
    for (const [key, sub] of Object.entries(props)) {
      if (key in data) validate(sub, data[key], root, `${path}/${key}`, errors);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(data)) {
        if (!(key in props)) push(errors, `${path}/${key}`, `不允许的额外字段「${key}」`);
      }
    } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      for (const key of Object.keys(data)) {
        if (!(key in props)) validate(schema.additionalProperties, data[key], root, `${path}/${key}`, errors);
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 零绝对坐标扫描                                                       */
/* ------------------------------------------------------------------ */

function scanCoordinates(node, path, errors) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => scanCoordinates(v, `${path}/${i}`, errors));
    return;
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      // 只针对「数值型」的禁用键 —— 字符串值（如 region 名 "top"）不算坐标
      if (FORBIDDEN_KEYS.has(k.toLowerCase()) && typeof v === "number")
        push(errors, `${path}/${k}`, `禁用键「${k}」带数值 ${v} —— DSL 里出现绝对坐标/尺寸即 bug`);
      if (typeof v === "string" && /-?\d+(\.\d+)?\s*px/.test(v))
        push(errors, `${path}/${k}`, `字符串含像素值：${JSON.stringify(v)}`);
      scanCoordinates(v, `${path}/${k}`, errors);
    }
  }
}

/* ------------------------------------------------------------------ */
/* catalog 解析与计数                                                   */
/* ------------------------------------------------------------------ */

function catalogNames(mdPath) {
  const text = readFileSync(mdPath, "utf8").split("\n");
  let inList = false;
  let pastHeader = false;
  const names = [];
  for (const line of text) {
    if (/^##\s+清单/.test(line)) { inList = true; continue; }
    if (inList && /^##\s/.test(line)) break;
    if (!inList) continue;
    if (!pastHeader) {
      // 跳过表头分隔行（|:---|:---|）
      if (/^\|[\s:|-]+\|?\s*$/.test(line)) pastHeader = true;
      continue;
    }
    const m = line.match(/^\|\s*`([a-z0-9_]+)`\s*\|/);
    if (m) names.push(m[1]);
  }
  return names;
}

function jsonPointer(root, pointer) {
  return pointer.split("/").filter(Boolean).reduce((n, p) => n[p], root);
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

const errors = []; // {file, path, message}
const fail = (file, path, message) => errors.push({ file, path, message });

function loadJson(file) {
  const abs = join(ROOT, file);
  if (!existsSync(abs)) {
    fail(file, "/", "文件不存在");
    return null;
  }
  try {
    return JSON.parse(readFileSync(abs, "utf8"));
  } catch (e) {
    fail(file, "/", `JSON 解析失败：${e.message}`);
    return null;
  }
}

let sceneSchema;
let timelineSchema;
try {
  sceneSchema = JSON.parse(readFileSync(SCENE_SCHEMA, "utf8"));
  timelineSchema = JSON.parse(readFileSync(TIMELINE_SCHEMA, "utf8"));
} catch (e) {
  console.error(`✗ 无法读取 Schema：${e.message}`);
  process.exit(1);
}

/* --- A. 三份 catalog 与 Schema 枚举同步、计数上限 --- */

const LIMITS = { entity: 12, primitive: 10, action: 12 };
const enumPaths = {
  entity: { file: relative(ROOT, SCENE_SCHEMA), pointer: "/$defs/entity/properties/type/enum" },
  primitive: { file: relative(ROOT, SCENE_SCHEMA), pointer: "/$defs/relation/properties/primitive/enum" },
  action: { file: relative(ROOT, TIMELINE_SCHEMA), pointer: "/$defs/action/enum" },
};

for (const kind of Object.keys(CATALOGS)) {
  const file = relative(ROOT, CATALOGS[kind]);
  if (!existsSync(CATALOGS[kind])) { fail(file, "/", "catalog 缺失"); continue; }
  const names = catalogNames(CATALOGS[kind]);
  if (names.length > LIMITS[kind])
    fail(file, "/", `${kind} 数 ${names.length} > 上限 ${LIMITS[kind]}`);
  if (names.length === 0)
    fail(file, "/", `未在「## 清单」解析到 ${kind} 条目`);

  const { file: schemaFile, pointer } = enumPaths[kind];
  const enumList = jsonPointer(kind === "action" ? timelineSchema : sceneSchema, pointer);
  const missing = names.filter((n) => !enumList.includes(n));
  const extra = enumList.filter((n) => !names.includes(n));
  if (missing.length) fail(schemaFile, pointer, `Schema 枚举缺 ${kind}：${missing.join(", ")}`);
  if (extra.length) fail(file, "/", `catalog 缺 ${kind}：${extra.join(", ")}`);
}

/* --- B. 逐个基准场景 --- */

let passed = 0;

for (const bench of BENCHES) {
  const sceneFile = `demos/${bench}/scene.json`;
  const timelineFile = `demos/${bench}/timeline.json`;
  const before = errors.length;

  const scene = loadJson(sceneFile);
  const timeline = loadJson(timelineFile);

  if (scene) {
    const se = [];
    validate(sceneSchema, scene, sceneSchema, "", se);
    se.forEach((e) => fail(sceneFile, e.path, e.message));
    const coords = [];
    scanCoordinates(scene, "", coords);
    coords.forEach((e) => fail(sceneFile, e.path, e.message));
  }

  if (timeline) {
    const te = [];
    validate(timelineSchema, timeline, timelineSchema, "", te);
    te.forEach((e) => fail(timelineFile, e.path, e.message));
    const coords = [];
    scanCoordinates(timeline, "", coords);
    coords.forEach((e) => fail(timelineFile, e.path, e.message));
  }

  /* 语义检查（只有在 JSON 解析成功时做） */
  if (scene && timeline) {
    const entities = Array.isArray(scene.entities) ? scene.entities : [];
    if (entities.length > 24)
      fail(sceneFile, "/entities", `实体数 ${entities.length} > 24`);

    const ids = new Set();
    for (let i = 0; i < entities.length; i++) {
      const id = entities[i].id;
      if (ids.has(id)) fail(sceneFile, `/entities/${i}/id`, `实体 id 重复：「${id}」`);
      ids.add(id);
    }

    const regions = new Set(Object.keys(scene.regions || {}));
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (e.region && !regions.has(e.region))
        fail(sceneFile, `/entities/${i}/region`, `引用了未定义的区域「${e.region}」`);
      if (e.type === "group") {
        (e.content.children || []).forEach((c, j) => {
          if (!ids.has(c)) fail(sceneFile, `/entities/${i}/content/children/${j}`, `child 悬空引用「${c}」`);
        });
      }
    }

    const tags = new Set();
    entities.forEach((e) => (e.tags || []).forEach((t) => tags.add(t)));

    const rels = Array.isArray(scene.relations) ? scene.relations : [];
    const usedPrimitives = new Set();
    for (let i = 0; i < rels.length; i++) {
      const r = rels[i];
      usedPrimitives.add(r.primitive);
      const refs = [
        ["subject", r.subject], ["target", r.target],
      ];
      for (const [key, val] of refs) {
        if (val !== undefined && !ids.has(val))
          fail(sceneFile, `/relations/${i}/${key}`, `悬空引用「${val}」`);
      }
      (r.subjects || []).forEach((s, j) => {
        if (!ids.has(s)) fail(sceneFile, `/relations/${i}/subjects/${j}`, `悬空引用「${s}」`);
      });
      ((r.params && r.params.anchors) || []).forEach((a, j) => {
        if (!ids.has(a)) fail(sceneFile, `/relations/${i}/params/anchors/${j}`, `悬空引用「${a}」`);
      });
      if (r.region && !regions.has(r.region))
        fail(sceneFile, `/relations/${i}/region`, `引用了未定义的区域「${r.region}」`);
    }
    if (usedPrimitives.size > 10)
      fail(sceneFile, "/relations", `用到的原语 ${usedPrimitives.size} 种 > 10`);

    /* 时间轴语义 */
    const duration = timeline.duration;
    const tracks = Array.isArray(timeline.tracks) ? timeline.tracks : [];
    const usedActions = new Set();
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      const p = `/tracks/${i}`;
      if (!t.subject && !t.tags)
        fail(timelineFile, p, "轨道既无 subject 也无 tags");
      if (t.subject) {
        if (!ids.has(t.subject)) fail(timelineFile, `${p}/subject`, `悬空引用「${t.subject}」`);
        if (t.property && !ids.has(t.subject)) { /* 已覆盖 */ }
      }
      if (t.tags && !t.tags.some((x) => tags.has(x)))
        fail(timelineFile, `${p}/tags`, `tags ${JSON.stringify(t.tags)} 未命中任何实体`);
      if (t.action) usedActions.add(t.action);

      const reps = 1 + (t.repeat || 0);
      const end = (t.start || 0) + reps * (t.duration || 0) + (t.delay || 0) * (reps - 1);
      if (end > duration + 1e-9)
        fail(timelineFile, p, `轨道结束 ${end.toFixed(2)}s 超出时长 ${duration}s`);

      if (Array.isArray(t.keys)) {
        let prev = -Infinity;
        t.keys.forEach((k, j) => {
          if (k.t < prev) fail(timelineFile, `${p}/keys/${j}/t`, `关键帧 t 非单调：${k.t} < ${prev}`);
          prev = k.t;
        });
      }
    }
    if (usedActions.size > 12)
      fail(timelineFile, "/tracks", `用到的动作 ${usedActions.size} 种 > 12`);

    if (usedActions.size === 0)
      fail(timelineFile, "/tracks", "没有任何动作轨道");
  }

  if (errors.length === before) {
    passed++;
    console.log(`  ✓ ${bench}`);
  } else {
    console.log(`  ✗ ${bench}`);
  }
}

/* ------------------------------------------------------------------ */
/* 结果                                                                */
/* ------------------------------------------------------------------ */

if (errors.length > 0) {
  console.log("");
  for (const e of errors) {
    console.log(`  ${e.file} ${e.path}: ${e.message}`);
  }
  console.log(`\nFAIL ${passed}/${BENCHES.length} · ${errors.length} 个问题`);
  process.exit(1);
}

console.log(`OK ${passed}/${BENCHES.length}`);
process.exit(0);
