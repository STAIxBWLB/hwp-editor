import { formBindingSupported, parseFormDiscovery, parseFormBindingPlan, validateFormValues } from "./forms.js";
import { decodeFormResult, formApplyOptions } from "./form-wire.js";
import { parsePageLayout } from "./layout.js";
import { parseEditReport, sanitizeEditReport } from "./edit-report.js";
import type { EditReport } from "./edit-report.js";
import { composeAssetPlacements, imageAssetMediaType, MAX_PAPER_IMAGES, requireComposeAssets, validateImageAssets } from "./assets.js";
/**
 * HwpEngine client for the HTTP route contract defined in protocol.ts.
 * Works in browsers, Node >= 22, and Tauri (all have fetch + FormData).
 */

import type {
  Capabilities,
  ComposeOptions,
  ComposeResult,
  DocumentHandle,
  EditOptions,
  HwpEngine,
  ImageAsset,
  PageImage,
  RenderOptions,
  ValidationReport,
} from "./engine.js";
import { HwpEngineError, toHwpErrorCode } from "./errors.js";
import { isEditRefusalKind, reportRefusalFields, type EditRefusalKind } from "./refusals.js";
import { isInsertionRefusal, type InsertionRefusal } from "./insertion-refusals.js";
import type { HwpErrorCode } from "./errors.js";
import type { EditOp } from "./ops.js";
import type { CatEnvelope } from "./segments.js";
import { validateProjectedMetadata } from "./segments.js";
import { parseStyleTableResponse } from "./styles.js";
import { carriesPresetSwitch, presetBatchOptions, readPresetBatch } from "./style-batch.js";
import type { DocumentSpecV2 } from "./generated/document-spec-v2.js";
import type { TemplateDataV1, TemplateSpecV1 } from "./spec.js";
import type { LintProfile } from "./templates.js";
import { lintOptions, type VenueLint } from "./venue.js";
import { parseEmbeddedTemplates, parseFillReport, parseLintReport, parseTemplateInputs, parseTemplateMethods, parseTemplateReport, capabilitiesObject, reportObject, reportString } from "./templates.js";
import { parsePaperMap, parsePaperMethods } from "./paper.js";
import { renderDiagnosticsFrom } from "./render-diagnostics.js";
import type { RenderDiagnostics } from "./render-diagnostics.js";
import { PAPER_BUILD_MIN_VERSION, parsePaperBuildReport, paperBuildVersionSupported } from "./paper-build.js";
import { blindReviewCopy, normalizePaperNames, parseAnonymizeReport, paperAnonymizeVersionSupported, PAPER_ANONYMIZE_MIN_VERSION } from "./paper-anonymize.js";
import { EXPORT_MIN_VERSION, exportBytesMatch, isExportFormat, requireExportFormat, supportedExportFormats } from "./export.js";
import { supportedPaperFeatures, validateBibliography } from "./bibliography.js";
import type { ExportFormat, ExportResult } from "./export.js";
import type { PaperBuildRequest } from "./paper-build.js";
import type { PaperAnonymizeRequest } from "./paper-anonymize.js";
import type {
  ComposeRequest,
  ComposeResponse,
  EditResponse,
  ErrorResponse,
  RenderPageWire,
  RenderResponse,
  PaperAnonymizeResponse,
  TemplateRequest,
} from "./protocol.js";

export interface HttpEngineOptions {
  /** Custom fetch implementation (defaults to globalThis.fetch). */
  fetch?: typeof fetch;
}

/**
 * Native TC39 base64 (proposal-arraybuffer-base64), captured once. Baseline
 * 2025-09: Node >= 25, Chrome/Edge >= 140, Safari >= 26, Firefox >= 133.
 * ABSENT on the declared Node >= 22 floor and in older Tauri webviews, so
 * this is a fast path only, never an assumption — the access is defensive so
 * an environment without it cannot throw at import time. TS 5.9's
 * ESNext/DOM lib does not declare these methods yet; the local structural
 * types below are deliberate and cheaper than bumping `lib`.
 */
