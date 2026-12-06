// 断言生成器（T-036 / ADR-0023）—— **只读 `scene.json`，绝不读布局结果**。
//
// 与 `demos/*/expected.json` 同一条反作弊原则：断言必须从**声明**推出，
// 不能从"求解器刚好算出来的坐标"反推。否则 VLM 只是在复核布局层的输出，
// 而布局层的 bug 会被当成"图上就该是这样"。
//
// 这里把 DSL 里的关系翻译成**可观测特征之间的比较**：
//   - 文字用**逐字内容**锚定（VLM 能读字）
//   - 形状用**类型 + 唯一性**锚定（同类型有多个时无法区分谁是谁 → 丢弃并计入覆盖率）
// 凡是无法改写成"两个可观测对象之间的序数比较"的断言，一律丢弃并记录原因。
// 这是诚实，不是妥协：覆盖率报告会说出 35 个场景里有多少条 relations 真能验。

const TEXTUAL = new Set(["text", "badge"]);
const SHAPE_KINDS = new Set(["rect", "circle", "polygon", "line", "arrow", "progress", "chart", "badge"]);
/** 能作为"实体锚点"的类型；progress/chart/arrow 的几何 VLM 读不稳，不做锚点 */
const ANCHOR_SHAPES = new Set(["rect", "circle", "polygon", "line"]);

/** 文字归一化：去掉所有空白；VLM 常把全角/半角空格省掉 */
export function normText(s) {
  return String(s ?? "").replace(/\s+/g, "").trim();
}

const hasText = (ent) => TEXTUAL.has(ent.type) && normText(ent.content?.text).length > 0;

/**
 * 生成某实体的可观测锚点。
 * @returns {{by:"text",text:string,id:string}|{by:"kind",kind:string,id:string}|null}
 */
function anchorOf(ent, scene) {
  if (!ent || ent.hidden) return null;
  if (hasText(ent)) return { by: "text", text: normText(ent.content.text), id: ent.id };
  if (!SHAPE_KINDS.has(ent.type)) return null;
  if (!ANCHOR_SHAPES.has(ent.type)) return null;
  const same = scene.entities.filter((e) => e.type === ent.type && !e.hidden);
  if (same.length === 1) return { by: "kind", kind: ent.type, id: ent.id };
  return null; // 同类型多个 → VLM 不知道哪个是 ent.id
}

/** 区域 → 归一化矩形（粗略；`centered`/`inside` 的判定只需要"大致在哪个带里"） */
export function regionRect(region) {
  if (!region) return { x0: 0, y0: 0, x1: 1, y1: 1 };
  const c = Math.max(0.05, Math.min(1, region.coverage ?? 0.5));
  const half = c / 2;
  switch (region.anchor) {
    case "top": return { x0: 0, y0: 0, x1: 1, y1: c };
    case "bottom": return { x0: 0, y0: 1 - c, x1: 1, y1: 1 };
    case "left": return { x0: 0, y0: 0, x1: c, y1: 1 };
    case "right": return { x0: 1 - c, y0: 0, x1: 1, y1: 1 };
    case "top-left": return { x0: 0, y0: 0, x1: 0.5, y1: 0.5 };
    case "top-right": return { x0: 0.5, y0: 0, x1: 1, y1: 0.5 };
    case "bottom-left": return { x0: 0, y0: 0.5, x1: 0.5, y1: 1 };
    case "bottom-right": return { x0: 0.5, y0: 0.5, x1: 1, y1: 1 };
    default: return { x0: 0.5 - half, y0: 0.5 - half, x1: 0.5 + half, y1: 0.5 + half };
  }
}

const DIRS = new Set(["left", "right", "above", "below"]);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 构建断言集。
 * @param {object} scene 场景 JSON
 * @returns {{claims:Array, stats:{relationsTotal:number,verified:number,weak:number,dropped:Array<{id:string,primitive:string,reason:string}>}, byPrimitive:Record<string,{total:number,verified:number,weak:number,dropped:number}>}}
 */
