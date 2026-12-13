import { HwpEngineError } from "./errors.js";
import { parsePaperMap, type PaperMapV1 } from "./paper.js";
import type { PaperBuildVariant } from "./paper-build.js";
import type { LintProfile } from "./templates.js";

type Limit<Unit extends string> = { unit: Unit; min?: number; max?: number };
type BlindBlock = "title" | "title_en" | "abstract" | "abstract_en" | "keywords" | "keywords_en" | "references";
type Block = BlindBlock | "authors" | "acknowledgement" | "bio" | "orcid";

/**
 * Venue rules as data: the host or the user supplies them, and they record what a
 * venue's page said on `source.read_date`, not what the venue asks for today.
 */
export interface VenueProfileV1 {
  contract: "venue-profile-v1";
  id: string;
  source: { url: string; read_date: string };
  abstract_length?: Limit<"characters" | "words">;
  abstract_en_words?: Limit<"words">;
  keyword_count?: Limit<"items">;
  page_limit?: number;
  required_blocks?: { all?: BlindBlock[]; review?: BlindBlock[]; final?: Block[] };
  caption_language?: "english" | "korean";
  caption_placement?: { figure?: "top" | "bottom"; table?: "top" | "bottom" };
  blind_review?: { required_on: "review"[] };
  reference_format?: {
    style?: "any" | "numeric" | "author_year";
    doi_required?: boolean;
    korean_requires_english?: boolean;
    max_count?: number;
  };
}

/** Lint a built paper against venue rules too. Needs `venue-lint` in `Capabilities.paperFeatures`. */
export interface VenueLint {
  profile?: LintProfile;
  venue: VenueProfileV1;
  variant: PaperBuildVariant;
  /**
   * The role map of this document, with the roles a person assigned. Without it the host
   * inspects the document, which finds only the roles that the style names show.
   */
  map?: PaperMapV1;
}

/** Answers the path of the first value the contract refuses, or null. */
type Check = (value: unknown, at: string) => string | null;

const test = (accept: (value: unknown) => boolean): Check => (value, at) => accept(value) ? null : at;
const oneOf = (...allowed: unknown[]): Check => test(value => allowed.includes(value));
const integer = (min: number, max: number): Check => test(value => Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max);
const uniqueOf = (...allowed: string[]): Check => test(value => Array.isArray(value) && new Set(value).size === value.length && value.every(item => allowed.includes(item)));
const fields = (known: Record<string, Check>, required: string[] = []): Check => (value, at) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return at;
  const missing = required.find(key => !Object.hasOwn(value, key));
  if (missing !== undefined) return `${at}.${missing}`;
  for (const [key, item] of Object.entries(value)) {
    const problem = Object.hasOwn(known, key) ? known[key]!(item, `${at}.${key}`) : `${at}.${key}`;
    if (problem !== null) return problem;
  }
  return null;
};
const limit = (...units: string[]): Check => (value, at) => {
  const problem = fields({ unit: oneOf(...units), min: integer(0, 1_000_000), max: integer(1, 1_000_000) }, ["unit"])(value, at);
  if (problem !== null) return problem;
  const { min, max } = value as Limit<string>;
  return min === undefined && max === undefined || min !== undefined && max !== undefined && min > max ? at : null;
};
const calendarDate = (value: unknown): boolean => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

const BLIND_BLOCKS = ["title", "title_en", "abstract", "abstract_en", "keywords", "keywords_en", "references"];
const checkProfile = fields({
  contract: oneOf("venue-profile-v1"),
  id: test(value => typeof value === "string" && value.trim() !== "" && [...value].length <= 64),
  source: fields({
    url: test(value => typeof value === "string" && /^https?:\/\/[^/?#\s\p{Cc}]+[^\s\p{Cc}]*$/u.test(value)),
    read_date: test(calendarDate),
  }, ["url", "read_date"]),
  abstract_length: limit("characters", "words"),
  abstract_en_words: limit("words"),
  keyword_count: limit("items"),
  page_limit: integer(1, 1000),
  required_blocks: fields({
    all: uniqueOf(...BLIND_BLOCKS),
    review: uniqueOf(...BLIND_BLOCKS),
    final: uniqueOf(...BLIND_BLOCKS, "authors", "acknowledgement", "bio", "orcid"),
  }),
  caption_language: oneOf("english", "korean"),
  caption_placement: fields({ figure: oneOf("top", "bottom"), table: oneOf("top", "bottom") }),
  blind_review: fields({ required_on: uniqueOf("review") }, ["required_on"]),
  reference_format: fields({
    style: oneOf("any", "numeric", "author_year"),
    doi_required: oneOf(true, false),
    korean_requires_english: oneOf(true, false),
    max_count: integer(1, 10_000),
  }),
}, ["contract", "id", "source"]);

/** Validate venue-profile-v1 as the engine does: an unknown field is refused, not ignored. */
export function parseVenueProfile(raw: unknown): VenueProfileV1 {
  const problem = checkProfile(raw, "profile");
  if (problem !== null) {
    throw new HwpEngineError("bad_request", `Invalid venue profile at ${problem}; correct it against venue-profile-v1 and retry.`);
  }
  return raw as VenueProfileV1;
}

/** The one reading of `lint`'s second argument, shared by every engine. */
export function lintOptions(options?: LintProfile | VenueLint): Partial<VenueLint> {
  if (typeof options !== "object") return options === undefined ? {} : { profile: options };
  if (options.variant !== "review" && options.variant !== "final") {
    throw new HwpEngineError("bad_request", "Invalid lint variant; select review or final and retry.");
  }
  return { ...(options.profile === undefined ? {} : { profile: options.profile }), venue: parseVenueProfile(options.venue), variant: options.variant, ...(options.map === undefined ? {} : { map: parsePaperMap(options.map) }) };
}
