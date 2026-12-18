import { HwpEngineError } from "./errors.js";
import type { PageImage } from "./engine.js";

/**
 * The render diagnostics `render()` cannot return without changing its
 * result: the engine's own `hwp-render-report-v1` beside the page images.
 * Layout geometry travels on each `PageImage.layout`, exactly as it does for
 * `render()`; only the report is new here.
 *
 * `version` is this wire shape's own version, not the report's schema
 * version. A host that adds a field keeps version 1. A host that changes what
 * an existing field means must bump it, and this client refuses a version it
 * does not know rather than reading fields it cannot interpret.
 */
export interface RenderDiagnostics {
  version: 1;
  /** The same pages `render()` returns for the same options. */
  pages: PageImage[];
  /** Validated `hwp-render-report-v1` for these pages. */
  report: RenderReport;
}

export interface RenderReportIssue {
  code: string;
  severity: string;
  stage: string;
  count: number;
  /** SHA-256 of each sampled diagnostic; empty when the engine sampled none. */
  sample_sha256: string[];
  samples_complete: boolean;
  [field: string]: unknown;
}

export interface RenderReportFont {
  requested_sha256: string;
  requested_bold: boolean;
  /** Null when the engine resolved no family, as 2.7.0 writes it, never absent. */
  resolved_family_sha256: string | null;
  resolved_sha256: string | null;
  resolved_face_index: number | null;
  outcome: string;
  [field: string]: unknown;
}

export interface RenderReportFontCoverage {
  matched: number;
  substituted: number;
  missing: number;
  subset_fallback: number;
  substitution_free: boolean;
}

/**
 * The engine's `hwp-render-report-v1`, field for field as 2.7.0 writes it.
 * Fields the engine may grow are tolerated; the ones read here are refused
 * when they are missing or of the wrong kind, because a consumer that acts on
 * a report it could not validate is acting on guesses.
 */
export interface RenderReport {
  schema_version: string;
  contract: "hwp-render-report-v1";
  input: { format: string; bytes: number; sha256: string };
  format: string;
  dpi: number;
  total_pages: number;
  selected_pages: number[];
  font_coverage: RenderReportFontCoverage;
  font_resolution_complete: boolean;
  fonts: RenderReportFont[];
  issues: RenderReportIssue[];
  info: RenderReportIssue[];
  issue_count: number;
  info_count: number;
  issue_log_complete: boolean;
  issue_sha256: string;
  complete: boolean;
}

/**
 * Stable agent-hwp releases at or above this version emit the render report
 * this module validates. Verified against the released 2.7.0 binary and no
 * other; the report and layout flags themselves are older, but the contract
 * below was not checked there.
 */
export const RENDER_DIAGNOSTICS_MIN_VERSION = "2.7.0";

/** `renderDiagnostics` is available on stable agent-hwp at or above the floor. */
export function renderDiagnosticsVersionSupported(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (match === null || match[4] !== undefined) return false;
  const actual = [Number(match[1]), Number(match[2]), Number(match[3])];
  const required = RENDER_DIAGNOSTICS_MIN_VERSION.split(".").map(Number);
  for (let index = 0; index < required.length; index += 1) {
    const difference = actual[index]! - required[index]!;
    if (difference !== 0) return difference > 0;
  }
  return true;
}

export const RENDER_DIAGNOSTICS_NEXT_STEP =
  "check that the agent-hwp version pinned in cli-engine.ts emits hwp-render-report-v1 (schema 1.x)";

