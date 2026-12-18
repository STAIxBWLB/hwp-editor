import { isImageAssetName, MAX_IMAGE_ASSETS } from "../assets.js";
import { ComponentError, documentSpecFromComponents, validateComponent } from "../components.js";
import type { Blocks, List, Page, Style } from "../generated/document-spec-v2.js";
import { DOCUMENT_PALETTES, deriveTheme, type DocumentTheme, type ThemeToken } from "../themes.js";
import { proseFields, type MemoWarning } from "./data.js";
import { array, bounded, identifier, inputText, label, RecipeError, record, refuse } from "./guards.js";

/** Limits apply to the entire expanded document, including running text and cell paragraphs. */
export const RECIPE_LIMITS = Object.freeze({
  text: 2_000_000, cells: 10_000, blocks: 12_000, runs: 100_000, styles: 256,
  assets: MAX_IMAGE_ASSETS, visuals: 64, bytes: 4 * 1024 * 1024,
});

const shared = [...proseFields, "total", "before", "after", "beforePercent", "afterPercent",
  "absoluteChange", "percentagePointChange"] as const;
const itemFields = {
  budget: ["label", "quantity", "unitPrice", "unit", "amount", "share"],
  tasks: ["label", "startMonth", "endMonth"],
} as const;

type Repeat = keyof typeof itemFields;
type Field = typeof shared[number] | typeof itemFields[Repeat][number];
export type Content = string | ({ style?: string } & (
  | { text: string }
  | { field: Field; prefix?: string; suffix?: string }
  | { month: number }
));

type Paragraph = { id: string; type: "paragraph"; content: Content; repeat?: Repeat; list?: string };
type Row = { id: string; cells: Content[]; repeat?: Repeat };
export type UnavailablePart = {
  id: string;
  type: "unavailable";
  reason: string;
  issue: "agent-hwp#878" | "agent-hwp#882" | "agent-hwp#884" | "agent-hwp#879" | "agent-hwp#883";
};
export type RecipePart = Paragraph | { id: string; type: "pageBreak" } | UnavailablePart
  | { id: string; type: "table"; columns: number[]; rows: Row[] };

interface RecipeSection {
  id: string;
  page?: Page;
  header?: Paragraph[];
  footer?: Paragraph[];
  parts: RecipePart[];
}

interface RecipeVisual {
  id: string;
  /** A body paragraph id, or "partId:itemId" for a repeated paragraph. */
  target: string;
  asset: string;
  alt: string;
  width_mm: number;
  height_mm: number;
}

type Color = `#${string}` | `$${ThemeToken}`;
type RecipeStyle = Omit<Style, "color" | "background"> & { name: string; color?: Color; background?: Color };

export interface Recipe {
  version: 1;
  id: string;
  page: Page;
  sectionStrips?: boolean;
  styles: RecipeStyle[];
  lists?: Record<string, List>;
  sections: RecipeSection[];
  assets?: string[];
  visuals?: RecipeVisual[];
}

export function guarded<T>(operation: () => T, sources?: Map<string, string>): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof ComponentError) {
      const field = sources?.get(error.field) ?? error.field;
      if (error.reason.endsWith("then retry")) throw new RecipeError("recipe_component", field, error.reason);
      refuse("recipe_component", field, error.reason, "Correct the indicated value or remove the unsupported property");
    }
    throw error;
  }
}

function pageSettings(page: unknown, field: string) {
  record(page, field, ["width_mm", "height_mm", "orientation", "margin_left_mm", "margin_right_mm",
    "margin_top_mm", "margin_bottom_mm", "margin_header_mm", "margin_footer_mm", "gutter_mm"]);
  for (const [key, value] of Object.entries(page)) {
    if (key === "orientation") {
      if (value !== "portrait" && value !== "landscape") {
        refuse("recipe_invalid", field + ".orientation", "unknown orientation", "Choose portrait or landscape");
      }
    } else {
      const size = key === "width_mm" || key === "height_mm";
      bounded(value, field + "." + key, size ? 25 : 0, size ? 2000 : 1000);
    }
  }
}

