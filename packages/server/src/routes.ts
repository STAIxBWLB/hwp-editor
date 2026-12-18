import { formBindingSupported, parseFormDiscovery, parseFormBindingPlan, parseFormReceipt, parseFormPreview, validateFormValues } from "@hwp-editor/core";
import { TEMPLATE_METHODS, templateVersionSupported, parseStyleTableResponse, STYLE_TABLE_PRESETS, parseTemplateInputs, parseFillReport, parseLintReport, parseEmbeddedTemplates, parseTemplateReport, stylesVersionSupported, type EditRefusalKind, type InsertionRefusal, type TemplateMethod, type LintProfile, type VenueLint, parseVenueProfile, type TemplateSpecV1, type TemplateDataV1 } from "@hwp-editor/core";
/**
 * Framework-agnostic HTTP handler implementing the wire contract of
 * packages/core/src/protocol.ts as Web Standards `(Request) => Response`.
 * Framework adapters (next.ts, or any Fetch-API runtime) delegate here.
 *
 * Binary payloads cross the wire as base64 inside JSON responses; uploads
 * are multipart/form-data parsed with Request.formData(). Every failure is
 * an ErrorResponse with a non-2xx status.
 *
 * The admission gate runs in a fixed order before any body is buffered:
 * action (404) -> method (405) -> authorize (403) -> size (400/413). Only
 * after all four does a handler touch `req.formData()` or `req.json()`, so a
 * refusal costs zero uploaded bytes and zero engine calls (D-04).
 *
 * Two further checks run after the bytes are in hand, in this order: the
 * magic-byte sniff at the single buffering site (`sniffFormat`, refusing
 * anything that is not an HWP or HWPX document, SEC-07), and the op-path
 * filter in the edit path (refusing `seal` and allowing `insert-image` only
 * with matching uploaded PNG/JPEG assets, never server-local paths, SEC-05).
 * Both still precede the engine call.
 *
 * Archive limits — declared entry sizes, decompressed byte ceilings and
 * compression-ratio caps — are NOT reimplemented here. They are hwp-cli's
 * default-on `hwp-cli-native-v1` profile (D-12); this handler relies on it,
 * so bumping the binary means re-checking that the profile still applies.
 */

import { createHash } from "node:crypto";
import {
  MAX_IMAGE_ASSET_BYTES,
  MAX_IMAGE_ASSETS,
  MAX_IMAGE_ASSETS_TOTAL_BYTES,
  MAX_PAPER_IMAGES,
  sniffDocumentFormat,
  validateImageAssets,
  imageAssetsMismatch,
  composeAssetPlacements,
  composeAssetsVersionSupported,
  requireComposeAssets,
  renderDiagnosticsFrom,
  renderDiagnosticsVersionSupported,
  RENDER_DIAGNOSTICS_MIN_VERSION,
  HwpEngineError,
  sanitizeEditReport,
  reportRefusalFields,
  withoutPaths,
  parsePaperMap,
  PAPER_METHODS,
  paperVersionSupported,
  PAPER_BUILD_MIN_VERSION,
  paperBuildVersionSupported,
  parsePaperBuildReport,
  PAPER_ANONYMIZE_MIN_VERSION,
  paperAnonymizeVersionSupported,
  EXPORT_MIN_VERSION,
  exportBytesMatch,
  isExportFormat,
  supportedExportFormats,
  MAX_BIBLIOGRAPHY_BYTES,
  supportedPaperFeatures,
  validateBibliography,
  normalizePaperNames,
  parseAnonymizeReport,
  type PaperAnonymizeRequest,
  type ImageAsset,
  type EditReport,
  type PaperBuildRequest,
  type PaperMapV1,
} from "@hwp-editor/core";

import type {
  Capabilities,
  DocumentHandle,
  EditOp,
  EditOptions,
  HwpEngine,
  HwpErrorCode,
  PageImage,
  PageImageFormat,
  RenderDiagnostics,
  RenderOptions,
} from "@hwp-editor/core";
import type {
  ComposeRequest,
  ComposeResponse,
  EditResponse,
  ErrorResponse,
  RenderPageWire,
  RenderResponse,
} from "@hwp-editor/core";

import { createCliEngine, HwpCliError, safeOutputName, type CliEngine } from "./cli-engine.js";
import { createSessionStore, SessionNotFoundError, type SessionStore } from "./session.js";
import { assertPaperBuildImages } from "./template-engine.js";

/** Supported actions; the runtime guard and `HwpAction` share this list. */
const ACTION_LIST = ["form-discovery", "form-bindings", "read", "render", "edit", "compose", "validate", "capabilities", "styles", "paper-inspect", "paper-build", "paper-anonymize", "export", "slots", "fill", "lint", "template", "templates", "create"] as const;

/** One supported action name the handler dispatches on. */
export type HwpAction = (typeof ACTION_LIST)[number];

/**
 * Host-supplied admission hook. Its return value answers two questions at
 * once, deliberately (D-01): a string ADMITS the request AND is the tenant
 * scope every server-side cache key is salted with; `null` REFUSES it with
 * HTTP 403 and code `forbidden`. One call decides both, so admission and
 * tenancy can never disagree.
 *
 * Called once per request, awaited, before any body is buffered — a refusal
 * therefore costs zero bytes of upload and zero engine calls (D-04).
 *
 * The refusal message is a fixed literal: a `{ allow, scope, reason }` shape
 * was rejected precisely so no host-authored reason string can ride out to
 * an unauthenticated client.
 */
export type AuthorizeFn = (req: Request, action: HwpAction) => Promise<string | null>;

/**
 * Scope used when no `authorize` is supplied. D-02: no hook means allow, with
 * one fixed scope — the documented `createHwpEditorRoutes({ bin })` one-liner
 * keeps working and single-tenant hosts need no configuration.
 */
const DEFAULT_SCOPE = "default";

/**
 * Default combined request cap, 50 MiB. It bounds multipart buffering, the
 * base64 response it produces and the bytes staged on disk. It is NOT a
 * memory bound: hwp-cli's own per-package ceiling is 2 GiB, and a measured
 * 9.0 MB HWPX drove `hwp cat` to 1.70 GB RSS. Size the container off that
 * amplification, not off this number.
 */
const DEFAULT_MAX_REQUEST_BYTES = 50 * 1024 * 1024;
const MAX_PAPER_MANUSCRIPT_BYTES = 4 * 1024 * 1024;

export interface RoutesOptions {
  /** Engine to serve; defaults to a CliEngine resolved from env/PATH. */
  engine?: HwpEngine;
  /** Convenience for the default engine: explicit hwp binary path. */
  bin?: string;
  /** Convenience for the default engine: per-invocation timeout in ms. */
  timeoutMs?: number;
  /**
   * Convenience for the default engine: language passed to the child as
   * HWP_LANG, default `en`. Accepts `en`/`eng`/`english`/`c`/`posix` and
   * `ko`/`kor`/`korean`. Applies to the default engine only — an explicit
   * `engine` carries its own locale.
   */
  locale?: string;
  /**
   * Convenience for the default engine: largest document read back from the
   * engine, in bytes; defaults to 104857600 (100 MiB). A larger one fails the
   * request before it is read into memory.
   */
  maxDocumentBytes?: number;
  /**
   * Largest request admitted, in bytes; defaults to 52428800 (50 MiB).
   * The figure is the WHOLE request envelope — multipart boundaries, field
   * names and part headers included — not the document alone, because it is
   * compared against `Content-Length`. Checked before any buffering; a
   * request over it is refused with 413 and a request with no measurable
   * `Content-Length` with 400.
   */
  maxRequestBytes?: number;
  /**
   * Cache of read-pipeline inspections, keyed by an opaque session id. Pass
   * false to disable; defaults to a per-handler in-memory store. It retains no
   * document bytes and touches no filesystem — the wire is stateless and undo
   * lives in the client store (D-05/D-06).
   */
  sessions?: SessionStore | false;
  /**
   * Admission hook run before any body is read. Defaults to allow-all with a
   * fixed scope: this package owns no auth, the host owns the trust boundary
   * (see the trust-boundary section of packages/server/README.md).
   */
  authorize?: AuthorizeFn;
}

