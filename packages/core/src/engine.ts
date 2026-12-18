import type { FormDiscovery, FormBindingPlan, FormApplyOptions, FormApplyResult } from "./forms.js";
import type { TemplateDataV1, TemplateSpecV1 } from "./spec.js";
import type { VenueLint } from "./venue.js";
import type { EmbeddedTemplate, FillResult, LintProfile, LintReport, TemplateInputs, TemplateMethod } from "./templates.js";
import type { EditOp } from "./ops.js";
import type { EditReport } from "./edit-report.js";
import type { CatEnvelope } from "./segments.js";
import type { StyleTable } from "./styles.js";
import type { DocumentSpecV2 } from "./generated/document-spec-v2.js";
import type { PaperMapV1, PaperMethod } from "./paper.js";
import type { PaperBuildRequest, PaperBuildResult } from "./paper-build.js";
import type { PaperAnonymizeRequest, PaperAnonymizeResult } from "./paper-anonymize.js";
import type { ExportFormat, ExportResult } from "./export.js";
import type { PaperFeature } from "./bibliography.js";
import type { RenderDiagnostics } from "./render-diagnostics.js";

export interface ImageAsset {
  name: string;
  data: Uint8Array;
}

/** A document passed to or returned from an engine, as raw bytes. */
export interface DocumentHandle {
  /** File name, including the .hwp/.hwpx extension. */
  name: string;
  data: Uint8Array;
}

export type PageImageFormat = "png" | "jpeg" | "webp" | "svg";

/** render-layout-v1 row. IDs join the segment envelope; source_chars are UTF-16
 * source-paragraph offsets, never markdown offsets. Duplicate IDs are retained. */
export interface LayoutRow {
  id: string;
  kind: "para" | "table" | "cell" | "bookmark";
  box: { x0: number; y0: number; x1: number; y1: number } | null;
  source_chars: { start: number; end: number } | null;
}

/** Geometry in points (top-left origin), independent of render DPI/format. */
export interface PageLayout {
  width_pt: number;
  height_pt: number;
  rows: LayoutRow[];
  /** Missing rows are inconclusive when recording reached the engine span cap. */
  truncated: boolean;
}

export interface PageImage {
  /** 1-based page number. */
  page: number;
  width: number;
  height: number;
  dpi: number;
  format: PageImageFormat;
  data: Uint8Array;
  /** Absent on older hosts; an empty row list means measured empty geometry. */
  layout?: PageLayout;
}

export interface RenderOptions {
  /** Page range: "1", "1-3", "all" (default "all"). */
  pages?: string;
  /** Resolution, 36..=600 (default 96). */
  dpi?: number;
  format?: PageImageFormat;
}

export interface EditOptions {
  /** Verify by re-reading after writing (`hwp edit --verify`). */
  verify?: boolean;
  /** Publish matched edits even if some found no target (`--allow-partial`). */
  allowPartial?: boolean;
  /** Image bytes referenced by insert-image operations. */
  assets?: ImageAsset[];
  /**
   * Ask the engine for `edit-report-v1` (`hwp edit --report <FILE>`, hwp-cli
   * 1.4.0+). Only this report names the segment ids an insertion created, so a
   * caller that will reorder or remove what it inserted has to ask for it.
   *
   * An engine also asks for one on its own when the batch carries a
   * `style-tables` op, because that op's outcome is the only way to know
   * whether the document had a table to style.
   */
  report?: boolean;
}

/**
 * An edited document, plus the report when one was asked for and returned. The
 * report stays optional because an older host answers without one; a consumer
 * must then treat the inserted ids as unknown rather than guess them.
 */
export interface EditResult extends DocumentHandle {
  report?: EditReport;
}

export interface Capabilities {
  /** Source-bound form binding, requires explicit host support and ahwp 2.0.0+. */
  formBindings?: "v1";
  /** Optional command advertisement; an empty list means this host lacks the commands. */
  templateMethods?: TemplateMethod[];
  /** JSON edit-ops-v1 supported by both this client and its host. Absent on argv-only hosts. */
  editOps?: "v1";
  /** Safe uploaded PNG/JPEG image asset staging is supported. */
  imageAssets?: "v1";
  /** A paper build accepts the manuscript's images as uploaded PNG/JPEG assets. */
  paperImages?: "v1";
  /** Compose accepts the spec's images as uploaded PNG/JPEG assets (ahwp 2.7.0+). */
  composeAssets?: "v1";
  /** `renderDiagnostics` returns the engine's render report (ahwp 2.7.0+). */
  renderDiagnostics?: "v1";
  /** `hwp styles` + style ops + `--style-tables` are supported (hwp-cli 1.4.0+). */
  styles?: "v1";
  /** Paper inspect/build commands supported by this host. */
  paperMethods?: PaperMethod[];
  /** Optional paper inputs this host accepts. Absent on hosts without any. */
  paperFeatures?: PaperFeature[];
  /** Formats `exportDocument` can write. Absent on hosts without the command. */
  exportFormats?: ExportFormat[];
  /** hwp-cli version string, e.g. "0.16.0". */
  version: string;
  /** Whether the engine can apply edits right now. */
  editable: boolean;
  /** Why editing is unavailable (e.g. protected/distribution document). */
  reason?: string;
  /** Document formats the engine accepts, e.g. ["hwp", "hwpx"]. */
  formats: string[];
}

