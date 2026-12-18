/**
 * Wire contract for the HTTP engine. packages/server (Phase 2) implements
 * these routes on top of the hwp-cli binary; packages/core's http-engine.ts
 * is the reference client.
 *
 * Routes (base = server prefix):
 *   POST {base}/read         multipart: file=<document>            -> ReadResponse
 *   POST {base}/render       multipart: file=<document>,
 *                            fields: pages?, dpi?, format?,
 *                            diagnostics?=true                  -> RenderResponse
 *   POST {base}/edit         multipart: file=<document>,
 *                            field: ops=<EditOp[] JSON> (a preset is a
 *                            `style-tables` op inside it),
 *                            fields: verify?, allowPartial?, report?,
 *                            repeated asset=<image File filename=asset.name> -> EditResponse
 *   POST {base}/styles       multipart: file=<document>            -> StylesResponse
 *   POST {base}/paper-inspect multipart: file=<document>            -> PaperMapV1
 *   POST {base}/paper-build   multipart: template, map, manuscript, variant,
 *                            repeated asset=<image File filename=asset.name>, one per image the
 *                            manuscript names (`paperImages` hosts only),
 *                            bibliography?=<File .bib|.json|.csljson> (hosts with
 *                            `bibliography` in `paperFeatures` only),
 *                            math?=latex (hosts with `math` in `paperFeatures` only)
 *                                                                  -> PaperBuildResponse
 *   POST {base}/paper-anonymize multipart: file, map?, names, copy -> PaperAnonymizeResponse
 *     The input file name is not checked: the server stages it as `in.<ext>`.
 *     A returned copy uses the neutral name `blind-review.<ext>`.
 *   POST {base}/export       multipart: file=<document>, format=pdf|hwp -> ExportResponse
 *   POST {base}/compose      JSON: ComposeRequest                  -> ComposeResponse
 *                            multipart: spec=<DocumentSpecV2 JSON>, name,
 *                            repeated asset=<image File filename=asset.name>, one per
 *                            image the spec names (`composeAssets` hosts only)
 *   POST {base}/slots        multipart: file=<document>            -> SlotsResponse
 *   POST {base}/fill         multipart: file=<document>, values=<JSON> -> FillResponse
 *   POST {base}/lint         multipart: file=<document>, profile?,
 *                            venue?=<VenueProfileV1 JSON> with variant=review|final (hosts with
 *                            `venue-lint` in `paperFeatures` only) and map?=<PaperMapV1 JSON of
 *                            this document>                       -> LintResponse
 *   POST {base}/template     JSON: TemplateRequest                 -> TemplateResponse
 *   POST {base}/create       JSON: CreateRequest                   -> EditResponse
 *   GET  {base}/templates                                       -> TemplatesResponse
 *   POST {base}/validate     multipart: file=<document>            -> ValidateResponse
 *   GET  {base}/capabilities                                       -> CapabilitiesResponse
 *
 * Binary payloads cross the wire as base64 inside JSON responses; uploads
 * use multipart/form-data. Every error is an ErrorResponse with a non-2xx
 * status.
 */

import type {
  Capabilities,
  PageImageFormat,
  PageLayout,
  ValidationReport,
} from "./engine.js";
import type { EditReport } from "./edit-report.js";
import type { EditOp } from "./ops.js";
import type { CatEnvelope } from "./segments.js";
import type { DocumentSpecV2 } from "./generated/document-spec-v2.js";
import type { TemplateDataV1, TemplateSpecV1 } from "./spec.js";
import type { EmbeddedTemplate, FillReport, LintReport, TemplateInputs, TemplateReport } from "./templates.js";
import type { StyleTable } from "./styles.js";
import type { PaperMapV1 } from "./paper.js";
import type { PaperBuildReportV1 } from "./paper-build.js";
import type { AnonymizeReportV1 } from "./paper-anonymize.js";

/** POST /read response — the `hwp cat --with-segments` envelope verbatim. */
export type ReadResponse = CatEnvelope;

export interface RenderPageWire {
  page: number;
  width: number;
  height: number;
  dpi: number;
  format: PageImageFormat;
  /** Base64-encoded image bytes. */
  dataBase64: string;
  layout?: PageLayout;
}