export type HwpEditorHandler = (req: Request) => Promise<Response>;

const ACTIONS: ReadonlySet<string> = new Set<string>(ACTION_LIST);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function error(
  status: number,
  code: HwpErrorCode,
  message: string,
  refusal?: EditRefusalKind,
  insertion?: InsertionRefusal,
  stopped?: true,
  noCause?: true,
  report?: EditReport,
  engineVersion?: string,
): Response {
  // The refusal kind is its own field (#82): a client must not select a
  // sentence from message text, which can carry the user's own values. The
  // stopped marker (#91) is carried the same way, and the message keeps its
  // English sentence for a client that reads text only.
  let safeReport: EditReport | undefined;
  if (report !== undefined) {
    // An error supplied by another engine implementation still crosses this
    // boundary: validate/redact again instead of trusting a typed annotation.
    try { safeReport = sanitizeEditReport(report, withoutPaths(report.output)); }
    catch { safeReport = undefined; }
    if (safeReport === undefined || safeReport.refusal !== undefined) {
      const mapped = safeReport === undefined || (code !== "failed" && code !== "protected") ? {} : reportRefusalFields(safeReport);
      const fields = code === "protected" && mapped.code === undefined ? {} : mapped;
      code = fields.code ?? code;
      message = fields.message ?? message;
      refusal = fields.refusal;
      insertion = fields.insertion;
      stopped = undefined;
      noCause = undefined;
    }
  }
  const body: ErrorResponse = {
    error: {
      code,
      message,
      ...(refusal === undefined ? {} : { refusal }),
      ...(insertion === undefined ? {} : { insertion }),
      ...(stopped === undefined ? {} : { stopped }),
      // The no-Error-line marker (#140), carried like `stopped`.
      ...(noCause === undefined ? {} : { noCause }),
      ...(safeReport === undefined ? {} : { report: safeReport }),
      ...(engineVersion === undefined ? {} : { engineVersion }),
    },
  };
  return json(body, status);
}

function statusFor(err: HwpCliError): number {
  switch (err.reason) {
    case "bad_request":
    case "unsupported_format":
      return 400;
    case "unavailable":
      return 503;
    case "timeout":
      return 504;
    case "version":
      return 500;
    // The client went away; nothing was produced and nobody is listening.
    case "cancelled":
      return 499;
    // The document's CLI output exceeded the 32 MiB stdout ceiling.
    case "output_too_large":
      return 413;
    case "failed":
    // 403 is deliberately left unclaimed for Phase 4's `authorize`
    // rejections, so a host can tell an auth refusal from a document
    // refusal by status alone.
    case "protected":
      return 422;
  }
}

function toBase64(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The extension an uploaded document is named with, per format the sniff names. */
const EXTENSION_OF_SNIFF: Record<"hwp" | "hwpx", ".hwp" | ".hwpx"> = { hwp: ".hwp", hwpx: ".hwpx" };

/**
 * Decide whether these bytes are admissible as an HWP or HWPX document, from
 * the leading bytes alone. `null` means refuse.
 *
 * The byte rule itself is `sniffDocumentFormat` in `@hwp-editor/core`, the same
 * reader the editor uses to tell the two formats apart, so an upload this gate
 * admits and a document the editor classifies cannot disagree. What is decided
 * here is the verdict: this call site refuses a header the reader does not
 * recognize, where the editor falls back to the file name.
 *
 * Reads at most about ninety bytes and decompresses nothing, so it does not
 * itself widen the archive surface. Every archive-structure defence — entry
 * count, per-entry and total decompressed size, compression ratio, XML size,
 * duplicate and traversing entry names — is enforced by hwp-cli's default-on
 * `hwp-cli-native-v1` profile, twice (declared central-directory sizes before
 * the archive is opened, and actual decompressed bytes), and was verified
 * effective. No second limit is written here (D-12).
 *
 * A `PK\x03\x04` signature alone is NOT accepted: it admits any zip (D-11).
 * The cost of the strict layout is a possible false rejection from an exotic
 * producer, whose failure mode is a clear 400 rather than a silent one.
 */
function sniffFormat(d: Uint8Array): ".hwp" | ".hwpx" | null {
  const sniffed = sniffDocumentFormat(d);
  return sniffed === null ? null : EXTENSION_OF_SNIFF[sniffed];
}

/** Extract the uploaded document from a multipart form. */
async function formDocument(req: Request): Promise<{ form: FormData; document: DocumentHandle }> {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new HwpCliError("bad_request", "expected multipart/form-data with a file field");
  }
  const files = form.getAll("file");
  if (files.length !== 1) throw new HwpCliError("bad_request", 'multipart field "file" must appear exactly once; attach one document');
  const file = files[0]!;
  if (typeof file === "string") {
    throw new HwpCliError("bad_request", 'multipart field "file" is required');
  }
  const blob = file as Blob;
  const name =
    "name" in blob && typeof (blob as { name?: unknown }).name === "string" && (blob as File).name !== ""
      ? (blob as File).name
      : "document.hwpx";
  const data = new Uint8Array(await blob.arrayBuffer());
  if (data.length === 0) {
    throw new HwpCliError("bad_request", 'multipart field "file" is empty');
  }
  // The single buffering site D-04 pins, so this one call covers read,
  // render, edit and validate alike. The sniffed extension is deliberately
  // discarded: `sniffExtension` in cli-engine.ts keeps answering its own
  // question ("what extension do I stage this under?"), and once the route
  // has rejected non-HWP input that guess is only ever choosing between two
  // valid answers. Do not merge the two.
  if (sniffFormat(data) === null) {
    throw new HwpCliError("bad_request", "file is not an HWP or HWPX document");
  }
  return { form, document: { name, data } };
}

function formString(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  return typeof value === "string" && value !== "" ? value : undefined;
}

function formFlag(form: FormData, key: string): boolean | undefined {
  const value = form.get(key);
  if (value === null) return undefined;
  return value === "true" || value === "1";
}

/** The bounded, signature-checked `asset` parts of an edit or a paper build. */
async function formImageAssets(form: FormData, maxCount: number): Promise<ImageAsset[]> {
  const uploadFiles = form.getAll("asset");
  if (uploadFiles.length > maxCount) throw new HwpCliError("bad_request", `at most ${maxCount} image assets are allowed; remove extra uploads and retry`);
  const assets: ImageAsset[] = [];
  let totalAssetBytes = 0;
  for (const value of uploadFiles) {
    if (typeof value === "string") throw new HwpCliError("bad_request", 'multipart field "asset" must be a file; attach a PNG/JPEG image');
    const file = value as File;
    if (file.size > MAX_IMAGE_ASSET_BYTES) throw new HwpCliError("bad_request", `image asset exceeds ${MAX_IMAGE_ASSET_BYTES} bytes; upload a smaller PNG/JPEG image`);
    totalAssetBytes += file.size;
    if (totalAssetBytes > MAX_IMAGE_ASSETS_TOTAL_BYTES) throw new HwpCliError("bad_request", `image assets exceed ${MAX_IMAGE_ASSETS_TOTAL_BYTES} bytes total; reduce upload sizes and retry`);
    assets.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) });
  }
  try {
    validateImageAssets(assets, maxCount);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "invalid image assets";
    throw new HwpCliError("bad_request", reason);
  }
  return assets;
}