function definitions(styles: unknown, theme: DocumentTheme, sources: Map<string, string>): Record<string, Style> {
  array(styles, "styles", RECIPE_LIMITS.styles);
  const declarations = new Map<string, Record<string, unknown>>();
  const resolved = new Map<string, Style>();
  for (const [i, raw] of styles.entries()) {
    const field = `styles[${i}]`;
    record(raw, field);
    const { name, ...style } = raw;
    label(name, field + ".name");
    const previous = declarations.get(name);
    if (previous && (Object.keys(previous).length !== Object.keys(style).length ||
        Object.keys(style).some(k => !Object.hasOwn(previous, k) || previous[k] !== style[k]))) {
      refuse("recipe_duplicate", field + ".name", `conflicting definitions for ${name}`,
        "Use one definition or rename the second style");
    }
    if (previous) continue;
    declarations.set(name, { ...style });
    // Register exact fields before converting the array to a style table. Names can contain dots.
    const source = "styles." + name;
    if (!sources.has(source)) sources.set(source, field);
    for (const key of Object.keys(style)) sources.set(source + "." + key, field + "." + key);
    for (const key of ["color", "background"] as const) {
      const value = style[key];
      if (typeof value !== "string" || !value.startsWith("$")) continue;
      const token = value.slice(1);
      if (!Object.hasOwn(theme.colors, token)) refuse("recipe_theme", field + "." + key, "unknown token " + value,
        "Use a declared colour token such as $main or a #RRGGBB colour");
      style[key] = theme.colors[token as ThemeToken];
    }
    resolved.set(name, style);
  }
  return Object.fromEntries(resolved);
}

function checkContent(content: unknown, field: string, repeat: Repeat | undefined): asserts content is Content {
  if (typeof content === "string") {
    inputText(content, field);
    return;
  }
  record(content, field);
  if ("field" in content) {
    record(content, field, ["field", "prefix", "suffix", "style"]);
    const allowed: readonly string[] = repeat ? [...shared, ...itemFields[repeat]] : shared;
    if (typeof content.field !== "string" || !allowed.includes(content.field)) {
      refuse("recipe_reference", field + ".field", "unknown field for this repetition",
        "Choose a field from " + allowed.join(", "));
    }
    for (const key of ["prefix", "suffix"]) {
      if (content[key] !== undefined) inputText(content[key], field + "." + key);
    }
  } else if ("month" in content) {
    record(content, field, ["month", "style"]);
    if (repeat !== "tasks") refuse("recipe_reference", field + ".month", "month cell outside a task",
      "Set repeat to tasks on the containing row or paragraph");
    bounded(content.month, field + ".month", 1, 12);
    if (!Number.isInteger(content.month)) refuse("recipe_invalid", field + ".month", "fractional month",
      "Enter a whole month from 1 to 12");
  } else {
    record(content, field, ["text", "style"]);
    inputText(content.text, field + ".text");
  }
  if (content.style !== undefined) label(content.style, field + ".style");
}

function repeatKey(value: unknown, field: string): Repeat | undefined {
  if (value === undefined || value === "budget" || value === "tasks") return value;
  refuse("recipe_reference", field, "unknown item array", "Choose budget or tasks, or omit repeat");
}

/** Match ahwp 2.7.0's split_numbered(text.trim()). Unicode White_Space excludes U+FEFF. */
export function isStripHeading(style: string | undefined, text: string): boolean {
  return style === "개요 3" && /^\p{White_Space}*[0-9]+\. \p{White_Space}*\P{White_Space}/u.test(text);
}

/** The engine attaches pictures first, then skips strip conversion on those paragraphs. */
export function stripWarnings(recipe: Recipe, headings: ReadonlySet<string>): MemoWarning[] {
  if (!recipe.sectionStrips) return [];
  return (recipe.visuals ?? []).flatMap((visual, index) => headings.has(visual.target)
    ? [{ code: "visual_on_strip_heading" as const, field: `visuals[${index}].target` }] : []);
}

