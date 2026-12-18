import { describe, expect, it } from "vitest";
import { DOCUMENT_PALETTES, MEMO_RECIPE, type LayoutRow } from "@hwp-editor/core";
import { fieldSelection, memoDraft, memoTarget, resolveDraft } from "../src/memo-draft.js";

describe("institutional memo draft", () => {
  it.each([["60", 4800, 6300], ["55", 4400, 5900], ["0", 0, 1500]] as const)(
    "emits linked page totals and preserves independent indicators for %s devices", (value, amount, total) => {
      const draft = memoDraft(true);
      draft.budget[0]!.quantity = value;
      const { derived, spec } = resolveDraft(draft);
      expect(derived.budget[0]!.amount).toBe(amount);
      expect(derived.total).toBe(total);
      const blocks = spec.document.sections[0].blocks;
      const split = blocks.findIndex(b => b.type === "break");
      expect(split).toBeGreaterThan(0);
      for (const page of [blocks.slice(0, split), blocks.slice(split + 1)]) {
        expect(JSON.stringify(page)).toContain(total.toLocaleString("en-US"));
      }
      expect(JSON.stringify(blocks)).toContain("태블릿 60대");
      expect(JSON.stringify(blocks)).toContain("1,200장");
      expect(JSON.stringify(blocks)).toContain("검토");
      expect(derived.tasks).toHaveLength(4);
      expect(derived.tasks[0]!.cells).toHaveLength(12);
    },
  );

  it.each(["", "  ", "1e2", "-", "0x1", "12x"])("does not turn %j into an amount", text => {
    const draft = memoDraft(true);
    draft.budget[0]!.quantity = text;
    expect(() => resolveDraft(draft)).toThrow(expect.objectContaining({ field: "budget[0].quantity", code: "recipe_data" }));
  });

  it("keeps the document recipe and the blank form independent of edits", () => {
    const before = JSON.stringify(MEMO_RECIPE);
    const example = memoDraft(true);
    example.approval[0] = "기안";
    example.palette = "teal";
    const result = resolveDraft(example);
    expect(result.spec.document.styles?.Heading?.color).toBe(DOCUMENT_PALETTES.teal.main);
    expect(JSON.stringify(result.spec)).toContain("기안");
    expect(JSON.stringify(MEMO_RECIPE)).toBe(before);
    expect(memoDraft(false).data.title).toBe("");
    expect(memoDraft(false).budget[0]!.quantity).toBe("");
    expect(memoDraft(true).approval[0]).toBe("담당");
  });

  it("routes reversed month ranges to the affected task row", () => {
    const draft = memoDraft(true);
    draft.tasks[1]!.startMonth = "11";
    expect(() => resolveDraft(draft)).toThrow(expect.objectContaining({ field: "tasks[1].endMonth" }));
    expect(fieldSelection("tasks[1].endMonth")).toEqual({ part: "tasks", index: 1, key: "endMonth" });
  });

  it("targets only exact native addresses, never adjacent or calculated cells", () => {
    const row: LayoutRow = { id: "0123456789abcdef.0.17.0.7", kind: "cell", source_chars: null,
      box: { x0: 10, y0: 5, x1: 20, y1: 13 } };
    const draft = memoDraft(true);
    expect(memoTarget(row, draft)).toEqual({ part: "budget", index: 0, key: "quantity" });
    expect(memoTarget({ ...row, box: null }, draft)).toBeUndefined();
    expect(memoTarget({ ...row, id: row.id + ".0" }, draft)).toBeUndefined();
    expect(memoTarget({ ...row, id: "0123456789abcdef.0.17.0.10" }, draft)).toBeUndefined();
    expect(memoTarget({ ...row, kind: "para", id: "0123456789abcdef.0.7" }, draft)).toEqual({ part: "total" });
  });
});
