import { substituteParams, validateComponent } from "../components.js";
import type { Blocks, Location, Paragraph, Section, Table } from "../generated/document-spec-v2.js";
import { guarded, RECIPE_LIMITS, type Content, type Recipe, type RecipePart, type UnavailablePart } from "./contract.js";
import { memoDecimal, proseFields, type DerivedMemo, type MemoData } from "./data.js";
import { refuse } from "./guards.js";

type Item = DerivedMemo["budget"][number] | DerivedMemo["tasks"][number];
const percent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
/** The engine turns only a 개요 3 heading of the form "N. Title" into a section strip. */
const STRIP_HEADING_STYLE = "개요 3";

/**
 * The engine's own `split_numbered(text.trim())`: ASCII digits, then a literal ". ".
 * A leading space still strips; a tab after the dot, or a bare "1.", does not. The
 * engine also wants a title after the separator, which trimming already guarantees
 * here, so only the separator itself has to be checked.
 */
function numberedHeading(text: string): boolean {
  const trimmed = text.trim();
  const digits = /^\d+/u.exec(trimmed)?.[0].length ?? 0;
  return digits > 0 && trimmed.slice(digits).startsWith(". ");
}

function display(content: Content, values: Record<string, unknown>, item?: Item): string {
  if (typeof content === "string") return content;
  if ("text" in content) return content.text;
  if ("month" in content) {
    if (!item || !("cells" in item)) refuse("recipe_reference", "month", "missing task", "Repeat the month cell over tasks");
    return item.cells[content.month - 1]!.active ? "X" : "";
  }
  const key = content.field;
  const value: unknown = item && Object.hasOwn(item, key) ? Reflect.get(item, key) : values[key];
  if (value === undefined) {
    if (Object.hasOwn(values, key)) {
      refuse("recipe_data", "data." + key, "missing required text", "Enter the requested text");
    }
    // Only comparison inputs are optional as a group. Derived changes refer to their source pair.
    const source = key === "absoluteChange" ? "before" : key === "percentagePointChange" ? "beforePercent" : key;
    refuse("recipe_data", "comparison." + source, "missing comparison data",
      "Supply before, after, beforePercent and afterPercent in comparison");
  }
  if (key === "share" && value === null) return "N/A";
  let formatted = String(value);
  if (typeof value === "number") {
    formatted = key === "share" ? percent.format(value * 100) : memoDecimal.format(value);
  }
  return (content.prefix ?? "") + formatted + (content.suffix ?? "");
}

