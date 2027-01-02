// 「编译诊断」通道（design.md §5.1）—— DSL 语法/类型错误。
//
// 正常态 ≤10 tok（`ok`）；异常态 ≤150 tok，且**每条都必须能定位到实体**。
// 与 `scripts/verify-dsl.mjs` 的区别（HANDOFF §2 的关键区分）：
//   · verify-dsl.mjs 面向**开发者/CI**，可以啰嗦（是回归闸门）；
//   · 本通道面向**模型**，沉默即正确，异常才说话。
// 二者共用同一份 Schema（`docs/schema/*.json`，只读），不各写一套枚举。
//
// [ADR-0014] 编译诊断 = 语法/类型层；几何归「布局快照」，语义归「时间轴审计」。

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

import { EASING_NAMES } from "../../timeline/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

// 与 `scripts/verify-dsl.mjs` 的 FORBIDDEN_KEYS 保持一致（AGENTS.md §2.3）。
// 那是脚本内的常量、不可 import；如改动请两边同步。
const FORBIDDEN_KEYS = new Set([
  "x", "y", "w", "h", "px", "width", "height",
  "left", "top", "right", "bottom", "position", "inset",
  "translate", "coord", "offsetx", "offsety", "dpi",
]);

let CACHE = null;
function enums() {
  if (CACHE) return CACHE;
  const scene = JSON.parse(readFileSync(join(ROOT, "docs/schema/scene.schema.json"), "utf8"));
  const timeline = JSON.parse(readFileSync(join(ROOT, "docs/schema/timeline.schema.json"), "utf8"));
  CACHE = {
    entityTypes: new Set(scene.$defs.entity.properties.type.enum),
    primitives: new Set(scene.$defs.relation.properties.primitive.enum),
    actions: new Set(timeline.$defs.action.enum),
    easings: new Set(EASING_NAMES),
  };
  return CACHE;
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * 收集 DSL 语法/类型错误。每条 finding 形如 `entity：原因`（可定位到实体 id）。
 * @returns {Array<{where:string, id:string|null, why:string}>}
 */
export function diagnoseDsl(scene, timeline) {
  const E = enums();
  const out = [];
  const push = (where, id, why) => out.push({ where, id: id ?? null, why });

  const entities = Array.isArray(scene?.entities) ? scene.entities : null;
  // 先把所有 id 收齐，再校验引用 —— 避免"前向引用"被误判成悬空。
  const ids = new Set((entities ?? []).filter(isObj).map((e) => e.id).filter((id) => typeof id === "string"));
  if (!isObj(scene)) {
    push("scene", null, "不是对象");
  } else {
    if (!entities) push("scene/entities", null, "缺失或不是数组");
    const regions = new Set(Object.keys(scene.regions ?? {}));
    const seen = new Map();
    (entities ?? []).forEach((e, i) => {
      const p = `entities[${i}]`;
      if (!isObj(e)) return push(p, null, "不是对象");
      if (typeof e.id !== "string" || !e.id) return push(p, null, "缺少 id");
      if (seen.has(e.id)) return push(p, e.id, `id 与 ${seen.get(e.id)} 重复`);
      seen.set(e.id, p);
      if (typeof e.type !== "string") push(p, e.id, "缺少 type");
      else if (!E.entityTypes.has(e.type)) push(`${p}/type`, e.id, `未知实体类型「${e.type}」`);
      if (e.region !== undefined && !regions.has(e.region)) push(`${p}/region`, e.id, `区域「${e.region}」未定义`);
      if (e.type === "group") {
        (e.content?.children ?? []).forEach((c, j) => {
          if (!ids.has(c)) push(`${p}/children[${j}]`, e.id, `子实体「${c}」悬空`);
        });
      }
    });
    (scene.relations ?? []).forEach((r, i) => {
      const p = `relations[${i}]`;
      if (!isObj(r)) return push(p, null, "不是对象");
      const rid = r.id ?? `#${i}`;
      // [ADR-0014] 诊断一律点名**实体**（模型据此定位），关系 id 只作附注。
      const label = typeof r.subject === "string"
        ? r.subject
        : Array.isArray(r.subjects) && r.subjects.length
          ? r.subjects.join("/")
          : (r.target ?? rid);
      const tag = (why) => `${why}（${rid}）`;
      if (typeof r.primitive !== "string") push(`${p}/primitive`, label, tag("缺少 primitive"));
      else if (!E.primitives.has(r.primitive)) push(`${p}/primitive`, label, tag(`未知原语「${r.primitive}」`));
      const refs = [["subject", r.subject], ["target", r.target]];
      for (const [k, v] of refs) if (v !== undefined && !ids.has(v)) push(`${p}/${k}`, label, tag(`引用「${v}」悬空`));
      (r.subjects ?? []).forEach((s, j) => { if (!ids.has(s)) push(`${p}/subjects[${j}]`, label, tag(`引用「${s}」悬空`)); });
      if (r.region !== undefined && !regions.has(r.region)) push(`${p}/region`, label, tag(`区域「${r.region}」未定义`));
      if (r.primitive === "connects" && isObj(r.params)) {
        const ALLOW = new Set(["from", "to", "via"]);
        for (const k of Object.keys(r.params)) {
          if (!ALLOW.has(k)) {
            const hint = k === "label" ? "（请写在 subject 实体的 content.label）" : "";
            push(`${p}/params/${k}`, label, tag(`connects.params 未知字段「${k}」${hint}`));
          }
        }
      }
    });
    // 零绝对坐标：只把**数值型**禁用键当坐标（字符串 "top" 不算，见 verify-dsl.mjs）
    scanCoords(scene, "scene", push);
  }

  // --- timeline ---------------------------------------------------
  if (!isObj(timeline)) {
    push("timeline", null, "不是对象");
  } else {
    const dur = timeline.duration;
    if (typeof dur !== "number" || !(dur > 0)) push("timeline/duration", null, "必须为正数");
    const tracks = Array.isArray(timeline.tracks) ? timeline.tracks : null;
    if (!tracks) push("timeline/tracks", null, "缺失或不是数组");
    (tracks ?? []).forEach((t, i) => {
      const p = `tracks[${i}]`;
      if (!isObj(t)) return push(p, null, "不是对象");
      const label = typeof t.subject === "string"
        ? t.subject
        : Array.isArray(t.tags) && t.tags.length ? `[${t.tags.join(",")}]` : (t.id ?? `#${i}`);
      const hasSub = typeof t.subject === "string";
      const hasTags = Array.isArray(t.tags) && t.tags.length > 0;
      if (!hasSub && !hasTags) push(p, label, "既无 subject 也无 tags");
      if (hasSub && entities && !ids.has(t.subject)) push(`${p}/subject`, t.subject, "引用实体不存在");
      if (t.property === undefined) {
        if (typeof t.action !== "string") push(`${p}/action`, label, "缺少 action");
        else if (!E.actions.has(t.action)) push(`${p}/action`, label, `未知动作「${t.action}」`);
      }
      if (typeof t.easing === "string" && !E.easings.has(t.easing)) push(`${p}/easing`, label, `未知缓动「${t.easing}」`);
      if (typeof dur === "number" && dur > 0) {
        const reps = 1 + (Number.isInteger(t.repeat) ? t.repeat : 0);
        const end = (t.start || 0) + reps * (t.duration || 0) + (t.delay || 0) * (reps - 1);
        if (end > dur + 1e-9) push(p, label, `结束 ${end.toFixed(2)}s 超出时长 ${dur}s`);
      }
      if (Array.isArray(t.keys)) {
        let prev = -Infinity;
        t.keys.forEach((k, j) => {
          if (typeof k?.t === "number") {
            if (k.t < prev) push(`${p}/keys[${j}]`, label, `关键帧 t 非单调：${k.t} < ${prev}`);
            prev = k.t;
          }
        });
      }
    });
  }
  return out;
}

function scanCoords(node, path, push) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => scanCoords(v, `${path}[${i}]`, push));
    return;
  }
  if (!isObj(node)) return;
  for (const [k, v] of Object.entries(node)) {
    if (FORBIDDEN_KEYS.has(k.toLowerCase()) && typeof v === "number") {
      push(`${path}/${k}`, nearestId(node), `禁用键「${k}」带数值 ${v} —— DSL 里出现绝对坐标即 bug`);
    }
    scanCoords(v, `${path}/${k}`, push);
  }
}

const nearestId = (node) => (typeof node?.id === "string" ? node.id : null);

/** 编译诊断通道：正常态 `ok`（1 tok），异常态逐条点名实体，硬上限 150 tok。 */
export function compileChannel(scene, timeline) {
  const findings = diagnoseDsl(scene, timeline);
  if (findings.length === 0) return { id: "compile", ok: true, findings, text: "ok" };
  const lines = findings.map((f) => `${f.where}${f.id ? `[${f.id}]` : ""}: ${f.why}`);
  return { id: "compile", ok: false, findings, text: lines.join("\n") };
}
