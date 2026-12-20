/**
 * The generated DocumentSpec types must accept the plain values the schemas
 * accept. The schemas add checks through `allOf` (a `minItems` beside a
 * `$ref`, two `pattern`s on one string); typed as written, each becomes an
 * intersection with an index signature that no array or string satisfies.
 * The generator preserves the array minimum and removes check-only intersections.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, expectTypeOf, it } from "vitest";
import { validateComponent, type Component } from "../src/components.js";
import type { BlockChart, Blocks, Table, TextBox, Visual } from "../src/generated/document-spec-v2.js";
import type { EditOp } from "../src/ops.js";

// `pnpm typecheck` is the guard for these three: a regenerated file that
// brings the intersections back fails to compile here.
const series: BlockChart["data"]["series"] = [{ name: "2026", values: [1, 4, 2.5], x_values: [] }];
const alt: Visual["alt"] = "A bar chart of three values";
const text: TextBox["text"] = "Note";

describe("generated DocumentSpec types", () => {
  it("keeps plain arrays and strings assignable", () => {
    expect(series[0].values).toEqual([1, 4, 2.5]);
    expect(series[0].x_values).toEqual([]);
    expectTypeOf<typeof series[number]["values"]>().toEqualTypeOf<[number, ...number[]]>();
    expectTypeOf<typeof series[number]["x_values"]>().toEqualTypeOf<number[] | undefined>();
    expect([alt, text]).toEqual(["A bar chart of three values", "Note"]);
  });

  it("carries no index-signature intersection on a string or number array", () => {
    const generated = readFileSync(
      fileURLToPath(new URL("../src/generated/document-spec-v2.ts", import.meta.url)),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(generated).toContain("values: [number, ...(number)[]]\n");
    expect(generated).toContain("x_values?: ChartValues\n");
    expect(generated).toContain("alt: string\n");
    expect(generated).not.toMatch(/&\s*string\)/);
    expect(generated).not.toMatch(/ChartValues\s*&/);
  });
});

// Preserve inferred block types so a named object with unsupported fields
// cannot bypass a fresh literal's excess-key check.
type InsertBlock = Extract<EditOp, { kind: "insert-blocks" }>["blocks"][number];
type ComponentBlock = Component["blocks"][number];
function tableWith<B extends Blocks[number]>(block: B) {
  const blocks: B[] = [block];
  return {
    type: "table", columns: [{ width_mm: 40 }], rows: [{ cells: [{ blocks }] }],
  } satisfies Table;
}

describe("block types at the edit and component boundaries", () => {
  const image = { type: "image", path: "map.png", width_mm: 20 } satisfies Blocks[number];
  const table = tableWith(image);
  const caption = { text: "Example" };
  const validate = (block: Blocks[number]) =>
    validateComponent({ name: "example", description: "Example", params: {}, blocks: [block] }, "example");

  it("accepts nested component tables for insertion and composition", () => {
    expectTypeOf(tableWith(table)).toExtend<ComponentBlock>();
    expectTypeOf<ComponentBlock>().toExtend<InsertBlock>();
    expectTypeOf<InsertBlock>().toExtend<Blocks[number]>();
    type EmptyRow = Omit<typeof table, "rows"> & { rows: [{ cells: [] }] };
    expectTypeOf<EmptyRow>().not.toExtend<InsertBlock>();
    expectTypeOf<EmptyRow>().not.toExtend<ComponentBlock>();
    expect(validate(tableWith(table)).blocks).toEqual([tableWith(table)]);
  });

  it("keeps charts exclusive to composition even in nested cells", () => {
    const chart: BlockChart = { type: "chart", width_mm: 30, height_mm: 20, data: { kind: "bar", series } };
    const nested = tableWith(tableWith(chart));
    expectTypeOf(nested).toExtend<Blocks[number]>();
    expectTypeOf(chart).not.toExtend<InsertBlock>();
    expectTypeOf(nested).not.toExtend<InsertBlock>();
    expectTypeOf(chart).not.toExtend<ComponentBlock>();
    expectTypeOf(nested).not.toExtend<ComponentBlock>();
    expect(() => validate(nested)).toThrow("blocks[0].rows[0].cells[0].blocks[0].rows[0].cells[0].blocks[0].type");
  });

  it("excludes captions and ids from component tables and block images at every level", () => {
    expectTypeOf({ ...table, caption }).not.toExtend<ComponentBlock>();
    expectTypeOf({ ...table, id: "t" }).not.toExtend<ComponentBlock>();
    expectTypeOf({ ...image, caption }).not.toExtend<ComponentBlock>();
    expectTypeOf({ ...image, id: "i" }).not.toExtend<ComponentBlock>();
    expectTypeOf(tableWith({ ...table, caption })).not.toExtend<ComponentBlock>();
    expectTypeOf(tableWith({ ...table, id: "t" })).not.toExtend<ComponentBlock>();
    expectTypeOf(tableWith({ ...image, caption })).not.toExtend<ComponentBlock>();
    expectTypeOf(tableWith({ ...image, id: "i" })).not.toExtend<ComponentBlock>();
    for (const block of [table, image]) {
      expect(() => validate(tableWith({ ...block, caption }))).toThrow("blocks[0].rows[0].cells[0].blocks[0].caption");
      expect(() => validate(tableWith({ ...block, id: "x" }))).toThrow("blocks[0].rows[0].cells[0].blocks[0].id");
    }
  });
});