function invalid(cause: string): never {
  throw new HwpEngineError("failed", `invalid render report: ${cause}; ${RENDER_DIAGNOSTICS_NEXT_STEP}`);
}
function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid(`${field} must be an object`);
  return value as Record<string, unknown>;
}
function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) invalid(`${field} must be a nonempty string`);
  return value;
}
function digest(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) invalid(`${field} must be a lowercase SHA-256 hex digest`);
  return value;
}
function count(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalid(`${field} must be a nonnegative integer`);
  return value;
}
function thousands(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) invalid(`${field} must be a positive finite number`);
  return value;
}
function flag(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") invalid(`${field} must be a boolean`);
  return value;
}
/**
 * A field `hwp-render-report-v1` requires on every row of its kind. The engine
 * writes an unresolved value as `null` rather than dropping the key, so an
 * absent key is a host that did not send the field, not a font it could not
 * resolve.
 */
function present(row: Record<string, unknown>, key: string, field: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(row, key)) invalid(`${field}.${key} is required by hwp-render-report-v1`);
  return row[key];
}
/** A required field the schema allows to be `null`, refused when it is neither. */
function nullable<T>(value: unknown, parse: (value: unknown, field: string) => T, field: string): T | null {
  return value === null ? null : parse(value, field);
}
function digests(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) invalid(`${field} must be an array`);
  return value.map((entry, index) => digest(entry, `${field}[${index}]`));
}
function issue(value: unknown, field: string): RenderReportIssue {
  const row = object(value, field);
  const parsed: RenderReportIssue = {
    code: text(row.code, `${field}.code`),
    severity: text(row.severity, `${field}.severity`),
    stage: text(row.stage, `${field}.stage`),
    count: count(row.count, `${field}.count`),
    sample_sha256: digests(present(row, "sample_sha256", field), `${field}.sample_sha256`),
    samples_complete: flag(present(row, "samples_complete", field), `${field}.samples_complete`),
  };
  return { ...row, ...parsed };
}
function font(value: unknown, field: string): RenderReportFont {
  const row = object(value, field);
  const parsed: RenderReportFont = {
    requested_sha256: digest(row.requested_sha256, `${field}.requested_sha256`),
    requested_bold: flag(row.requested_bold, `${field}.requested_bold`),
    resolved_family_sha256: nullable(present(row, "resolved_family_sha256", field), digest, `${field}.resolved_family_sha256`),
    resolved_sha256: nullable(present(row, "resolved_sha256", field), digest, `${field}.resolved_sha256`),
    resolved_face_index: nullable(present(row, "resolved_face_index", field), count, `${field}.resolved_face_index`),
    outcome: text(row.outcome, `${field}.outcome`),
  };
  return { ...row, ...parsed };
}
function issues(value: unknown, field: string): RenderReportIssue[] {
  if (!Array.isArray(value)) invalid(`${field} must be an array`);
  return value.map((entry, index) => issue(entry, `${field}[${index}]`));
}

/**
 * Validate a `hwp-render-report-v1` document before any adapter exposes it.
 * An unknown `schema_version` or `contract` is refused here, with the same
 * sentence shape `parsePageLayout` uses for layout geometry.
 */
