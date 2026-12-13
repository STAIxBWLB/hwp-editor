import type { DocumentHandle } from "./engine.js";
import type { PaperMapV1 } from "./paper.js";
import { sniffDocumentFormat } from "./segments.js";

/** Blind-review scanning and copy generation require stable agent-hwp 2.6.0. */
export const PAPER_ANONYMIZE_MIN_VERSION = "2.6.0";

/** The copy under a neutral name. Never the host's name: it can be the source's, with an author in it. */
export function blindReviewCopy(data: Uint8Array): DocumentHandle {
  const format = sniffDocumentFormat(data);
  if (format === null) {
    throw new Error("Invalid paper anonymize response: the returned file is not HWP or HWPX; upgrade the host adapter to the agent-hwp 2.6.0 anonymize-report-v1 API and retry.");
  }
  return { name: `blind-review.${format}`, data };
}

export const PAPER_ANONYMIZE_ROLES = [
  "author", "author_en", "affiliation", "affiliation_en", "acknowledgement", "bio_heading", "bio",
] as const;
export type PaperAnonymizeRole = (typeof PAPER_ANONYMIZE_ROLES)[number];

export type PaperAnonymizeFinding =
  | { kind: "summary"; field: "author" | "last_saved_by" | "title" | "subject" | "keywords" | "description" }
  | { kind: "document_history" | "memos" | "track_change_authors"; count: number }
  | { kind: "role_paragraph"; role: PaperAnonymizeRole; address: string }
  | { kind: "literal"; needle: number; address: string; occurrences: number }
  | { kind: "file_name"; needle: number }
  | { kind: "unsupported_location"; location: "caption" | "raw_list"; address: string; needle: number }
  | { kind: "unsupported_location"; location: "caption" | "raw_list"; address: string; role: PaperAnonymizeRole }
  | { kind: "preview_text" | "stored_bytes"; needle: number }
  | { kind: "preview_image" };

export interface PaperAnonymizeScrubbed {
  deleted_paragraphs: number;
  removed_strings: number;
  metadata: unknown;
}

/** The caller-facing report intentionally excludes the engine's private input/output paths. */
export interface AnonymizeReportV1 {
  contract: "anonymize-report-v1";
  needles: number;
  unresolved_roles: PaperAnonymizeRole[];
  scrubbed: PaperAnonymizeScrubbed | null;
  findings: PaperAnonymizeFinding[];
  clean: boolean;
}

export interface PaperAnonymizeRequest {
  document: DocumentHandle;
  map?: PaperMapV1;
  names: string[];
  copy: boolean;
}

export interface PaperAnonymizeResult {
  report: AnonymizeReportV1;
  document: DocumentHandle | null;
}

function invalid(field: string): never {
  throw new Error(`Invalid paper anonymize report: ${field}; check ahwp --version, use agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION} or newer, and retry.`);
}

function object(raw: unknown, field: string): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) invalid(field);
  return raw as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, field: string, keys: readonly string[]): void {
  if (Object.keys(value).some(key => !keys.includes(key))) invalid(`${field}.additionalProperties`);
  for (const key of keys) if (!Object.hasOwn(value, key)) invalid(`${field}.${key}`);
}

function count(raw: unknown, field: string, minimum = 0): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < minimum) invalid(field);
  return raw;
}

function anonymizeRole(raw: unknown, field: string): PaperAnonymizeRole {
  if (typeof raw !== "string" || !(PAPER_ANONYMIZE_ROLES as readonly string[]).includes(raw)) invalid(field);
  return raw as PaperAnonymizeRole;
}

function address(raw: unknown, field: string): string {
  if (typeof raw !== "string" || !/^[0-9]+(?:\.[0-9]+)+$/u.test(raw)) invalid(field);
  return raw;
}

