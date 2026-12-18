import { describe, expect, it } from "vitest";
import { categoryColor, deriveTheme, DOCUMENT_PALETTES } from "../src/themes.js";

describe("document themes", () => {
  it("derives the named roles without changing the four declared colours", () => {
    expect(Object.keys(DOCUMENT_PALETTES)).toEqual(["navy", "teal"]);
    for (const palette of Object.values(DOCUMENT_PALETTES)) {
      const { colors, warnings } = deriveTheme(palette);
      expect(colors).toMatchObject(palette);
      expect(warnings).toEqual([]);
      for (const role of ["text", "midTone", "rule", "tableHead", "paleMain", "paleAccent"] as const) {
        expect(colors[role]).toMatch(/^#[0-9A-F]{6}$/);
      }
      expect(new Set(Object.values(colors)).size).toBe(10);
    }
    expect(deriveTheme(DOCUMENT_PALETTES.navy).colors.text).toBe("#0A1425");
  });

  it("keeps each category on the same role across reordering and a theme switch", () => {
    const navy = deriveTheme(DOCUMENT_PALETTES.navy);
    const teal = deriveTheme(DOCUMENT_PALETTES.teal);
    const keys = ["training", "devices", "support", "travel", "other"];
    const original = keys.map(k => categoryColor(navy, k));
    expect(new Set(original).size).toBe(2);
    expect(keys.toReversed().map(k => categoryColor(navy, k))).toEqual(original.toReversed());
    expect(keys.map(k => categoryColor(teal, k))).toEqual(original.map(
      color => color === navy.colors.categoryA ? teal.colors.categoryA : teal.colors.categoryB,
    ));
  });

  it("flags insufficient contrast and refuses a malformed palette", () => {
    const weak = deriveTheme({ ...DOCUMENT_PALETTES.teal, accent: "#FFFFFF" });
    expect(weak.warnings).toContainEqual({ code: "low_contrast", field: "accent", value: "#FFFFFF on #FFFFFF" });
    expect(() => deriveTheme({ ...DOCUMENT_PALETTES.teal, main: "navy" }))
      .toThrow(expect.objectContaining({ code: "recipe_theme", field: "palette.main" }));
  });
});
