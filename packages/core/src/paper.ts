import type { DocumentHandle } from "./engine.js";

/** Paper inspection is available from agent-hwp 2.5.0. */
export const PAPER_MIN_VERSION = "2.5.0";
/** Reviewed role corrections are accepted by agent-hwp paper-map-v1 from 2.6.0. */
export const PAPER_REVIEW_MIN_VERSION = "2.6.0";
export const PAPER_METHODS = ["inspect", "build", "anonymize"] as const;
export type PaperMethod = (typeof PAPER_METHODS)[number];

export const PAPER_ROLES = [
  "title", "title_en", "author", "author_en", "affiliation", "affiliation_en",
  "abstract_heading", "abstract", "abstract_en", "keywords", "keywords_en",
  "heading1", "heading2", "heading3", "heading4", "body", "body_first",
  "caption_figure", "caption_table", "caption_equation", "table_text", "equation",
  "footnote", "acknowledgement", "reference_heading", "reference", "appendix_heading",
  "bio_heading", "bio",
] as const;
export type PaperRole = (typeof PAPER_ROLES)[number];
export type PaperConfidence = "high" | "low";
export type PaperEvidence = "name" | "english_name" | "numbered_name" | "numbered_english_name" | "reviewed";
export type PaperStyleKind = "paragraph" | "character" | "unknown";

export interface PaperStyle {
  id: number;
  name: string;
  english_name: string;
  kind: PaperStyleKind;
  body_paragraphs: number;
}

export interface PaperRoleProposal {
  style: PaperStyle;
  confidence: PaperConfidence;
  evidence: PaperEvidence;
}

export interface PaperPage {
  width: number;
  height: number;
  margin_left: number;
  margin_right: number;
  margin_top: number;
  margin_bottom: number;
  margin_header: number;
  margin_footer: number;
  gutter: number;
  attr: number;
  [key: string]: unknown;
}

export interface PaperBorderLine {
  line_type: number;
  width: number;
  color: number;
  [key: string]: unknown;
}

export interface PaperColumnDefinition {
  count: number;
  kind: number;
  direction: number;
  same_width: boolean;
  gap: number;
  widths?: number[];
  divider?: PaperBorderLine | null;
  [key: string]: unknown;
}

export interface PaperColumns {
  paragraph: number;
  control: number;
  definition: PaperColumnDefinition;
}

export interface PaperSection {
  section: number;
  page: PaperPage | null;
  columns: PaperColumns[];
}

export interface PaperBodyRange {
  section: number;
  start: number;
  end_exclusive: number;
}

export interface PaperFurnitureSlot {
  section: number;
  paragraph: number;
  control: number;
  kind: "header" | "footer";
  name: string;
  occurrences: number;
}

export interface PaperSummary {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  description?: string;
  last_saved_by?: string;
  create_time?: number;
  modify_time?: number;
  [key: string]: unknown;
}

/**
 * The engine-owned paper-map-v1 result. Consumers may display it or pass it
 * back to the host, but must not infer or rewrite role assignments.
 */
export interface PaperMapV1 {
  contract: "paper-map-v1";
  template_sha256: string;
  roles: Partial<Record<PaperRole, PaperRoleProposal>>;
  missing: PaperRole[];
  unmapped: PaperStyle[];
  sections: PaperSection[];
  sample_body: PaperBodyRange | null;
  header_footer_slots: PaperFurnitureSlot[];
  summary: PaperSummary;
  caption_label?: Partial<Record<"figure" | "table" | "equation" | "section", string>>;
  caption_placement?: Partial<Record<"figure" | "table", "left" | "right" | "top" | "bottom">>;
  caption_en_layout?: "same_line_brackets" | "next_line";
  number_by_section?: boolean;
  native_caption_numbers?: boolean;
}

function paperVersionAtLeast(version: string, required: readonly [number, number, number]): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (match === null) return false;
  const actual = [Number(match[1]), Number(match[2]), Number(match[3])];
  for (let index = 0; index < required.length; index += 1) {
    const difference = actual[index]! - required[index]!;
    if (difference !== 0) return difference > 0;
  }
  return match[4] === undefined;
}

export function paperVersionSupported(version: string): boolean {
  return paperVersionAtLeast(version, [2, 5, 0]);
}

