import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PAPER_METHODS, PAPER_MIN_VERSION, PAPER_ROLES, parsePaperMap, parsePaperMethods, paperVersionSupported } from "../src/paper.js";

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
    expect(() => parsePaperMap({ ...map, roles: { ...roles, title_en: { ...title, evidence: "reviewed" } } })).toThrow(/evidence/);
    expect(() => parsePaperMap({ ...map, missing: ["made_up"] })).toThrow(/missing\[0\]/);
    expect(() => parsePaperMethods(["build"])).toThrow(/paperMethods/);
    expect(parsePaperMethods(["inspect"])).toEqual(["inspect"]);
  });
});

describe("paper inspection capability", () => {
  it("gates on the stable 2.5.0 release", () => {
    expect(PAPER_MIN_VERSION).toBe("2.5.0");
    expect(PAPER_METHODS).toEqual(["inspect"]);
    expect(PAPER_ROLES).toContain("caption_figure");
    expect(paperVersionSupported("2.4.9")).toBe(false);
    expect(paperVersionSupported("2.5.0-rc.1")).toBe(false);
    expect(paperVersionSupported("2.5.0")).toBe(true);
    expect(paperVersionSupported("2.6.0")).toBe(true);
  });
});