export interface ValidationError {
  code: string;
  message: string;
}

export interface ValidationReport {
  valid: boolean;
  errors: ValidationError[];
}

export interface ComposeResult {
  document: DocumentHandle;
  /** Raw compile/validation report JSON, when the engine provides one. */
  report?: unknown;
}

/**
 * Everything a compose call needs beyond the spec itself. Omitted entirely, a
 * call keeps the older shape: the spec is sent as-is and every local path in
 * it is the engine's own business.
 */
export interface ComposeOptions {
  /**
   * The spec's PNG/JPEG images as uploaded bytes. When present, every image
   * path in the spec must name exactly one of these by basename, and both
   * sides are checked before anything is sent (`composeAssetPlacements`). An
   * empty array is "no uploads", not "an upload with no bytes".
   */
  assets?: ImageAsset[];
}

/**
 * Engine abstraction over the hwp-cli binary. Implementations: a local
 * subprocess adapter, or the HTTP client in http-engine.ts. All document
 * logic lives behind this interface; the editor never parses HWP itself.
 */
export interface HwpEngine {
  discoverForms?(document: DocumentHandle): Promise<FormDiscovery>;
  applyFormBindings?(document: DocumentHandle, plan: FormBindingPlan, values: Record<string, string>, options?: FormApplyOptions): Promise<FormApplyResult>;
  /** Template commands require hwp-cli >= 1.4.0; optional for older hosts. */
  slots?(document: DocumentHandle): Promise<TemplateInputs>;
  fill?(document: DocumentHandle, values: Record<string, string>): Promise<FillResult>;
  template?(spec: TemplateSpecV1, data: TemplateDataV1, name: string): Promise<ComposeResult>;
  lint?(document: DocumentHandle, options?: LintProfile | VenueLint): Promise<LintReport>;
  listTemplates?(): Promise<EmbeddedTemplate[]>;
  create?(templateId: string, name: string): Promise<DocumentHandle>;
  /**
   * Named styles with their resolved attributes and the segments using them
   * (`hwp styles <file> --format json`, hwp-cli 1.4.0+). Optional for the same
   * reason the template methods are: an older host has no such command.
   */
  styles?(document: DocumentHandle): Promise<StyleTable>;
  /** Inspect a paper template and return its engine-owned paper-map-v1 proposal. */
  paperInspect?(document: DocumentHandle): Promise<PaperMapV1>;
  /** Build a Markdown manuscript with an inspected paper map. */
  paperBuild?(request: PaperBuildRequest): Promise<PaperBuildResult>;
  /** Scan a document for author identifiers or request a blind-review copy. */
  paperAnonymize?(request: PaperAnonymizeRequest): Promise<PaperAnonymizeResult>;
  /** Convert the document to another format (`ahwp convert`), with the engine's warnings. */
  exportDocument?(document: DocumentHandle, format: ExportFormat): Promise<ExportResult>;

  /** Extract markdown + source segments (`hwp cat --with-segments`). */
  read(document: DocumentHandle): Promise<CatEnvelope>;
  /** Rasterize pages (`hwp render`). */
  render(document: DocumentHandle, options?: RenderOptions): Promise<PageImage[]>;
  /**
   * The same page images plus the engine's own render report, in the versioned
   * `RenderDiagnostics` shape. Optional: an older host has no report to give,
   * and `render` keeps answering without one.
   */
  renderDiagnostics?(document: DocumentHandle, options?: RenderOptions): Promise<RenderDiagnostics>;
  /** Apply edit ops (`hwp edit`), returning the edited document. */
  edit(
    document: DocumentHandle,
    ops: EditOp[],
    options?: EditOptions,
  ): Promise<EditResult>;
  /** Compose a document from DocumentSpec v2 (`hwp compose`). */
  compose(spec: DocumentSpecV2, name: string, options?: ComposeOptions): Promise<ComposeResult>;
  /** Structural validation (`hwp validate`). */
  validate(document: DocumentHandle): Promise<ValidationReport>;
  /** Engine capabilities, including editability of protected documents. */
  capabilities(): Promise<Capabilities>;
}
