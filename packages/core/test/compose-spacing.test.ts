import { describe, expect, it } from "vitest";
import { composeSpecForVersion, deepFreeze } from "../src/profiles.js";
import type { DocumentSpecV2 } from "../src/spec.js";

const spec: DocumentSpecV2 = deepFreeze({
  version: "2.0",
  document: {
    version: "1.0",
    page: { margin_left_mm: 22, margin_right_mm: 18 },
    styles: {
      body: { margin_left_mm: 7, margin_right_mm: 0, spacing_before_pt: 13, spacing_after_pt: 3,
        font_size_pt: 12, line_height_percent: 160, indent_first_line_mm: 4 },
      heading: { based_on: "body", bold: true },
    },
    sections: [{ page: { margin_left_mm: 10 }, blocks: [{ type: "break", kind: "page" }] }],
  },
});

describe("editor compose spacing", () => {
  it.each(["2.7.0", "2.7.99", "2.8.0-rc.1", "2.9.0-dev", "", "unknown", "2.8", "v2.8.0"])(
    "keeps the original values for %s", version => {
      expect(composeSpecForVersion(spec, version)).toEqual(spec);
    },
  );

  it.each(["2.8.0", "2.8.1+build.1", "2.10.0", "3.0.0"])(
    "halves only the four explicitly set paragraph values on %s", version => {
      const expected = structuredClone(spec);
      Object.assign(expected.document.styles!.body!, {
        margin_left_mm: 3.5, margin_right_mm: 0, spacing_before_pt: 6.5, spacing_after_pt: 1.5,
      });
      expect(composeSpecForVersion(spec, version)).toStrictEqual(expected);
      expect(spec.document.styles!.body!.spacing_before_pt).toBe(13);
    },
  );

  it("preserves the absence of a style table", () => {
    const plain = structuredClone(spec);
    delete plain.document.styles;
    expect(composeSpecForVersion(plain, "2.8.0")).toStrictEqual(plain);
  });
});