export function paperReviewVersionSupported(version: string): boolean {
  return paperVersionAtLeast(version, [2, 6, 0]);
}

function invalid(field: string): never {
  throw new Error(`Invalid paper map: ${field}; upgrade to the agent-hwp 2.5.0 paper-map-v1 contract and retry.`);
}

function object(raw: unknown, field: string): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) invalid(field);
  return raw as Record<string, unknown>;
}

function checkKeys(
  value: Record<string, unknown>,
  field: string,
  required: readonly string[],
  optional: readonly string[] = [],
  allowExtra = false,
): void {
  for (const key of required) if (!Object.hasOwn(value, key)) invalid(`${field}.${key}`);
  if (!allowExtra) {
    const allowed = new Set([...required, ...optional]);
    for (const key of Object.keys(value)) if (!allowed.has(key)) invalid(`${field}.${key}`);
  }
}

function string(raw: unknown, field: string): string {
  if (typeof raw !== "string") invalid(field);
  return raw;
}

function integer(raw: unknown, field: string): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) invalid(field);
  return raw;
}

function values(raw: unknown, field: string): unknown[] {
  if (!Array.isArray(raw)) invalid(field);
  return raw;
}

function role(raw: unknown, field: string): PaperRole {
  if (typeof raw !== "string" || !(PAPER_ROLES as readonly string[]).includes(raw)) invalid(field);
  return raw as PaperRole;
}

function parseStyle(raw: unknown, field: string): void {
  const value = object(raw, field);
  checkKeys(value, field, ["id", "name", "english_name", "kind", "body_paragraphs"]);
  integer(value.id, `${field}.id`);
  string(value.name, `${field}.name`);
  string(value.english_name, `${field}.english_name`);
  if (value.kind !== "paragraph" && value.kind !== "character" && value.kind !== "unknown") invalid(`${field}.kind`);
  integer(value.body_paragraphs, `${field}.body_paragraphs`);
}

function parsePage(raw: unknown, field: string): void {
  const value = object(raw, field);
  const dimensions = ["width", "height", "margin_left", "margin_right", "margin_top", "margin_bottom", "margin_header", "margin_footer", "gutter", "attr"];
  checkKeys(value, field, dimensions, [], true);
  for (const key of dimensions) integer(value[key], `${field}.${key}`);
}

function parseColumnDefinition(raw: unknown, field: string): void {
  const value = object(raw, field);
  checkKeys(value, field, ["count", "kind", "direction", "same_width", "gap"], ["widths", "divider"], true);
  for (const key of ["count", "kind", "direction", "gap"]) integer(value[key], `${field}.${key}`);
  if (typeof value.same_width !== "boolean") invalid(`${field}.same_width`);
  if (value.widths !== undefined) values(value.widths, `${field}.widths`).forEach((width, index) => integer(width, `${field}.widths[${index}]`));
  if (value.divider !== undefined && value.divider !== null) {
    const divider = object(value.divider, `${field}.divider`);
    checkKeys(divider, `${field}.divider`, ["line_type", "width", "color"], [], true);
    for (const key of ["line_type", "width", "color"]) integer(divider[key], `${field}.divider.${key}`);
  }
}

function parseProposal(raw: unknown, field: string): void {
  const value = object(raw, field);
  checkKeys(value, field, ["style", "confidence", "evidence"]);
  parseStyle(value.style, `${field}.style`);
  if (value.confidence !== "high" && value.confidence !== "low") invalid(`${field}.confidence`);
  if (!["name", "english_name", "numbered_name", "numbered_english_name", "reviewed"].includes(String(value.evidence))) invalid(`${field}.evidence`);
}

function parseSummary(raw: unknown): void {
  const value = object(raw, "summary");
  const stringFields = ["title", "author", "subject", "keywords", "description", "last_saved_by"];
  for (const key of stringFields) if (Object.hasOwn(value, key)) string(value[key], `summary.${key}`);
  for (const key of ["create_time", "modify_time"]) {
    if (Object.hasOwn(value, key) && (typeof value[key] !== "number" || !Number.isInteger(value[key]) || (value[key] as number) < 0)) invalid(`summary.${key}`);
  }
}

