#!/usr/bin/env node
// 第 17 道闸门：默认值的**双向**一致性（T-034 / ADR-0024）。
//
// 背景：`badge.tone` 文档写 `accent`、实现是 `muted`，16 道闸门全没抓到 ——
// 因为它们校验"枚举成员"，不校验"缺省值"。本闸门把默认值锁成四条断言：
//
//   A. DEFAULTS 每个叶子 → schema 对应节点必须存在 `default`，且值相等
//      （防：实现有默认、schema 没写 —— tone 那次）
//   B. schema 每个 `default` → DEFAULTS 必须有登记
//      （防：schema 写了默认、实现根本没读 —— 假契约）
//   C. 每个 `default` 都在同节点的 enum 内，或类型匹配（含 $ref / oneOf）
//      （防：写了不存在的枚举值）
//   D. 负向对照（内置）：改一个默认值 / 注入一个未登记的 default，必须判红
//
// 纯本地、零依赖、不联网。接进 `npm run check`。

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { DEFAULTS, DEFAULT_BINDINGS, flattenDefaults } from "../packages/core/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const SCHEMA_FILES = {
  scene: join(ROOT, "docs/schema/scene.schema.json"),
  timeline: join(ROOT, "docs/schema/timeline.schema.json"),
};

const loadSchemas = () =>
  Object.fromEntries(Object.entries(SCHEMA_FILES).map(([k, p]) => [k, JSON.parse(readFileSync(p, "utf8"))]));

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const typeOf = (v) => {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
};

const matchesType = (v, t) => {
  if (t === "number") return typeof v === "number";
  if (t === "integer") return typeof v === "number" && Number.isInteger(v);
  if (t === "object") return v !== null && typeof v === "object" && !Array.isArray(v);
  if (t === "array") return Array.isArray(v);
  return typeOf(v) === t;
};

const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const pointer = (ptr) =>
  ptr
    .split("/")
    .filter(Boolean)
    .map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));

function at(root, ptr) {
  let node = root;
  for (const k of pointer(ptr)) {
    if (node == null || !(k in node)) throw new Error(`指针无法解析：${ptr}（断在 ${k}）`);
    node = node[k];
  }
  return node;
}

/** 值是否满足该节点的约束（enum / const / type / $ref / oneOf / anyOf） */
function valueError(node, value, root, depth = 0) {
  if (!node || typeof node !== "object") return "节点不存在";
  if (depth > 20) return "引用嵌套过深";
  if (node.$ref) {
    if (!node.$ref.startsWith("#")) return `仅支持本地 $ref：${node.$ref}`;
    const err = valueError(at(root, node.$ref.slice(1)), value, root, depth + 1);
    if (err) return err;
  }
  if (Object.hasOwn(node, "const") && !deepEqual(node.const, value)) {
    return `不等于 const ${JSON.stringify(node.const)}`;
  }
  if (Array.isArray(node.enum) && !node.enum.some((x) => deepEqual(x, value))) {
    return `不在 enum [${node.enum.map((x) => JSON.stringify(x)).join(", ")}] 内`;
  }
  for (const key of ["oneOf", "anyOf"]) {
    if (Array.isArray(node[key]) && node[key].length > 0) {
      const ok = node[key].some((s) => valueError(s, value, root, depth + 1) === null);
      if (!ok) return `不满足 ${key} 的任何分支`;
    }
  }
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (!types.some((t) => matchesType(value, t))) {
      return `类型 ${typeOf(value)} 不匹配 ${types.join("|")}`;
    }
  }
  if (
    node.enum === undefined &&
    node.const === undefined &&
    node.type === undefined &&
    node.$ref === undefined &&
    node.oneOf === undefined &&
    node.anyOf === undefined
  ) {
    return "节点没有 enum/const/type/$ref/oneOf，无法校验默认值";
  }
  return null;
}

