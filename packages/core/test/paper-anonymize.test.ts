import { describe, expect, it } from "vitest";
import {
  PAPER_ANONYMIZE_MIN_VERSION,
  normalizePaperNames,
  parseAnonymizeReport,
  paperAnonymizeVersionSupported,
} from "../src/paper-anonymize.js";

// Captured from ahwp 2.6.0 on the synthetic seeded final manuscript. Paths
// are replaced because the parser deliberately removes both from its result.
const scanReport = {
  contract: "anonymize-report-v1",
  input: "input.hwpx",
  output: null,
  needles: 7,
  unresolved_roles: [],
  scrubbed: null,
  findings: [
    { field: "author", kind: "summary" },
    { address: "0.3", kind: "role_paragraph", role: "author" },
    { address: "0.3", kind: "literal", needle: 0, occurrences: 1 },
    { address: "0.3", kind: "literal", needle: 3, occurrences: 1 },
    { address: "0.3", kind: "literal", needle: 4, occurrences: 1 },
    { address: "0.3", kind: "unsupported_location", location: "raw_list", needle: 0 },
    { address: "0.3", kind: "unsupported_location", location: "raw_list", needle: 2 },
    { address: "0.4", kind: "role_paragraph", role: "author_en" },
    { address: "0.4", kind: "literal", needle: 1, occurrences: 1 },
    { address: "0.4", kind: "literal", needle: 5, occurrences: 1 },
    { address: "0.5", kind: "role_paragraph", role: "affiliation" },
    { address: "0.6", kind: "role_paragraph", role: "affiliation_en" },
    { address: "0.28", kind: "literal", needle: 0, occurrences: 1 },
    { address: "0.33", kind: "role_paragraph", role: "acknowledgement" },
    { address: "0.34", kind: "role_paragraph", role: "bio_heading" },
    { address: "0.35", kind: "role_paragraph", role: "bio" },
    { address: "0.35", kind: "literal", needle: 0, occurrences: 1 },
    { address: "0.35", kind: "literal", needle: 4, occurrences: 1 },
    { kind: "preview_text", needle: 0 },
    { kind: "preview_text", needle: 1 },
    { kind: "preview_text", needle: 2 },
    { kind: "preview_text", needle: 3 },
    { kind: "preview_text", needle: 4 },
    { kind: "preview_text", needle: 5 },
    { kind: "preview_image" },
  ],
  clean: false,
};

// Captured from the same binary run after -o wrote a clean HWP5 copy.
const copyReport = {
  contract: "anonymize-report-v1",
  input: "input.hwpx",
  output: "blind-review.hwp",
  needles: 7,
  unresolved_roles: [],
  scrubbed: {
    deleted_paragraphs: 7,
    removed_strings: 6,
    metadata: { cleared: ["author"], masked: {}, refused_locations: {}, verified: true },
  },
  findings: [],
  clean: true,
};

describe("anonymize-report-v1", () => {
  it("accepts real scan and copy reports, while omitting engine paths", () => {
    const scan = parseAnonymizeReport(scanReport);
    const copy = parseAnonymizeReport(copyReport);
    expect(scan).toMatchObject({ contract: "anonymize-report-v1", needles: 7, clean: false });
    expect(scan.findings.map(finding => finding.kind)).toContain("unsupported_location");
    expect(copy.scrubbed).toMatchObject({ deleted_paragraphs: 7, removed_strings: 6 });
    expect(Object.keys(scan)).not.toContain("input");
    expect(Object.keys(scan)).not.toContain("output");
    expect(Object.keys(copy)).not.toContain("input");
    expect(Object.keys(copy)).not.toContain("output");
  });

  it("accepts and drops additive v1 report fields", () => {
    expect(parseAnonymizeReport({ ...copyReport, math_conversions: [] })).toEqual(parseAnonymizeReport(copyReport));
  });

  it("accepts the public report shape after private input and output paths are removed", () => {
    const { input: _input, output: _output, ...publicReport } = scanReport;
    expect(parseAnonymizeReport(publicReport)).toEqual(parseAnonymizeReport(scanReport));
    expect(() => parseAnonymizeReport({ ...publicReport, input: "private" })).toThrow(/input\/output/);
  });

  it.each([
    { ...scanReport, contract: "anonymize-report-v2" },
    (() => { const value = { ...scanReport } as Record<string, unknown>; delete value.findings; return value; })(),
    { ...scanReport, findings: [{ kind: "future_finding" }] },
    { ...scanReport, clean: true },
    { ...scanReport, findings: [{ kind: "literal", needle: 7, address: "0.1", occurrences: 1 }] },
  ])("refuses malformed reports instead of treating them as clean", value => {
    expect(() => parseAnonymizeReport(value)).toThrow(/Invalid paper anonymize report:/);
  });
});

describe("paper anonymize names and version", () => {
  it("trims, drops blanks and exact duplicates while preserving order", () => {
    expect(normalizePaperNames(["  Synthetic Author  ", "", "Synthetic Author", "Second Author"])).toEqual([
      "Synthetic Author", "Second Author",
    ]);
  });

  it("requires stable agent-hwp 2.6.0", () => {
    expect(PAPER_ANONYMIZE_MIN_VERSION).toBe("2.6.0");
    expect(paperAnonymizeVersionSupported("2.5.9")).toBe(false);
    expect(paperAnonymizeVersionSupported("2.6.0-rc.1")).toBe(false);
    expect(paperAnonymizeVersionSupported("2.6.0")).toBe(true);
    expect(paperAnonymizeVersionSupported("2.7.0")).toBe(true);
    expect(paperAnonymizeVersionSupported("v2.6.0")).toBe(false);
  });
});
