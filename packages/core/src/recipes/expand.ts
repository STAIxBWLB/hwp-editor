import { substituteParams, validateComponent } from "../components.js";
import type { Blocks, Location, Paragraph, Section, Table } from "../generated/document-spec-v2.js";
import { guarded, RECIPE_LIMITS, type Content, type Recipe, type RecipePart, type UnavailablePart } from "./contract.js";
import { proseFields, type DerivedMemo, type MemoData } from "./data.js";
import { refuse } from "./guards.js";

type Item = DerivedMemo["budget"][number] | DerivedMemo["tasks"][number];
const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 12 });
const percent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function display(content: Content, values: Record<string, unknown>, item?: Item): string {
  if (typeof content === "string") return content;
  if ("text" in content) return content.text;
  if ("month" in content) {
    if (!item || !("cells" in item)) refuse("recipe_reference", "month", "missing task");
    return item.cells[content.month - 1]!.active ? "X" : "";
  }
  const key = content.field;
  const value: unknown = item && Object.hasOwn(item, key) ? Reflect.get(item, key) : values[key];
  if (value === undefined) refuse("recipe_data", key, "this recipe requires a value");
  if (key === "share" && value === null) return "N/A";
  let formatted = String(value);
  if (typeof value === "number") {
    formatted = key === "share" ? percent.format(value * 100) : decimal.format(value);
  }
  return (content.prefix ?? "") + formatted + (content.suffix ?? "");
}

/** Charge each actual instance as it is emitted, before allocating the next one. */
export function expand(recipe: Recipe, data: MemoData, memo: DerivedMemo) {
  const counts = { blocks: 0, cells: 0, text: 0, runs: 0, assets: 0 };
  function charge(key: keyof typeof counts, amount = 1) {
    counts[key] += amount;
    if (counts[key] > RECIPE_LIMITS[key]) refuse("recipe_limit", key, "expanded document exceeds " + RECIPE_LIMITS[key]);
  }
  const targets = new Map<string, Location>();
  const unavailable: UnavailablePart[] = [];
  const objectIds: string[] = [];
  const values = Object.fromEntries(proseFields.map(key => [key, data[key]]));
  Object.assign(values, memo.comparison, { total: memo.total });
  const instances = (repeat?: "tasks" | "budget"): readonly (Item | undefined)[] =>
    repeat ? memo[repeat] : [undefined];

  function region(parts: RecipePart[], section?: number): Blocks {
    const blocks: Blocks = [];
    const params: Record<string, string> = {};
    const tableIds = new Map<number, string>();
    let sequence = 0;
    function paragraph(content: Content, item?: Item, list?: string): Paragraph {
      charge("blocks");
      const text = display(content, values, item);
      charge("text", text.length);
      charge("runs");
      // A line break may create both a break run and a new text run.
      for (const c of text) if (c === "\n") charge("runs", 2);
      const style = typeof content === "string" ? undefined : content.style;
      // Insert both authored and literal text as values. Neither is parsed as a template.
      const name = "v" + sequence++;
      params[name] = text;
      return {
        type: "paragraph", runs: [{ type: "text", text: "{{" + name + "}}" }],
        ...(style && { style }), ...(list && { list: { name: list } }),
      };
    }
    for (const part of parts) {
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
          blocks.push(paragraph(part.content, item, part.list));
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
      if (!rows.length) refuse("recipe_data", part.id, "a table requires at least one expanded row");
      tableIds.set(blocks.length, part.id);
      blocks.push({
        type: "table",
        columns: part.columns.map(width_mm => ({ width_mm })) as Table["columns"],
        rows: rows as Table["rows"],
      });
    }
    if (!blocks.length) refuse("recipe_data", "parts", "no available content in region");
    const filled = guarded(() => substituteParams(validateComponent({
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
      ...(source.header && { header: { default: region(source.header) } }),
      blocks: region(source.parts, index),
      ...(source.footer && { footer: { default: region(source.footer) } }),
    };
  });
  charge("assets", new Set(recipe.visuals?.map(v => v.asset)).size);
  for (const visual of recipe.visuals ?? []) {
    charge("text", visual.alt.length);
    objectIds.push(visual.id);
  }
  return { sections, targets, unavailable, objectIds };
}
