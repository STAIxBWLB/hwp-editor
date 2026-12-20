import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PAPER_METHODS, PAPER_MIN_VERSION, PAPER_REVIEW_MIN_VERSION, PAPER_ROLES, parsePaperMap, parsePaperMethods, paperReviewVersionSupported, paperVersionSupported } from "../src/paper.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/paper-map-v1.json", import.meta.url), "utf8")) as unknown;

describe("paper-map-v1", () => {
  it("accepts the map emitted for the seeded paper template and returns the same object", () => {
    const parsed = parsePaperMap(fixture);
    expect(parsed).toBe(fixture);
    expect(parsed.contract).toBe("paper-map-v1");
    expect(Object.keys(parsed.roles)).toContain("title_en");
    expect(parsed.roles.author?.evidence).toBe("name");
    expect(parsed.missing).toContain("title");
    expect(parsed.unmapped.some(style => style.name === "title_ko")).toBe(true);
    expect(parsed.template_sha256).toBe("fb4c42467444850341cf433faa164825af1bd00da274b81d1e0e306d6fa442b3");
  });

  it("accepts and preserves optional paper-map-v1 fields from agent-hwp 2.6.0", () => {
    const map = {
      ...(fixture as Record<string, unknown>),
      caption_label: { figure: "Fig.", table: "Table", equation: "Eq.", section: "Section" },
      caption_placement: { figure: "top", table: "bottom" },
      caption_en_layout: "next_line",
      number_by_section: true,
    };

    const parsed = parsePaperMap(map);
    expect(parsed).toBe(map);
    expect(parsed.caption_label).toEqual({ figure: "Fig.", table: "Table", equation: "Eq.", section: "Section" });
    expect(parsed.caption_placement).toEqual({ figure: "top", table: "bottom" });
    expect(parsed.caption_en_layout).toBe("next_line");
    expect(parsed.number_by_section).toBe(true);
  });

  it("preserves 2.8.0 native caption numbering without adding it to older maps", () => {
    const legacy = parsePaperMap(fixture);
    expect(legacy).not.toHaveProperty("native_caption_numbers");
    for (const enabled of [false, true]) {
      const map = { ...legacy, native_caption_numbers: enabled };
      const parsed = parsePaperMap(map);
      expect(parsed).toBe(map);
      expect(parsed.native_caption_numbers).toBe(enabled);
    }
    for (const invalid of [null, 0, "false"]) {
      expect(() => parsePaperMap({ ...legacy, native_caption_numbers: invalid }))
        .toThrow(/native_caption_numbers/);
    }
  });

  it("validates optional paper-map-v1 fields against the 2.6.0 schema", () => {
    const map = {
      ...(fixture as Record<string, unknown>),
      caption_label: {},
      caption_placement: {},
      caption_en_layout: "same_line_brackets",
      number_by_section: false,
    };

    expect(() => parsePaperMap({ ...map, caption_label: { figure: "" } })).toThrow(/caption_label\.figure/);
    expect(() => parsePaperMap({ ...map, caption_label: { figure: "x".repeat(129) } })).toThrow(/caption_label\.figure/);
    expect(() => parsePaperMap({ ...map, caption_label: { other: "x" } })).toThrow(/caption_label\.other/);
    expect(() => parsePaperMap({ ...map, caption_placement: { figure: "center" } })).toThrow(/caption_placement\.figure/);
    expect(() => parsePaperMap({ ...map, caption_placement: { equation: "top" } })).toThrow(/caption_placement\.equation/);
    expect(() => parsePaperMap({ ...map, caption_en_layout: "same_line" })).toThrow(/caption_en_layout/);
    expect(() => parsePaperMap({ ...map, number_by_section: 1 })).toThrow(/number_by_section/);
    expect(() => parsePaperMap({ ...map, future_paper_option: true })).toThrow(/map\.future_paper_option/);
  });

  it("refuses a wrong contract, a missing required key, and an unknown role", () => {
    const map = fixture as Record<string, unknown>;
    expect(() => parsePaperMap({ ...map, contract: "paper-map-v2" })).toThrow(/contract/);
    const missingSummary = { ...map };
    delete missingSummary.summary;
    expect(() => parsePaperMap(missingSummary)).toThrow(/summary/);
    expect(() => parsePaperMap({ ...map, roles: { ...map.roles as object, made_up: {} } })).toThrow(/roles key/);
  });

  it("validates role evidence, missing roles, and capability method names", () => {
    const map = fixture as Record<string, unknown>;
    const roles = map.roles as Record<string, unknown>;
    const title = roles.title_en as Record<string, unknown>;
    const reviewed = parsePaperMap({ ...map, roles: { ...roles, title_en: { ...title, confidence: "high", evidence: "reviewed" } } });
    expect(reviewed.roles.title_en?.evidence).toBe("reviewed");
    expect(() => parsePaperMap({ ...map, roles: { ...roles, title_en: { ...title, evidence: "inferred" } } })).toThrow(/evidence/);
    expect(() => parsePaperMap({ ...map, missing: ["made_up"] })).toThrow(/missing\[0\]/);
    expect(parsePaperMethods(["inspect", "build"])).toEqual(["inspect", "build"]);
    expect(parsePaperMethods(["inspect"])).toEqual(["inspect"]);
  });
});

describe("paper inspection capability", () => {
  it("gates on the stable 2.5.0 release", () => {
    expect(PAPER_MIN_VERSION).toBe("2.5.0");
    expect(PAPER_METHODS).toEqual(["inspect", "build", "anonymize"]);
    expect(PAPER_ROLES).toContain("caption_figure");
    expect(paperVersionSupported("2.4.9")).toBe(false);
    expect(paperVersionSupported("2.5.0-rc.1")).toBe(false);
    expect(paperVersionSupported("2.5.0")).toBe(true);
    expect(paperVersionSupported("2.6.0")).toBe(true);
  });

  it("gates role review on the stable 2.6.0 release", () => {
    expect(PAPER_REVIEW_MIN_VERSION).toBe("2.6.0");
    expect(paperReviewVersionSupported("2.5.9")).toBe(false);
    expect(paperReviewVersionSupported("2.6.0-rc.1")).toBe(false);
    expect(paperReviewVersionSupported("2.6.0")).toBe(true);
    expect(paperReviewVersionSupported("2.7.0")).toBe(true);
  });
});
