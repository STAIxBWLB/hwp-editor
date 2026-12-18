import { useId } from "react";
import type { JSX } from "react";
import { MAX_REPETITIONS, type DerivedMemo } from "@hwp-editor/core";
import { useHwpEditorContext } from "./context.js";
import { type MemoDraft, type Part } from "./memo-draft.js";

export const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 12 });
export interface MemoFieldsProps {
  draft: MemoDraft;
  derived: DerivedMemo | undefined;
  part: Part;
  rowId: string;
  problem: { field: string; message: string } | null;
  change: (draft: MemoDraft, group?: string, rowId?: string) => void;
  chooseRow: (id: string) => void;
  link: () => void;
}

type FieldKey = "unit" | "unitPrice" | "quantity" | "label" | "startMonth" | "endMonth";

export function MemoFields(props: MemoFieldsProps): JSX.Element {
  const { draft, derived, part, rowId, problem, change } = props;
  const { t } = useHwpEditorContext();
  const errorId = useId();
  function input(field: string, title: string, value: string, update: (next: MemoDraft, value: string) => void,
    mode: "numeric" | "text" | "multi" = "text") {
    const invalid = problem?.field === field;
    const attrs = {
      value, "aria-label": title, "data-field": field, "aria-invalid": invalid,
      "aria-describedby": invalid ? errorId : undefined,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const next = structuredClone(draft);
        update(next, e.target.value);
        change(next, field);
      },
    };
    return (
      <label key={field} className="hwped-memo-field">
        <span>{title}</span>
        {mode === "multi" ? <textarea {...attrs} className="hwped-textarea" rows={5} />
          : <input {...attrs} className="hwped-input" type="text" inputMode={mode === "numeric" ? "decimal" : "text"} />}
        {invalid && <small id={errorId}>{problem.message}</small>}
      </label>
    );
  }

  function amount(label: string, value: number | undefined, suffix = "") {
    return <div className="hwped-memo-amount"><span>{label}</span>
      <output>{value === undefined ? "-" : decimal.format(value) + suffix}</output></div>;
  }

  const total = <>
    {amount(t("memo.total"), derived?.total)}
    <p className="hwped-hint">{t("memo.basis")}</p>
    <button type="button" className="hwped-btn" onClick={props.link}>
      {t(part === "total" ? "memo.return" : "memo.linked")}
    </button>
  </>;
  if (part === "total") return total;
  if (part === "approval") return <>{draft.approval.map((role, i) =>
    input(`approval[${i}]`, t("memo.role") + " " + (i + 1), role, (d, value) => { d.approval[i] = value; }))}</>;
  if (part === "comparison") {
    return <>
      <div className="hwped-memo-pair">{(["before", "after", "beforePercent", "afterPercent"] as const).map(key =>
        input("comparison." + key, t(`memo.${key}`), draft.comparison[key],
          (d, value) => { d.comparison[key] = value; }, "numeric"))}</div>
      {amount(t("memo.change"), derived?.comparison?.absoluteChange)}
      {amount(t("memo.points"), derived?.comparison?.percentagePointChange)}
    </>;
  }
  if (part !== "tasks" && part !== "budget") {
    return input("data." + part, t(`memo.${part}`), draft.data[part], (d, value) => { d.data[part] = value; },
      part === "title" || part === "source" ? "text" : "multi");
  }

  const rows = draft[part];
  const index = Math.max(0, rows.findIndex(r => r.id === rowId));
  const row = rows[index]!;
  const cell = (key: FieldKey) => {
    const column = key === "label" || key === "unit" ? "text" : "numeric";
    const fields: Partial<Record<FieldKey, string>> = row;
    return input(`${part}[${index}].${key}`, t(`memo.${key}`), fields[key]!,
      (d, value) => { Object.assign(d[part][index]!, { [key]: value }); }, column);
  };
  const add = (duplicate: boolean) => {
    if (rows.length >= MAX_REPETITIONS) return;
    let serial = rows.length + 1;
    while (rows.some(item => item.id === part + serial)) serial++;
    const id = part + serial;
    const next = structuredClone(draft);
    const blank = { id, category: id, label: "" };
    if (part === "budget") next.budget.splice(index + 1, 0, duplicate
      ? { ...next.budget[index]!, id } : { ...blank, unit: "", unitPrice: "", quantity: "" });
    else next.tasks.splice(index + 1, 0, duplicate
      ? { ...next.tasks[index]!, id } : { ...blank, startMonth: "", endMonth: "" });
    change(next, undefined, id);
  };
  const move = (offset: number) => {
    const next = structuredClone(draft);
    const items = next[part];
    [items[index], items[index + offset]] = [items[index + offset]!, items[index]!];
    change(next, undefined, row.id);
  };
  const remove = () => {
    const next = structuredClone(draft);
    next[part].splice(index, 1);
    change(next, undefined, next[part][Math.min(index, rows.length - 2)]!.id);
  };
  const cost = derived?.budget[index];
  const task = derived?.tasks[index];
  return <>
    <select aria-label={t("memo.row")} className="hwped-input" value={row.id}
      onChange={event => props.chooseRow(event.target.value)}>
      {rows.map((item, i) => <option key={item.id} value={item.id}>
        {i + 1}. {item.label || t(part === "budget" ? "memo.item" : "memo.task")}
      </option>)}
    </select>
    <div className="hwped-memo-row" key={row.id}>
      {cell("label")}
      {part === "budget" ? <>
        <div className="hwped-memo-pair">{cell("quantity")}{cell("unit")}</div>
        {cell("unitPrice")}
        {amount(t("memo.amount"), cost?.amount)}
        {cost && <div className="hwped-memo-formula">{decimal.format(cost.quantity)} × {decimal.format(cost.unitPrice)}</div>}
        {amount(t("memo.share"), cost?.share == null ? undefined : Number((cost.share * 100).toFixed(2)), "%")}
        {total}
      </> : <>
        <div className="hwped-memo-pair">{cell("startMonth")}{cell("endMonth")}</div>
        {task && <div className="hwped-memo-months" aria-label={task.label}>
          {task.cells.map(c => <span key={c.month} data-active={c.active}>{c.month}{c.active && <b>×</b>}</span>)}
        </div>}
      </>}
    </div>
    <div className="hwped-memo-actions">
      <button type="button" className="hwped-btn" disabled={!index} onClick={() => move(-1)}><span aria-hidden="true">↑ </span>{t("memo.up")}</button>
      <button type="button" className="hwped-btn" disabled={index + 1 === rows.length} onClick={() => move(1)}><span aria-hidden="true">↓ </span>{t("memo.down")}</button>
      <button type="button" className="hwped-btn" disabled={rows.length >= MAX_REPETITIONS} onClick={() => add(false)}>+ {t("memo.add")}</button>
      <button type="button" className="hwped-btn" disabled={rows.length >= MAX_REPETITIONS} onClick={() => add(true)}>{t("memo.duplicate")}</button>
      <button type="button" className="hwped-btn hwped-btn-danger" disabled={rows.length < 2} onClick={remove}>{t("memo.remove")}</button>
    </div>
  </>;
}