/** The optional, bounded `bibliography` part of a paper build. */
async function formBibliography(form: FormData): Promise<DocumentHandle | undefined> {
  const values = form.getAll("bibliography");
  if (values.length === 0) return undefined;
  if (values.length > 1 || typeof values[0] === "string") throw new HwpCliError("bad_request", 'multipart field "bibliography" must be one file; attach one .bib, .json or .csljson file and retry');
  const file = values[0] as File;
  if (file.size > MAX_BIBLIOGRAPHY_BYTES) throw new HwpCliError("bad_request", `bibliography exceeds ${MAX_BIBLIOGRAPHY_BYTES} bytes; send a smaller file and retry`);
  const bibliography = { name: file.name, data: new Uint8Array(await file.arrayBuffer()) };
  try { validateBibliography(bibliography); }
  catch (cause) { throw new HwpCliError("bad_request", cause instanceof Error ? cause.message : "invalid bibliography"); }
  return bibliography;
}

async function formPaperBuildRequest(req: Request): Promise<PaperBuildRequest> {
  let form: FormData;
  try { form = await req.formData(); }
  catch { throw new HwpCliError("bad_request", "expected multipart/form-data with template, map, manuscript and variant fields, and one asset part per image"); }

  const allowed = new Set(["template", "map", "manuscript", "variant", "asset", "bibliography", "math"]);
  form.forEach((_value, key) => {
    if (!allowed.has(key)) throw new HwpCliError("bad_request", `Unexpected paper build field ${key}; send template, map, manuscript, variant, asset, bibliography and math only.`);
  });
  const files = form.getAll("template");
  if (files.length !== 1 || typeof files[0] === "string") throw new HwpCliError("bad_request", 'multipart field "template" must contain exactly one HWPX document');
  const blob = files[0] as Blob;
  if (blob.size === 0) throw new HwpCliError("bad_request", 'multipart field "template" is empty');
  const templateBytes = new Uint8Array(await blob.arrayBuffer());
  if (sniffFormat(templateBytes) === null) throw new HwpCliError("bad_request", 'multipart field "template" is not an HWP or HWPX document');
  const templateName = "name" in blob && typeof (blob as { name?: unknown }).name === "string" && (blob as File).name !== ""
    ? (blob as File).name : "paper-template.hwpx";

  const mapValues = form.getAll("map");
  const manuscriptValues = form.getAll("manuscript");
  const variants = form.getAll("variant");
  if (mapValues.length !== 1 || typeof mapValues[0] !== "string") throw new HwpCliError("bad_request", 'multipart field "map" must appear exactly once as JSON');
  if (manuscriptValues.length !== 1 || typeof manuscriptValues[0] !== "string" || manuscriptValues[0] === "") throw new HwpCliError("bad_request", 'multipart field "manuscript" must contain Markdown text');
  if (variants.length !== 1 || (variants[0] !== "review" && variants[0] !== "final")) throw new HwpCliError("bad_request", 'multipart field "variant" must be review or final');
  const manuscript = manuscriptValues[0] as string;
  if (new TextEncoder().encode(manuscript).byteLength > MAX_PAPER_MANUSCRIPT_BYTES) {
    throw new HwpCliError("bad_request", `paper manuscript exceeds ${MAX_PAPER_MANUSCRIPT_BYTES} UTF-8 bytes; shorten the manuscript and retry.`);
  }
  let rawMap: unknown;
  try { rawMap = JSON.parse(mapValues[0] as string); }
  catch { throw new HwpCliError("bad_request", 'multipart field "map" is invalid JSON; inspect the template again and retry.'); }
  let map: PaperMapV1;
  try { map = parsePaperMap(rawMap); }
  catch { throw new HwpCliError("bad_request", 'multipart field "map" is invalid; inspect the template again and retry.'); }
  const assets = await formImageAssets(form, MAX_PAPER_IMAGES);
  const bibliography = await formBibliography(form);
  const math = form.getAll("math");
  if (math.length > 1 || (math.length === 1 && math[0] !== "latex")) throw new HwpCliError("bad_request", 'multipart field "math" must be latex; leave it out to keep dollar signs as text');
  return {
    template: { name: templateName, data: templateBytes }, map, manuscript, variant: variants[0] as "review" | "final",
    ...(assets.length === 0 ? {} : { assets }), ...(bibliography === undefined ? {} : { bibliography }),
    ...(math.length === 0 ? {} : { math: "latex" as const }),
  };
}

async function formPaperAnonymizeRequest(req: Request): Promise<PaperAnonymizeRequest> {
  let form: FormData;
  try { form = await req.formData(); }
  catch { throw new HwpCliError("bad_request", "expected multipart/form-data with one HWP or HWPX file, names and copy fields; upload a valid document and retry."); }

  const allowed = new Set(["file", "map", "names", "copy"]);
  form.forEach((_value, key) => {
    if (!allowed.has(key)) throw new HwpCliError("bad_request", "Unexpected paper anonymize field; send file, optional map, names and copy only.");
  });
  const files = form.getAll("file");
  if (files.length !== 1 || typeof files[0] === "string") throw new HwpCliError("bad_request", 'multipart field "file" must contain exactly one HWP or HWPX document; upload one valid file and retry.');
  const blob = files[0] as Blob;
  if (blob.size === 0) throw new HwpCliError("bad_request", 'multipart field "file" is empty; upload a non-empty document and retry.');
  const document = { name: "name" in blob && typeof (blob as { name?: unknown }).name === "string" && (blob as File).name !== "" ? (blob as File).name : "document.hwpx", data: new Uint8Array(await blob.arrayBuffer()) };
  if (sniffFormat(document.data) === null) throw new HwpCliError("bad_request", 'multipart field "file" is not an HWP or HWPX document; upload a valid HWP or HWPX file and retry.');

  const mapValues = form.getAll("map");
  if (mapValues.length > 1 || (mapValues.length === 1 && typeof mapValues[0] !== "string")) throw new HwpCliError("bad_request", 'multipart field "map" must be one JSON string when supplied; send one inspected map or omit it and retry.');
  let map: PaperMapV1 | undefined;
  if (mapValues.length === 1) {
    try { map = parsePaperMap(JSON.parse(mapValues[0] as string)); }
    catch { throw new HwpCliError("bad_request", 'multipart field "map" is invalid; inspect the document again and retry.'); }
  }

  const nameValues = form.getAll("names");
  if (nameValues.length !== 1 || typeof nameValues[0] !== "string") throw new HwpCliError("bad_request", 'multipart field "names" must contain one JSON array of strings; send the names array and retry.');
  let rawNames: unknown;
  try { rawNames = JSON.parse(nameValues[0] as string); }
  catch { throw new HwpCliError("bad_request", 'multipart field "names" is invalid JSON; send a JSON array of plain strings and retry.'); }
  if (!Array.isArray(rawNames) || !rawNames.every(name => typeof name === "string")) throw new HwpCliError("bad_request", 'Paper names must be a JSON array of strings; correct the names field and retry.');
  if (rawNames.length > 200) throw new HwpCliError("bad_request", "Paper anonymize accepts at most 200 names; shorten the names list and retry.");
  const names = rawNames as string[];
  if (names.some(name => name === "" || name !== name.trim() || name.length > 200 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name))) {
    throw new HwpCliError("bad_request", "Each paper name must be trimmed, non-empty, at most 200 characters, and contain no control or line-separator characters; correct the names field and retry.");
  }
  if (new Set(names).size !== names.length) throw new HwpCliError("bad_request", "Paper names must not contain duplicates; remove repeated names and retry.");
  // Normalize through the same helper used by both clients and the CLI engine.
  const normalized = normalizePaperNames(names);
  if (normalized.length !== names.length) throw new HwpCliError("bad_request", "Paper names must already be normalized; remove blanks and duplicates, then retry.");

  const copyValues = form.getAll("copy");
  if (copyValues.length !== 1 || (copyValues[0] !== "true" && copyValues[0] !== "false")) throw new HwpCliError("bad_request", 'multipart field "copy" must be "true" or "false"; choose whether to save a copy and retry.');
  return { document, ...(map === undefined ? {} : { map }), names: normalized, copy: copyValues[0] === "true" };
}

