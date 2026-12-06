// JSON Patch（RFC 6902 / RFC 6901）—— 零依赖实现。
//
// [ADR-0015] 迭代时只发**增量补丁**，不重写全量 DSL（design.md §5.3）。
// 只有"补丁应用后重编译 == 改写全量 DSL 后重编译"可证，增量才敢用。
// 本文件提供两半：① 生成（jsonPatch）② 应用（applyPatch），
// 等价性证明在 `equivalent()` 与 `scripts/diff-verify.mjs`。

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const kind = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
const clone = (v) => structuredClone(v);

export const deepEqual = (a, b) => {
  if (a === b) return true;
  const t = kind(a);
  if (t !== kind(b)) return false;
  if (t === "array") return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (t === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return Number.isNaN(a) && Number.isNaN(b);
};

const esc = (s) => String(s).replace(/~/g, "~0").replace(/\//g, "~1");
const unesc = (s) => String(s).replace(/~1/g, "/").replace(/~0/g, "~");
const ptr = (path, key) => `${path}/${esc(key)}`;

/** 生成把 a 变成 b 的 JSON Patch（确定性：对象键按 a→b 的稳定顺序遍历） */
export function jsonPatch(a, b) {
  const ops = [];
  diffValue(a, b, "", ops);
  return ops;
}

function diffValue(a, b, path, ops) {
  if (deepEqual(a, b)) return;
  const ta = kind(a);
  const tb = kind(b);
  if (ta === "object" && tb === "object") {
    for (const k of Object.keys(a)) if (!Object.hasOwn(b, k)) ops.push({ op: "remove", path: ptr(path, k) });
    for (const k of Object.keys(b)) {
      if (!Object.hasOwn(a, k)) ops.push({ op: "add", path: ptr(path, k), value: clone(b[k]) });
      else diffValue(a[k], b[k], ptr(path, k), ops);
    }
    return;
  }
  if (ta === "array" && tb === "array") {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) diffValue(a[i], b[i], ptr(path, String(i)), ops);
    if (a.length > n) for (let i = a.length - 1; i >= n; i--) ops.push({ op: "remove", path: ptr(path, String(i)) });
    else for (let i = n; i < b.length; i++) ops.push({ op: "add", path: ptr(path, "-"), value: clone(b[i]) });
    return;
  }
  ops.push({ op: "replace", path, value: clone(b) });
}

/** 解析 JSON Pointer 为键序列 */
export function parsePointer(pointer) {
  if (pointer === "") return [];
  if (typeof pointer !== "string" || pointer[0] !== "/") throw new Error(`非法 JSON Pointer：${pointer}`);
  return pointer.slice(1).split("/").map(unesc);
}

/**
 * 应用 JSON Patch（RFC 6902 子集：add / remove / replace / move / copy / test）。
 * 原地修改 `doc` 的深拷贝后返回；失败抛错（含出错的 op 下标）。
 */
export function applyPatch(doc, ops) {
  if (!Array.isArray(ops)) throw new Error("patch 不是数组");
  const root = clone(doc);
  ops.forEach((op, i) => {
    try {
      applyOne(root, op);
    } catch (e) {
      throw new Error(`op[${i}] ${op.op} ${op.path}: ${e.message}`);
    }
  });
  return root;
}

function getParent(root, pointer) {
  const keys = parsePointer(pointer);
  const last = keys.pop();
  let node = root;
  for (const k of keys) {
    if (node === null || node === undefined) throw new Error(`路径不存在`);
    node = node[k];
  }
  return [node, last];
}

function applyOne(root, op) {
  const { op: kindOp, path } = op;
  if (kindOp === "test") {
    const [parent, key] = getParent(root, path);
    if (!deepEqual(parent?.[key], op.value)) throw new Error("test 失败");
    return;
  }
  if (kindOp === "add" || kindOp === "replace") {
    if (path === "") return void Object.assign(root, op.value); // 替换根
    const [parent, key] = getParent(root, path);
    if (Array.isArray(parent)) {
      if (key === "-") return void parent.push(clone(op.value));
      const idx = Number(key);
      if (!Number.isInteger(idx)) throw new Error(`数组下标非法：${key}`);
      if (kindOp === "add") parent.splice(idx, 0, clone(op.value));
      else parent[idx] = clone(op.value);
      return;
    }
    if (!isObj(parent)) throw new Error("父节点不是对象");
    parent[key] = clone(op.value);
    return;
  }
  if (kindOp === "remove") {
    const [parent, key] = getParent(root, path);
    if (Array.isArray(parent)) parent.splice(Number(key), 1);
    else if (isObj(parent)) delete parent[key];
    else throw new Error("父节点不可删");
    return;
  }
  if (kindOp === "move" || kindOp === "copy") {
    if (kindOp === "move") {
      const [p0, k0] = getParent(root, path);
      const val = Array.isArray(p0) ? p0[Number(k0)] : p0?.[k0];
      if (val === undefined) throw new Error("move 源不存在");
      const copy = clone(val);
      applyOne(root, { op: "remove", path });
      applyOne(root, { op: "add", path: op.to, value: copy });
      return;
    }
    const [p0, k0] = getParent(root, path);
    applyOne(root, { op: "add", path: op.to, value: Array.isArray(p0) ? p0[Number(k0)] : p0?.[k0] });
    return;
  }
  throw new Error(`不支持的 op：${kindOp}`);
}

/* ------------------------------------------------------------------ */
/* 等价性证明                                                          */
/* ------------------------------------------------------------------ */

/** 把补丁改成易读的一行摘要（差异协议通道用，见 channels.mjs） */
export function summarizePatch(ops, maxOps = 6) {
  const head = ops.slice(0, maxOps).map((o) => `${o.op} ${o.path || "/"}`);
  if (ops.length > maxOps) head.push(`+${ops.length - maxOps}`);
  return `${ops.length} ops: ${head.join(", ")}`;
}
