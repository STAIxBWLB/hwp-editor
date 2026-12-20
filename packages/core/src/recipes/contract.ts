import { isImageAssetName, MAX_IMAGE_ASSETS } from "../assets.js";
import { ComponentError, documentSpecFromComponents, validateComponent } from "../components.js";
import type { Blocks, CellDefaults, List, Page, Style, Table, TableEdge, TabStop } from "../generated/document-spec-v2.js";
import { DOCUMENT_PALETTES, deriveTheme, themeColor, type DocumentTheme, type ThemeToken } from "../themes.js";
import { proseFields, type MemoWarning } from "./data.js";
import { array, bounded, choice, flag, identifier, inputText, integer, label, RecipeError, record, refuse, release, supports } from "./guards.js";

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

type Color = `$${ThemeToken}`;
type Paragraph = {
  id: string; type: "paragraph"; content: Content; repeat?: Repeat; list?: string;
  keepLines?: boolean; keepWithNext?: boolean;
};
type CellFormat = {
  fill?: Color | "none";
  borders?: Partial<Record<"left" | "right" | "top" | "bottom", {
    style: TableEdge["style"]; widthMm?: TableEdge["width_mm"]; color?: Color;
  }>>;
  paddingMm?: CellDefaults["padding_mm"];
  verticalAlign?: CellDefaults["vertical_align"];
};
type Cell = string | (Exclude<Content, string> & CellFormat & { colSpan?: number; rowSpan?: number });
type Row = {
  id: string; cells: Cell[]; repeat?: Repeat;
  cellDefaults?: CellFormat; heightMm?: number; header?: boolean;
};
type Grid = {
  id: string; type: "table"; columns: number[]; rows: Row[];
  align?: Table["align"]; placement?: Table["placement"]; outerMarginMm?: Table["outer_margin_mm"];
  keepWithNext?: boolean; cellDefaults?: CellFormat;
};
/** First column holds the label. Every remaining column is one unit of the bar. */
type Bars = {
  id: string; type: "bars"; columns: number[]; scale: number; cellCount: number; fill: Color;
} & (
  | { repeat: "budget"; valueField: "amount" | "quantity" | "unitPrice" | "share"; labelField: "label" | "unit" }
  | { repeat: "tasks"; valueField: "startMonth" | "endMonth"; labelField: "label" }
);
export type UnavailablePart = {
  id: string;
  type: "unavailable";
  reason: string;
  issue: "agent-hwp#878" | "agent-hwp#882" | "agent-hwp#884" | "agent-hwp#879" | "agent-hwp#883";
};
export type RecipePart = Paragraph | { id: string; type: "pageBreak" } | UnavailablePart | Grid | Bars;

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

type RecipeStyle = Omit<Style, "color" | "background" | "char_width_percent" | "letter_spacing_percent"
  | "indent_first_line_mm" | "tab_stops" | "keep_lines"> & {
  name: string; color?: Color; background?: Color;
  charWidthPercent?: number; letterSpacingPercent?: number; indentFirstLineMm?: number;
  tabStops?: { positionMm: number; align?: TabStop["align"]; leader?: TabStop["leader"] }[];
};

type Requirement = { version: string; feature: string };
export const FORMATTING_MIN_VERSION = "2.8.0";

export interface Recipe {
  version: 1;
  id: string;
  page: Page;
  sectionStrips?: boolean;
  /** Keyed by part id. An explicit requirement may raise a native feature's minimum. */
  minimumEngine?: Record<string, Requirement>;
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

function margins(raw: unknown, field: string): asserts raw is NonNullable<Table["outer_margin_mm"]> {
  if (typeof raw === "number") return bounded(raw, field, 0, 231.19);
  array(raw, field, 4);
  if (raw.length !== 4) refuse("recipe_invalid", field, "expected one or four distances",
    "Enter 0 to 231.19 mm for all sides or for left, right, top and bottom");
  for (const [i, side] of raw.entries()) bounded(side, `${field}[${i}]`, 0, 231.19);
}

const cellKeys = ["fill", "borders", "paddingMm", "verticalAlign"] as const;
const sides = ["left", "right", "top", "bottom"] as const;
const widths = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1, 1.5, 2, 3, 4, 5] as const;