export function parseRenderReport(value: unknown): RenderReport {
  const raw = object(value, "report");
  if (raw.contract !== "hwp-render-report-v1") invalid("contract must be hwp-render-report-v1");
  if (typeof raw.schema_version !== "string" || !/^1[.][0-9]+$/.test(raw.schema_version)) invalid("schema_version must be 1.x");
  const input = object(raw.input, "report.input");
  const totalPages = count(raw.total_pages, "report.total_pages");
  if (totalPages === 0) invalid("report.total_pages must be positive");
  if (!Array.isArray(raw.selected_pages) || raw.selected_pages.length === 0) invalid("selected_pages must be a nonempty array");
  const selected = raw.selected_pages.map((entry, index) => count(entry, `report.selected_pages[${index}]`));
  if (selected.some(page => page === 0 || page > totalPages) || new Set(selected).size !== selected.length) {
    invalid("selected_pages must contain unique pages within total_pages");
  }
  const coverage = object(raw.font_coverage, "report.font_coverage");
  if (!Array.isArray(raw.fonts)) invalid("report.fonts must be an array");
  return {
    schema_version: raw.schema_version,
    contract: "hwp-render-report-v1",
    input: {
      format: text(input.format, "report.input.format"),
      bytes: count(input.bytes, "report.input.bytes"),
      sha256: digest(input.sha256, "report.input.sha256"),
    },
    format: text(raw.format, "report.format"),
    dpi: thousands(raw.dpi, "report.dpi"),
    total_pages: totalPages,
    selected_pages: selected,
    font_coverage: {
      matched: count(coverage.matched, "report.font_coverage.matched"),
      substituted: count(coverage.substituted, "report.font_coverage.substituted"),
      missing: count(coverage.missing, "report.font_coverage.missing"),
      subset_fallback: count(coverage.subset_fallback, "report.font_coverage.subset_fallback"),
      substitution_free: flag(coverage.substitution_free, "report.font_coverage.substitution_free"),
    },
    font_resolution_complete: flag(raw.font_resolution_complete, "report.font_resolution_complete"),
    fonts: raw.fonts.map((entry, index) => font(entry, `report.fonts[${index}]`)),
    issues: issues(raw.issues, "report.issues"),
    info: issues(raw.info, "report.info"),
    issue_count: count(raw.issue_count, "report.issue_count"),
    info_count: count(raw.info_count, "report.info_count"),
    issue_log_complete: flag(raw.issue_log_complete, "report.issue_log_complete"),
    issue_sha256: digest(raw.issue_sha256, "report.issue_sha256"),
    complete: flag(raw.complete, "report.complete"),
  };
}

/**
 * The diagnostics a transport returns, from its own decoded pages and the
 * answer's `diagnostics` field. Both transports obey this one rule so the two
 * cannot drift: a host that answers none, or a version this client does not
 * read, is a refusal, because a caller that asked for the report cannot go on
 * as if it had one, and pages read as though they carried it is the silent
 * failure.
 */
export function renderDiagnosticsFrom(
  pages: PageImage[],
  diagnostics: { version: number; report: unknown } | undefined,
): RenderDiagnostics {
  if (diagnostics === undefined) {
    throw new HwpEngineError(
      "unavailable",
      `the configured host returned no render diagnostics; upgrade agent-hwp to ${RENDER_DIAGNOSTICS_MIN_VERSION} or newer, or configure a host that advertises renderDiagnostics v1, then retry.`,
    );
  }
  const { version, report } = diagnostics;
  if (version !== 1) {
    throw new HwpEngineError(
      "unavailable",
      `the configured host answered render diagnostics version ${String(version)}, which this client cannot read; upgrade the client to one that reads version ${String(version)}, then retry.`,
    );
  }
  const parsed = parseRenderReport(report);
  // A report is this render's diagnostics only if it describes these pages:
  // one that names other pages, another format or another resolution belongs
  // to a different render, and publishing it beside these images would
  // attribute another document's findings to them.
  const returned = new Set(pages.map(page => page.page));
  const unreturned = parsed.selected_pages.find(page => !returned.has(page));
  if (unreturned !== undefined) {
    invalid(`report.selected_pages names page ${unreturned}, which the host returned no image for`);
  }
  const unnamed = pages.find(page => !parsed.selected_pages.includes(page.page));
  if (unnamed !== undefined) {
    invalid(`the host returned page ${unnamed.page}, which report.selected_pages does not name`);
  }
  for (const page of pages) {
    if (page.format !== parsed.format) {
      invalid(`report.format is "${parsed.format}", but the returned page ${page.page} has format "${page.format}"`);
    }
    // agent-hwp validates and serializes dpi as f32, so a request for
    // 96.000001 is reported back as 96. Comparing at the engine's own
    // precision keeps that rounding a match, while a report of another
    // resolution still differs.
    if (Math.fround(page.dpi) !== Math.fround(parsed.dpi)) {
      invalid(`report.dpi is ${parsed.dpi}, but the returned page ${page.page} is ${page.dpi} dpi`);
    }
  }
  return { version: 1, pages, report: parsed };
}
