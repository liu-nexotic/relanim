#!/usr/bin/env node
// 布局层硬化项的**可执行证据**（T-007 优先顺序 5/6/7）：
//   ⑤ 安全区钳制：关系原语把实体推出画布时，required 安全区必须守住
//   ⑥ 碰撞分离：相交且无声明关系的实体对必须被推开（不重叠是 required 不变量）
//   ⑦ 拥挤控制：密度超容量时按比例缩放并如实报告（bench-03 之外的独立用例）
//
//   node scripts/layout-hardening.mjs
//   退出码 0 = 全部通过（正常态一行），1 = 有失败（逐条定位）

import { compile, checkTextFit } from "../packages/layout/index.mjs";

const EPS = 1e-3;
const fails = [];
const cases = [];

const box = (res, id) => res.boxes[id];
const withinSafe = (res, id) => {
  const b = box(res, id);
  const s = res.safe_area;
  return b.x >= s.x - EPS && b.y >= s.y - EPS && b.x + b.w <= s.x + s.w + EPS && b.y + b.h <= s.y + s.h + EPS;
};
const overlap = (a, b) => a.x + a.w > b.x + EPS && b.x + b.w > a.x + EPS && a.y + a.h > b.y + EPS && b.y + b.h > a.y + EPS;

/* ⑤ 安全区：5 个条目依次向下排（gap xl），必然把最后一个推出 1080p 画布 */
{
  const entities = [{ id: "t", type: "text", content: { text: "起" }, style: { font_size: "3xl" } }];
  const relations = [];
  for (let i = 1; i <= 5; i++) {
    entities.push({ id: `n${i}`, type: "rect", content: {}, style: {} });
    relations.push({
      id: `r${i}`, primitive: "relative_to", subject: `n${i}`, target: i === 1 ? "t" : `n${i - 1}`,
      strength: "strong", params: { direction: "below", gap: "xl" },
    });
  }
  const scene = {
    version: "0.1", canvas: { aspect: "16:9", safe_area: "md" }, entities, relations,
    checks: [{ id: "c-within", type: "within", subject: "n5" }],
  };
  const res = compile(scene);
  const ok = res.status === "ok" && ["t", "n1", "n2", "n3", "n4", "n5"].every((id) => withinSafe(res, id));
  if (!ok) fails.push(`⑤ 安全区：实体越界 ${JSON.stringify(res.boxes)}`);
  else cases.push(`⑤ 安全区钳制 ✓（把 ${entities.length} 个实体沿 below 链推出画布，全部守住安全区，clamped=${res.diagnostics.clamped.length}）`);
}

/* ⑥ 碰撞分离：两个无任何声明关系、又都被兜底居中拉到画布中心的实体必然重叠 */
{
  const scene = {
    version: "0.1", canvas: { aspect: "16:9" }, regions: {},
    entities: [
      { id: "p", type: "rect", content: {}, style: {} },
      { id: "q", type: "rect", content: {}, style: {} },
    ],
    relations: [],
    checks: [{ id: "c-nooverlap", type: "no_overlap", subjects: ["p", "q"] }],
  };
  const res = compile(scene);
  const bad = overlap(box(res, "p"), box(res, "q"));
  const declared = res.diagnostics.separated.length === 1;
  if (bad || !declared) fails.push(`⑥ 碰撞分离：仍重叠=${bad} 分离记录=${JSON.stringify(res.diagnostics.separated)}`);
  else cases.push(`⑥ 碰撞分离 ✓（分离 ${JSON.stringify(res.diagnostics.separated[0])}，两盒不再相交）`);
}