/** POST /render response. */
export interface RenderResponse {
  pages: RenderPageWire[];
  /**
   * Present only when the request sent `diagnostics=true` and the host has
   * the capability. Versioned on its own: a client that does not know
   * `version` refuses the answer rather than reading fields it cannot
   * interpret, and the report itself is validated before use
   * (`parseRenderReport`).
   */
  diagnostics?: { version: 1; report: unknown };
}

/** POST /edit response — the edited document. */
export interface EditResponse {
  name: string;
  /** Base64-encoded document bytes. */
  dataBase64: string;
  /**
   * `edit-report-v1` for this batch, when the host threaded
   * `hwp edit --report`. Absent means the caller learns no ids: an insertion
   * whose report is missing cannot be selected, reordered or removed, so a
   * consumer must not substitute positions it guesses from the request.
   */
  report?: EditReport;
}

/**
 * POST /compose request (JSON body), and the `name` and `spec` fields of the
 * multipart form a request with image assets sends instead. A request without
 * assets keeps this JSON body byte for byte.
 */
export interface ComposeRequest {
  spec: DocumentSpecV2;
  /** Output file name, e.g. "report.hwpx". */
  name: string;
}

/** POST /compose response. */
export interface ComposeResponse {
  name: string;
  dataBase64: string;
  /** Raw compile/validation report JSON, when produced. */
  report?: unknown;
}

/** New template command wires, introduced by hwp-cli 1.4.0. */
export interface FillResponse extends Omit<EditResponse, "report"> {
  report: FillReport;
}
export interface TemplateResponse extends Omit<EditResponse, "report"> {
  report?: TemplateReport;
}
export interface TemplateRequest {
  spec: TemplateSpecV1;
  data: TemplateDataV1;
  name: string;
}
export interface CreateRequest {
  templateId: string;
  name: string;
}
export type SlotsResponse = TemplateInputs;
export type LintResponse = LintReport;
export type TemplatesResponse = EmbeddedTemplate[];

/**
 * POST /styles response — the projected `styles-v1` table. The contract
 * header stays behind at the engine: what a client needs is the schema
 * version and the rows, and `parseStyleTableResponse` holds this shape.
 */
export type StylesResponse = StyleTable;

/** POST /paper-inspect response — the engine-owned paper-map-v1 unchanged. */
export type PaperInspectResponse = PaperMapV1;

/** POST /paper-build response — built HWPX bytes and the validated engine report. */
export interface PaperBuildResponse {
  name: string;
  dataBase64: string;
  report: PaperBuildReportV1;
}

/**
 * POST /paper-anonymize response — validated report and optional blind-review copy.
 * `name` is always neutral; the original file name was not checked by the engine.
 */
export interface PaperAnonymizeResponse {
  report: AnonymizeReportV1;
  name: string | null;
  dataBase64: string | null;
}

/** POST /export response — converted bytes and the engine warnings, host paths removed. */
export interface ExportResponse {
  name: string;
  dataBase64: string;
  warnings: string[];
}

/** POST /validate response. */
export type ValidateResponse = ValidationReport;

/** GET /capabilities response. */
export type CapabilitiesResponse = Capabilities;

/** Error shape returned with any non-2xx status. */
export interface ErrorResponse {
  error: {
    code: string;
    message: string;
    /** The classified edit refusal (`EditRefusalKind`), when there is one (#82). */
    refusal?: string;
    /** Validated failed edit-report-v1, with caller-visible output names. */
    report?: EditReport;
    /** Explicit engine version used by the host, when available. */
    engineVersion?: string;
    /** The `insert_blocks` refusal class (`InsertionRefusal`), when there is one (#88). */
    insertion?: unknown;
    /**
     * The edit wrote no diagnostic, so the engine was stopped (#91). Presence
     * is the signal; the message still carries the English sentence for a
     * client that reads text only.
     */
    stopped?: true;
    /**
     * The engine failed with stderr but no `Error:` line, e.g. a panic (#140).
     * Presence is the signal; the message keeps NO_ENGINE_CAUSE in English.
     */
    noCause?: true;
  };
}

/** POST /form-bindings: multipart file, JSON plan/values, dryRun, optional name.
 * Discovery is POST /form-discovery with file, returning FormDiscovery version 1.
 * Receipt/preview paths are owned by the host and never accepted on the wire. */
export interface FormBindingsResponse {
  receipt: import("./forms.js").FormReceipt;
  preview: import("./forms.js").FormPreview;
  /** Present only for a published apply. */
  name?: string;
  dataBase64?: string;
}
