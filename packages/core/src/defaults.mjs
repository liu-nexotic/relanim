// [ADR-0024] 默认值的**单一事实源**。
//
// 只收「合法 DSL 省略该键、引擎用一个常量替他决定」的条目。
// 不收（理由见 ADR-0024 §3 与 docs/research/2026-12-06-defaults-inventory.md §3）：
//   · 防御性兜底：schema 标为必填，实现仍容忍省略（如 canvas.aspect=16:9）
//   · 动态派生：没有单一常数（如 region.capacity=实体数、style.fill 按 type 决定）
//   · 缺省 = 没有约束（如 distributed.gap）
//   · 实现内部常数（DSL 不可表达）—— 注意 morph.from/to 自 ADR-0025 起已进 DSL，不再是内部常数
//
// 本文件零依赖：布局 / 渲染 / 时间轴三层都可以 import，不会形成环。
// 改这里的任何一个值，都必须同步 docs/schema 的 default —— `scripts/schema-defaults.mjs`
// 会双向判红（实现有、schema 没写 → A；schema 有、实现不读 → B）。

export const DEFAULTS = {
  canvas: {
    background: "bg", // 主题自己的 bg token
    safeArea: "md", // 16px
  },
  region: {
    coverage: 1, // 区域盒 = 整幅画布
    pad: "md", // 16px
  },
  relation: {
    strength: "strong",
    gap: "md", // relative_to.gap
    margin: "sm", // inside.margin
    axis: "both", // centered.axis
    edge: "center_x", // aligned.edge
    offset: 0, // aligned.offset
    modeEven: "even", // distributed.mode
    modeAny: "any", // overlaps.mode
    minOverlap: 0, // overlaps.min_overlap；0 = 相切即满足（ADR-0010 §2 / ADR-0025 §2.1）
    dimension: "both", // sized_like.dimension
    scale: 1, // sized_like.scale
    angle: "E", // radial.angle
    via: "elbow", // connects.via；elbow = 折线走线，straight = 直线
  },
  style: {
    fontSize: "md", // 22px（1080p 基准，ADR-0034）
    weight: "regular", // 400
    align: "left",
    valign: "middle",
    variant: "solid",
    color: "fg",
    radius: "none", // 0px；full 才是胶囊
    elevation: "none",
    opacity: 1,
  },
  content: {
    tone: "muted", // badge.tone（T-033 的事故点）
    fit: "cover", // image.fit
  },
  timeline: {
    fps: 60,
    loop: false,
    delay: 0,
    repeat: 0,
    // 动作 → 缺省缓动（references/action-catalog.md 的清单表）
    easing: {
      enter: "ease_out_cubic",
      exit: "ease_in_cubic",
      fade: "ease_in_out_quad",
      move: "ease_in_out_cubic",
      scale: "ease_out_back",
      rotate: "ease_in_out_cubic",
      color: "ease_in_out_quad",
      emphasize: "ease_out_back",
      morph: "ease_in_out_cubic",
      draw: "ease_out_quad",
      typewrite: "linear",
    },
    keyframeEasing: "linear",
    enterFrom: "fade",
    enterDistance: "lg",
    exitTo: "fade",
    exitDistance: "lg",
    fadeFrom: 0,
    fadeTo: 1,
    moveGap: "md",
    scaleFrom: 1,
    scaleTo: 1,
    rotateFrom: 0,
    colorFrom: "muted",
    colorTo: "accent",
    emphasizeKind: "pulse",
    morphFrom: 0, // morph 圆角插值起点（0 = 实体自声明圆角）
    morphTo: 1, // morph 圆角插值终点（1 = 胶囊）
    drawFrom: 0,
    drawTo: 1,
    typewriteFrom: 0,
    typewriteTo: 1,
  },
};

/**
 * DEFAULTS 的叶子路径 → schema 中承载 `default` 的节点指针。
 *
 * 为什么需要它：`DEFAULTS` 是给代码读的树，schema 是给作者看的镜像。
 * 两边必须能**一一对上**，否则 A/B 两条断言没有共同的坐标系。
 * 值与路径同时变化会被 `scripts/schema-defaults.mjs` 抓住：
 *   A. DEFAULTS 有、schema 没写/值不等 → 红
 *   B. schema 有、DEFAULTS 没登记/实现不读 → 红
 *
 * 一个叶子可以对应多个 schema 节点（动作轨与关键帧轨的 delay/repeat 同值）。
 */