function cellFormat(raw: Record<string, unknown>, field: string, theme: DocumentTheme): CellDefaults {
  const result: CellDefaults = {};
  if (raw.fill !== undefined) {
    result.fill = raw.fill === "none" ? "none" : themeColor(raw.fill, field + ".fill", theme);
  }
  if (raw.verticalAlign !== undefined) {
    result.vertical_align = choice(raw.verticalAlign, field + ".verticalAlign", ["top", "middle", "bottom"]);
  }
  if (raw.paddingMm !== undefined) {
    margins(raw.paddingMm, field + ".paddingMm");
    result.padding_mm = structuredClone(raw.paddingMm);
  }
  if (raw.borders !== undefined) {
    record(raw.borders, field + ".borders", sides);
    result.borders = {};
    for (const side of sides) {
      const edge = raw.borders[side];
      if (edge === undefined) continue;
      const key = field + ".borders." + side;
      record(edge, key, ["style", "widthMm", "color"]);
      const border: TableEdge = { style: choice(edge.style, key + ".style", ["none", "solid", "dotted", "dashed", "double"]) };
      if (edge.widthMm !== undefined) border.width_mm = choice(edge.widthMm, key + ".widthMm", widths);
      if (edge.color !== undefined) border.color = themeColor(edge.color, key + ".color", theme);
      result.borders[side] = border;
    }
  }
  return result;
}

// The component grammar checks legacy fields. Validate the additional typography here.
function typography(style: Record<string, unknown>, field: string): Style {
  const result: Style = {};
  if (style.charWidthPercent !== undefined) {
    integer(style.charWidthPercent, field + ".charWidthPercent", 50, 200);
    result.char_width_percent = style.charWidthPercent;
  }
  if (style.letterSpacingPercent !== undefined) {
    integer(style.letterSpacingPercent, field + ".letterSpacingPercent", -50, 50);
    result.letter_spacing_percent = style.letterSpacingPercent;
  }
  if (style.indentFirstLineMm !== undefined) {
    bounded(style.indentFirstLineMm, field + ".indentFirstLineMm", -1000, 1000);
    result.indent_first_line_mm = style.indentFirstLineMm;
  }
  if (style.tabStops !== undefined) {
    array(style.tabStops, field + ".tabStops", 65535);
    result.tab_stops = style.tabStops.map((raw, index): TabStop => {
      const at = `${field}.tabStops[${index}]`;
      record(raw, at, ["positionMm", "align", "leader"]);
      bounded(raw.positionMm, at + ".positionMm", 0.01, 1000);
      const stop: TabStop = { position_mm: raw.positionMm };
      if (raw.align !== undefined) stop.align = choice(raw.align, at + ".align", ["left", "center", "right", "decimal"]);
      if (raw.leader !== undefined) stop.leader = choice(raw.leader, at + ".leader", ["none", "dot", "dash", "solid"]);
      return stop;
    });
  }
  return result;
}