function parseCaptionLabel(raw: unknown): void {
  const value = object(raw, "caption_label");
  const keys = ["figure", "table", "equation", "section"] as const;
  checkKeys(value, "caption_label", [], keys);
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) continue;
    const label = string(value[key], `caption_label.${key}`);
    const length = Array.from(label).length;
    if (length < 1 || length > 128) invalid(`caption_label.${key}`);
  }
}

function parseCaptionPlacement(raw: unknown): void {
  const value = object(raw, "caption_placement");
  const keys = ["figure", "table"] as const;
  checkKeys(value, "caption_placement", [], keys);
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) continue;
    const placement = value[key];
    if (typeof placement !== "string" || !["left", "right", "top", "bottom"].includes(placement)) {
      invalid(`caption_placement.${key}`);
    }
  }
}

/** Validate paper-map-v1 and return the original object without projecting it. */
export function parsePaperMap(raw: unknown): PaperMapV1 {
  const value = object(raw, "map");
  checkKeys(
    value,
    "map",
    ["contract", "template_sha256", "roles", "missing", "unmapped", "sections", "sample_body", "header_footer_slots", "summary"],
    ["caption_label", "caption_placement", "caption_en_layout", "number_by_section", "native_caption_numbers"],
  );
  if (value.contract !== "paper-map-v1") invalid("contract");
  if (typeof value.template_sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(value.template_sha256)) invalid("template_sha256");
  if (Object.hasOwn(value, "caption_label")) parseCaptionLabel(value.caption_label);
  if (Object.hasOwn(value, "caption_placement")) parseCaptionPlacement(value.caption_placement);
  if (Object.hasOwn(value, "caption_en_layout") && value.caption_en_layout !== "same_line_brackets" && value.caption_en_layout !== "next_line") {
    invalid("caption_en_layout");
  }
  for (const key of ["number_by_section", "native_caption_numbers"]) {
    if (Object.hasOwn(value, key) && typeof value[key] !== "boolean") invalid(key);
  }

  const roles = object(value.roles, "roles");
  for (const [key, proposal] of Object.entries(roles)) {
    role(key, "roles key");
    parseProposal(proposal, `roles.${key}`);
  }
  values(value.missing, "missing").forEach((entry, index) => role(entry, `missing[${index}]`));
  values(value.unmapped, "unmapped").forEach((entry, index) => parseStyle(entry, `unmapped[${index}]`));
  values(value.sections, "sections").forEach((entry, index) => {
    const field = `sections[${index}]`;
    const section = object(entry, field);
    checkKeys(section, field, ["section", "page", "columns"]);
    integer(section.section, `${field}.section`);
    if (section.page === null) {
      // A null page is a valid engine result when the section has no page definition.
    } else {
      parsePage(section.page, `${field}.page`);
    }
    values(section.columns, `${field}.columns`).forEach((columnRaw, columnIndex) => {
      const columnField = `${field}.columns[${columnIndex}]`;
      const column = object(columnRaw, columnField);
      checkKeys(column, columnField, ["paragraph", "control", "definition"]);
      integer(column.paragraph, `${columnField}.paragraph`);
      integer(column.control, `${columnField}.control`);
      parseColumnDefinition(column.definition, `${columnField}.definition`);
    });
  });
  if (value.sample_body !== null) {
    const body = object(value.sample_body, "sample_body");
    checkKeys(body, "sample_body", ["section", "start", "end_exclusive"]);
    for (const key of ["section", "start", "end_exclusive"]) integer(body[key], `sample_body.${key}`);
  }
  values(value.header_footer_slots, "header_footer_slots").forEach((entry, index) => {
    const field = `header_footer_slots[${index}]`;
    const slot = object(entry, field);
    checkKeys(slot, field, ["section", "paragraph", "control", "kind", "name", "occurrences"]);
    for (const key of ["section", "paragraph", "control", "occurrences"]) integer(slot[key], `${field}.${key}`);
    if (slot.kind !== "header" && slot.kind !== "footer") invalid(`${field}.kind`);
    string(slot.name, `${field}.name`);
  });
  parseSummary(value.summary);
  return raw as PaperMapV1;
}

export function parsePaperMethods(raw: unknown): PaperMethod[] {
  return values(raw, "capabilities.paperMethods").map((method, index) => {
    if (!(PAPER_METHODS as readonly unknown[]).includes(method)) invalid(`capabilities.paperMethods[${index}]`);
    return method as PaperMethod;
  });
}