/** 收集 schema 里所有 `default` 的 JSON 指针与值 */
function collectDefaults(node, ptr, out = []) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => collectDefaults(v, `${ptr}/${i}`, out));
  } else if (node && typeof node === "object") {
    if (Object.hasOwn(node, "default")) out.push({ ptr, value: node.default });
    for (const [k, v] of Object.entries(node)) {
      if (k === "default") continue;
      collectDefaults(v, `${ptr}/${k}`, out);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 四条断言                                                            */
/* ------------------------------------------------------------------ */

function evaluate({ defaults, bindings, schemas }) {
  const failures = [];
  const flat = flattenDefaults(defaults);

  for (const leaf of Object.keys(flat)) {
    if (!bindings[leaf]) failures.push(`A: DEFAULTS.${leaf} 没有登记 schema 位置`);
  }
  for (const leaf of Object.keys(bindings)) {
    if (!(leaf in flat)) failures.push(`A: DEFAULT_BINDINGS.${leaf} 在 DEFAULTS 里不存在`);
  }

  const bound = new Set();
  for (const [leaf, refs] of Object.entries(bindings)) {
    if (!(leaf in flat)) continue;
    for (const [file, ptr] of refs) {
      const key = `${file}:${ptr}`;
      if (bound.has(key)) failures.push(`A: schema 节点被重复绑定 ${key}`);
      bound.add(key);
      let node;
      try {
        node = at(schemas[file], ptr);
      } catch (e) {
        failures.push(`A: ${key} → ${e.message}`);
        continue;
      }
      if (!Object.hasOwn(node, "default")) {
        failures.push(`A: ${key} 缺 default（DEFAULTS.${leaf} = ${JSON.stringify(flat[leaf])}）`);
      } else if (!deepEqual(node.default, flat[leaf])) {
        failures.push(
          `A: ${key} default = ${JSON.stringify(node.default)} ≠ DEFAULTS.${leaf} = ${JSON.stringify(flat[leaf])}`,
        );
      }
    }
  }

  let nodeCount = 0;
  for (const [file, root] of Object.entries(schemas)) {
    for (const found of collectDefaults(root, "")) {
      nodeCount++;
      const key = `${file}:${found.ptr}`;
      if (!bound.has(key)) {
        failures.push(`B: ${key} 有 default = ${JSON.stringify(found.value)}，但 DEFAULTS 没有对应条目`);
      }
      const why = valueError(at(root, found.ptr), found.value, root);
      if (why) failures.push(`C: ${key} default = ${JSON.stringify(found.value)} → ${why}`);
    }
  }

  return { failures, leafCount: Object.keys(flat).length, nodeCount };
}

/* ------------------------------------------------------------------ */
/* 负向对照（证明闸门有牙齿）                                           */
/* ------------------------------------------------------------------ */

function negativeControl(baseline) {
  const results = [];
  const clone = (v) => JSON.parse(JSON.stringify(v));

  {
    // 1. 改一个 DEFAULTS 的值 → A 必须红
    const defaults = clone(DEFAULTS);
    const first = Object.keys(flattenDefaults(defaults))[0];
    const segs = first.split(".");
    let box = defaults;
    for (const k of segs.slice(0, -1)) box = box[k];
    const old = box[segs[segs.length - 1]];
    box[segs[segs.length - 1]] = typeof old === "number" ? old + 1 : `${old}-drift`;
    const r = evaluate({ ...baseline, defaults });
    results.push({ name: "改 DEFAULTS 值", ok: r.failures.some((f) => f.startsWith("A:")) });
  }

  {
    // 2. 改 schema 某个 default → A 必须红
    const schemas = clone(baseline.schemas);
    const [file, ptr] = Object.values(DEFAULT_BINDINGS)[0][0];
    const node = at(schemas[file], ptr);
    node.default = typeof node.default === "number" ? node.default + 1 : `${node.default}-drift`;
    const r = evaluate({ ...baseline, schemas });
    results.push({ name: "改 schema default", ok: r.failures.some((f) => f.startsWith("A:")) });
  }

  {
    // 3. 注入一个未登记的 default → B 必须红
    const schemas = clone(baseline.schemas);
    at(schemas.scene, "/$defs/meta/properties/title").default = "未登记的默认值";
    const r = evaluate({ ...baseline, schemas });
    results.push({ name: "注入未登记 default", ok: r.failures.some((f) => f.startsWith("B:")) });
  }

  {
    // 4. 两边同时改成非法枚举值 → A/B 都过，C 必须红
    const defaults = clone(DEFAULTS);
    const schemas = clone(baseline.schemas);
    defaults.relation.angle = "Q";
    at(schemas.scene, "/$defs/params_radial/properties/angle").default = "Q";
    const r = evaluate({ ...baseline, defaults, schemas });
    results.push({ name: "非法枚举 default", ok: r.failures.some((f) => f.startsWith("C:")) });
  }

  return results;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

const baseline = { defaults: DEFAULTS, bindings: DEFAULT_BINDINGS, schemas: loadSchemas() };
const real = evaluate(baseline);

if (real.failures.length > 0) {
  console.error(`SCHEMA-DEFAULTS FAIL ✗ ${real.failures.length} 条`);
  for (const f of real.failures) console.error(`  ${f}`);
  process.exit(1);
}

const neg = negativeControl(baseline);
const negBad = neg.filter((r) => !r.ok);
if (negBad.length > 0) {
  console.error(`SCHEMA-DEFAULTS FAIL ✗ 负向对照失效 ${negBad.length}/${neg.length}`);
  for (const r of negBad) console.error(`  ${r.name}：改了却仍然判绿`);
  process.exit(1);
}

console.log(
  `SCHEMA-DEFAULTS OK ${real.leafCount}/${real.leafCount} · schema default ${real.nodeCount}/${real.nodeCount} · ` +
    `双向一致 · 负向对照 ${neg.length}/${neg.length}`,
);
