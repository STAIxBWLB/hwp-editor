/**
 * The generated DocumentSpec types must accept the plain values the schemas
 * accept. The schemas add checks through `allOf` (a `minItems` beside a
 * `$ref`, two `pattern`s on one string); typed as written, each becomes an
 * intersection with an index signature that no array or string satisfies.
 * `scripts/gen-spec-types.mjs` drops those members before it compiles.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { BlockChart, TextBox, Visual } from "../src/generated/document-spec-v2.js";

// `pnpm typecheck` is the guard for these three: a regenerated file that
// brings the intersections back fails to compile here.
const series: BlockChart["data"]["series"] = [{ name: "2026", values: [1, 4, 2.5] }];
const alt: Visual["alt"] = "A bar chart of three values";
const text: TextBox["text"] = "Note";

describe("generated DocumentSpec types", () => {
  it("keeps plain arrays and strings assignable", () => {
    expect(series[0].values).toEqual([1, 4, 2.5]);
    expect([alt, text]).toEqual(["A bar chart of three values", "Note"]);
  });

  it("carries no index-signature intersection on a string or number array", () => {
    const generated = readFileSync(
      fileURLToPath(new URL("../src/generated/document-spec-v2.ts", import.meta.url)),
      "utf8",
    );
    expect(generated).toContain("values: ChartValues\n");
    expect(generated).toContain("alt: string\n");
    expect(generated).not.toMatch(/&\s*string\)/);
    expect(generated).not.toMatch(/ChartValues\s*&/);
  });
});