const nativeEncode = (
  Uint8Array.prototype as { toBase64?: (this: Uint8Array) => string }
).toBase64;
const nativeDecode = (
  Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }
).fromBase64;

/**
 * 32768 bytes — the largest subarray that can be spread into
 * `String.fromCharCode` before engines reject the argument count
 * (RangeError: Maximum call stack size exceeded).
 */
const CHUNK = 0x8000;

/**
 * Encode bytes to base64. Synchronous by contract: this is published API
 * (`base64`, re-exported from the barrel) consumed synchronously by
 * `PageCanvas`'s useMemo and `tauri.ts`'s `ref()`.
 *
 * The fallback builds one 32KB binary-string piece per chunk instead of
 * concatenating per byte, which is what stalled the UI on multi-megabyte
 * documents (BUG-06).
 */
function toBase64(data: Uint8Array): string {
  if (nativeEncode !== undefined) return nativeEncode.call(data);
  let binary = "";
  for (let i = 0; i < data.length; i += CHUNK) {
    binary += String.fromCharCode(...data.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** Decode base64 to bytes. The fallback is already linear: `atob` is native. */
/** One character class, no repeated group: a group recurses per repeat and overflows the stack at a few MiB. */
function isBase64(text: string): boolean {
  return text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text);
}

function fromBase64(base64: string): Uint8Array {
  if (nativeDecode !== undefined) return nativeDecode(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Code for a response whose body is not the JSON contract — a reverse proxy
 * page, a serverless platform kill. This is the most common real timeout, so
 * without the mapping the badge would silently regress to "generic".
 *
 * 403 is deliberately left in the default: it is reserved for a later
 * authorization phase and must not claim a code of its own here.
 */
function codeForStatus(status: number): HwpErrorCode {
  switch (status) {
    case 400:
      return "bad_request";
    case 404:
      return "not_found";
    case 405:
      return "method_not_allowed";
    case 422:
      return "failed";
    case 503:
      return "unavailable";
    case 504:
      return "timeout";
    default:
      return "internal";
  }
}

async function parseError(res: Response, callerName?: string): Promise<HwpEngineError> {
  try {
    const body = (await res.json()) as ErrorResponse;
    let code = toHwpErrorCode(body.error.code);
    let fields: ReturnType<typeof reportRefusalFields> = {};
    let cause: unknown = body;
    let message = body.error.message;
    let fallback = true;
    if (body.error.report !== undefined) {
      fallback = false;
      try {
        const report = sanitizeEditReport(parseEditReport(body.error.report), callerName ?? "document");
        fallback = report.refusal === undefined;
        if ((body.error.code === "failed" || body.error.code === "protected") && !fallback) {
          const mapped = reportRefusalFields(report);
          if (body.error.code === "failed" || mapped.code !== undefined) fields = mapped;
          if (fields.message !== undefined) message = fields.message;
        }
        const safeError = { ...body.error, report };
        if (!fallback) {
          delete safeError.refusal;
          delete safeError.insertion;
          delete safeError.stopped;
          delete safeError.noCause;
        }
        cause = { ...body, error: safeError };
      } catch {
        // A present malformed report is rejected, never used as permission
        // to select a contradictory legacy classification.
        fields = {};
        if (code === "failed" || code === "protected") code = "failed";
        message = "Invalid refused edit report; upgrade the host adapter and retry the edit.";
        const safeError = { ...body.error };
        delete safeError.report;
        delete safeError.refusal;
        delete safeError.insertion;
        delete safeError.stopped;
        delete safeError.noCause;
        cause = { ...body, error: safeError };
      }
    }
    // Old hosts can omit reports even with a modern binary. Their existing
    // structured semantic fields remain the compatibility path (#119).
    if (fallback && body.error.code === "failed") {
      fields = {
        ...(isEditRefusalKind(body.error.refusal) ? { refusal: body.error.refusal } : {}),
        ...(isInsertionRefusal(body.error.insertion) ? { insertion: body.error.insertion } : {}),
      };
    }
    // Narrow, never cast: the code comes from a server this client does
    // not control (a pre-1.0 build, a newer one, a proxy's own body).
    return new HwpEngineError(
      fields.code ?? code,
      // Pinned format: the "http 504"/"http 503" substrings are the
      // fallback markers classifyEngineError reads in @hwp-editor/react.
      `hwp-engine HTTP ${res.status}: ${message}`,
      {
        status: res.status,
        cause,
        ...fields,
        // A marker read for what it says, not for what it is: only `true`
        // counts, so a server that sends `false` or a string sends nothing
        // (#91). The sentence in the message stays as the fallback.
        ...(fallback && body.error.stopped === true ? { stopped: true as const } : {}),
        // The no-Error-line marker (#140), read the same way.
        ...(fallback && body.error.noCause === true ? { noCause: true as const } : {}),
      },
    );
  } catch {
    return new HwpEngineError(
      codeForStatus(res.status),
      `hwp-engine HTTP ${res.status}: ${res.statusText}`,
      { status: res.status },
    );
  }
}


/**
 * The name of a document a host returned. A host callback may join it to a
 * folder, so a name that could leave that folder is refused here, in the one
 * check both transports share (#225). `D:report.hwpx` has no slash and still
 * names another drive on Windows. The message does not repeat the name: it can
 * hold a host folder or an author.
 *
 * `a.hwpx:b.hwpx` and `NUL.hwpx` pass: they stay in the folder and are plain
 * names outside Windows, where refusing one would lose the edit of an open
 * document. A host that saves on Windows refuses them when it saves (#236).
 */
export function decodeDocumentName(name: unknown): string {
  if (typeof name !== "string" || name === "") throw new HwpEngineError("failed", "The host returned a document without a name; upgrade the host adapter and retry.");
  if (name === "." || name === ".." || /^[A-Za-z]:|[/\\\u0000]/.test(name)) {
    throw new HwpEngineError("failed", "The host returned a document name that is a path and not a file name; open the document under a plain file name, without a folder or a drive letter, or make the host adapter return one, and retry.");
  }
  return name;
}

export function decodeTemplateDocument(raw: unknown, field: string): DocumentHandle {
  const value = reportObject(raw, field);
  const name = decodeDocumentName(value.name);
  const encoded = reportString(value.dataBase64, `${field}.dataBase64`);
  if (encoded === "" || !isBase64(encoded)) {
    throw new Error(`Invalid template report: ${field}.dataBase64; upgrade the host/client to the agent-hwp 1.4.0 template contract and retry.`);
  }
  return { name, data: fromBase64(encoded) };
}

export function decodePaperBuildResponse(raw: unknown): { document: Uint8Array; report: ReturnType<typeof parsePaperBuildReport> } {
  const value = reportObject(raw, "paperBuild.response");
  decodeDocumentName(value.name);
  const encoded = reportString(value.dataBase64, "paperBuild.response.dataBase64");
  if (encoded === "" || !isBase64(encoded)) {
    throw new Error(`Invalid paper build response: dataBase64; upgrade the host adapter to agent-hwp ${PAPER_BUILD_MIN_VERSION} paper-build-report-v1 and retry.`);
  }
  return { document: fromBase64(encoded), report: parsePaperBuildReport(value.report) };
}

export function decodePaperAnonymizeResponse(
  raw: unknown,
  expectedNeedles: number,
  copy: boolean,
): { report: ReturnType<typeof parseAnonymizeReport>; document: DocumentHandle | null } {
  const value = reportObject(raw, "paperAnonymize.response");
  const report = parseAnonymizeReport(value.report);
  if (report.needles !== expectedNeedles) {
    throw new Error("Invalid paper anonymize response: needles do not match the normalized names sent; retry with the same names.");
  }
  if (copy && report.clean && report.scrubbed === null) {
    throw new Error("Invalid paper anonymize response: a clean copy has no scrubbed details; upgrade the host adapter to the agent-hwp 2.6.0 anonymize-report-v1 API and retry.");
  }
  const wantsFile = copy && report.scrubbed !== null;
  if (!wantsFile) {
    if (!copy && report.scrubbed !== null) {
      throw new Error("Invalid paper anonymize response: scan returned scrubbed copy details; upgrade the host adapter to the agent-hwp 2.6.0 contract and retry.");
    }
    if (value.name !== null || value.dataBase64 !== null) {
      throw new Error("Invalid paper anonymize response: unexpected copy data; upgrade the host adapter to the agent-hwp 2.6.0 anonymize-report-v1 API and retry.");
    }
    return { report, document: null };
  }
  decodeDocumentName(value.name);
  if (typeof value.dataBase64 !== "string" || value.dataBase64 === "" || !isBase64(value.dataBase64)) {
    throw new Error("Invalid paper anonymize response: dataBase64; upgrade the host adapter to the agent-hwp 2.6.0 anonymize-report-v1 API and retry.");
  }
  return { report, document: blindReviewCopy(fromBase64(value.dataBase64)) };
}

/** Both transports refuse an unknown format before anything is sent. */
export function assertExportFormat(format: unknown): asserts format is ExportFormat {
  if (!isExportFormat(format)) throw new Error("Invalid export format; select PDF or HWP and retry.");
}

export function decodeExportResponse(raw: unknown, format: ExportFormat): ExportResult {
  const invalid = (field: string): never => {
    throw new Error(`Invalid export response: ${field}; upgrade the host adapter to agent-hwp ${EXPORT_MIN_VERSION} export support and retry.`);
  };
  const value = reportObject(raw, "export.response");
  const name = decodeDocumentName(value.name);
  if (typeof value.dataBase64 !== "string" || !isBase64(value.dataBase64)) return invalid("dataBase64");
  const data = fromBase64(value.dataBase64);
  if (!exportBytesMatch(data, format)) return invalid(`the returned file is not ${format.toUpperCase()}`);
  if (!Array.isArray(value.warnings) || !value.warnings.every(warning => typeof warning === "string")) return invalid("warnings");
  return { document: { name, data }, warnings: value.warnings as string[] };
}

export function createHttpEngine(
  baseUrl: string,
  opts: HttpEngineOptions = {},
): HwpEngine {
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const base = baseUrl.replace(/\/+$/, "");

  async function request<T>(path: string, init: RequestInit, callerName?: string): Promise<T> {
    const res = await doFetch(`${base}${path}`, init);
    if (!res.ok) throw await parseError(res, callerName);
    return (await res.json()) as T;
  }

  function appendImageAssets(form: FormData, assets: readonly ImageAsset[]): void {
    for (const asset of assets) form.append("asset", new Blob([asset.data as BlobPart], { type: imageAssetMediaType(asset.data)! }), asset.name);
  }

  function fileForm(document: DocumentHandle): FormData {
    const form = new FormData();
    form.append(
      "file",
      new Blob([document.data as BlobPart]),
      document.name,
    );
    return form;
  }

  async function templateRequest<T>(route: string, init: RequestInit): Promise<T> {
    try { return await request<T>(route, init); }
    catch (error) {
      if (error instanceof HwpEngineError && error.status === 404) throw new HwpEngineError("unavailable", `Template command ${route} is unsupported by this host; upgrade the host adapter to the template API and retry.`, { cause: error });
      if (error instanceof SyntaxError) throw new HwpEngineError("failed", `Template command ${route} returned invalid JSON; upgrade the host adapter to the agent-hwp 1.4.0 contract and retry.`, { cause: error });
      if (error instanceof TypeError) throw new HwpEngineError("unavailable", `Template request ${route} could not reach the host; check the engine base URL and connection, then retry.`, { cause: error });
      throw error;
    }
  }

  async function paperRequest<T>(route: string, init: RequestInit): Promise<T> {
    try { return await request<T>(route, init); }
    catch (error) {
      if (error instanceof HwpEngineError && error.status === 404) throw new HwpEngineError("unavailable", `Paper inspection ${route} is unsupported by this host; upgrade the host adapter to the paper-map-v1 API and retry.`, { cause: error });
      if (error instanceof SyntaxError) throw new HwpEngineError("failed", `Paper inspection ${route} returned invalid JSON; upgrade the host adapter to the agent-hwp 2.5.0 contract and retry.`, { cause: error });
      if (error instanceof TypeError) throw new HwpEngineError("unavailable", `Paper inspection request ${route} could not reach the host; check the engine base URL and connection, then retry.`, { cause: error });
      throw error;
    }
  }

  async function paperBuildRequest<T>(route: string, init: RequestInit): Promise<T> {
    try { return await request<T>(route, init); }
    catch (error) {
      if (error instanceof HwpEngineError && error.status === 404) throw new HwpEngineError("unavailable", `Paper build ${route} is unsupported by this host; upgrade the host adapter to the paper-build-report-v1 API and retry.`, { cause: error });
      if (error instanceof SyntaxError) throw new HwpEngineError("failed", `Paper build ${route} returned invalid JSON; upgrade the host adapter to the agent-hwp ${PAPER_BUILD_MIN_VERSION} contract and retry.`, { cause: error });
      if (error instanceof TypeError) throw new HwpEngineError("unavailable", `Paper build request ${route} could not reach the host; check the engine base URL and connection, then retry.`, { cause: error });
      throw error;
    }
  }

  async function paperAnonymizeRequest<T>(route: string, init: RequestInit): Promise<T> {
    try { return await request<T>(route, init); }
    catch (error) {
      if (error instanceof HwpEngineError && error.status === 404) throw new HwpEngineError("unavailable", `Paper anonymize ${route} is unsupported by this host; upgrade the host adapter to the agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION} anonymize-report-v1 API and retry.`, { cause: error });
      if (error instanceof SyntaxError) throw new HwpEngineError("failed", `Paper anonymize ${route} returned invalid JSON; upgrade the host adapter to the agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION} contract and retry.`, { cause: error });
      if (error instanceof TypeError) throw new HwpEngineError("unavailable", `Paper anonymize request ${route} could not reach the host; check the engine base URL and connection, then retry.`, { cause: error });
      throw error;
    }
  }

  async function exportRequest(init: RequestInit, format: ExportFormat): Promise<unknown> {
    await requireExportFormat(capabilities, format, "/capabilities", `check the engine base URL and that the host answers with the agent-hwp ${EXPORT_MIN_VERSION} capabilities as JSON`);
    try { return await request<unknown>("/export", init); }
    catch (error) {
      if (error instanceof HwpEngineError && error.status === 404) throw new HwpEngineError("unavailable", `Export is unsupported by this host; upgrade the host adapter to agent-hwp ${EXPORT_MIN_VERSION} export support and retry.`, { cause: error });
      if (error instanceof SyntaxError) throw new HwpEngineError("failed", `Export returned invalid JSON; upgrade the host adapter to agent-hwp ${EXPORT_MIN_VERSION} export support and retry.`, { cause: error });
      if (error instanceof TypeError) throw new HwpEngineError("unavailable", "The export request could not reach the host; check the engine base URL and connection, then retry.", { cause: error });
      throw error;
    }
  }

  async function capabilities(): Promise<Capabilities> {
    // Never from the HTTP cache: the answer decides what is refused, and the host can be rolled back.
    const raw = capabilitiesObject(await request<unknown>("/capabilities", { method: "GET", cache: "no-store" }));
    // Any other type is no version, so it passes no floor.
    const version = typeof raw.version === "string" ? raw.version : "";
    const methods = raw.templateMethods === undefined ? [] : parseTemplateMethods(raw.templateMethods);
    const paperMethods = raw.paperMethods === undefined ? [] : parsePaperMethods(raw.paperMethods);
    const { formBindings, imageAssets, paperImages, composeAssets, renderDiagnostics, paperFeatures: rawPaperFeatures, styles, exportFormats: rawExportFormats, ...rest } = raw as unknown as Capabilities;
    delete rest.paperMethods;
    const exportFormats = supportedExportFormats(rawExportFormats, version);
    const paperFeatures = supportedPaperFeatures(rawPaperFeatures, version);
    return {
      ...rest,
      version,
      templateMethods: methods,
      paperMethods: paperMethods.filter(method => method === "inspect"
        ? true
        : method === "build"
          ? paperBuildVersionSupported(version)
          : paperAnonymizeVersionSupported(version)),
      ...(formBindings === "v1" && formBindingSupported(version) ? { formBindings: "v1" as const } : {}),
      ...(imageAssets === "v1" ? { imageAssets: "v1" as const } : {}),
      ...(paperImages === "v1" ? { paperImages: "v1" as const } : {}),
      ...(composeAssets === "v1" ? { composeAssets: "v1" as const } : {}),
      ...(renderDiagnostics === "v1" ? { renderDiagnostics: "v1" as const } : {}),
      ...(paperFeatures.length > 0 ? { paperFeatures } : {}),
      ...(exportFormats.length > 0 ? { exportFormats } : {}),
      // Narrowed rather than passed through: a host that answers anything
      // else has not advertised the family, and the tab reads this field.
      ...(styles === "v1" ? { styles: "v1" as const } : {}),
    };
  }

  function decodePages(pages: RenderPageWire[]): PageImage[] {
    return pages.map(
      (p): PageImage => ({
        page: p.page,
        width: p.width,
        height: p.height,
        dpi: p.dpi,
        format: p.format,
        ...(p.layout === undefined ? {} : { layout: parsePageLayout(p.layout) }),
        data: fromBase64(p.dataBase64),
      }),
    );
  }

  function jsonRequest<T>(path: string, body: unknown): Promise<T> {
    return templateRequest<T>(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }


  return {
    async discoverForms(document) {
      return parseFormDiscovery(await request<unknown>("/form-discovery", { method: "POST", body: fileForm(document) }));
    },
    async applyFormBindings(document, rawPlan, rawValues, rawOptions = {}) {
      const plan = parseFormBindingPlan(rawPlan), values = validateFormValues(plan, rawValues);
      const options = formApplyOptions(document, rawOptions);
      const form = fileForm(document);
      form.append("plan", JSON.stringify(plan)); form.append("values", JSON.stringify(values));
      form.append("dryRun", String(options.dryRun)); form.append("name", options.name);
      return decodeFormResult(await request<unknown>("/form-bindings", { method: "POST", body: form }), options.dryRun, plan.source_sha256);
    },
    async slots(document) {
      const raw = await templateRequest<unknown>("/slots", { method: "POST", body: fileForm(document) });
      return parseTemplateInputs(raw);
    },

    async fill(document, values) {
      const form = fileForm(document);
      form.append("values", JSON.stringify(values));
      const raw = await templateRequest<unknown>("/fill", { method: "POST", body: form });
      const response = reportObject(raw, "fill.response");
      return { document: decodeTemplateDocument(response, "fill.document"), report: parseFillReport(response.report) };
    },

    async template(spec: TemplateSpecV1, data: TemplateDataV1, name: string) {
      const body: TemplateRequest = { spec, data, name };
      const raw = await jsonRequest<unknown>("/template", body);
      const response = reportObject(raw, "template.response");
      const document = decodeTemplateDocument(response, "template.document");
      return { document, ...(response.report !== undefined ? { report: parseTemplateReport(response.report) } : {}) };
    },

    async lint(document, options?: LintProfile | VenueLint) {
      const { profile, venue, variant, map } = lintOptions(options);
      const form = fileForm(document);
      if (profile !== undefined) form.append("profile", profile);
      if (venue !== undefined) form.append("venue", JSON.stringify(venue));
      if (variant !== undefined) form.append("variant", variant);
      if (map !== undefined) form.append("map", JSON.stringify(map));
      return parseLintReport(await templateRequest<unknown>("/lint", { method: "POST", body: form }));
    },

    async listTemplates() {
      return parseEmbeddedTemplates(await templateRequest<unknown>("/templates", { method: "GET" }));
    },

    async create(templateId, name) {
      const raw = await jsonRequest<unknown>("/create", { templateId, name });
      return decodeTemplateDocument(raw, "create.document");
    },

    read(document) {
      return request<CatEnvelope>("/read", {
        method: "POST",
        body: fileForm(document),
      }).then(validateProjectedMetadata);
    },

    async styles(document) {
      let raw: unknown;
      try {
        raw = await request<unknown>("/styles", {
          method: "POST",
          body: fileForm(document),
        });
      } catch (error) {
        // The route exists only on a host that advertises `styles`, so a 404
        // here means an older host answered — the same lesson the template
        // routes teach, in this command family's words.
        if (error instanceof HwpEngineError && error.status === 404) {
          throw new HwpEngineError("unavailable", "Styles are unsupported by this host; upgrade it to the agent-hwp 1.4.0 styles command and retry.", { cause: error });
        }
        throw error;
      }
      return parseStyleTableResponse(raw);
    },

    async paperInspect(document) {
      const raw = await paperRequest<unknown>("/paper-inspect", { method: "POST", body: fileForm(document) });
      return parsePaperMap(raw);
    },

    async paperBuild(request: PaperBuildRequest) {
      if (request.variant !== "review" && request.variant !== "final") throw new Error("Invalid paper build variant; select review or final and retry.");
      const map = parsePaperMap(request.map);
      const assets = request.assets ?? [];
      validateImageAssets(assets, MAX_PAPER_IMAGES);
      const form = new FormData();
      form.append("template", new Blob([request.template.data as BlobPart]), request.template.name);
      form.append("map", JSON.stringify(map));
      form.append("manuscript", request.manuscript);
      form.append("variant", request.variant);
      appendImageAssets(form, assets);
      if (request.bibliography !== undefined) {
        validateBibliography(request.bibliography);
        form.append("bibliography", new Blob([request.bibliography.data as BlobPart]), request.bibliography.name);
      }
      if (request.math !== undefined) form.append("math", request.math);
      return decodePaperBuildResponse(await paperBuildRequest<unknown>("/paper-build", { method: "POST", body: form }));
    },

    async paperAnonymize(request: PaperAnonymizeRequest) {
      if (typeof request.copy !== "boolean") throw new Error("Invalid paper anonymize copy flag; choose scan or save a blind-review copy and retry.");
      const names = normalizePaperNames(request.names);
      const form = fileForm(request.document);
      if (request.map !== undefined) form.append("map", JSON.stringify(parsePaperMap(request.map)));
      form.append("names", JSON.stringify(names));
      form.append("copy", String(request.copy));
      const response = await paperAnonymizeRequest<PaperAnonymizeResponse>("/paper-anonymize", { method: "POST", body: form });
      return decodePaperAnonymizeResponse(response, names.length, request.copy);
    },

    async exportDocument(document, format) {
      assertExportFormat(format);
      const form = fileForm(document);
      form.append("format", format);
      return decodeExportResponse(await exportRequest({ method: "POST", body: form }, format), format);
    },

    async render(document, options = {}) {
      const form = fileForm(document);
      if (options.pages !== undefined) form.append("pages", options.pages);
      if (options.dpi !== undefined) form.append("dpi", String(options.dpi));
      if (options.format !== undefined) form.append("format", options.format);
      const res = await request<RenderResponse>("/render", {
        method: "POST",
        body: form,
      });
      return decodePages(res.pages);
    },

    async renderDiagnostics(document, options = {}): Promise<RenderDiagnostics> {
      const form = fileForm(document);
      if (options.pages !== undefined) form.append("pages", options.pages);
      if (options.dpi !== undefined) form.append("dpi", String(options.dpi));
      if (options.format !== undefined) form.append("format", options.format);
      form.append("diagnostics", "true");
      const res = await request<RenderResponse>("/render", {
        method: "POST",
        body: form,
      });
      return renderDiagnosticsFrom(decodePages(res.pages), res.diagnostics);
    },

    async edit(document, ops: EditOp[], options: EditOptions = {}) {
      const assets = options.assets;
      if (assets !== undefined) validateImageAssets(assets);
      const form = fileForm(document);
      // The ops field is the whole edit, presets included: a `style-tables` op
      // is an op like any other and rides this one JSON array. A separate form
      // field for the preset would be a second channel this client would have
      // to keep in step with the server's, which is how a switch that works on
      // a desktop host silently stops working here.
      form.append("ops", JSON.stringify(ops));
      if (options.verify) form.append("verify", "true");
      // A preset batch needs both fields, and neither is the caller's to
      // forget: without `allowPartial` the engine aborts the whole edit on a
      // table-less document, and without `report` its outcome is unknowable.
      const effective = presetBatchOptions(ops, options);
      if (effective.allowPartial) form.append("allowPartial", "true");
      // A `style-tables` op's outcome is only visible in the report: whether
      // the document had an eligible table, and whether anything else in the
      // batch failed. That makes the report part of this request, not an extra
      // the caller can forget to ask for.
      const wantsReport = effective.report === true;
      if (wantsReport) form.append("report", "true");
      if (assets !== undefined) appendImageAssets(form, assets);
      const res = await request<EditResponse>("/edit", {
        method: "POST",
        body: form,
      }, document.name);
      // Parsed only when this call needs it, and an unreadable answer is
      // dropped rather than failing an edit whose document was published: the
      // same rule the Tauri engine applies, so both transports answer one
      // shape for one request. A preset batch is different - its report IS the
      // outcome - so `readPresetBatch` refuses an unreadable one below.
      let report: EditReport | undefined;
      if (wantsReport && res.report !== undefined) {
        try {
          report = sanitizeEditReport(parseEditReport(res.report), res.name);
        } catch {
          report = undefined;
        }
      }
      if (carriesPresetSwitch(ops)) {
        const reading = readPresetBatch(report);
        if (reading.refusal !== null) {
          throw new HwpEngineError(reading.refusal.code, reading.refusal.message);
        }
      }
      return {
        name: decodeDocumentName(res.name),
        data: fromBase64(res.dataBase64),
        ...(report === undefined ? {} : { report }),
      };
    },

    async compose(spec: DocumentSpecV2, name: string, options: ComposeOptions = {}): Promise<ComposeResult> {
      const assets = options.assets ?? [];
      let init: RequestInit;
      if (assets.length === 0) {
        // No assets is the old request, unchanged: the JSON body, so a host
        // that predates compose assets answers exactly as it did before.
        const body: ComposeRequest = { spec, name };
        init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
      } else {
        // Checked here, before anything is sent: the pairing is the caller's
        // to get right, and the server stages by the spec's own paths.
        composeAssetPlacements(spec, assets);
        requireComposeAssets(await capabilities());
        const form = new FormData();
        form.append("spec", JSON.stringify(spec));
        form.append("name", name);
        appendImageAssets(form, assets);
        init = { method: "POST", body: form };
      }
      const res = await request<ComposeResponse>("/compose", init);
      return {
        document: { name: decodeDocumentName(res.name), data: fromBase64(res.dataBase64) },
        ...(res.report !== undefined ? { report: res.report } : {}),
      };
    },

    validate(document) {
      return request<ValidationReport>("/validate", {
        method: "POST",
        body: fileForm(document),
      });
    },

    capabilities,
  };
}

/** Exported for tests and for any non-HTTP adapter that needs the codec. */
export const base64 = { encode: toBase64, decode: fromBase64 };