function definitions(styles: unknown, theme: DocumentTheme, sources: Map<string, string>, extras: Map<string, Style>) {
  array(styles, "styles", RECIPE_LIMITS.styles);
  const declarations = new Map<string, Record<string, unknown>>();
  const resolved = new Map<string, Style>();
  for (const [i, raw] of styles.entries()) {
    const field = `styles[${i}]`;
    record(raw, field);
    const { name, ...style } = raw;
    label(name, field + ".name");
    const extra = typography(style, field);
    // Compare the normalized tab stops by value, independent of JSON key order.
    if (extra.tab_stops) style.tabStops = JSON.stringify(extra.tab_stops);
    const previous = declarations.get(name);
    if (previous && (Object.keys(previous).length !== Object.keys(style).length ||
        Object.keys(style).some(k => !Object.hasOwn(previous, k) || previous[k] !== style[k]))) {
      refuse("recipe_duplicate", field + ".name", `conflicting definitions for ${name}`,
        "Use one definition or rename the second style");
    }
    if (previous) continue;
    declarations.set(name, { ...style });
    if (Object.keys(extra).length) extras.set(name, extra);
    for (const key of ["charWidthPercent", "letterSpacingPercent", "indentFirstLineMm", "tabStops"]) delete style[key];
    // Register exact fields before converting the array to a style table. Names can contain dots.
    const source = "styles." + name;
    if (!sources.has(source)) sources.set(source, field);
    for (const key of Object.keys(style)) sources.set(source + "." + key, field + "." + key);
    for (const key of ["color", "background"] as const) {
      const value = style[key];
      // Keep malformed style values on the component's existing error path.
      if (typeof value === "string" && (value.startsWith("$") || value.startsWith("#"))) {
        style[key] = themeColor(value, field + "." + key, theme);
      }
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
export function readRecipe(raw: unknown, theme: DocumentTheme, engineVersion?: string) {
  record(raw, "recipe", ["version", "id", "page", "sectionStrips", "styles", "lists", "sections", "assets", "visuals", "minimumEngine"]);
  if (raw.version !== 1) refuse("recipe_version", "version", "unsupported recipe version", "Supply a version 1 recipe");
  const ids = new Set<string>();
  identifier(raw.id, "id", ids);
  pageSettings(raw.page, "page");
  if (raw.sectionStrips !== undefined && typeof raw.sectionStrips !== "boolean") {
    refuse("recipe_invalid", "sectionStrips", "expected a boolean", "Set sectionStrips to true or false");
  }
  const sources = new Map<string, string>();
  const extras = new Map<string, Style>();
  const styles = definitions(raw.styles, theme, sources, extras);
  const formats = new Map<object, CellDefaults>();
  function defaults(owner: Record<string, unknown>, at: string) {
    if (owner.cellDefaults === undefined) return;
    record(owner.cellDefaults, at + ".cellDefaults", cellKeys);
    formats.set(owner, cellFormat(owner.cellDefaults, at + ".cellDefaults", theme));
  }
  const partIds = new Set<string>();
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
        partIds.add(part.id);
        if (region !== "parts" && part.type !== "paragraph") refuse("recipe_invalid", field + ".type",
          "unsupported header or footer part", "Use a paragraph or move this part into the body");
        switch (part.type) {
          case "paragraph": {
            record(part, field, ["id", "type", "content", "repeat", "list", "keepLines", "keepWithNext"]);
            if (part.keepLines !== undefined) flag(part.keepLines, field + ".keepLines");
            if (part.keepWithNext !== undefined) flag(part.keepWithNext, field + ".keepWithNext");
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
          case "bars":
          case "table": {
            array(part.columns, field + ".columns", 64);
            for (const [k, width] of part.columns.entries()) bounded(width, `${field}.columns[${k}]`, 0.01, 2000);
            if (part.type === "bars") {
              record(part, field, ["id", "type", "columns", "repeat", "valueField", "labelField", "scale", "cellCount", "fill"]);
              const repeat = choice(part.repeat, field + ".repeat", ["budget", "tasks"]);
              const values = repeat === "budget" ? ["amount", "quantity", "unitPrice", "share"] : ["startMonth", "endMonth"];
              const labels = repeat === "budget" ? ["label", "unit"] : ["label"];
              for (const [key, allowed] of [["valueField", values], ["labelField", labels]] as const) {
                if (typeof part[key] !== "string" || !allowed.includes(part[key])) {
                  refuse("recipe_reference", field + "." + key, "wrong field for " + repeat, "Choose " + allowed.join(" or "));
                }
              }
              integer(part.cellCount, field + ".cellCount", 1, 63);
              if (part.columns.length !== part.cellCount + 1) refuse("recipe_invalid", field + ".columns",
                "bar grid width mismatch", `Supply one label column and ${part.cellCount} equal bar columns`);
              const unit = part.columns[1];
              if (part.columns.slice(1).some(width => width !== unit)) refuse("recipe_invalid",
                field + ".columns", "unequal bar widths", "Use the same width for every bar cell");
              if (typeof part.scale !== "number" || !Number.isFinite(part.scale) || part.scale <= 0) {
                refuse("recipe_invalid", field + ".scale", "invalid bar scale", "Enter a finite maximum greater than zero");
              }
              formats.set(part, { fill: themeColor(part.fill, field + ".fill", theme) });
              break;
            }
            record(part, field, ["id", "type", "columns", "rows", "cellDefaults", "align", "outerMarginMm",
              "placement", "keepWithNext"]);
            if (part.align !== undefined) choice(part.align, field + ".align", ["left", "center", "right"]);
            if (part.placement !== undefined) choice(part.placement, field + ".placement", ["inline", "floating"]);
            if (part.keepWithNext !== undefined) flag(part.keepWithNext, field + ".keepWithNext");
            if (part.keepWithNext && part.placement === "floating") refuse("recipe_invalid", field + ".keepWithNext",
              "only an inline table can stay with the next paragraph", "Use inline placement or remove keepWithNext");
            if (part.outerMarginMm !== undefined) margins(part.outerMarginMm, field + ".outerMarginMm");
            defaults(part, field);
            array(part.rows, field + ".rows", 256);
            if (!part.columns.length || !part.rows.length) refuse("recipe_invalid", field, "empty table",
              "Define at least one column and one row");
            let spans = false;
            for (const [j, row] of part.rows.entries()) {
              const at = `${field}.rows[${j}]`;
              record(row, at, ["id", "repeat", "cells", "heightMm", "cellDefaults", "header"]);
              identifier(row.id, at + ".id", ids);
              if (row.heightMm !== undefined) bounded(row.heightMm, at + ".heightMm", 0.01, 2000);
              if (row.header !== undefined) flag(row.header, at + ".header");
              defaults(row, at);
              const repeat = repeatKey(row.repeat, at + ".repeat");
              array(row.cells, at + ".cells", 64);
              for (const [k, cell] of row.cells.entries()) {
                const key = `${at}.cells[${k}]`;
                if (typeof cell === "string") {
                  reference(cell, key, repeat);
                  continue;
                }
                record(cell, key);
                const content = { ...cell };
                for (const span of ["rowSpan", "colSpan"]) {
                  if (cell[span] !== undefined) {
                    integer(cell[span], key + "." + span, 1, 65535);
                    spans = true;
                  }
                  delete content[span];
                }
                for (const prop of cellKeys) delete content[prop];
                if (cellKeys.some(prop => Object.hasOwn(cell, prop))) formats.set(cell, cellFormat(cell, key, theme));
                reference(content, key, repeat);
              }
              if (!spans && row.cells.length !== part.columns.length) refuse("recipe_invalid", at + ".cells",
                `table ${part.id} row ${j} differs from column count`, `Supply exactly ${part.columns.length} cells`);
            }
            break;
          }
          default:
            refuse("recipe_invalid", field + ".type", "unknown part type", "Choose paragraph, table, bars, pageBreak or unavailable");
        }
      }
    }
  }

  if (raw.minimumEngine !== undefined) {
    record(raw.minimumEngine, "minimumEngine");
    for (const [id, entry] of Object.entries(raw.minimumEngine)) {
      const at = "minimumEngine." + id;
      if (!partIds.has(id)) refuse("recipe_reference", at, "unknown part", "Use an existing part id");
      record(entry, at, ["version", "feature"]);
      label(entry.feature, at + ".feature");
      if (!release(entry.version)) refuse("recipe_version", at + ".version", "invalid minimum version",
        "Use a released version such as 2.8.0");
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
    // Assembly compares complete styles against the official profile on every
    // host. Only after that check may older hosts receive the legacy fields.
    for (const [name, extra] of extras) Object.assign(component.styles![name]!, extra);
    const document = documentSpecFromComponents([component]).document;
    if (!supports(engineVersion, FORMATTING_MIN_VERSION)) {
      for (const name of extras.keys()) document.styles![name] = styles[name]!;
    }
    return document;
  }, sources);
  const recipe = raw as unknown as Recipe;
  const blocked = new Map<string, UnavailablePart>();
  for (const section of recipe.sections) {
    for (const part of [...section.header ?? [], ...section.parts, ...section.footer ?? []]) {
      if (part.type === "unavailable") continue;
      const disabled = partRequirements(part, recipe, declarations.styles ?? {}, extras, formats, engineVersion);
      if (disabled) blocked.set(part.id, disabled);
    }
  }
  return { recipe, declarations, formats, blocked, warnings: stripWarnings(recipe, literalHeadings) };
}

export function formattedRow(row: Row, formats: Map<object, CellDefaults>): boolean {
  return formats.has(row) || row.heightMm !== undefined || row.header !== undefined ||
    row.cells.some(cell => typeof cell !== "string" && formats.has(cell));
}

/** A declaration can raise a feature floor, but cannot enable new fields on an old host. */
function partRequirements(
  part: Exclude<RecipePart, UnavailablePart>, recipe: Recipe, styles: Record<string, Style | undefined>,
  extras: Map<string, Style>, formats: Map<object, CellDefaults>, host?: string,
): UnavailablePart | undefined {
  const usesTypography = (style: string | undefined) => {
    // The component resolver has already checked the inheritance graph.
    for (let name = style; name; name = styles[name]?.based_on) if (extras.has(name)) return true;
    return false;
  };
  const styled = (content: Content) => typeof content !== "string" && usesTypography(content.style);
  let feature: string | undefined;
  let issue: UnavailablePart["issue"] = "agent-hwp#878";
  if (part.type === "bars") feature = "table bars";
  if (part.type === "table") {
    if (part.placement !== undefined || part.keepWithNext !== undefined) {
      feature = part.placement !== undefined ? "table placement" : "table keep with next";
      issue = "agent-hwp#884";
    } else if (formats.has(part) || part.align !== undefined || part.outerMarginMm !== undefined ||
        part.rows.some(row => formattedRow(row, formats))) {
      feature = "table formatting";
    } else if (part.rows.some(row => row.cells.some(styled))) {
      feature = "style typography";
      issue = "agent-hwp#882";
    }
  }
  if (part.type === "paragraph") {
    // ahwp uses the level-zero list style only when no paragraph style is set.
    const listStyle = part.list ? recipe.lists?.[part.list]?.levels[0].style : undefined;
    const paragraphStyle = typeof part.content === "string" ? undefined : part.content.style;
    if (part.keepLines !== undefined || part.keepWithNext !== undefined) {
      feature = "paragraph keeps";
      issue = "agent-hwp#884";
    } else if (usesTypography(paragraphStyle ?? listStyle)) {
      feature = "style typography";
      issue = "agent-hwp#882";
    }
  }
  const declared = recipe.minimumEngine && Object.hasOwn(recipe.minimumEngine, part.id)
    ? recipe.minimumEngine[part.id] : undefined;
  if (declared && feature && !supports(declared.version, FORMATTING_MIN_VERSION)) {
    refuse("recipe_version", "minimumEngine." + part.id + ".version", `${part.id} uses ${feature}`,
      "Set the minimum to at least " + FORMATTING_MIN_VERSION);
  }
  const minimum = declared ?? (feature && { feature, version: FORMATTING_MIN_VERSION });
  if (!minimum || supports(host, minimum.version)) return;
  return {
    type: "unavailable", id: part.id, issue,
    reason: `${part.id} requires ${minimum.feature} in ahwp ${minimum.version} or later. Upgrade the engine to enable this part.`,
  };
}

export function validateRecipe(raw: unknown): Recipe {
  return structuredClone(readRecipe(raw, deriveTheme(DOCUMENT_PALETTES.navy)).recipe);
}