export function buildClaims(scene) {
  const claims = [];
  const byId = new Map((scene.entities ?? []).map((e) => [e.id, e]));
  const stats = { relationsTotal: 0, verified: 0, weak: 0, dropped: [] };
  const byPrimitive = {};
  let n = 0;
  const add = (c) => claims.push({ id: `c-${String(++n).padStart(2, "0")}`, ...c });

  /* ── 固有：每个文字实体都应被逐字读出 ─────────────────────────── */
  for (const ent of scene.entities ?? []) {
    if (!hasText(ent)) continue;
    const t = normText(ent.content.text);
    add({
      kind: "text_present", anchor: { by: "text", text: t, id: ent.id },
      reason: `图上应出现文字「${ent.content.text}」`,
    });
  }

  /* ── 固有：line 的方向（T-029a 的靶心） ─────────────────────────── */
  const lines = (scene.entities ?? []).filter((e) => e.type === "line" && !e.hidden);
  if (lines.length === 1) {
    const ent = lines[0];
    const vertical = ent.content?.orientation === "vertical";
    add({
      kind: "shape_present", anchor: { by: "kind", kind: "line", id: ent.id },
      reason: `图上应有一条${vertical ? "竖" : "横"}线`,
    });
    add({
      kind: "shape_aspect", anchor: { by: "kind", kind: "line", id: ent.id },
      axis: vertical ? "vertical" : "horizontal",
      reason: `这条线应是${vertical ? "竖直的（高远大于宽）" : "水平的（宽远大于高）"}`,
    });
  }

  /* ── 固有：只有 stroke、没有 fill 的形状必须可见（T-029b 的靶心） ── */
  for (const ent of scene.entities ?? []) {
    if (!SHAPE_KINDS.has(ent.type) || ent.hidden) continue;
    if (ent.type === "line" || ent.type === "arrow") continue;
    const fillNone = ent.style?.fill === "none";
    const hasStroke = typeof ent.style?.stroke === "string" && ent.style.stroke !== "none";
    if (!fillNone || !hasStroke) continue;
    const anchor = anchorOf(ent, scene);
    if (!anchor) continue; // 同类型多个 → 不猜
    add({
      kind: "shape_present", anchor,
      reason: `空心${ent.type === "circle" ? "圆环" : "形状"}（fill:none + stroke）应可见`,
    });
  }

  /* ── 关系类 ─────────────────────────────────────────────────────── */
  for (const rel of scene.relations ?? []) {
    stats.relationsTotal += 1;
    const p = rel.primitive;
    const bucket = (byPrimitive[p] ??= { total: 0, verified: 0, weak: 0, dropped: 0 });
    bucket.total += 1;
    let result = null;

    const subj = rel.subject ? byId.get(rel.subject) : null;
    const tgt = rel.target ? byId.get(rel.target) : null;
    const subjects = (rel.subjects ?? []).map((id) => byId.get(id)).filter(Boolean);
    const aS = anchorOf(subj, scene);
    const aT = anchorOf(tgt, scene);
    const name = (e) => (hasText(e) ? `文字「${e.content.text}」` : e.type);

    if (p === "relative_to" && DIRS.has(rel.params?.direction)) {
      if (aS && aT) {
        result = { kind: "relative", a: aS, b: aT, direction: rel.params.direction, reason: `${name(subj)} 应在 ${name(tgt)} 的${{ left: "左", right: "右", above: "上", below: "下" }[rel.params.direction]}侧` };
      }
    } else if (p === "aligned" && rel.params?.edge) {
      const edge = rel.params.edge;
      const centerEdge = edge.startsWith("center_");
      if (aS && aT && (centerEdge || (subj.type === "text" && tgt.type === "text"))) {
        result = { kind: "aligned", a: aS, b: aT, edge, reason: `${name(subj)} 应与 ${name(tgt)} 沿 ${edge} 对齐` };
      }
    } else if (p === "centered") {
      if (rel.region && aS) {
        const r = regionRect(scene.regions?.[rel.region]);
        result = { kind: "centered_region", a: aS, rect: r, axis: rel.params?.axis ?? "both", reason: `${name(subj)} 应在区域 ${rel.region} 内居中` };
      } else if (aS && aT) {
        result = { kind: "centered_on", a: aS, b: aT, axis: rel.params?.axis ?? "both", reason: `${name(subj)} 应与 ${name(tgt)} 中心对齐` };
      }
    } else if (p === "radial" && rel.params?.angle) {
      if (aS && aT) {
        result = { kind: "radial", a: aS, b: aT, angle: rel.params.angle, reason: `${name(subj)} 应在 ${name(tgt)} 的 ${rel.params.angle} 方向` };
      }
    } else if (p === "distributed" && subjects.length >= 2) {
      const anchors = subjects.map((e) => anchorOf(e, scene));
      if (anchors.every(Boolean)) {
        result = { kind: "group_order", anchors, axis: rel.params?.axis ?? "x", reason: `${subjects.map(name).join(" / ")} 应沿 ${rel.params?.axis ?? "x"} 依次排开且间距大致相等` };
      } else if (subjects.every((e) => e.type === subjects[0].type)) {
        // 同类型多形状：不知道谁是谁，但能验"这一组"的个数/共线/等距
        const kind = subjects[0].type;
        const observed = (scene.entities ?? []).filter((e) => e.type === kind && !e.hidden).length;
        if (observed === subjects.length && (kind === "line" || kind === "rect" || kind === "circle" || kind === "badge")) {
          result = { kind: "group_set", shapeKind: kind, count: subjects.length, axis: rel.params?.axis ?? "x", weak: true, reason: `${subjects.length} 个${kind} 应沿 ${rel.params?.axis ?? "x"} 排开且间距大致相等` };
        }
      }
    } else if (p === "inside") {
      if (rel.region) {
        let members = subj?.type === "group" ? (subj.content?.children ?? []).map((id) => byId.get(id)) : [subj];
        members = members.filter(Boolean);
        const anchors = members.map((e) => anchorOf(e, scene));
        if (anchors.length && anchors.every(Boolean)) {
          result = { kind: "inside_region", anchors, rect: regionRect(scene.regions?.[rel.region]), reason: `${members.map(name).join(" / ")} 应位于区域 ${rel.region} 内` };
        }
      } else if (aS && aT) {
        result = { kind: "inside", a: aS, b: aT, reason: `${name(subj)} 应位于 ${name(tgt)} 内部` };
      }
    } else if (p === "sized_like") {
      if (aS && aT) {
        result = { kind: "size_equal", a: aS, b: aT, dimension: rel.params?.dimension ?? "both", reason: `${name(subj)} 与 ${name(tgt)} 应大致等大` };
      }
    }

    if (!result) {
      bucket.dropped += 1;
      stats.dropped.push({ id: rel.id, primitive: p, reason: dropReason(rel, subj, tgt, subjects, scene) });
      continue;
    }
    if (result.weak) bucket.weak += 1; else bucket.verified += 1;
    stats.verified += result.weak ? 0 : 1;
    stats.weak += result.weak ? 1 : 0;
    add(result);
  }

  return { claims, stats, byPrimitive };
}

/** 无法转成可观测断言的原因（给覆盖率报告看） */
function dropReason(rel, subj, tgt, subjects, scene) {
  const p = rel.primitive;
  if (p === "relative_to" && !DIRS.has(rel.params?.direction)) return "方向取值不在可观测集合（left/right/above/below）";
  if (["relative_to", "aligned", "radial", "centered", "inside", "sized_like"].includes(p)) {
    const ents = [subj, tgt, ...subjects].filter(Boolean);
    const opaque = ents.filter((e) => !anchorOf(e, scene) && !(e.type === "group"));
    if (opaque.length) {
      const kinds = [...new Set(opaque.map((e) => e.type))];
      if (kinds.some((k) => ["arrow", "progress", "chart", "badge"].includes(k))) return `实体类型 ${kinds.join("/")} 的几何 VLM 读不稳，无法锚定`;
      return `同类型实体不止一个（${kinds.join("/")}），VLM 无法确定是哪一个`;
    }
  }
  if (rel.region && subj?.type === "group") return "group 实体没有可观测几何";
  return "声明不足以推出可观测比较";
}
