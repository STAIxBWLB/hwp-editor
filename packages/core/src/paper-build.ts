import { parseDocument, stringify } from "yaml";
import type { DocumentHandle } from "./engine.js";
import { PAPER_ROLES, type PaperMapV1, type PaperRole } from "./paper.js";

/** Manuscript building and its report contract were introduced in agent-hwp 2.6.0. */
export const PAPER_BUILD_MIN_VERSION = "2.6.0";

export type PaperBuildVariant = "review" | "final";
export type PaperOmittedBlock =
  | "authors"
  | "affiliations"
  | "acknowledgement"
  | "orcid"
  | "bio"
  | "corresponding_author_footnotes"
  | "header";

export interface PaperBuildReportV1 {
  contract: "paper-build-report-v1";
  variant: PaperBuildVariant;
  roles_used: Partial<Record<PaperRole, number>>;
  roles_missing: PaperRole[];
  omitted_blocks: PaperOmittedBlock[];
  page_count: number;
}

/** agent-hwp PaperFrontMatter fields; extra keys stay attached so editing does not discard them. */
export interface PaperAuthor {
  name: string;
  name_en?: string | null;
  affiliation?: string | null;
  affiliation_en?: string | null;
  email?: string | null;
  orcid?: string | null;
  corresponding?: boolean;
  [key: string]: unknown;
}

export interface PaperHeader {
  volume?: string | null;
  number?: string | null;
  pages?: string | null;
  doi?: string | null;
  [key: string]: unknown;
}

export interface PaperFrontMatter {
  title: string;
  title_en?: string | null;
  authors?: PaperAuthor[];
  abstract?: string | null;
  abstract_en?: string | null;
  keywords?: string[];
  keywords_en?: string[];
  acknowledgement?: string | null;
  bio?: Record<string, string>;
  header?: PaperHeader | null;
  [key: string]: unknown;
}

export interface PaperManuscript {
  frontMatter: PaperFrontMatter;
  /** Markdown after the closing YAML delimiter, kept byte-for-byte on write. */
  body: string;
}

export interface PaperBuildRequest {
  template: DocumentHandle;
  map: PaperMapV1;
  manuscript: string;
  variant: PaperBuildVariant;
}

export interface PaperBuildResult {
  document: Uint8Array;
  report: PaperBuildReportV1;
}

const OMITTED_BLOCKS = [
  "authors",
  "affiliations",
  "acknowledgement",
  "orcid",
  "bio",
  "corresponding_author_footnotes",
  "header",
] as const satisfies readonly PaperOmittedBlock[];

function invalidReport(field: string): never {
  throw new Error(`Invalid paper build report: ${field}; check ahwp --version, use agent-hwp ${PAPER_BUILD_MIN_VERSION} or newer, and retry.`);
}

function invalidFrontMatter(field: string): never {
  throw new Error(`Invalid paper manuscript front matter: ${field}; correct the YAML fields and retry.`);
}

function object(raw: unknown, field: string): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) invalidReport(field);
  return raw as Record<string, unknown>;
}

function requiredKeys(value: Record<string, unknown>, field: string, keys: readonly string[]): void {
  for (const key of keys) if (!Object.hasOwn(value, key)) invalidReport(`${field}.${key}`);
}

function count(raw: unknown, field: string, minimum = 0): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < minimum) invalidReport(field);
  return raw;
}

function role(raw: string): raw is PaperRole {
  return (PAPER_ROLES as readonly string[]).includes(raw);
}

/**
 * Validate paper-build-report-v1: every known key is required and checked, and
 * invalid role names are refused. Other keys are additive v1 fields from a later
 * 2.x engine (for example `math_conversions`); they are accepted and dropped.
 */
export function parsePaperBuildReport(raw: unknown): PaperBuildReportV1 {
  const value = object(raw, "report");
  requiredKeys(value, "report", ["contract", "variant", "roles_used", "roles_missing", "omitted_blocks", "page_count"]);
  if (value.contract !== "paper-build-report-v1") invalidReport("contract");
  if (value.variant !== "review" && value.variant !== "final") invalidReport("variant");

  const usedRaw = object(value.roles_used, "roles_used");
  const rolesUsed: Partial<Record<PaperRole, number>> = {};
  for (const [key, amount] of Object.entries(usedRaw)) {
    if (!role(key)) invalidReport(`roles_used.${key}`);
    rolesUsed[key] = count(amount, `roles_used.${key}`, 1);
  }

  if (!Array.isArray(value.roles_missing)) invalidReport("roles_missing");
  const rolesMissing = value.roles_missing.map((entry, index) => {
    if (typeof entry !== "string" || !role(entry)) invalidReport(`roles_missing[${index}]`);
    return entry;
  });
  if (new Set(rolesMissing).size !== rolesMissing.length) invalidReport("roles_missing duplicate");

  if (!Array.isArray(value.omitted_blocks)) invalidReport("omitted_blocks");
  const omittedBlocks = value.omitted_blocks.map((entry, index) => {
    if (typeof entry !== "string" || !(OMITTED_BLOCKS as readonly string[]).includes(entry)) {
      invalidReport(`omitted_blocks[${index}]`);
    }
    return entry as PaperOmittedBlock;
  });
  if (new Set(omittedBlocks).size !== omittedBlocks.length) invalidReport("omitted_blocks duplicate");

  return {
    contract: "paper-build-report-v1",
    variant: value.variant,
    roles_used: rolesUsed,
    roles_missing: rolesMissing,
    omitted_blocks: omittedBlocks,
    page_count: count(value.page_count, "page_count"),
  };
}

