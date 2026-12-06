// 适配层·输入翻译：引擎产物 → 模型能理解的提示。
//
// [ADR-0002] 不让模型学 DSL，而是引擎把 DSL 编译成模型熟悉的自然语言规格。
// 这里只做**只读**的信息提取（scene / timeline / layout / theme），不做任何几何计算。

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] != null).map((k) => [k, obj[k]]));

/** 关系原语 → 一句话（给模型看的"空间说明"，不是约束系统输入） */
function relationPhrase(r) {
  const sub = r.subject ?? (r.subjects ?? []).join("+");
  const tgt = r.target ?? r.region ?? "";
  const params = r.params ? Object.entries(r.params).map(([k, v]) => `${k}=${v}`).join(" ") : "";
  return [r.primitive, `${sub}${tgt ? ` → ${tgt}` : ""}`, params].filter(Boolean).join(" · ");
}

/**
 * 引擎产物 → 紧凑摘要（纯函数，只读入参）。
 * @returns {{title:string, description:string, aspect:string, palette:object,
 *            entities:Array, relations:string[], regions:string[], timeline:object}}
 */
export function digestScene({ scene, timeline, layout, theme }) {
  const entities = (scene?.entities ?? [])
    .filter((e) => !e.hidden)
    .map((e) => ({ id: e.id, type: e.type, text: e.content?.text ?? null, tags: e.tags ?? [] }));
  const tracks = (timeline?.tracks ?? []).map((t) => ({ subject: t.subject, action: t.action, start: t.start, duration: t.duration }));
  return {
    title: scene?.meta?.title ?? "",
    description: scene?.meta?.description ?? "",
    aspect: scene?.canvas?.aspect ?? "16:9",
    regions: Object.keys(scene?.regions ?? {}),
    palette: pick(theme?.colors ?? {}, ["bg", "fg", "primary", "secondary", "accent", "muted"]),
    entities,
    relations: (scene?.relations ?? []).map(relationPhrase),
    timeline: {
      duration: timeline?.duration ?? 0,
      fps: timeline?.fps ?? 0,
      loop: timeline?.loop === true,
      tracks,
    },
    layout: {
      boxes: Object.keys(layout?.boxes ?? {}).length,
      status: layout?.status ?? "unknown",
    },
  };
}

/**
 * 生成对话消息。
 *
 * 关键取舍（ADR-0018）：**只要求模型出"一个精简片段"，不要整页**。
 * 实测 WEBGEN-4B 写整页会不断追加章节、永不闭合 `</html>`；
 * 片段化后 `finish_reason=stop`、119 tok、1.2 s，且标签天然闭合。
 *
 * @returns {{system:string, user:string, digest:object}}
 */
export function toPrompt({ scene, timeline, layout, theme }) {
  const d = digestScene({ scene, timeline, layout, theme });
  const bullets = d.entities.filter((e) => e.text).slice(0, 6).map((e) => `- ${e.text}${e.type !== "text" ? ` (${e.type})` : ""}`);
  const space = d.relations.slice(0, 6).join("\n");
  const palette = Object.entries(d.palette).map(([k, v]) => `${k} ${v}`).join(", ");

  const system = [
    "You generate ONE small HTML fragment for a slide.",
    "Output only HTML. Never output a markdown code fence. Never output prose before or after.",
    "Never output <script>, <link>, <style> or any external URL. Keep everything inline.",
    "Close every tag you open. Keep it under 20 lines.",
  ].join(" ");

  const user = [
    `Slide title: ${d.title || "untitled"}`,
    d.description ? `About: ${d.description}` : "",
    bullets.length ? `Content:\n${bullets.join("\n")}` : "",
    space ? `Layout intent:\n${space}` : "",
    `Palette: ${palette}.`,
    "Write a compact slide block: one <h1> with the title, one short <p> subtitle, and a <ul> listing the content. Use the palette as inline colors. Under 20 lines.",
  ].filter(Boolean).join("\n");

  return { system, user, digest: d };
}
