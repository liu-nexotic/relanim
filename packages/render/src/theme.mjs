// 主题：颜色 token → 具体值。渲染层是**唯一**把 token 变成像素/颜色的地方
// （场景层/时间轴层只传 token 名，见 docs/design.md §2 分层原则）。
//
// 词表与 docs/schema/scene.schema.json 的 $defs.colorToken 一致（10 个，含 none）。

export const TOKENS = [
  "primary", "secondary", "accent", "muted", "success", "warning", "danger", "bg", "fg", "none",
];

/** 默认主题（深色，1080p 基准）。换主题 = 换这张表 + 重编译，不影响任何其他层。 */
export const DEFAULT_THEME = {
  name: "relanim-dark",
  colors: {
    bg: "#0f1220",
    fg: "#e9edf7",
    primary: "#4f8cff",
    secondary: "#8b5cf6",
    accent: "#22d3ee",
    muted: "#94a3b8",
    success: "#34d399",
    warning: "#fbbf24",
    danger: "#f87171",
    none: "none",
  },
  radius: { none: 0, sm: 6, md: 12, lg: 24, full: -1 }, // full = 用高度的一半
  weight: { light: 300, regular: 400, medium: 500, bold: 700 },
  elevation: { none: 0, sm: 1, md: 2, lg: 3 },
  fontFamily: 'Inter, "HarmonyOS Sans SC", "MiSans", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif',
};

/** 把差异主题 JSON 深合并到 DEFAULT_THEME（缺键自动兜底，不炸渲染层）。 */
export function mergeTheme(override, base = DEFAULT_THEME) {
  if (!override || typeof override !== "object") return base;
  return {
    ...base,
    ...override,
    colors: { ...base.colors, ...(override.colors ?? {}) },
    radius: { ...base.radius, ...(override.radius ?? {}) },
    weight: { ...base.weight, ...(override.weight ?? {}) },
    elevation: { ...base.elevation, ...(override.elevation ?? {}) },
  };
}

/** [ADR-0034] 浅色工程规格书主题：高对比、白卡片、语义化链路色。 */
export const DATASHEET_LIGHT = mergeTheme({
  name: "datasheet-light",
  scheme: "light",
  colors: {
    bg: "#f5f7fb",
    fg: "#0f172a",
    primary: "#0d5c8c",
    secondary: "#6d3b9e",
    accent: "#0b7285",
    muted: "#64748b",
    success: "#2e7d32",
    warning: "#d97706",
    danger: "#c92a2a",
    surface: "#ffffff",
  },
  radius: { none: 0, sm: 6, md: 12, lg: 16, full: -1 },
  fontFamily: 'Inter, "HarmonyOS Sans SC", "MiSans", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif',
});

export const THEMES = {
  "relanim-dark": DEFAULT_THEME,
  "datasheet-light": DATASHEET_LIGHT,
};

export function themeByName(name) {
  return THEMES[name] ?? DEFAULT_THEME;
}
