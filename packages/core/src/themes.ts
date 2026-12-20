/** Document colours only. Host UI styles never enter a composition. */
import { deepFreeze } from "./profiles.js";
import { record, refuse } from "./recipes/guards.js";

export interface DocumentPalette {
  main: string;
  accent: string;
  categoryA: string;
  categoryB: string;
}

export const DOCUMENT_PALETTES = deepFreeze({
  navy: { main: "#162D52", accent: "#99401B", categoryA: "#265A91", categoryB: "#884274" },
  teal: { main: "#005B57", accent: "#983C47", categoryA: "#086655", categoryB: "#674CA0" },
} satisfies Record<string, DocumentPalette>);

export interface DocumentColors extends DocumentPalette {
  text: string;
  midTone: string;
  rule: string;
  tableHead: string;
  paleMain: string;
  paleAccent: string;
}

export type ThemeToken = keyof DocumentColors;

export function themeColor(value: unknown, field: string, theme: DocumentTheme): string {
  if (typeof value !== "string" || !value.startsWith("$") || !Object.hasOwn(theme.colors, value.slice(1))) {
    refuse("recipe_theme", field, "unknown theme colour", "Use a palette token such as $main or $accent");
  }
  return theme.colors[value.slice(1) as ThemeToken];
}

export interface ThemeWarning {
  code: "low_contrast" | "missing_font";
  field: string;
  value: string;
}
export interface DocumentTheme {
  colors: DocumentColors;
  warnings: ThemeWarning[];
}

function channels(hex: string): number[] {
  return [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
}

function mix(color: string, target: number, weight: number): string {
  return "#" + channels(color).map(channel =>
    Math.round(channel * (1 - weight) + target * weight).toString(16).padStart(2, "0"),
  ).join("").toUpperCase();
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map(channel => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function checkContrast(
  warnings: ThemeWarning[], field: string, foreground: string, background = "#FFFFFF",
): void {
  const a = luminance(foreground);
  const b = luminance(background);
  if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5) {
    warnings.push({ code: "low_contrast", field, value: foreground + " on " + background });
  }
}

export function deriveTheme(palette: DocumentPalette): DocumentTheme {
  const roles = ["main", "accent", "categoryA", "categoryB"] as const;
  record(palette, "palette", roles, "recipe_theme");
  const warnings: ThemeWarning[] = [];
  for (const role of roles) {
    const color = palette[role];
    if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) {
      refuse("recipe_theme", `palette.${role}`, "missing or invalid colour", "Enter six hexadecimal digits prefixed with #");
    }
    checkContrast(warnings, role, color);
  }
  const colors = {
    ...palette,
    text: mix(palette.main, 0, 0.55),
    midTone: mix(palette.main, 255, 0.17),
    rule: mix(palette.main, 255, 0.58),
    tableHead: mix(palette.main, 255, 0.84),
    paleMain: mix(palette.main, 255, 0.94),
    paleAccent: mix(palette.accent, 255, 0.92),
  };
  checkContrast(warnings, "tableHead", colors.text, colors.tableHead);
  checkContrast(warnings, "midTone", colors.midTone);
  return { colors, warnings };
}

/** Hash the key, never its row index. A palette switch preserves the role. */
export function categoryColor(theme: DocumentTheme, key: string): string {
  let hash = 2166136261;
  for (const c of key) hash = Math.imul(hash ^ c.codePointAt(0)!, 16777619);
  return (hash >>> 31) === 0 ? theme.colors.categoryA : theme.colors.categoryB;
}