export const DEFAULT_BINDINGS = {
  "canvas.background": [["scene", "/$defs/canvas/properties/background"]],
  "canvas.safeArea": [["scene", "/$defs/canvas/properties/safe_area"]],

  "region.coverage": [["scene", "/$defs/region/properties/coverage"]],
  "region.pad": [["scene", "/$defs/region/properties/pad"]],

  "relation.strength": [["scene", "/$defs/relation/properties/strength"]],
  "relation.gap": [["scene", "/$defs/params_relative_to/properties/gap"]],
  "relation.margin": [["scene", "/$defs/params_inside/properties/margin"]],
  "relation.axis": [["scene", "/$defs/params_centered/properties/axis"]],
  "relation.edge": [["scene", "/$defs/params_aligned/properties/edge"]],
  "relation.offset": [["scene", "/$defs/params_aligned/properties/offset"]],
  "relation.modeEven": [["scene", "/$defs/params_distributed/properties/mode"]],
  "relation.modeAny": [["scene", "/$defs/params_overlaps/properties/mode"]],
  "relation.minOverlap": [["scene", "/$defs/params_overlaps/properties/min_overlap"]],
  "relation.dimension": [["scene", "/$defs/params_sized_like/properties/dimension"]],
  "relation.scale": [["scene", "/$defs/params_sized_like/properties/scale"]],
  "relation.angle": [["scene", "/$defs/params_radial/properties/angle"]],
  "relation.via": [["scene", "/$defs/params_connects/properties/via"]],

  "style.fontSize": [["scene", "/$defs/style/properties/font_size"]],
  "style.weight": [["scene", "/$defs/style/properties/weight"]],
  "style.align": [["scene", "/$defs/style/properties/align"]],
  "style.valign": [["scene", "/$defs/style/properties/valign"]],
  "style.variant": [["scene", "/$defs/style/properties/variant"]],
  "style.color": [["scene", "/$defs/style/properties/color"]],
  "style.radius": [["scene", "/$defs/style/properties/radius"]],
  "style.elevation": [["scene", "/$defs/style/properties/elevation"]],
  "style.opacity": [["scene", "/$defs/style/properties/opacity"]],

  "content.tone": [["scene", "/$defs/content_badge/properties/tone"]],
  "content.fit": [["scene", "/$defs/content_image/properties/fit"]],

  "timeline.fps": [["timeline", "/properties/fps"]],
  "timeline.loop": [["timeline", "/properties/loop"]],
  "timeline.delay": [
    ["timeline", "/$defs/actionTrack/properties/delay"],
    ["timeline", "/$defs/keyframeTrack/properties/delay"],
  ],
  "timeline.repeat": [
    ["timeline", "/$defs/actionTrack/properties/repeat"],
    ["timeline", "/$defs/keyframeTrack/properties/repeat"],
  ],

  "timeline.easing.enter": [["timeline", "/$defs/actionTrack/allOf/0/then/properties/easing"]],
  "timeline.easing.exit": [["timeline", "/$defs/actionTrack/allOf/1/then/properties/easing"]],
  "timeline.easing.fade": [["timeline", "/$defs/actionTrack/allOf/2/then/properties/easing"]],
  "timeline.easing.move": [["timeline", "/$defs/actionTrack/allOf/3/then/properties/easing"]],
  "timeline.easing.scale": [["timeline", "/$defs/actionTrack/allOf/4/then/properties/easing"]],
  "timeline.easing.rotate": [["timeline", "/$defs/actionTrack/allOf/5/then/properties/easing"]],
  "timeline.easing.color": [["timeline", "/$defs/actionTrack/allOf/6/then/properties/easing"]],
  "timeline.easing.emphasize": [["timeline", "/$defs/actionTrack/allOf/7/then/properties/easing"]],
  "timeline.easing.morph": [["timeline", "/$defs/actionTrack/allOf/8/then/properties/easing"]],
  "timeline.easing.draw": [["timeline", "/$defs/actionTrack/allOf/9/then/properties/easing"]],
  "timeline.easing.typewrite": [["timeline", "/$defs/actionTrack/allOf/10/then/properties/easing"]],
  "timeline.keyframeEasing": [["timeline", "/$defs/keyframeTrack/properties/easing"]],

  "timeline.enterFrom": [["timeline", "/$defs/params_enter/properties/from"]],
  "timeline.enterDistance": [["timeline", "/$defs/params_enter/properties/distance"]],
  "timeline.exitTo": [["timeline", "/$defs/params_exit/properties/to"]],
  "timeline.exitDistance": [["timeline", "/$defs/params_exit/properties/distance"]],
  "timeline.fadeFrom": [["timeline", "/$defs/params_fade/properties/from"]],
  "timeline.fadeTo": [["timeline", "/$defs/params_fade/properties/to"]],
  "timeline.moveGap": [["timeline", "/$defs/params_move/properties/offset/properties/gap"]],
  "timeline.scaleFrom": [["timeline", "/$defs/params_scale/properties/from"]],
  "timeline.scaleTo": [["timeline", "/$defs/params_scale/properties/to"]],
  "timeline.rotateFrom": [["timeline", "/$defs/params_rotate/properties/from"]],
  "timeline.colorFrom": [["timeline", "/$defs/params_color/properties/from"]],
  "timeline.colorTo": [["timeline", "/$defs/params_color/properties/to"]],
  "timeline.emphasizeKind": [["timeline", "/$defs/params_emphasize/properties/kind"]],
  "timeline.morphFrom": [["timeline", "/$defs/params_morph/properties/from"]],
  "timeline.morphTo": [["timeline", "/$defs/params_morph/properties/to"]],
  "timeline.drawFrom": [["timeline", "/$defs/params_draw/properties/from"]],
  "timeline.drawTo": [["timeline", "/$defs/params_draw/properties/to"]],
  "timeline.typewriteFrom": [["timeline", "/$defs/params_typewrite/properties/from"]],
  "timeline.typewriteTo": [["timeline", "/$defs/params_typewrite/properties/to"]],
};

/** 扁平化 DEFAULTS：{ "a.b": value }。只处理 plain object 叶子。 */
export function flattenDefaults(tree = DEFAULTS, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v)) flattenDefaults(v, key, out);
    else out[key] = v;
  }
  return out;
}