/** Stable agent-hwp releases at or above 2.6.0 support paper build. */
export function paperBuildVersionSupported(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (match === null || match[4] !== undefined) return false;
  const actual = [Number(match[1]), Number(match[2]), Number(match[3])];
  const required = [2, 6, 0];
  for (let index = 0; index < required.length; index += 1) {
    const difference = actual[index]! - required[index]!;
    if (difference !== 0) return difference > 0;
  }
  return true;
}

interface FrontMatterBlock {
  bom: string;
  newline: "\n" | "\r\n";
  yaml: string;
  closing: "---" | "...";
  closingNewline: string;
  body: string;
}

function splitFrontMatter(markdown: string): FrontMatterBlock {
  const bom = markdown.startsWith("﻿") ? "﻿" : "";
  const input = markdown.slice(bom.length);
  const opening = input.startsWith("---\r\n") ? "\r\n" : input.startsWith("---\n") ? "\n" : null;
  if (opening === null) invalidFrontMatter("opening delimiter");

  const rest = input.slice(3 + opening.length);
  let cursor = 0;
  while (cursor < rest.length) {
    const newlineAt = rest.indexOf("\n", cursor);
    const lineEnd = newlineAt === -1 ? rest.length : newlineAt + 1;
    const rawLine = rest.slice(cursor, lineEnd);
    const content = rawLine.replace(/\r?\n$/, "");
    const lineEnding = rawLine.slice(content.length);
    if (content === "---" || content === "...") {
      return {
        bom,
        newline: opening,
        yaml: rest.slice(0, cursor),
        closing: content,
        closingNewline: lineEnding,
        body: rest.slice(lineEnd),
      };
    }
    cursor = lineEnd;
    if (newlineAt === -1) break;
  }
  invalidFrontMatter("closing delimiter");
}

function optionalStringFields(value: Record<string, unknown>, field: string, keys: readonly string[]): void {
  for (const key of keys) {
    const entry = value[key];
    if (entry !== undefined && entry !== null && typeof entry !== "string") invalidFrontMatter(`${field}.${key}`);
  }
}

function validateFrontMatter(raw: unknown): PaperFrontMatter {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) invalidFrontMatter("root mapping");
  const value = raw as Record<string, unknown>;
  if (typeof value.title !== "string") invalidFrontMatter("title");
  optionalStringFields(value, "front matter", ["title_en", "abstract", "abstract_en", "acknowledgement"]);

  for (const key of ["keywords", "keywords_en"] as const) {
    if (value[key] !== undefined && (!Array.isArray(value[key]) || value[key].some(entry => typeof entry !== "string"))) {
      invalidFrontMatter(key);
    }
  }
  if (value.authors !== undefined) {
    if (!Array.isArray(value.authors)) invalidFrontMatter("authors");
    value.authors.forEach((entry, index) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) invalidFrontMatter(`authors[${index}]`);
      const author = entry as Record<string, unknown>;
      if (typeof author.name !== "string") invalidFrontMatter(`authors[${index}].name`);
      optionalStringFields(author, `authors[${index}]`, ["name_en", "affiliation", "affiliation_en", "email", "orcid"]);
      if (author.corresponding !== undefined && typeof author.corresponding !== "boolean") invalidFrontMatter(`authors[${index}].corresponding`);
    });
  }
  if (value.bio !== undefined) {
    if (typeof value.bio !== "object" || value.bio === null || Array.isArray(value.bio) || Object.values(value.bio).some(entry => typeof entry !== "string")) invalidFrontMatter("bio");
  }
  if (value.header !== undefined && value.header !== null) {
    if (typeof value.header !== "object" || Array.isArray(value.header)) invalidFrontMatter("header");
    optionalStringFields(value.header as Record<string, unknown>, "header", ["volume", "number", "pages", "doi"]);
  }
  return raw as PaperFrontMatter;
}

/** Read known front matter fields while retaining unknown fields and the exact body text. */
export function parsePaperFrontMatter(markdown: string): PaperManuscript {
  const block = splitFrontMatter(markdown);
  const document = parseDocument(block.yaml);
  if (document.errors.length > 0) invalidFrontMatter("YAML syntax");
  return { frontMatter: validateFrontMatter(document.toJS()), body: block.body };
}

/** Replace only the YAML block; the Markdown body after its closing delimiter is copied exactly. */
export function writePaperFrontMatter(markdown: string, frontMatter: PaperFrontMatter): string {
  const block = splitFrontMatter(markdown);
  const validated = validateFrontMatter(frontMatter);
  const yaml = stringify(validated).replace(/\n/g, block.newline).replace(/(?:\r?\n)+$/, "");
  return `${block.bom}---${block.newline}${yaml}${block.newline}${block.closing}${block.closingNewline}${block.body}`;
}
