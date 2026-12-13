import { Marked, type Token } from "marked";
import { parseDocument, stringify } from "yaml";
import { isImageAssetName } from "./assets.js";
import type { DocumentHandle, ImageAsset } from "./engine.js";
import { PAPER_ROLES, type PaperMapV1, type PaperRole } from "./paper.js";

/**
 * 2.6.0 introduced the build, but Hancom Office refuses the captioned documents it
 * writes, and it has no `--root`. 2.7.0 is the first release with both corrected.
 */
export const PAPER_BUILD_MIN_VERSION = "2.7.0";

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
  /** Images the manuscript refers to by name. Needs `Capabilities.paperImages`. */
  assets?: ImageAsset[];
  /** BibTeX or CSL-JSON file for `[@key]` citations. Needs `bibliography` in `Capabilities.paperFeatures`. */
  bibliography?: DocumentHandle;
  /**
   * Convert `$...$` and `$$...$$` in the body from LaTeX. Without it they stay literal text.
   * Needs `math` in `Capabilities.paperFeatures`.
   */
  math?: "latex";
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

/** Stable agent-hwp releases at or above `PAPER_BUILD_MIN_VERSION` support paper build. */
export function paperBuildVersionSupported(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (match === null || match[4] !== undefined) return false;
  const actual = [Number(match[1]), Number(match[2]), Number(match[3])];
  const required = PAPER_BUILD_MIN_VERSION.split(".").map(Number);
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

/** Replace only the Markdown after the front matter; the YAML block is copied exactly. */
export function writePaperBody(markdown: string, body: string): string {
  const block = splitFrontMatter(markdown);
  const text = body.replace(/\r\n|\r|\n/g, block.newline);
  // A manuscript that ends at its closing delimiter has no line break there yet.
  const closingNewline = block.closingNewline === "" && text !== "" ? block.newline : block.closingNewline;
  return `${block.bom}---${block.newline}${block.yaml}${block.closing}${closingNewline}${text}`;
}

/**
 * `![caption](name)`, the only image syntax a paper build accepts. A caption
 * holds no line break and no backtick, and brackets, backslashes and `<` only
 * as backslash escapes: a code span or inline HTML in a caption can move the
 * closing bracket, and the engine then opens another path than the one checked.
 */
const IMAGE_REFERENCE = /!\[((?:[^[\]\\<`\r\n]|\\[!-/:-@[-_{-~])*)\]\(([A-Za-z0-9._-]+)\)/gu;
const IMAGE_SYNTAX = /!\[|<\s*(?:[^\s<>/:]+:)?img\b/iu;

export interface PaperImageReferences {
  /** Image names in order of first use, without repeats. */
  names: string[];
  /** Image syntax is left that a build cannot check, such as a path, a URL or `<img>`. */
  unsupported: boolean;
}

/**
 * The images a manuscript body refers to. The client and the server share this one
 * grammar. The engine writes front matter values as text, so they are not read here;
 * `--root` holds if the engine ever splits the manuscript differently.
 */
export function paperImageReferences(manuscript: string): PaperImageReferences {
  let body = manuscript;
  try { body = splitFrontMatter(manuscript).body; } catch { /* Without front matter, everything is body. */ }
  const names = new Set<string>();
  const rest = body.replace(IMAGE_REFERENCE, (match, _caption: string, name: string) => {
    if (!isImageAssetName(name)) return match;
    names.add(name);
    return "";
  });
  return { names: [...names], unsupported: IMAGE_SYNTAX.test(rest) };
}

/**
 * Whether a build should convert math: the body has `$...$` or `$$...$$` outside code and figure captions.
 * The engine pairs dollar signs more loosely, so a wrong yes turns a price range such as
 * `US$5-$10` into an equation and loses the amount. As in Pandoc, no digit follows a closing
 * dollar sign; a dollar sign right after a Latin letter is a currency.
 */
export function paperHasMath(body: string): boolean {
  const text = (readableText(body) ?? body).replace(/(\{#fig:[A-Za-z0-9_.:-]+ caption_en=)"[^"\r\n]*"/g, "$1");
  return text.split(/\n[ \t]*\n/).some(paragraph =>
    /\$\$[^]+\$\$|(?<![A-Za-z$])\$(?![\s$])[^$]*(?<![\s$])\$(?!\d)/.test(paragraph.replace(/\\[^]/g, "\0")));
}

const LABEL_ID = /^[A-Za-z0-9_.:-]*[A-Za-z0-9]$/;
export type PaperLabelKind = "fig" | "tbl" | "eq" | "sec";

/** The token's Markdown, with code, raw HTML and images replaced by NUL: the engine reads no label or math there. */
function withoutCode(token: Token): string {
  if (token.type === "code" || token.type === "codespan" || token.type === "html" || token.type === "image") return "\0";
  const children: Token[] = token.type === "list" ? token.items
    : token.type === "table" ? [...token.header, ...token.rows.flat()].flatMap(cell => cell.tokens)
    : "tokens" in token ? token.tokens ?? [] : [];
  const text = children.map(withoutCode).join("");
  return text.includes("\0") ? text : token.raw;
}

/** The manuscript without code, raw HTML and images, or null when it is nested too deep to read. */
function readableText(manuscript: string): string | null {
  try {
    // A private instance, so options that a host sets on the shared `marked` do not apply.
    return new Marked().lexer(manuscript).map(withoutCode).join("");
  } catch (error) {
    // marked recurses per quote or list level, and this runs while the author types.
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/** Labels defined in the manuscript outside code, as `kind:id`, in document order without repeats. */
export function paperLabels(manuscript: string): string[] {
  const text = readableText(manuscript);
  if (text === null) return [];
  return [...new Set([...text.matchAll(/\{#((?:fig|tbl|eq|sec):[A-Za-z0-9_.:-]+)(?=[\s}])/g)].map(match => match[1]!))];
}

/**
 * The engine leaves any other character, Hangul included, as literal text without
 * an error, and drops a trailing `_` from a reference, so an id ends in a letter or digit.
 */
export function paperLabelIdValid(id: string): boolean {
  return LABEL_ID.test(id);
}

export interface PaperCaption {
  caption: string;
  captionEn?: string;
  /** Label id without its kind, for example `flow` in `fig:flow`. */
  id: string;
}

function labelAttribute(kind: PaperLabelKind, { captionEn, id }: PaperCaption): string {
  if (!paperLabelIdValid(id)) throw new Error("Invalid paper label id; use ASCII letters, digits and _ . : - only, and end with a letter or digit.");
  if (captionEn !== undefined && /["\r\n]/.test(captionEn)) throw new Error("Invalid English caption; remove double quotes and line breaks.");
  return `{#${kind}:${id}${captionEn ? ` caption_en="${captionEn}"` : ""}}`;
}

/** A captioned figure line. The caption is escaped, so it stays literal text. */
export function paperFigureMarkdown(name: string, caption: PaperCaption): string {
  if (!isImageAssetName(name)) throw new Error("Invalid paper image name; attach a PNG or JPEG image and select it.");
  if (/[`\r\n]/.test(caption.caption)) throw new Error("Invalid figure caption; remove backticks and line breaks.");
  return `![${caption.caption.replace(/[!-/:-@[-_{-~]/g, "\\$&")}](${name})${labelAttribute("fig", caption)}`;
}

/** Whether the LaTeX can stand between `$$` marks: not empty, no bare `$`, no trailing backslash. */
export function paperEquationLatexValid(latex: string): boolean {
  return latex.trim() !== "" && !/[$\\]/.test(latex.trim().replace(/\\[^]/g, ""));
}

/** A numbered display equation on one line: a line break could start a list or end the paragraph. */
export function paperEquationMarkdown(latex: string, id: string): string {
  if (!paperEquationLatexValid(latex)) throw new Error("Invalid equation; write LaTeX without dollar signs and without a trailing backslash.");
  return `$$${latex.trim().replace(/\s*[\r\n]+\s*/g, " ")}$$ ${labelAttribute("eq", { caption: "", id })}`;
}

/** An empty 2 x 2 table with its caption line. The engine takes a table caption as literal text. */
export function paperTableMarkdown(caption: PaperCaption): string {
  if (/[\r\n]/.test(caption.caption)) throw new Error("Invalid table caption; remove line breaks.");
  return `|  |  |\n| --- | --- |\n|  |  |\n\nTable: ${caption.caption} ${labelAttribute("tbl", caption)}`;
}
