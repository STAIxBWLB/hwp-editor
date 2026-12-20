import { categoryColor, type DocumentTheme } from "../themes.js";
import { array, bounded, identifier, label, record, refuse } from "./guards.js";

export interface BudgetItem {
  id: string;
  category: string;
  label: string;
  quantity: number;
  unitPrice: number;
  unit: string;
}

export interface MemoTask {
  id: string;
  category: string;
  label: string;
  startMonth: number;
  endMonth: number;
}

export const proseFields = [
  "title", "metadata", "summary", "indicators", "targets", "risks", "request", "source",
] as const;

export interface MemoData extends Partial<Record<typeof proseFields[number], string>> {
  title: string;
  budget: readonly BudgetItem[];
  tasks: readonly MemoTask[];
  suppliedTotal?: number;
  /** Levels are in their original units. Rates are in percent, e.g. 65, not 0.65. */
  comparison?: { before: number; after: number; beforePercent: number; afterPercent: number };
}

export type MemoWarning =
  | { code: "zero_total"; field: "budget" }
  | { code: "total_mismatch"; field: "suppliedTotal"; supplied: number; computed: number }
  | { code: "visual_on_strip_heading"; field: string };

export const MAX_REPETITIONS = 256;

/** Compare totals at the same precision used to print them. Keep the underlying amounts unrounded. */
export const memoDecimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 12 });

/**
 * A checked data number, returned normalised: a `-0` read from JSON is not below
 * zero, so the bound passes it while every formatter prints "-0".
 */
function number(value: unknown, field: string, min = 0, max = Number.MAX_VALUE): number {
  bounded(value, field, min, max, "recipe_data");
  return value === 0 ? 0 : value;
}

function checkItem(item: BudgetItem | MemoTask, field: string, seen: Set<string>, keys: string[]) {
  record(item, field, ["id", "category", "label", ...keys], "recipe_data");
  identifier(item.id, field + ".id", seen, "recipe_data");
  label(item.category, field + ".category", "recipe_data");
  label(item.label, field + ".label", "recipe_data");
}

/** Never update the input, including independent indicators, to reconcile a computed value. */
export function deriveMemo(data: MemoData, theme: DocumentTheme) {
  record(data, "data", [...proseFields, "budget", "tasks", "comparison", "suppliedTotal"], "recipe_data");
  for (const key of proseFields) {
    if (key === "title" || data[key] !== undefined) label(data[key], "data." + key, "recipe_data");
  }
  array(data.budget, "budget", MAX_REPETITIONS, "recipe_data");
  array(data.tasks, "tasks", MAX_REPETITIONS, "recipe_data");
  const warnings: MemoWarning[] = [];
  const ids = new Set<string>();
  let total = 0;
  const amounts = data.budget.map((item, i) => {
    const field = `budget[${i}]`;
    checkItem(item, field, ids, ["quantity", "unitPrice", "unit"]);
    label(item.unit, field + ".unit", "recipe_data");
    const quantity = number(item.quantity, field + ".quantity");
    const unitPrice = number(item.unitPrice, field + ".unitPrice");
    const amount = number(quantity * unitPrice, field + ".amount");
    total += amount;
    number(total, "budget.total");
    return { ...item, quantity, unitPrice, amount, color: categoryColor(theme, item.category) };
  });
  if (total === 0) warnings.push({ code: "zero_total", field: "budget" });
  if (data.suppliedTotal !== undefined) {
    const supplied = number(data.suppliedTotal, "suppliedTotal");
    if (supplied !== total && memoDecimal.format(supplied) !== memoDecimal.format(total)) {
      warnings.push({ code: "total_mismatch", field: "suppliedTotal", supplied, computed: total });
    }
  }
  const budget = amounts.map(item => ({ ...item, share: total === 0 ? null : item.amount / total }));
  const series = budget.map(({ id, category, label, amount, color }) => ({ id, category, label, value: amount, color }));
  const tasks = data.tasks.map((item, i) => {
    const field = `tasks[${i}]`;
    checkItem(item, field, ids, ["startMonth", "endMonth"]);
    for (const key of ["startMonth", "endMonth"] as const) {
      number(item[key], field + "." + key, 1, 12);
      if (!Number.isInteger(item[key])) refuse("recipe_data", field + "." + key, "fractional month", "Enter a whole month from 1 to 12");
    }
    if (item.startMonth > item.endMonth) {
      refuse("recipe_data", field + ".endMonth", "end precedes the start month", "Choose the start month or a later month");
    }
    const color = categoryColor(theme, item.category);
    const cells = Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const active = item.startMonth <= month && month <= item.endMonth;
      return { month, active, label: item.label, color: active ? color : null };
    });
    return { ...item, color, cells };
  });
  let comparison;
  const c = data.comparison;
  if (c !== undefined) {
    record(c, "comparison", ["before", "after", "beforePercent", "afterPercent"], "recipe_data");
    const before = number(c.before, "comparison.before", -Number.MAX_VALUE);
    const after = number(c.after, "comparison.after", -Number.MAX_VALUE);
    const beforePercent = number(c.beforePercent, "comparison.beforePercent", 0, 100);
    const afterPercent = number(c.afterPercent, "comparison.afterPercent", 0, 100);
    const absoluteChange = number(after - before, "comparison.absoluteChange", -Number.MAX_VALUE);
    comparison = {
      before, after, beforePercent, afterPercent, absoluteChange,
      percentagePointChange: afterPercent - beforePercent,
    };
  }
  return { budget, total, series, tasks, comparison, warnings };
}

/** A bar uses the same positive scale and grid for every item in its table. */
export function barCells(value: unknown, field: string, scale: number, cellCount: number): number {
  bounded(value, field, 0, scale, "recipe_data");
  return Math.round((value / scale) * cellCount);
}

export type DerivedMemo = ReturnType<typeof deriveMemo>;
