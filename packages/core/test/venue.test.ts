import { expect, it } from "vitest";
import { lintOptions, parseVenueProfile, type VenueProfileV1 } from "../src/venue.js";

const base = { contract: "venue-profile-v1", id: "demo", source: { url: "https://example.org/guide", read_date: "2026-12-13" } };
const full = {
  ...base,
  abstract_length: { unit: "characters", max: 600 },
  abstract_en_words: { unit: "words", min: 0, max: 150 },
  keyword_count: { unit: "items", min: 3, max: 5 },
  page_limit: 10,
  required_blocks: { all: ["title", "references"], review: ["abstract"], final: ["authors", "orcid"] },
  caption_language: "korean",
  caption_placement: { figure: "bottom", table: "top" },
  blind_review: { required_on: ["review"] },
  reference_format: { style: "numeric", doi_required: false, korean_requires_english: true, max_count: 30 },
};

it("accepts a minimal and a full venue profile unchanged", () => {
  expect(parseVenueProfile(base)).toBe(base);
  expect(parseVenueProfile(full)).toBe(full);
});

it.each<[string, unknown]>([
  ["profile", []],
  ["profile.source", { contract: "venue-profile-v1", id: "demo" }],
  ["profile.contract", { ...base, contract: "venue-profile-v2" }],
  ["profile.id", { ...base, id: " " }],
  ["profile.id", { ...base, id: "가".repeat(65) }],
  ["profile.source.url", { ...base, source: { ...base.source, url: "javascript:alert(1)" } }],
  ["profile.source.url", { ...base, source: { ...base.source, url: "https://example.org/a b" } }],
  ["profile.source.read_date", { ...base, source: { ...base.source, read_date: "2026-02-30" } }],
  ["profile.page_limitt", { ...base, page_limitt: 3 }],
  ["profile.constructor", { ...base, constructor: 1 }],
  ["profile.page_limit", { ...base, page_limit: 1.5 }],
  ["profile.keyword_count.unit", { ...base, keyword_count: { unit: "words", max: 3 } }],
  ["profile.keyword_count", { ...base, keyword_count: { unit: "items" } }],
  ["profile.keyword_count", { ...base, keyword_count: { unit: "items", min: 5, max: 3 } }],
  ["profile.required_blocks.review", { ...base, required_blocks: { review: ["authors"] } }],
  ["profile.required_blocks.final", { ...base, required_blocks: { final: ["title", "title"] } }],
  ["profile.blind_review.required_on", { ...base, blind_review: {} }],
  ["profile.reference_format.max_count", { ...base, reference_format: { max_count: 0 } }],
])("names %s when it is not valid", (at, raw) => {
  expect(() => parseVenueProfile(raw)).toThrow(`Invalid venue profile at ${at};`);
});

it("reads every form of the lint options and refuses an unknown variant", () => {
  const venue = base as VenueProfileV1;
  expect(lintOptions()).toEqual({});
  expect(lintOptions("report")).toEqual({ profile: "report" });
  expect(lintOptions({ venue, variant: "final" })).toEqual({ venue, variant: "final" });
  expect(() => lintOptions({ venue, variant: "draft" as never })).toThrow(/variant/);
});