function finding(raw: unknown, index: number): PaperAnonymizeFinding {
  const field = `findings[${index}]`;
  const value = object(raw, field);
  switch (value.kind) {
    case "summary": {
      exactKeys(value, field, ["kind", "field"]);
      if (typeof value.field !== "string" || !["author", "last_saved_by", "title", "subject", "keywords", "description"].includes(value.field)) invalid(`${field}.field`);
      return { kind: "summary", field: value.field as Extract<PaperAnonymizeFinding, { kind: "summary" }>['field'] };
    }
    case "document_history": case "memos": case "track_change_authors": {
      exactKeys(value, field, ["kind", "count"]);
      return { kind: value.kind, count: count(value.count, `${field}.count`, 1) };
    }
    case "role_paragraph": {
      exactKeys(value, field, ["kind", "role", "address"]);
      return { kind: "role_paragraph", role: anonymizeRole(value.role, `${field}.role`), address: address(value.address, `${field}.address`) };
    }
    case "literal": {
      exactKeys(value, field, ["kind", "needle", "address", "occurrences"]);
      return {
        kind: "literal",
        needle: count(value.needle, `${field}.needle`),
        address: address(value.address, `${field}.address`),
        occurrences: count(value.occurrences, `${field}.occurrences`, 1),
      };
    }
    case "file_name": {
      exactKeys(value, field, ["kind", "needle"]);
      return { kind: "file_name", needle: count(value.needle, `${field}.needle`) };
    }
    case "unsupported_location": {
      if (value.location !== "caption" && value.location !== "raw_list") invalid(`${field}.location`);
      if (Object.hasOwn(value, "needle") === Object.hasOwn(value, "role")) invalid(`${field}.needle/role`);
      if (Object.hasOwn(value, "needle")) {
        exactKeys(value, field, ["kind", "location", "address", "needle"]);
        return {
          kind: "unsupported_location",
          location: value.location,
          address: address(value.address, `${field}.address`),
          needle: count(value.needle, `${field}.needle`),
        };
      }
      exactKeys(value, field, ["kind", "location", "address", "role"]);
      return {
        kind: "unsupported_location",
        location: value.location,
        address: address(value.address, `${field}.address`),
        role: anonymizeRole(value.role, `${field}.role`),
      };
    }
    case "preview_text": case "stored_bytes": {
      exactKeys(value, field, ["kind", "needle"]);
      return { kind: value.kind, needle: count(value.needle, `${field}.needle`) };
    }
    case "preview_image":
      exactKeys(value, field, ["kind"]);
      return { kind: "preview_image" };
    default:
      invalid(`${field}.kind`);
  }
}

/** Validate anonymize-report-v1 and omit private paths from engine or public reports. */
export function parseAnonymizeReport(raw: unknown): AnonymizeReportV1 {
  const value = object(raw, "report");
  const required = ["contract", "needles", "unresolved_roles", "scrubbed", "findings", "clean"] as const;
  for (const key of required) if (!Object.hasOwn(value, key)) invalid(`report.${key}`);
  if (value.contract !== "anonymize-report-v1") invalid("contract");
  const hasInput = Object.hasOwn(value, "input");
  const hasOutput = Object.hasOwn(value, "output");
  if (hasInput !== hasOutput) invalid("input/output");
  if (hasInput && typeof value.input !== "string") invalid("input");
  if (hasOutput && value.output !== null && typeof value.output !== "string") invalid("output");
  const needles = count(value.needles, "needles");

  if (!Array.isArray(value.unresolved_roles)) invalid("unresolved_roles");
  const unresolvedRoles = value.unresolved_roles.map((entry, index) => anonymizeRole(entry, `unresolved_roles[${index}]`));
  if (new Set(unresolvedRoles).size !== unresolvedRoles.length) invalid("unresolved_roles duplicate");

  let scrubbed: PaperAnonymizeScrubbed | null = null;
  if (value.scrubbed !== null) {
    const row = object(value.scrubbed, "scrubbed");
    exactKeys(row, "scrubbed", ["deleted_paragraphs", "removed_strings", "metadata"]);
    scrubbed = {
      deleted_paragraphs: count(row.deleted_paragraphs, "scrubbed.deleted_paragraphs"),
      removed_strings: count(row.removed_strings, "scrubbed.removed_strings"),
      metadata: row.metadata,
    };
  }

  if (!Array.isArray(value.findings)) invalid("findings");
  const findings = value.findings.map(finding);
  for (const [index, entry] of findings.entries()) {
    if ("needle" in entry && entry.needle >= needles) invalid(`findings[${index}].needle`);
  }
  if (typeof value.clean !== "boolean") invalid("clean");
  const clean = findings.length === 0 && unresolvedRoles.length === 0;
  if (value.clean !== clean) invalid("clean");
  if (scrubbed !== null && !clean) invalid("scrubbed.clean");

  return {
    contract: "anonymize-report-v1",
    needles,
    unresolved_roles: unresolvedRoles,
    scrubbed,
    findings,
    clean,
  };
}

/** Trim names, drop blank entries and exact duplicates while preserving order. */
export function normalizePaperNames(names: readonly string[]): string[] {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    if (typeof raw !== "string") throw new Error("Paper names must be strings; provide each name as plain text and retry.");
    const name = raw.trim();
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    normalized.push(name);
  }
  return normalized;
}

/** Stable releases from 2.6.0 support the released anonymize report contract. */
export function paperAnonymizeVersionSupported(version: string): boolean {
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