/* ⑦ 拥挤控制：20 个胶囊塞进 capacity=4 的 row 区域 */
{
  const chips = [];
  const entities = [];
  for (let i = 1; i <= 20; i++) {
    entities.push({ id: `c${i}`, type: "badge", content: { text: `${i}`, tone: "muted" } });
    chips.push(`c${i}`);
  }
  entities.push({ id: "g", type: "group", content: { children: chips } });
  const scene = {
    version: "0.1", canvas: { aspect: "16:9", safe_area: "sm" },
    regions: { strip: { anchor: "bottom", coverage: 0.12, capacity: 4, pad: "sm", flow: "row" } },
    entities,
    relations: [
      { id: "r-in", primitive: "inside", subject: "g", region: "strip", strength: "strong", params: { margin: "xs" } },
      { id: "r-dist", primitive: "distributed", subjects: chips, strength: "strong", params: { axis: "x", mode: "even", gap: "xs" } },
    ],
    checks: [{ id: "c-gap", type: "min_gap", subjects: chips, min: 4 }, { id: "c-density", type: "density", region: "strip", max: 4 }],
  };
  const res = compile(scene);
  const rep = res.diagnostics.crowding[0];
  const gapOk = res.diagnostics.checks.find((c) => c.id === "c-gap")?.ok === true;
  const sorted = chips.map((id) => box(res, id)).every((b, i, arr) => i === 0 || b.x >= arr[i - 1].x - EPS);
  if (!rep || rep.policy !== "scale" || rep.assigned !== 20 || !gapOk || !sorted) {
    fails.push(`⑦ 拥挤控制：报告=${JSON.stringify(rep)} 间隙检查=${gapOk} 顺序保持=${sorted}`);
  } else {
    cases.push(`⑦ 拥挤控制 ✓（${rep.assigned}>${rep.capacity} → ${rep.policy} ×${rep.factor}，fits=${rep.fits}，顺序与最小间隙均保持）`);
  }
}

/* ⑦b 极端拥挤：64 个胶囊（触发缩放下限） */
{
  const chips = [];
  const entities = [];
  for (let i = 1; i <= 64; i++) {
    entities.push({ id: `d${i}`, type: "badge", content: { text: "x", tone: "muted" } });
    chips.push(`d${i}`);
  }
  entities.push({ id: "g", type: "group", content: { children: chips } });
  const scene = {
    version: "0.1", canvas: { aspect: "16:9", safe_area: "sm" },
    regions: { strip: { anchor: "bottom", coverage: 0.12, capacity: 4, pad: "sm", flow: "row" } },
    entities,
    relations: [
      { id: "r-in", primitive: "inside", subject: "g", region: "strip", strength: "strong", params: { margin: "xs" } },
      { id: "r-dist", primitive: "distributed", subjects: chips, strength: "strong", params: { axis: "x", mode: "even", gap: "xs" } },
    ],
  };
  const res = compile(scene);
  const rep = res.diagnostics.crowding[0];
  if (!rep || rep.factor !== 0.25) fails.push(`⑦b 缩放下限：报告=${JSON.stringify(rep)}（期望保底 ×0.25）`);
  else cases.push(`⑦b 缩放下限 ✓（64>4 → 保底 ×0.25，fits=${rep.fits}，容量退化已如实上报）`);
}

/* ⑧ 底部字幕安全区（safe_area_bottom）与文字溢出检测（checkTextFit） */
{
  const scene = {
    version: "0.1",
    canvas: { aspect: "16:9", safe_area: "md", safe_area_bottom: 130 },
    entities: [
      { id: "a", type: "rect" },
      { id: "b", type: "badge", content: { text: "Bottom" } },
    ],
    relations: [
      { id: "r0", primitive: "centered", subject: "a", region: "canvas", params: { axis: "x" } },
      { id: "r1", primitive: "relative_to", subject: "b", target: "a", params: { direction: "below", gap: 600 } },
    ],
  };
  const res = compile(scene);
  const b = box(res, "b");
  const fitOk = checkTextFit(scene, res, { subtitleSafeBottom: 130 });
  if (b.y + b.h > 1080 - 130 + EPS || !fitOk.ok) {
    fails.push(`⑧ 字幕安全区：bottom=${b.y + b.h} fit=${JSON.stringify(fitOk)}`);
  } else {
    cases.push(`⑧ 字幕安全区 + checkTextFit ✓（bottom=${Math.round(b.y + b.h)} <= 950）`);
  }
}

if (fails.length) {
  console.log(`HARDENING FAIL ${cases.length}/${cases.length + fails.length}`);
  for (const f of fails) console.log(`  ${f}`);
  process.exit(1);
}
console.log(`HARDENING OK ${cases.length}/${cases.length}`);
for (const c of cases) console.log(`  ${c}`);
process.exit(0);