function paperBuildOutputName(name: string, document: Uint8Array): string {
  const leaf = name.replace(/^.*[\\/]/u, "").replace(/\.(?:hwp|hwpx)$/iu, "");
  const safe = leaf.replace(/[^\w.-]/gu, "_");
  const extension = sniffFormat(document);
  if (extension === null) throw new HwpCliError("failed", "Paper build returned an unsupported document format; check the engine output and retry.");
  return `${safe || "paper-manuscript"}${extension}`;
}

export function createHwpEditorHandler(opts: RoutesOptions = {}): HwpEditorHandler {
  const engine: HwpEngine = opts.engine ?? createCliEngine({
    ...(opts.bin === undefined ? {} : { bin: opts.bin }),
    ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
    ...(opts.locale === undefined ? {} : { locale: opts.locale }),
    ...(opts.maxDocumentBytes === undefined ? {} : { maxDocumentBytes: opts.maxDocumentBytes }),
  });
  // Resolved once, here, and nowhere else: every handler that spawns needs
  // the same narrowing to pass per-call options, and a second `"describe" in
  // engine` check inside one handler is how the other four end up without
  // one. A host-supplied plain HwpEngine keeps working; it simply receives no
  // per-call options, so its children are not cancellable from here.
  const cli: CliEngine | null = "describe" in engine ? (engine as CliEngine) : null;
  const maxRequestBytes = opts.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const sessions: SessionStore | null =
    opts.sessions === false ? null : (opts.sessions ?? createSessionStore());

  /**
   * Get-or-create the session tracking this exact document content, within
   * this scope. The scope is a PARAMETER, never a closure field: one handler
   * serves concurrent requests, so a field would be a cross-request channel
   * of exactly the shape SEC-04 forbids.
   */
  function sessionFor(document: DocumentHandle, scope: string): string | null {
    if (sessions === null) return null;
    // Same salted shape as cli-engine.ts's `cacheKey`, written separately
    // because the two files share no module; the SHAPE is the contract, not
    // the function (SEC-04, D-07).
    const key = sha256Text(`${scope}\0${sha256(document.data)}`);
    const existing = hashToSession.get(key);
    if (existing !== undefined && sessions.has(existing)) return existing;
    const session = sessions.create(document.name);
    hashToSession.set(key, session.id);
    return session.id;
  }

  const hashToSession = new Map<string, string>();

  async function handleRead(req: Request, scope: string): Promise<Response> {
    const { document } = await formDocument(req);
    // describe() runs cat + fields + bookmarks + slots + info; the extras are
    // cached on the session because the wire shape is pinned to CatEnvelope.
    if (sessions !== null && cli !== null) {
      const inspection = await cli.describe(document, { signal: req.signal, scope });
      const id = sessionFor(document, scope);
      if (id !== null) sessions.attachInspection(id, inspection);
      return json(inspection.envelope);
    }
    return json(
      cli !== null
        ? await cli.read(document, { signal: req.signal, scope })
        : await engine.read(document),
    );
  }

  async function handleRender(req: Request, scope: string): Promise<Response> {
    const { form, document } = await formDocument(req);
    const dpiField = formString(form, "dpi");
    const dpi = dpiField === undefined ? undefined : Number(dpiField);
    if (dpi !== undefined && !Number.isFinite(dpi)) {
      throw new HwpCliError("bad_request", `dpi must be a number; got "${dpiField}"`);
    }
    const format = formString(form, "format") as PageImageFormat | undefined;
    const options: RenderOptions = {};
    const pagesField = formString(form, "pages");
    if (pagesField !== undefined) options.pages = pagesField;
    if (dpi !== undefined) options.dpi = dpi;
    if (format !== undefined) options.format = format;
    // Opt-in: the report costs an extra artifact read per render, and a legacy
    // host answers a request that never asked for it exactly as it always did.
    const wantsDiagnostics = formFlag(form, "diagnostics") === true;
    let pages: PageImage[];
    let diagnostics: NonNullable<RenderResponse["diagnostics"]> | undefined;
    if (!wantsDiagnostics) {
      pages =
        cli !== null
          ? await cli.render(document, options, { signal: req.signal, scope })
          : await engine.render(document, options);
    } else {
      let answer: RenderDiagnostics;
      if (cli !== null) {
        answer = await cli.renderDiagnostics(document, options, { signal: req.signal, scope });
      } else {
        if (typeof engine.renderDiagnostics !== "function") {
          throw new HwpCliError("unavailable", `the configured engine does not support render diagnostics v1; upgrade agent-hwp to ${RENDER_DIAGNOSTICS_MIN_VERSION} or newer, or configure a host that implements renderDiagnostics, then retry`);
        }
        // A host engine's answer is checked at this boundary as the CLI
        // engine's is: `renderDiagnosticsFrom` is the one rule both transports
        // obey, so neither can publish a report it did not validate.
        const returned = await engine.renderDiagnostics(document, options);
        try {
          answer = renderDiagnosticsFrom(returned.pages, { version: returned.version, report: returned.report });
        } catch (err) {
          // The two codes this reader emits: `unavailable` for an answer this
          // client cannot read, `failed` for a report that will not validate.
          if (err instanceof HwpEngineError && (err.code === "unavailable" || err.code === "failed")) {
            throw new HwpCliError(err.code, err.message);
          }
          throw err;
        }
      }
      pages = answer.pages;
      diagnostics = { version: answer.version, report: answer.report };
    }
    const body: RenderResponse = {
      pages: pages.map(
        (p): RenderPageWire => ({
          page: p.page,
          width: p.width,
          height: p.height,
          dpi: p.dpi,
          format: p.format,
          dataBase64: toBase64(p.data),
          ...(p.layout === undefined ? {} : { layout: p.layout }),
        }),
      ),
      ...(diagnostics === undefined ? {} : { diagnostics }),
    };
    return json(body);
  }

  async function handleEdit(req: Request, scope: string): Promise<Response> {
    const { form, document } = await formDocument(req);
    // The ops array is the whole edit. A preset is a `style-tables` op inside
    // it, so a preset switch and the style update it belongs with arrive as one
    // atomic batch — the engine's `--style-tables` flag is mutually exclusive
    // with `--ops` and aborts a document that has no table to style, which is
    // why this route has no preset field of its own.
    const opsField = form.get("ops");
    let ops: EditOp[] = [];
    if (typeof opsField === "string" && opsField !== "") {
      try {
        const parsed: unknown = JSON.parse(opsField);
        if (!Array.isArray(parsed)) throw new Error("not an array");
        ops = parsed as EditOp[];
      } catch {
        throw new HwpCliError("bad_request", 'multipart field "ops" is not a JSON array');
      }
    } else {
      throw new HwpCliError("bad_request", 'multipart field "ops" (EditOp[] JSON) is required');
    }
    if (ops.some((op) => op?.kind === "style-tables" && !STYLE_TABLE_PRESETS.includes(op.preset))) {
      throw new HwpCliError("bad_request", `unknown style table preset; choose ${STYLE_TABLE_PRESETS.join(", ")}`);
    }
    if (ops.some((op) => op?.kind === "seal")) {
      return error(400, "path_traversal", 'the "seal" operation names a server-local path and is not accepted over HTTP; run it through a desktop/local host');
    }
    const assets = await formImageAssets(form, MAX_IMAGE_ASSETS);
    const mismatch = imageAssetsMismatch(ops, assets);
    switch (mismatch) {
      case null:
        break;
      // An insert-image op naming something no upload supplied asks the
      // server to read a local path: that stays path_traversal. An upload no
      // op names involves no path at all: bad_request (#58 item 7). Which one
      // it is decided once, in core (#105 item 3).
      case "op_without_upload":
        return error(400, "path_traversal", "insert-image paths must name exactly the uploaded assets; attach matching PNG/JPEG files instead of server-local paths");
      case "upload_without_op":
        return error(400, "bad_request", "an uploaded image is not referenced by any insert-image op; remove the unreferenced upload, or add the insert-image op that uses it, then retry");
      default: {
        // Exhaustive on purpose: a new mismatch direction has to say which
        // wire code it becomes, because falling through here would let it past
        // the check with no refusal at all.
        const unhandled: never = mismatch;
        throw new HwpCliError("bad_request", `imageAssetsMismatch: unhandled mismatch ${JSON.stringify(unhandled)}`);
      }
    }
    form.forEach((value, key) => {
      if (value instanceof Blob && key !== "file" && key !== "asset") {
        throw new HwpCliError("bad_request", "unexpected file-valued multipart field; send only file and asset parts");
      }
    });
    if (assets.length > 0 && (await engine.capabilities()).imageAssets !== "v1") {
      // Two causes reach this line, and the sentence names both: the CLI engine
      // withholds `imageAssets` below 1.4.0 because that is the version this
      // editor's upload path was verified against (#58 item 9), not because the
      // binary lacks image insertion, and a supplied engine may advertise no
      // uploads at all. Naming only "configure a host that advertises it" sent
      // the caller hunting for another adapter (#58 item 31).
      throw new HwpCliError("bad_request", "the configured engine does not support image assets v1; upgrade agent-hwp to 1.4.0 or newer, or configure a host that advertises imageAssets v1, then retry");
    }
    const options: EditOptions = {};
    const verify = formFlag(form, "verify");
    if (verify !== undefined) options.verify = verify;
    const allowPartial = formFlag(form, "allowPartial");
    if (allowPartial !== undefined) options.allowPartial = allowPartial;
    // Opt-in: the report costs an extra file per edit, and only a caller that
    // reorders what it inserted needs the ids. A host that cannot produce one
    // answers without the field rather than with fabricated ids. A batch that
    // carries a `style-tables` op asks for one regardless, inside the engine.
    const reportFlag = formFlag(form, "report");
    if (reportFlag !== undefined) options.report = reportFlag;
    if (assets.length > 0) options.assets = assets;

    // No session is created or written here. The pre-edit copy this path used
    // to snapshot was unreadable by anything in the repository (BUG-07, D-05);
    // undo is the client store's job (packages/core/src/state.ts).
    //
    // The scope matters most on this call and is the easiest to leave off:
    // the engine's `inspections` protected pre-flight AND its `snapshots`
    // write both key off this argument, so an unthreaded edit falls back to
    // the default scope and two tenants editing identical bytes share both.
    const edited =
      cli !== null
        ? await cli.edit(document, ops, options, { signal: req.signal, scope })
        : await engine.edit(document, ops, options);
    const body: EditResponse = {
      name: edited.name,
      dataBase64: toBase64(edited.data),
      // The report names the path the engine wrote to. Whatever produced it —
      // the CLI engine here or a host's own engine — the field is rewritten at
      // this boundary, because this is the response a caller can read.
      ...(edited.report === undefined ? {} : { report: sanitizeEditReport(edited.report, edited.name) }),
    };
    return json(body);
  }

  async function handleCompose(req: Request, scope: string): Promise<Response> {
    // Two shapes on one route, as protocol.ts documents: a request without
    // image assets keeps the JSON body byte for byte, and only a request that
    // carries images pays for a form parse and a capability read.
    if ((req.headers.get("content-type") ?? "").toLowerCase().includes("multipart/form-data")) {
      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        throw new HwpCliError("bad_request", 'expected multipart/form-data with a "spec" JSON field, a "name" field and one asset part per image');
      }
      // Only these fields are accepted. Every staged path is derived here from
      // the spec, never from a caller-supplied field.
      form.forEach((_value, key) => {
        if (!["spec", "name", "asset"].includes(key)) {
          throw new HwpCliError("bad_request", `unexpected compose field "${key}"; send spec, name and asset parts only, then retry`);
        }
      });
      let spec: ComposeRequest["spec"] | undefined;
      const specField = formString(form, "spec");
      if (specField !== undefined) {
        try { spec = JSON.parse(specField) as ComposeRequest["spec"]; }
        catch { spec = undefined; }
      }
      // An array is not a spec, and the form shapes below refuse one the same
      // way. The JSON branch keeps its own check untouched for old callers.
      if (typeof spec !== "object" || spec === null || Array.isArray(spec)) {
        throw new HwpCliError("bad_request", 'multipart field "spec" must be a DocumentSpec v2 JSON object; send it as a string field and retry');
      }
      const name = formString(form, "name");
      if (name === undefined) {
        throw new HwpCliError("bad_request", 'multipart field "name" must be a non-empty string; send the output file name and retry');
      }
      const assets = await formImageAssets(form, MAX_IMAGE_ASSETS);
      if (assets.length > 0) {
        // Paired before the capability read: a caller's own mistake is answered
        // by name rather than by a version, exactly as the CLI engine does. The
        // output name is reserved with the engine's own sanitizer, because a
        // path below it would leave the composed document nowhere to be written.
        try { composeAssetPlacements(spec, assets, { outputName: safeOutputName(name, ".hwpx") }); }
        catch (err) {
          if (err instanceof HwpEngineError && err.code === "bad_request") throw new HwpCliError("bad_request", err.message);
          throw err;
        }
        // `requireComposeAssets` is the one sentence every transport uses, and
        // it is skipped when nothing is uploaded, so a compose without assets
        // keeps working on a host that cannot stage them.
        try { requireComposeAssets(await engine.capabilities()); }
        catch (err) {
          if (err instanceof HwpEngineError && err.code === "unavailable") throw new HwpCliError("unavailable", err.message);
          throw err;
        }
      }
      const options = assets.length === 0 ? {} : { assets };
      const result =
        cli !== null
          ? await cli.compose(spec, name, options, { signal: req.signal, scope })
          : await engine.compose(spec, name, options);
      const responseBody: ComposeResponse = {
        name: result.document.name,
        dataBase64: toBase64(result.document.data),
      };
      if (result.report !== undefined) responseBody.report = result.report;
      return json(responseBody);
    }
    let body: ComposeRequest;
    try {
      body = (await req.json()) as ComposeRequest;
    } catch {
      throw new HwpCliError("bad_request", "expected a JSON ComposeRequest body");
    }
    if (typeof body !== "object" || body === null || typeof body.spec !== "object" || body.spec === null) {
      throw new HwpCliError("bad_request", 'ComposeRequest requires a "spec" object');
    }
    if (typeof body.name !== "string" || body.name === "") {
      throw new HwpCliError("bad_request", 'ComposeRequest requires a non-empty "name"');
    }
    const result =
      cli !== null
        ? await cli.compose(body.spec, body.name, {}, { signal: req.signal, scope })
        : await engine.compose(body.spec, body.name);
    const responseBody: ComposeResponse = {
      name: result.document.name,
      dataBase64: toBase64(result.document.data),
    };
    if (result.report !== undefined) responseBody.report = result.report;
    return json(responseBody);
  }

  async function handleValidate(req: Request, scope: string): Promise<Response> {
    const { document } = await formDocument(req);
    return json(
      cli !== null
        ? await cli.validate(document, { signal: req.signal, scope })
        : await engine.validate(document),
    );
  }

  async function handleStyles(req: Request, scope: string): Promise<Response> {
    await requireStyles();
    const { document } = await formDocument(req);
    // `validated` re-checks whatever engine answered, so a host engine that
    // projects a wrong table is caught here rather than in the panel.
    return json(validated(
      cli !== null ? await cli.styles(document, { signal: req.signal, scope }) : await engine.styles!(document),
      parseStyleTableResponse,
    ));
  }

  async function handlePaperInspect(req: Request, scope: string): Promise<Response> {
    await requirePaperInspect();
    const { document } = await formDocument(req);
    const map = cli !== null
      ? await cli.paperInspect(document, { signal: req.signal, scope })
      : await engine.paperInspect!(document);
    return json(validated(map, parsePaperMap));
  }

  async function handlePaperBuild(req: Request, scope: string): Promise<Response> {
    await requirePaperBuild();
    const buildRequest = await formPaperBuildRequest(req);
    assertPaperBuildImages(buildRequest);
    const capabilities = await engine.capabilities();
    if (buildRequest.assets !== undefined && capabilities.paperImages !== "v1") {
      throw new HwpCliError("bad_request", "the configured engine does not support images in a paper build; remove the images, or configure a host that advertises paperImages v1, then retry");
    }
    const features = supportedPaperFeatures(capabilities.paperFeatures, capabilities.version);
    if (buildRequest.bibliography !== undefined && !features.includes("bibliography")) {
      throw new HwpCliError("bad_request", "the configured engine does not support a bibliography in a paper build; remove the file, or configure a host that advertises bibliography in paperFeatures, then retry");
    }
    if (buildRequest.math !== undefined && !features.includes("math")) {
      throw new HwpCliError("bad_request", "the configured engine does not convert LaTeX math in a paper build; leave the math field out, or configure a host that advertises math in paperFeatures, then retry");
    }
    const result = cli !== null
      ? await cli.paperBuild(buildRequest, { signal: req.signal, scope })
      : await engine.paperBuild!(buildRequest);
    return json({
      name: paperBuildOutputName(buildRequest.template.name, result.document),
      dataBase64: toBase64(result.document),
      report: validated(result.report, parsePaperBuildReport),
    });
  }

  async function requirePaperAnonymize(): Promise<void> {
    if (typeof engine.paperAnonymize !== "function") throw new HwpCliError("unavailable", "paper anonymize is unsupported by this host; upgrade the host adapter to agent-hwp 2.6.0 anonymize-report-v1 support.");
    const caps = await engine.capabilities();
    if (!paperAnonymizeVersionSupported(caps.version) || (caps.paperMethods !== undefined && !caps.paperMethods.includes("anonymize"))) {
      throw new HwpCliError("unavailable", `paper anonymize requires stable agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION} or newer and host command support; upgrade the binary and host adapter, then retry.`);
    }
  }

  async function handlePaperAnonymize(req: Request, scope: string): Promise<Response> {
    await requirePaperAnonymize();
    const anonymizeRequest = await formPaperAnonymizeRequest(req);
    const result = cli !== null
      ? await cli.paperAnonymize(anonymizeRequest, { signal: req.signal, scope })
      : await engine.paperAnonymize!(anonymizeRequest);
    const report = validated(result.report, parseAnonymizeReport);
    if (report.needles !== anonymizeRequest.names.length) throw new HwpCliError("failed", "Paper anonymize report does not match the normalized names sent; retry with the same names.");
    const expectsCopy = anonymizeRequest.copy && report.clean;
    if ((result.document !== null) !== expectsCopy || (report.scrubbed !== null) !== expectsCopy) {
      throw new HwpCliError("failed", "Paper anonymize copy result disagrees with the request; inspect the document and retry.");
    }
    if (result.document === null) return json({ report, name: null, dataBase64: null });
    const inputExtension = sniffFormat(anonymizeRequest.document.data);
    const outputExtension = sniffFormat(result.document.data);
    if (inputExtension === null || outputExtension !== inputExtension) throw new HwpCliError("failed", "Paper anonymize returned an unexpected document format; check the engine output and retry.");
    return json({ report, name: `blind-review${inputExtension}`, dataBase64: toBase64(result.document.data) });
  }

  async function handleExport(req: Request, scope: string): Promise<Response> {
    if (typeof engine.exportDocument !== "function") throw new HwpCliError("unavailable", `export is unsupported by this host; upgrade the host adapter to agent-hwp ${EXPORT_MIN_VERSION} export support.`);
    const { document, form } = await formDocument(req);
    const formats = form.getAll("format");
    const format = formats[0];
    if (formats.length !== 1 || !isExportFormat(format)) throw new HwpCliError("bad_request", 'multipart field "format" must be "pdf" or "hwp"; select one export format and retry.');
    const caps = await engine.capabilities();
    if (!supportedExportFormats(caps.exportFormats, caps.version).includes(format)) {
      throw new HwpCliError("unavailable", `${format.toUpperCase()} export requires stable agent-hwp ${EXPORT_MIN_VERSION} or newer and host command support; upgrade the binary and host adapter, then retry.`);
    }
    const result = cli !== null
      ? await cli.exportDocument(document, format, { signal: req.signal, scope })
      : await engine.exportDocument(document, format);
    // A host engine's bytes are checked as the CLI engine's are.
    if (!exportBytesMatch(result.document.data, format)) throw new HwpCliError("failed", `Export did not return a ${format.toUpperCase()} file; check the engine output and retry.`);
    return json({ name: result.document.name, dataBase64: toBase64(result.document.data), warnings: result.warnings });
  }

  async function handleCapabilities(): Promise<Response> {
    const caps = await engine.capabilities();
    const body: Capabilities = {
      ...caps,
      templateMethods: templateVersionSupported(caps.version)
        ? (caps.templateMethods ?? TEMPLATE_METHODS.filter(method => typeof engine[method] === "function")) : [],
      paperMethods: PAPER_METHODS.filter(method => method === "inspect"
        ? paperVersionSupported(caps.version)
          && typeof engine.paperInspect === "function"
          && (caps.paperMethods === undefined || caps.paperMethods.includes("inspect"))
        : method === "build"
          ? paperBuildVersionSupported(caps.version)
            && typeof engine.paperBuild === "function"
            && (caps.paperMethods === undefined || caps.paperMethods.includes("build"))
          : paperAnonymizeVersionSupported(caps.version)
            && typeof engine.paperAnonymize === "function"
            && (caps.paperMethods === undefined || caps.paperMethods.includes("anonymize"))),
    };
    // Both halves must hold: a binary at the floor AND an engine that answers
    // the method. A host claiming `styles` without the method would leave the
    // Styles tab enabled and every click refused.
    if (!stylesVersionSupported(caps.version) || typeof engine.styles !== "function") delete body.styles;
    // Each new feature keeps its own floor and its own method check: an editor
    // must be able to disable only the path its host lacks, so one absent
    // capability never withdraws the other. `compose` always exists on the
    // interface, so only the floor decides there.
    if (!composeAssetsVersionSupported(caps.version)) delete body.composeAssets;
    if (!renderDiagnosticsVersionSupported(caps.version) || typeof engine.renderDiagnostics !== "function") delete body.renderDiagnostics;
    if (!body.paperMethods!.includes("build")) delete body.paperImages;
    const paperFeatures = supportedPaperFeatures(caps.paperFeatures, caps.version)
      .filter(feature => feature === "venue-lint" ? body.templateMethods!.includes("lint") : body.paperMethods!.includes("build"));
    if (paperFeatures.length > 0) body.paperFeatures = paperFeatures;
    else delete body.paperFeatures;
    const exportFormats = typeof engine.exportDocument === "function" ? supportedExportFormats(caps.exportFormats, caps.version) : [];
    if (exportFormats.length > 0) body.exportFormats = exportFormats;
    else delete body.exportFormats;
    if (caps.formBindings !== "v1" || !formBindingSupported(caps.version) || !engine.discoverForms || !engine.applyFormBindings) delete body.formBindings;
    return json(body);
  }

  /** `lint`'s options from the form; a venue profile is refused unless the engine advertises it. */
  async function formLintOptions(form: FormData, profile: LintProfile | undefined): Promise<LintProfile | VenueLint | undefined> {
    for (const field of ["venue", "variant", "map"]) {
      if (form.has(field) && (form.getAll(field).length > 1 || formString(form, field) === undefined)) {
        throw new HwpCliError("bad_request", `multipart field "${field}" must be one non-empty string when supplied; send its value or omit the field, then retry.`);
      }
    }
    const venue = formString(form, "venue"), variant = formString(form, "variant"), mapText = formString(form, "map");
    if (venue === undefined && variant === undefined && mapText === undefined) return profile;
    if (venue === undefined || (variant !== "review" && variant !== "final")) {
      throw new HwpCliError("bad_request", "A venue lint needs a venue profile and the variant review or final; send both fields and retry.");
    }
    const caps = await engine.capabilities();
    if (!supportedPaperFeatures(caps.paperFeatures, caps.version).includes("venue-lint")) {
      throw new HwpCliError("bad_request", "the configured engine does not lint against a venue profile; leave the venue field out, or configure a host that advertises venue-lint in paperFeatures, then retry");
    }
    let raw: unknown;
    try { raw = JSON.parse(venue); } catch { throw new HwpCliError("bad_request", "The venue profile must be valid JSON; open a venue-profile-v1 file and retry."); }
    let map: PaperMapV1 | undefined;
    try { if (mapText !== undefined) map = parsePaperMap(JSON.parse(mapText)); }
    catch { throw new HwpCliError("bad_request", 'multipart field "map" is invalid; inspect this document again or omit the map, then retry.'); }
    try { return { ...(profile === undefined ? {} : { profile }), venue: parseVenueProfile(raw), variant, ...(map === undefined ? {} : { map }) }; }
    catch (cause) { throw new HwpCliError("bad_request", cause instanceof Error ? cause.message : "invalid venue profile"); }
  }

  async function handleFormAction(req: Request, action: string, scope: string): Promise<Response> {
    const caps = await engine.capabilities();
    if (caps.formBindings !== "v1" || !formBindingSupported(caps.version) || !engine.discoverForms || !engine.applyFormBindings) throw new HwpCliError("unavailable", "Form binding is unavailable; upgrade the engine and host adapter to agent-hwp 2.0.0 and rediscover targets.");
    const { document, form } = await formDocument(req);
    const call = { signal: req.signal, scope };
    if (action === "form-discovery") return json(validated(cli !== null ? await cli.discoverForms(document, call) : await engine.discoverForms(document), parseFormDiscovery));
    let plan, values;
    try {
      plan = parseFormBindingPlan(JSON.parse(formString(form, "plan") ?? ""));
      values = validateFormValues(plan, JSON.parse(formString(form, "values") ?? ""));
    } catch { throw new HwpCliError("bad_request", "Invalid form plan or values; review target budgets and binding keys, then preview again."); }
    // Only these fields are accepted. The server, never the caller, owns artifact paths.
    form.forEach((_value, key) => { if (!["file", "plan", "values", "dryRun", "name"].includes(key)) throw new HwpCliError("bad_request", "Unexpected form binding field; send file, plan, values, dryRun and optional name only."); });
    const dry = form.get("dryRun");
    if (dry !== null && dry !== "true" && dry !== "false") throw new HwpCliError("bad_request", "Invalid dryRun flag; send true or false.");
    const name = formString(form, "name") ?? document.name;
    const format = (value: string) => /[.](hwpx|hwp)$/i.exec(value)?.[1]?.toLowerCase();
    if (!format(document.name) || format(name) !== format(document.name)) throw new HwpCliError("bad_request", "Form binding requires same-format output; choose the source format and retry.");
    const options = { dryRun: dry === "true", name };
    const result = cli !== null ? await cli.applyFormBindings(document, plan, values, options, call) : await engine.applyFormBindings(document, plan, values, options);
    const receipt = validated(result.receipt, parseFormReceipt), preview = validated(result.preview, parseFormPreview);
    if (receipt.published !== !options.dryRun || (options.dryRun ? result.document !== undefined : result.document === undefined)) throw new HwpCliError("failed", "Form publication result disagrees with requested mode; rediscover targets and retry.");
    return json({ receipt, preview, ...(result.document === undefined ? {} : { name: result.document.name, dataBase64: toBase64(result.document.data) }) });
  }

  async function requireStyles(): Promise<void> {
    if (typeof engine.styles !== "function") throw new HwpCliError("unavailable", "styles is unsupported by this host; upgrade the host adapter to the agent-hwp 1.4.0 styles command.");
    const caps = await engine.capabilities();
    if (!stylesVersionSupported(caps.version) || caps.styles !== "v1") {
      throw new HwpCliError("unavailable", "styles requires agent-hwp 1.4.0 and host support; upgrade the binary and host adapter.");
    }
  }

  async function requirePaperInspect(): Promise<void> {
    if (typeof engine.paperInspect !== "function") throw new HwpCliError("unavailable", "paper inspection is unsupported by this host; upgrade the host adapter to agent-hwp 2.5.0 paper-map-v1 support.");
    const caps = await engine.capabilities();
    if (!paperVersionSupported(caps.version) || (caps.paperMethods !== undefined && !caps.paperMethods.includes("inspect"))) {
      throw new HwpCliError("unavailable", "paper inspection requires agent-hwp 2.5.0 and host command support; upgrade the binary and host adapter, then retry.");
    }
  }

  async function requirePaperBuild(): Promise<void> {
    if (typeof engine.paperBuild !== "function") throw new HwpCliError("unavailable", "paper build is unsupported by this host; upgrade the host adapter to paper-build-report-v1 support.");
    const caps = await engine.capabilities();
    if (!paperBuildVersionSupported(caps.version) || (caps.paperMethods !== undefined && !caps.paperMethods.includes("build"))) {
      throw new HwpCliError("unavailable", `paper build requires stable agent-hwp ${PAPER_BUILD_MIN_VERSION} or newer and host command support; upgrade the binary and host adapter, then retry.`);
    }
  }

  async function requireTemplateMethod(method: TemplateMethod): Promise<void> {
    if (typeof engine[method] !== "function") throw new HwpCliError("unavailable", `${method} is unsupported by this host; upgrade the host adapter to the agent-hwp 1.4.0 template API.`);
    const caps = await engine.capabilities();
    if (!templateVersionSupported(caps.version) || (caps.templateMethods !== undefined && !caps.templateMethods.includes(method))) throw new HwpCliError("unavailable", `${method} requires agent-hwp 1.4.0 and host command support; upgrade the binary and host adapter.`);
  }
  function validated<T>(value: unknown, parser: (raw: unknown) => T): T {
    try { return parser(value); }
    catch (err) { throw new HwpCliError("failed", err instanceof Error ? err.message : "Invalid template report; upgrade the host adapter and retry."); }
  }
  async function requestObject(req: Request): Promise<Record<string, unknown>> {
    let body: unknown;
    try { body = await req.json(); } catch { throw new HwpCliError("bad_request", "Invalid JSON body; send a template request object and retry."); }
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HwpCliError("bad_request", "Expected a template request object; send a JSON object and retry.");
    return body as Record<string, unknown>;
  }
  function stringField(body: Record<string, unknown>, field: string): string {
    if (typeof body[field] !== "string" || body[field] === "") throw new HwpCliError("bad_request", `Missing or invalid ${field}; supply a non-empty string and retry.`);
    return body[field] as string;
  }
  async function handleTemplateAction(req: Request, action: string, scope: string): Promise<Response> {
    const call = { signal: req.signal, scope };
    if (action === "templates") {
      await requireTemplateMethod("listTemplates");
      return json(validated(cli !== null ? await cli.listTemplates(call) : await engine.listTemplates!(), parseEmbeddedTemplates));
    }
    if (action === "template" || action === "create") {
      await requireTemplateMethod(action);
      const body = await requestObject(req);
      const name = stringField(body, "name");
      if (action === "create") {
        const id = stringField(body, "templateId");
        const document = cli !== null ? await cli.create(id, name, call) : await engine.create!(id, name);
        return json({ name: document.name, dataBase64: toBase64(document.data) });
      }
      if (typeof body.spec !== "object" || body.spec === null || typeof body.data !== "object" || body.data === null) throw new HwpCliError("bad_request", "Template request needs spec and data objects; supply TemplateSpec/Data v1 and retry.");
      const result = cli !== null
        ? await cli.template(body.spec as TemplateSpecV1, body.data as TemplateDataV1, name, call)
        : await engine.template!(body.spec as TemplateSpecV1, body.data as TemplateDataV1, name);
      return json({ name: result.document.name, dataBase64: toBase64(result.document.data), ...(result.report === undefined ? {} : { report: validated(result.report, parseTemplateReport) }) });
    }
    if (action !== "slots" && action !== "fill" && action !== "lint") throw new HwpCliError("bad_request", "Unknown template action; choose slots, fill, lint, template, templates or create.");
    await requireTemplateMethod(action);
    const { document, form } = await formDocument(req);
    if (action === "slots") return json(validated(cli !== null ? await cli.slots(document, call) : await engine.slots!(document), parseTemplateInputs));
    if (action === "lint") {
      const profile = formString(form, "profile");
      if (profile !== undefined && profile !== "gongmun" && profile !== "report") throw new HwpCliError("bad_request", "Invalid lint profile; select gongmun or report and retry.");
      const options = await formLintOptions(form, profile);
      return json(validated(cli !== null ? await cli.lint(document, options, call) : await engine.lint!(document, options), parseLintReport));
    }
    let values: unknown;
    try { values = JSON.parse(formString(form, "values") ?? ""); } catch { throw new HwpCliError("bad_request", "Fill values must be valid JSON; send an object of strings and retry."); }
    if (typeof values !== "object" || values === null || Array.isArray(values) || Object.values(values).some(value => typeof value !== "string")) throw new HwpCliError("bad_request", "Fill values must be an object of strings; correct the template form and retry.");
    const result = cli !== null ? await cli.fill(document, values as Record<string, string>, call) : await engine.fill!(document, values as Record<string, string>);
    return json({ name: result.document.name, dataBase64: toBase64(result.document.data), report: validated(result.report, parseFillReport) });
  }

  return async function handler(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const segments = url.pathname.split("/").filter(Boolean);
    const action = segments[segments.length - 1] ?? "";
    try {
      if (!ACTIONS.has(action)) {
        return error(404, "not_found", `unknown action: ${action || "(empty)"}`);
      }
      if (action === "capabilities" || action === "templates") {
        if (req.method !== "GET") return error(405, "method_not_allowed", `${action} requires GET`);
      } else if (req.method !== "POST") {
        return error(405, "method_not_allowed", `${action} requires POST`);
      }
      // Admission, above every buffering site and above the capabilities
      // early return — /capabilities discloses the binary version (SEC-12),
      // so it is gated too. The scope is bound here and nowhere else: later
      // plans salt cache keys with this local, never re-derive it.
      const scope =
        opts.authorize === undefined ? DEFAULT_SCOPE : await opts.authorize(req, action as HwpAction);
      if (scope === null) return error(403, "forbidden", "forbidden");
      if (action === "capabilities") return await handleCapabilities();
      if (action === "templates") return await handleTemplateAction(req, action, scope);
      // Size gate: POST actions only, so /capabilities never needs a body
      // header. Refusing an absent Content-Length rather than falling through
      // to a post-buffer check is what keeps D-04's promise provable — a
      // counting guard over req.body would have to read the body first.
      // Every request the reference client sends carries the header (measured:
      // FormData and JSON bodies both), so this costs no legitimate caller;
      // only a deliberately chunked upload is refused (Pitfall 3).
      const declared = req.headers.get("content-length");
      if (declared === null) {
        return error(400, "bad_request", "content-length is required");
      }
      // /^\d+$/ before Number(): `Number(" 10")` is 10 and `Number("")` is 0,
      // so isSafeInteger alone admits both (Pitfall 4).
      const bytes = /^\d+$/.test(declared) ? Number(declared) : NaN;
      if (!Number.isSafeInteger(bytes)) {
        return error(400, "bad_request", "invalid content-length");
      }
      if (bytes > maxRequestBytes) {
        return error(413, "bad_request", `request exceeds the ${maxRequestBytes} byte limit; use a smaller document or fewer image uploads`);
      }
      switch (action) {
        case "form-discovery": case "form-bindings":
          return await handleFormAction(req, action, scope);
        case "slots": case "fill": case "lint": case "template": case "create":
          return await handleTemplateAction(req, action, scope);
        case "read":
          return await handleRead(req, scope);
        case "styles":
          return await handleStyles(req, scope);
        case "paper-inspect":
          return await handlePaperInspect(req, scope);
        case "paper-build":
          return await handlePaperBuild(req, scope);
        case "paper-anonymize":
          return await handlePaperAnonymize(req, scope);
        case "export":
          return await handleExport(req, scope);
        case "render":
          return await handleRender(req, scope);
        case "edit":
          return await handleEdit(req, scope);
        case "compose":
          return await handleCompose(req, scope);
        case "validate":
          return await handleValidate(req, scope);
        default:
          return error(404, "not_found", `unknown action: ${action}`);
      }
    } catch (err) {
      if (err instanceof HwpCliError) {
        return error(statusFor(err), err.reason, err.message, err.refusal, err.insertion, err.stopped, err.noCause, err.report, err.engineVersion);
      }
      if (err instanceof SessionNotFoundError) {
        return error(404, "session_not_found", err.message);
      }
      // Unclassified: this is the single serialization boundary where an
      // internal value could become a client-visible string, and an
      // unclassified throw can carry a temp path, the binary path or CLI
      // stderr. The message is therefore a fixed literal BY CONSTRUCTION —
      // nothing derived from `err` is interpolated, so there is no filter to
      // get wrong and no encoding question. The branches above keep their own
      // messages, which 04-03 already scrubbed at the engine. A host that
      // needs the detail catches the error itself; this package has no logger
      // and adds none (SEC-06, route half).
      return error(500, "internal", "internal error");
    }
  };
}