/** Validate even unused styles, numbering and the templates of empty repetitions. */
export function readRecipe(raw: unknown, theme: DocumentTheme) {
  record(raw, "recipe", ["version", "id", "page", "sectionStrips", "styles", "lists", "sections", "assets", "visuals"]);
  if (raw.version !== 1) refuse("recipe_version", "version", "unsupported recipe version", "Supply a version 1 recipe");
  const ids = new Set<string>();
  identifier(raw.id, "id", ids);
  pageSettings(raw.page, "page");
  if (raw.sectionStrips !== undefined && typeof raw.sectionStrips !== "boolean") {
    refuse("recipe_invalid", "sectionStrips", "expected a boolean", "Set sectionStrips to true or false");
  }
  const sources = new Map<string, string>();
  const styles = definitions(raw.styles, theme, sources);
  const references: Blocks = [];
  const paragraphs = new Map<string, Repeat | undefined>();
  const literalHeadings = new Set<string>();
  function reference(content: unknown, field: string, repeat?: Repeat, list?: string): Content {
    checkContent(content, field, repeat);
    const style = typeof content === "string" ? undefined : content.style;
    if (!style && !list) return content;
    if (references.length >= RECIPE_LIMITS.blocks) refuse("recipe_limit", field, "too many styled templates",
      `Reduce the number of styled templates to ${RECIPE_LIMITS.blocks} or fewer`);
    const block = `blocks[${references.length}]`;
    if (style) sources.set(block + ".style", field + ".style");
    if (list) sources.set(block + ".list.name", field.replace(/\.content$/, ".list"));
    references.push({
      type: "paragraph", runs: [{ type: "text", text: "" }],
      ...(style && { style }), ...(list && { list: { name: list } }),
    });
    return content;
  }
  array(raw.sections, "sections", 64);
  if (!raw.sections.length) refuse("recipe_invalid", "sections", "empty document", "Add a section with at least one part");
  for (const [s, section] of raw.sections.entries()) {
    const root = `sections[${s}]`;
    record(section, root, ["id", "page", "header", "footer", "parts"]);
    identifier(section.id, root + ".id", ids);
    if (section.page !== undefined) pageSettings(section.page, root + ".page");
    for (const region of ["header", "parts", "footer"] as const) {
      const parts = section[region];
      if (region !== "parts" && parts === undefined) continue;
      array(parts, root + "." + region, 256);
      if (!parts.length) refuse("recipe_invalid", root + "." + region, "empty region", "Add a paragraph to this region");
      for (const [i, part] of parts.entries()) {
        const field = `${root}.${region}[${i}]`;
        record(part, field);
        identifier(part.id, field + ".id", ids);
        if (region !== "parts" && part.type !== "paragraph") refuse("recipe_invalid", field + ".type",
          "unsupported header or footer part", "Use a paragraph or move this part into the body");
        switch (part.type) {
          case "paragraph": {
            record(part, field, ["id", "type", "content", "repeat", "list"]);
            const repeat = repeatKey(part.repeat, field + ".repeat");
            if (part.list !== undefined) label(part.list, field + ".list");
            const content = reference(part.content, field + ".content", repeat, part.list);
            if (region === "parts") {
              paragraphs.set(part.id, repeat);
              // Field text and repeated target ids are only known after expansion.
              if (raw.sectionStrips && !repeat && typeof content !== "string" && "text" in content &&
                  isStripHeading(content.style, content.text)) literalHeadings.add(part.id);
            }
            break;
          }
          case "pageBreak":
            record(part, field, ["id", "type"]);
            break;
          case "unavailable":
            record(part, field, ["id", "type", "issue", "reason"]);
            label(part.reason, field + ".reason");
            if (typeof part.issue !== "string" || !/^agent-hwp#(878|882|884|879|883)$/.test(part.issue)) {
              refuse("recipe_reference", field + ".issue", "unknown engine dependency",
                "Use agent-hwp#878, #882, #884, #879 or #883 with the agent-hwp prefix");
            }
            break;
          case "table":
            record(part, field, ["id", "type", "columns", "rows"]);
            array(part.columns, field + ".columns", 64);
            array(part.rows, field + ".rows", 256);
            if (!part.columns.length || !part.rows.length) refuse("recipe_invalid", field, "empty table",
              "Define at least one column and one row");
            for (const [k, width] of part.columns.entries()) bounded(width, `${field}.columns[${k}]`, 0.01, 2000);
            for (const [j, row] of part.rows.entries()) {
              const at = `${field}.rows[${j}]`;
              record(row, at, ["id", "repeat", "cells"]);
              identifier(row.id, at + ".id", ids);
              const repeat = repeatKey(row.repeat, at + ".repeat");
              array(row.cells, at + ".cells", 64);
              if (row.cells.length !== part.columns.length) refuse("recipe_invalid", at + ".cells",
                "cell count differs from column count", `Supply exactly ${part.columns.length} cells`);
              for (const [k, cell] of row.cells.entries()) reference(cell, `${at}.cells[${k}]`, repeat);
            }
            break;
          default:
            refuse("recipe_invalid", field + ".type", "unknown part type", "Choose paragraph, table, pageBreak or unavailable");
        }
      }
    }
  }

  const assets = new Map<string, number>();
  if (raw.assets !== undefined) {
    array(raw.assets, "assets", RECIPE_LIMITS.assets);
    for (const [i, name] of raw.assets.entries()) {
      const field = `assets[${i}]`;
      if (typeof name !== "string" || !isImageAssetName(name)) refuse("recipe_reference", field, "unsafe image name",
        "Use a simple PNG or JPEG filename without a directory, such as photo.png");
      if (assets.has(name)) refuse("recipe_duplicate", field, "duplicate image name", "Remove the duplicate or rename this image");
      assets.set(name, i);
    }
  }
  const used = new Set<string>();
  if (raw.visuals !== undefined) {
    array(raw.visuals, "visuals", RECIPE_LIMITS.visuals);
    for (const [i, visual] of raw.visuals.entries()) {
      const at = `visuals[${i}]`;
      record(visual, at, ["id", "target", "asset", "alt", "width_mm", "height_mm"]);
      identifier(visual.id, at + ".id", ids);
      label(visual.target, at + ".target");
      const [target, item, extra] = visual.target.split(":");
      if (!target || !paragraphs.has(target) || extra !== undefined ||
          (paragraphs.get(target) ? !item : item !== undefined)) {
        refuse("recipe_reference", at + ".target", "invalid body paragraph reference",
          "Use a body paragraph id or partId:itemId for a repeated paragraph");
      }
      label(visual.alt, at + ".alt");
      if ([...visual.alt].some(c => c === "￾" || c === "￿" || (c !== "\n" && c !== "\t" && c.charCodeAt(0) < 32))) {
        refuse("recipe_invalid", at + ".alt", "forbidden control or noncharacter in alt text",
          "Remove the character or replace it with a space");
      }
      bounded(visual.width_mm, at + ".width_mm", 0.1, 500);
      bounded(visual.height_mm, at + ".height_mm", 0.1, 500);
      if (typeof visual.asset !== "string" || !assets.has(visual.asset)) refuse("recipe_reference", at + ".asset", "unknown asset",
        "Use a filename declared in assets");
      used.add(visual.asset);
    }
  }
  for (const [name, i] of assets) {
    if (!used.has(name)) refuse("recipe_reference", `assets[${i}]`, "unreferenced asset",
      "Remove this entry or reference its filename from a visual");
  }
  const declarations = guarded(() => {
    const component = validateComponent({
      name: raw.id, description: "Recipe", params: {}, styles, lists: raw.lists,
      blocks: references.length ? references : [{ type: "break", kind: "page" }],
    }, "recipe");
    return documentSpecFromComponents([component]).document;
  }, sources);
  const recipe = raw as unknown as Recipe;
  return { recipe, declarations, warnings: stripWarnings(recipe, literalHeadings) };
}

export function validateRecipe(raw: unknown): Recipe {
  return structuredClone(readRecipe(raw, deriveTheme(DOCUMENT_PALETTES.navy)).recipe);
}