/** Charge each actual instance as it is emitted, before allocating the next one. */
export function expand(recipe: Recipe, data: MemoData, memo: DerivedMemo) {
  const counts = { blocks: 0, cells: 0, text: 0, runs: 0, assets: 0 };
  function charge(key: keyof typeof counts, amount = 1) {
    counts[key] += amount;
    if (counts[key] > RECIPE_LIMITS[key]) {
      const remedies = {
        blocks: "Remove repeated paragraphs or table rows",
        cells: "Reduce the number of table rows or columns",
        text: "Shorten text or reduce repetitions",
        runs: "Remove line breaks or repeated paragraphs",
        assets: "Remove unused images or reuse an existing image",
      };
      refuse("recipe_limit", key, `expanded ${key} count ${counts[key]} exceeds ${RECIPE_LIMITS[key]}`, remedies[key]);
    }
  }
  const targets = new Map<string, Location>();
  const unavailable: UnavailablePart[] = [];
  const objectIds: string[] = [];
  // The engine attaches visuals before it applies strips and then skips every heading that
  // carries a picture, so a visual on a would-be strip suppresses that strip. Which headings
  // would have stripped is decided on the rendered text, after field substitution.
  const stripHeadings = new Set<string>();
  const values = Object.fromEntries(proseFields.map(key => [key, data[key]]));
  Object.assign(values, memo.comparison, { total: memo.total });
  const instances = (repeat?: "tasks" | "budget"): readonly (Item | undefined)[] =>
    repeat ? memo[repeat] : [undefined];

  function region(parts: RecipePart[], field: string, section?: number): Blocks {
    const blocks: Blocks = [];
    const params: Record<string, string> = {};
    const tableIds = new Map<number, string>();
    let sequence = 0;
    function paragraph(content: Content, item?: Item, list?: string, id?: string): Paragraph {
      charge("blocks");
      const text = display(content, values, item);
      charge("text", text.length);
      charge("runs");
      // A line break may create both a break run and a new text run.
      for (const c of text) if (c === "\n") charge("runs", 2);
      const style = typeof content === "string" ? undefined : content.style;
      if (id && style === STRIP_HEADING_STYLE && numberedHeading(text)) stripHeadings.add(id);
      // Insert both authored and literal text as values. Neither is parsed as a template.
      const name = "v" + sequence++;
      params[name] = text;
      return {
        type: "paragraph", runs: [{ type: "text", text: "{{" + name + "}}" }],
        ...(style && { style }), ...(list && { list: { name: list } }),
      };
    }
    for (const [index, part] of parts.entries()) {
      if (part.type === "unavailable") {
        unavailable.push({ ...part });
        continue;
      }
      if (part.type === "paragraph") {
        for (const item of instances(part.repeat)) {
          const id = item ? part.id + ":" + item.id : part.id;
          objectIds.push(id);
          // 2.7.0 compiles one section anchor before the first body block.
          if (section !== undefined) targets.set(id, { section, paragraph: blocks.length + 1 });
          blocks.push(paragraph(part.content, item, part.list, id));
        }
        continue;
      }
      objectIds.push(part.id);
      charge("blocks");
      if (part.type === "pageBreak") {
        blocks.push({ type: "break", kind: "page" });
        continue;
      }
      const rows: Table["rows"][number][] = [];
      for (const row of part.rows) {
        for (const item of instances(row.repeat)) {
          objectIds.push(item ? row.id + ":" + item.id : row.id);
          charge("cells", row.cells.length);
          rows.push({ cells: row.cells.map(cell => ({ blocks: [paragraph(cell, item)] })) });
        }
      }
      if (!rows.length) refuse("recipe_data", `${field}[${index}]`, "table has no expanded rows",
        "Add an item to the repeated array or include a fixed row");
      tableIds.set(blocks.length, part.id);
      blocks.push({
        type: "table",
        columns: part.columns.map(width_mm => ({ width_mm })) as Table["columns"],
        rows: rows as Table["rows"],
      });
    }
    if (!blocks.length) refuse("recipe_data", field, "no available content in region",
      "Add an available paragraph or supply items for repetition");
    const filled: Blocks = guarded(() => substituteParams(validateComponent({
      name: recipe.id, description: "Expanded recipe", params, lists: recipe.lists, blocks,
    }, recipe.id)).blocks);
    // Table ids are a v2.7.0 addition outside the original component grammar.
    for (const [index, id] of tableIds) {
      const block = filled[index];
      if (block?.type === "table") block.id = id;
    }
    return filled;
  }
  const sections = recipe.sections.map((source, index): Section => {
    objectIds.push(source.id);
    return {
      id: source.id,
      ...(source.page && { page: { ...source.page } }),
      ...(source.header && { header: { default: region(source.header, `sections[${index}].header`) } }),
      blocks: region(source.parts, `sections[${index}].parts`, index),
      ...(source.footer && { footer: { default: region(source.footer, `sections[${index}].footer`) } }),
    };
  });
  charge("assets", new Set(recipe.visuals?.map(v => v.asset)).size);
  for (const visual of recipe.visuals ?? []) {
    charge("text", visual.alt.length);
    objectIds.push(visual.id);
  }
  return { sections, targets, stripHeadings, unavailable, objectIds };
}
