import { substituteParams, validateComponent } from "../components.js";
import type { Blocks, CellDefaults, Location, Paragraph, Section, Table } from "../generated/document-spec-v2.js";
import { formattedRow, guarded, isStripHeading, RECIPE_LIMITS, type Content, type readRecipe, type RecipePart, type UnavailablePart } from "./contract.js";
import { barCells, memoDecimal, proseFields, type DerivedMemo, type MemoData } from "./data.js";
import { refuse } from "./guards.js";

type Item = DerivedMemo["budget"][number] | DerivedMemo["tasks"][number];
const percent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function nonempty<T>(values: T[]): values is [T, ...T[]] {
  return values.length > 0;
}

// ahwp 2.8.0 reads f32 millimetres, then rounds each column and each side
// separately in mm_to_hwp. DEFAULT_CELL_MARGINS assigns 510 units per side.
function hwpUnits(mm: number): number {
  return Math.round(Math.fround(mm) / 25.4 * 7200);
}

function checkPadding(width: number, padding: CellDefaults["padding_mm"], field: string) {
  const horizontal = padding === undefined ? 2 * 510 : typeof padding === "number"
    ? 2 * hwpUnits(padding) : hwpUnits(padding[0]) + hwpUnits(padding[1]);
  if (horizontal >= width) refuse("recipe_invalid", field,
    `horizontal padding of ${horizontal} HWP units leaves no writable width in ${width} units`,
    "Widen the column or decrease the left and right padding to leave at least one unit");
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
export function expand(checked: ReturnType<typeof readRecipe>, data: MemoData, memo: DerivedMemo) {
  const { recipe, formats } = checked;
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
  // Collect every rendered heading, including substituted text and repeated instances.
  const stripHeadings = new Set<string>();
  const values = Object.fromEntries(proseFields.map(key => [key, data[key]]));
  Object.assign(values, memo.comparison, { total: memo.total });
  const instances = (repeat?: "tasks" | "budget"): readonly (Item | undefined)[] =>
    repeat ? memo[repeat] : [undefined];

  function region(parts: RecipePart[], field: string, section?: number): Blocks {
    const blocks: Blocks = [];
    const params: Record<string, string> = {};
    // Restore only recipe-specific fields after component validation and text substitution.
    const finish: ((filled: Blocks) => void)[] = [];
    let disabled: UnavailablePart | undefined;
    let hasAvailablePart = false;
    let sequence = 0;
    function paragraph(content: Content, item?: Item, list?: string, id?: string): Paragraph {
      charge("blocks");
      const text = display(content, values, item);
      charge("text", text.length);
      charge("runs");
      // A line break may create both a break run and a new text run.
      for (const c of text) if (c === "\n") charge("runs", 2);
      const style = typeof content === "string" ? undefined : content.style;
      if (recipe.sectionStrips && id && isStripHeading(style, text)) stripHeadings.add(id);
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
      const blocked = checked.blocked.get(part.id);
      if (blocked) {
        unavailable.push(blocked);
        disabled ??= blocked;
        continue;
      }
      hasAvailablePart = true;
      const at = `${field}[${index}]`;
      if (part.type === "paragraph") {
        for (const item of instances(part.repeat)) {
          const id = item ? part.id + ":" + item.id : part.id;
          objectIds.push(id);
          // 2.7.0 compiles one section anchor before the first body block.
          if (section !== undefined) targets.set(id, { section, paragraph: blocks.length + 1 });
          const position = blocks.length;
          blocks.push(paragraph(part.content, item, part.list, id));
          if (part.keepLines !== undefined || part.keepWithNext !== undefined) finish.push(filled => {
            const block = filled[position];
            if (block?.type !== "paragraph") return;
            if (part.keepLines !== undefined) block.keep_lines = part.keepLines;
            if (part.keepWithNext !== undefined) block.keep_with_next = part.keepWithNext;
          });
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
      const widths = part.columns.map(hwpUnits);
      const position = blocks.length;
      const formatRows: ((target: Table["rows"][number]) => void)[] = [];
      if (part.type === "bars") {
        let hasFill = false;
        for (const [i, item] of memo[part.repeat].entries()) {
          objectIds.push(part.id + ":" + item.id);
          charge("cells", part.columns.length);
          const count = barCells(Reflect.get(item, part.valueField), `${part.repeat}[${i}].${part.valueField}`,
            part.scale, part.cellCount);
          hasFill ||= count > 0;
          rows.push({ cells: [
            { blocks: [paragraph({ field: part.labelField }, item)] },
            ...Array.from({ length: part.cellCount }, () => ({ blocks: [paragraph("")] })),
          ] });
          formatRows.push(target => {
            for (let k = 1; k <= count; k++) Object.assign(target.cells[k]!, formats.get(part));
          });
        }
        if (hasFill) widths.forEach((width, i) => checkPadding(width, undefined, `${at}.columns[${i}]`));
      } else {
        // Count only rows that will be emitted. A later formatted row enables
        // native padding checks for the entire table, including earlier cells.
        let height = 0;
        let headers = 0;
        let formatted = formats.has(part) || part.align !== undefined || part.outerMarginMm !== undefined;
        for (const [i, row] of part.rows.entries()) {
          const count = instances(row.repeat).length;
          if (!count) continue;
          if (row.header) {
            if (headers !== height) refuse("recipe_invalid", `${at}.rows[${i}].header`,
              `table ${part.id} row ${height} is outside the leading header group`,
              "Move all header rows before the body or remove this header flag");
            headers += count;
          }
          height += count;
          formatted ||= formattedRow(row, formats);
        }
        // The first free expanded row for each column. Only the component sees
        // the finished grid, so diagnose a fully covered row here with its source.
        const free = part.columns.map(() => 0);
        for (const [rowIndex, row] of part.rows.entries()) {
          const rowPath = `${at}.rows[${rowIndex}]`;
          const source = rowPath + ".cells";
          for (const item of instances(row.repeat)) {
            objectIds.push(item ? row.id + ":" + item.id : row.id);
            charge("cells", part.columns.length);
            const r = rows.length;
            if (free.every(end => end > r)) refuse("recipe_invalid", source,
              `table ${part.id} row ${r} is fully covered by spans`, "Shorten a span so this row has its own cell");
            let column = 0;
            const cells = row.cells.map((cell, k) => {
              while (column < free.length && free[column]! > r) column++;
              const colSpan = typeof cell === "string" ? undefined : cell.colSpan;
              const rowSpan = typeof cell === "string" ? undefined : cell.rowSpan;
              if (rowSpan && r + rowSpan > height) refuse("recipe_invalid", `${source}[${k}].rowSpan`,
                `table ${part.id} row ${r} spans past the last row`, `Use a span from 1 to ${height - r}`);
              if (rowSpan && r < headers && r + rowSpan > headers) refuse("recipe_invalid", `${source}[${k}].rowSpan`,
                `table ${part.id} row ${r} spans across the header boundary`, `Use a span from 1 to ${headers - r}`);
              const end = column + (colSpan ?? 1);
              if (end > free.length) refuse("recipe_invalid", `${source}[${k}]`,
                `table ${part.id} row ${r} exceeds ${free.length} columns`, "Shorten the span or remove a cell");
              let width = 0;
              for (; column < end; column++) {
                if (free[column]! > r) refuse("recipe_invalid", `${source}[${k}]`,
                  `table ${part.id} row ${r} overlaps column ${column}`, "Shorten the overlapping span");
                free[column] = r + (rowSpan ?? 1);
                width += widths[column]!;
              }
              if (formatted) {
                const own = typeof cell === "string" ? undefined : cell.paddingMm;
                const rowPadding = row.cellDefaults?.paddingMm;
                const tablePadding = part.cellDefaults?.paddingMm;
                const field = own !== undefined ? `${source}[${k}].paddingMm`
                  : rowPadding !== undefined ? rowPath + ".cellDefaults.paddingMm"
                  : tablePadding !== undefined ? at + ".cellDefaults.paddingMm" : `${source}[${k}]`;
                checkPadding(width, own ?? rowPadding ?? tablePadding, field);
              }
              return {
                blocks: [paragraph(cell, item)],
                ...(colSpan && { col_span: colSpan }), ...(rowSpan && { row_span: rowSpan }),
              };
            });
            if (!nonempty(cells) || free.some(end => end <= r)) refuse("recipe_invalid", source,
              `table ${part.id} row ${r} is incomplete`, `Cover all ${free.length} columns`);
            rows.push({ cells });
            formatRows.push(target => {
              if (row.heightMm !== undefined) target.height_mm = row.heightMm;
              if (row.header !== undefined) target.header = row.header;
              if (row.cellDefaults) target.cell_defaults = structuredClone(formats.get(row)!);
              row.cells.forEach((cell, i) => {
                if (typeof cell !== "string" && formats.has(cell)) Object.assign(target.cells[i]!, structuredClone(formats.get(cell)));
              });
            });
          }
        }
      }
      if (!nonempty(rows)) refuse("recipe_data", `${field}[${index}]`, "table has no expanded rows",
        "Add an item to the repeated array or include a fixed row");
      const columns = part.columns.map(width_mm => ({ width_mm }));
      if (!nonempty(columns)) refuse("recipe_invalid", `${field}[${index}].columns`,
        "empty table", "Define at least one column");
      blocks.push({ type: "table", columns, rows });
      finish.push(filled => {
        const table = filled[position];
        if (table?.type !== "table") return;
        table.id = part.id;
        if (part.type === "table") {
          if (part.align !== undefined) table.align = part.align;
          if (part.placement !== undefined) table.placement = part.placement;
          if (part.keepWithNext !== undefined) table.keep_with_next = part.keepWithNext;
          if (part.outerMarginMm !== undefined) table.outer_margin_mm = structuredClone(part.outerMarginMm);
          if (part.cellDefaults) table.cell_defaults = formats.get(part)!;
        }
        table.rows.forEach((row, i) => formatRows[i]!(row));
      });
    }
    if (!hasAvailablePart && disabled) refuse("recipe_version", field, disabled.reason.replace(/\.$/, ""), "Choose an available part");
    if (!blocks.length) refuse("recipe_data", field, "no available content in region",
      "Add an available paragraph or supply items for repetition");
    const filled: Blocks = guarded(() => substituteParams(validateComponent({
      name: recipe.id, description: "Expanded recipe", params, lists: recipe.lists, blocks,
    }, recipe.id)).blocks);
    for (const apply of finish) apply(filled);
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
  const assets = new Set<string>();
  for (const visual of recipe.visuals ?? []) {
    if (checked.blocked.has(visual.target.split(":")[0]!)) continue;
    assets.add(visual.asset);
    charge("text", visual.alt.length);
    objectIds.push(visual.id);
  }
  charge("assets", assets.size);
  return { sections, targets, stripHeadings, unavailable, objectIds };
}
