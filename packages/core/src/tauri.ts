import { formBindingSupported, parseFormDiscovery, parseFormBindingPlan, validateFormValues } from "./forms.js";
import { decodeFormResult, formApplyOptions } from "./form-wire.js";
import { parsePageLayout } from "./layout.js";
import { classifyEditRefusal, editRefusalMarker, isEditRefusalKind, reportRefusalFields } from "./refusals.js";
import { classifyInsertionRefusal, engineErrorReason, insertionRefusalLine, isInsertionRefusal, STOPPED_WITHOUT_DIAGNOSTIC, unclassifiedEditLine, withoutPaths } from "./insertion-refusals.js";
import type { InsertionRefusal } from "./insertion-refusals.js";
import type { EditRefusalKind } from "./refusals.js";
/**
 * HwpEngine client for Tauri hosts (e.g. maru). Calls Rust commands named
 * `hwped_read / hwped_render / hwped_edit / hwped_compose / hwped_validate /
 * hwped_capabilities`, optionally `hwped_styles` and `hwped_paper_inspect /
 * hwped_paper_build / hwped_paper_anonymize / hwped_export`; payloads mirror the
 * protocol.ts wire shapes, with two Tauri-specific deltas:
 *
 *   - File transfer: a document that already lives in the workspace crosses
 *     the bridge as a path string (`pathOf`); only in-memory bytes are sent,
 *     as base64 (`dataBase64`). Rust resolves relative paths against
 *     `workspaceRoot`.
 *   - Edit: a host advertising editOps v1 receives the edit-ops-v1 JSON
 *     array as `ops`; older hosts receive `opsArgv`. Exactly one is sent,
 *     and an edit failure never retries through the other channel.
 *
 * Zero dependencies: `invoke` is injected (peer pattern) — pass the real
 * `@tauri-apps/api/core` invoke in the host. Response shapes are the same
 * JSON the HTTP routes return (protocol.ts), so host code can swap
 * createHttpEngine <-> createTauriEngine without touching the editor.
 */

import type {
  Capabilities,
  ComposeOptions,
  ComposeResult,
  DocumentHandle,
  EditOptions,
  HwpEngine,
  PageImage,
  RenderOptions,
  ValidationReport,
} from "./engine.js";
import type { EditOp } from "./ops.js";
import { opsToArgv, opsToJson } from "./ops.js";
import type { CatEnvelope } from "./segments.js";
import { validateProjectedMetadata } from "./segments.js";
import { parseStyleTableResponse } from "./styles.js";
import { carriesPresetSwitch, presetBatchOptions, readPresetBatch } from "./style-batch.js";
import type { DocumentSpecV2 } from "./generated/document-spec-v2.js";
import type { TemplateDataV1, TemplateSpecV1 } from "./spec.js";
import type { LintProfile } from "./templates.js";
import { lintOptions, type VenueLint } from "./venue.js";
import { parseEmbeddedTemplates, parseFillReport, parseLintReport, parseTemplateInputs, parseTemplateMethods, parseTemplateReport, capabilitiesObject, reportObject, reportString } from "./templates.js";
import { composeAssetPlacements, MAX_PAPER_IMAGES, requireComposeAssets, validateImageAssets } from "./assets.js";
import { parsePaperMap, parsePaperMethods } from "./paper.js";
import { renderDiagnosticsFrom } from "./render-diagnostics.js";
import type { RenderDiagnostics } from "./render-diagnostics.js";
import { PAPER_BUILD_MIN_VERSION, paperBuildVersionSupported } from "./paper-build.js";
import { normalizePaperNames, paperAnonymizeVersionSupported, PAPER_ANONYMIZE_MIN_VERSION } from "./paper-anonymize.js";
import type { PaperBuildRequest } from "./paper-build.js";
import type { PaperAnonymizeRequest } from "./paper-anonymize.js";
import { EXPORT_MIN_VERSION, requireExportFormat, supportedExportFormats } from "./export.js";
import { supportedPaperFeatures, validateBibliography } from "./bibliography.js";
import { parseEditReport, sanitizeEditReport, refusalCodesSupported } from "./edit-report.js";
import type { EditReport } from "./edit-report.js";
import type {
  ComposeResponse,
  EditResponse,
  RenderResponse,
} from "./protocol.js";
import { assertExportFormat, base64, decodeDocumentName, decodeExportResponse, decodePaperAnonymizeResponse, decodePaperBuildResponse, decodeTemplateDocument } from "./http-engine.js";
import {
  HwpEngineError,
  protectedReasonFromDiagnostics,
  toHwpErrorCode,
} from "./errors.js";
import type { HwpErrorCode } from "./errors.js";

/** Signature of `@tauri-apps/api/core`'s invoke, declared here so core stays
 *  dependency-free (peer pattern: the host injects the real one). */
export type TauriInvoke = <T>(
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<T>;

/**
 * How a document crosses the Tauri bridge: a workspace path when the bytes
 * are already on disk (preferred), base64 bytes otherwise.
 */
export interface TauriDocumentRef {
  /** File name, including the .hwp/.hwpx extension. */
  name: string;
  /** Workspace-relative (or absolute) path to the document on disk. */
  path?: string;
  /** Base64-encoded bytes — only when the document is not on disk. */
  dataBase64?: string;
}

export interface TauriEngineOptions {
  /**
   * Workspace root the Rust side resolves relative `path`s against. Passed
   * through on every call as `workspaceRoot`.
   */
  workspaceRoot?: string;
  /**
   * Return a workspace-relative (or absolute) path for a document that
   * already lives on disk. When it returns undefined the document bytes are
   * sent as base64 instead.
   */
  pathOf?: (document: DocumentHandle) => string | undefined;
}

/**
 * maru's rejection prefixes, verified against
 * dev/maru/src-tauri/src/hwped.rs. Kept module-private here rather than in
 * errors.ts on purpose: these strings are maru's vocabulary, and a shared
 * home would imply every transport speaks them.
 *
 * No entry is a prefix of another, so match order is NOT load-bearing —
 * do not reorder this into a bug on the assumption that it is.
 */
const PREFIX_CODES: readonly (readonly [string, HwpErrorCode])[] = [
  ["cli_missing:", "unavailable"],
  ["hwp_spawn_failed:", "unavailable"],
  ["hwp_timeout:", "timeout"],
  ["hwp_aborted:", "failed"],
  ["hwp_failed:", "failed"],
  ["hwp_version:", "version"],
  ["hwped_bad_request:", "bad_request"],
  ["hwped_task_failed:", "failed"],
  ["hwp_stage_failed:", "internal"],
  ["hwp_parse_failed:", "failed"],
];

const TEMPLATE_COMMANDS = new Set([
  "hwped_slots", "hwped_fill", "hwped_template", "hwped_lint",
  "hwped_list_templates", "hwped_create",
]);

/**
 * The same unknown-command rescue for the styles family, whose remedy names
 * its own command rather than the template contract.
 */
const STYLE_COMMANDS = new Set(["hwped_styles"]);
const PAPER_COMMANDS = new Set(["hwped_paper_inspect", "hwped_paper_build", "hwped_paper_anonymize", "hwped_export"]);

function isUnknownCommand(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return /(?:unknown|unregistered|not found|no such)\s+(?:tauri\s+)?command|command\s+[^\s]+\s+(?:not found|does not exist)/i.test(detail);
}

function prefixToCode(detail: string): HwpErrorCode {
  for (const [prefix, code] of PREFIX_CODES) {
    if (detail.startsWith(prefix)) return code;
  }
  // Conservative default: this package does not own maru's vocabulary, so
  // an unrecognized rejection (including "") is a generic engine failure
  // rather than a guessed specific one.
  return "failed";
}

/**
 * Read a stable HwpErrorCode out of whatever maru rejected with, so the
 * Tauri transport feeds the same badge table the HTTP transport does.
 *
 * No `status` is set: there is no HTTP status on this bridge, and
 * synthesizing one would invent information.
 */
interface EditFailureContext { name: string }

function toEngineError(cmd: string, error: unknown, insertion = false, context?: EditFailureContext): HwpEngineError {
  // Old hosts reject with a string. A host that carries refused edit reports
  // rejects with the additive ErrorResponse-shaped object instead (#119).
  // A missing report preserves fixed-head/tail fallback for either host form.
  if (typeof error === "object" && error !== null && !(error instanceof Error)) {
    const rec = error as {
      code?: unknown;
      message?: unknown;
      refusal?: unknown;
      insertion?: unknown;
      stopped?: unknown;
      noCause?: unknown;
      report?: unknown;
      engineVersion?: unknown;
    };
    if (typeof rec.code === "string") {
      const detail = typeof rec.message === "string" ? rec.message : String(error);
      let code = toHwpErrorCode(rec.code);
      let protectedReason = protectedReasonFor(cmd, code, detail);
      let fields: ReturnType<typeof reportRefusalFields> & { stopped?: true; noCause?: true } = {};
      let cause: unknown = error;
      let message = withoutPaths(detail);
      let fallback = true;
      if (rec.report !== undefined) {
        fallback = false;
        try {
          const report = sanitizeEditReport(parseEditReport(rec.report), context?.name ?? "document");
          fallback = report.refusal === undefined;
          if ((code === "failed" || code === "protected") && !fallback) {
            const mapped = reportRefusalFields(report);
            if (mapped.code !== undefined || (code === "failed" && protectedReason === null)) fields = mapped;
            if (mapped.code !== undefined) protectedReason = null;
          }
          const safeError = { ...rec, report };
          if (!fallback) {
            delete safeError.refusal;
            delete safeError.insertion;
            delete safeError.stopped;
            delete safeError.noCause;
          }
          cause = safeError;
          if (fields.message !== undefined) message = fields.message;
          else if (fields.refusal !== undefined) message = editRefusalMarker(fields.refusal);
          else if (fields.insertion !== undefined) message = `insert_blocks refused: ${fields.insertion.kind}`;
        } catch {
          protectedReason = null;
          fields = {};
          if (code === "failed" || code === "protected") code = "failed";
          message = "Invalid refused edit report; upgrade the host adapter and retry the edit.";
          const safeError = { ...rec };
          delete safeError.report;
          delete safeError.refusal;
          delete safeError.insertion;
          delete safeError.stopped;
          delete safeError.noCause;
          cause = safeError;
        }
      }
      if (fallback && code === "failed" && protectedReason === null) {
        fields = {
          ...(isEditRefusalKind(rec.refusal) ? { refusal: rec.refusal } : {}),
          ...(isInsertionRefusal(rec.insertion) ? { insertion: rec.insertion } : {}),
        };
        if (fields.refusal === undefined && fields.insertion === undefined) {
          const legacy = editFailure(cmd, code, detail, insertion);
          if (legacy !== null) { fields = legacy.fields; message = legacy.message; }
        }
      }
      if (protectedReason !== null) return new HwpEngineError("protected", `${cmd} failed: ${protectedReason}`, { cause });
      return new HwpEngineError(fields.code ?? code, `${cmd} failed: ${message}`, {
        cause, ...fields,
        ...(fallback && rec.stopped === true ? { stopped: true as const } : {}),
        ...(fallback && rec.noCause === true ? { noCause: true as const } : {}),
      });
    }
  }
  const detail = error instanceof Error ? error.message : String(error);
  const code = prefixToCode(detail);
  const protectedReason = protectedReasonFor(cmd, code, detail);
  if (protectedReason !== null) {
    return new HwpEngineError("protected", `${cmd} failed: ${protectedReason}`, {
      cause: error,
    });
  }
  const edit = editFailure(cmd, code, detail, insertion);
  if (edit !== null) {
    return new HwpEngineError(code, `${cmd} failed: ${edit.message}`, { cause: error, ...edit.fields });
  }
  return new HwpEngineError(code, `${cmd} failed: ${detail}`, {
    cause: error,
  });
}

/**
 * maru's edit failure: `hwp_failed: hwp edit failed (exit N): <raw stderr>`
 * (dev/maru/src-tauri/src/hwped.rs run_hwp_ok). The head names the exit; the
 * rest is hwp-cli's stderr verbatim. A maru that carries #605 adds
 * ` [work dir <json>]` after the exit: a JSON string is captured for decoding,
 * and any other bracket body is still consumed (with no work dir) so it never
 * reaches the head and the stderr still gets the redacted display line.
 */
const MARU_EDIT_FAILURE = /^hwp_failed: (hwp edit failed \(exit -?\d+\))(?: \[work dir (?:("(?:[^"\\]|\\.)*")|[^\n]*?)\])?: ([\s\S]*)$/u;

/**
 * maru's stage dir from the optional ` [work dir <json>]` field (#142 item 2,
 * STAIxBWLB/maru#605): the JSON string decoded, or undefined when the field is
 * absent, does not decode, or decodes to anything but a non-empty string. The
 * dir is only ever a redaction key; it never reaches the message.
 */
function maruWorkDir(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "string" && value !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An edit failure as the HTTP transport words the same stderr (#88), so the
 * two transports cannot drift:
 * - a classified refusal: the exit line plus its marker, and `refusal`;
 * - empty stderr: the exit line plus STOPPED_WITHOUT_DIAGNOSTIC, and `stopped`
 *   so a client shows that sentence in its own locale (#91);
 * - a batch carrying an insertion: the exit line plus the insert_blocks
 *   cause line, and `insertion` when the class is known;
 * - anything else: the engine's first Error: line with paths removed, then
 *   the step (`unclassifiedEditLine`);
 * - with no Error: line at all (a panic), the cause line is NO_ENGINE_CAUSE,
 *   and `noCause` lets a client show it in its own locale (#140).
 * The raw rejection stays on the error's `cause` for a log.
 */
function editFailure(
  cmd: string,
  code: HwpErrorCode,
  detail: string,
  insertion: boolean,
): { message: string; fields: { refusal?: EditRefusalKind; insertion?: InsertionRefusal; stopped?: true; noCause?: true } } | null {
  if (code !== "failed" || cmd !== "hwped_edit") return null;
  const failure = MARU_EDIT_FAILURE.exec(detail);
  if (failure === null) return null;
  const head = failure[1]!;
  const workDir = maruWorkDir(failure[2]);
  const stderr = failure[3]!;
  const kind = classifyEditRefusal(stderr);
  if (kind !== undefined) return { message: `${head}: ${editRefusalMarker(kind)}`, fields: { refusal: kind } };
  if (stderr.trim() === "") return { message: `${head}: ${STOPPED_WITHOUT_DIAGNOSTIC}`, fields: { stopped: true } };
  const noCause = engineErrorReason(stderr, workDir) === undefined ? { noCause: true as const } : {};
  if (insertion) {
    const cls = classifyInsertionRefusal(stderr);
    return {
      message: `${head}: ${insertionRefusalLine(stderr, workDir)}`,
      fields: cls === undefined ? noCause : { insertion: cls },
    };
  }
  // The engine's own first Error: line, paths removed, then the step: the
  // same display line HTTP prints. Nothing classifies from it.
  return { message: `${head}: ${unclassifiedEditLine(stderr, workDir)}`, fields: noCause };
}

/**
 * Commands whose refusal may mean "this document is protected". Mirrors the
 * server's D-11 rule: `read` and `render` keep succeeding on protected
 * documents hwp-cli can still open, so a failure there is a real failure and
 * relabelling it would send the user to the wrong remedy.
 */
const PROTECTABLE_COMMANDS: ReadonlySet<string> = new Set([
  "hwped_edit",
  "hwped_compose",
]);

/**
 * The protection backstop for this transport.
 *
 * maru rejects with `Result<T, String>`, and its vocabulary
 * (dev/maru/src-tauri/src/hwped.rs) has no protected-specific prefix: a
 * refusal on a 배포용 document arrives under `hwp_failed:` carrying hwp-cli's
 * own Korean diagnostics, which `prefixToCode` can only read as `failed`.
 *
 * That has to be repaired HERE and not downstream. `engineErrorKind`
 * (packages/react/src/errors.ts) returns as soon as it recognises a code and
 * never reads the prose, which is the whole point of the Phase 2 contract:
 * the transport that owns the hwp-cli coupling is the one that must resolve
 * it, exactly as ERR-03 has the CLI server do in `rethrowProtected`. The
 * Tauri bridge is that boundary on this transport.
 *
 * Only `failed` is upgraded. A `timeout` or `unavailable` whose text happens
 * to carry one of the engine's protection lines is still a timeout or an
 * unavailable engine.
 */
function protectedReasonFor(
  cmd: string,
  code: HwpErrorCode,
  detail: string,
): string | null {
  if (code !== "failed" || !PROTECTABLE_COMMANDS.has(cmd)) return null;
  return protectedReasonFromDiagnostics(detail);
}

export function createTauriEngine(
  invoke: TauriInvoke,
  opts: TauriEngineOptions = {},
): HwpEngine {
  function ref(document: DocumentHandle): TauriDocumentRef {
    const path = opts.pathOf?.(document);
    if (path !== undefined) return { name: document.name, path };
    return { name: document.name, dataBase64: base64.encode(document.data) };
  }

  function scope(): Record<string, unknown> {
    return opts.workspaceRoot !== undefined
      ? { workspaceRoot: opts.workspaceRoot }
      : {};
  }

  function decodePages(pages: RenderResponse["pages"]): PageImage[] {
    return pages.map(
      (p): PageImage => ({
        page: p.page,
        width: p.width,
        height: p.height,
        dpi: p.dpi,
        format: p.format,
        ...(p.layout === undefined ? {} : { layout: parsePageLayout(p.layout) }),
        data: base64.decode(p.dataBase64),
      }),
    );
  }

  async function call<T>(cmd: string, args: Record<string, unknown>, insertion = false, context?: EditFailureContext): Promise<T> {
    try {
      return await invoke<T>(cmd, args);
    } catch (error) {
      if (TEMPLATE_COMMANDS.has(cmd) && isUnknownCommand(error)) {
        throw new HwpEngineError(
          "unavailable",
          `${cmd} is unsupported by this host; upgrade the host to the agent-hwp 1.4.0 template contract and retry.`,
          { cause: error },
        );
      }
      if (STYLE_COMMANDS.has(cmd) && isUnknownCommand(error)) {
        throw new HwpEngineError(
          "unavailable",
          `${cmd} is unsupported by this host; upgrade the host to the agent-hwp 1.4.0 styles command and retry.`,
          { cause: error },
        );
      }
      if (PAPER_COMMANDS.has(cmd) && isUnknownCommand(error)) {
        const version = cmd === "hwped_export" ? `${EXPORT_MIN_VERSION} export`
          : cmd === "hwped_paper_anonymize" ? `${PAPER_ANONYMIZE_MIN_VERSION} anonymize-report-v1`
          : cmd === "hwped_paper_build" ? `${PAPER_BUILD_MIN_VERSION} paper-build-report-v1` : "2.5.0 paper-map-v1";
        throw new HwpEngineError(
          "unavailable",
          `${cmd} is unsupported by this host; upgrade the host to agent-hwp ${version} support and retry.`,
          { cause: error },
        );
      }
      throw toEngineError(cmd, error, insertion, context);
    }
  }

  async function capabilities(): Promise<Capabilities> {
    const raw = capabilitiesObject(await call<unknown>("hwped_capabilities", {}));
    // Any other type is no version, so it passes no floor.
    const version = typeof raw.version === "string" ? raw.version : "";
    const methods = raw.templateMethods === undefined ? [] : parseTemplateMethods(raw.templateMethods);
    const paperMethods = raw.paperMethods === undefined ? [] : parsePaperMethods(raw.paperMethods);
    const { formBindings, editOps, paperImages, composeAssets, renderDiagnostics, paperFeatures: rawPaperFeatures, styles, exportFormats: rawExportFormats, ...rest } = raw as unknown as Capabilities;
    delete rest.paperMethods;
    const exportFormats = supportedExportFormats(rawExportFormats, version);
    const paperFeatures = supportedPaperFeatures(rawPaperFeatures, version);
    // This client has no image-byte Tauri edit command, even if a host claims one.
    delete rest.imageAssets;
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
      ...(paperImages === "v1" ? { paperImages: "v1" as const } : {}),
      ...(composeAssets === "v1" ? { composeAssets: "v1" as const } : {}),
      ...(renderDiagnostics === "v1" ? { renderDiagnostics: "v1" as const } : {}),
      ...(paperFeatures.length > 0 ? { paperFeatures } : {}),
      ...(exportFormats.length > 0 ? { exportFormats } : {}),
      ...(editOps === "v1" ? { editOps: "v1" as const } : {}),
      ...(styles === "v1" ? { styles: "v1" as const } : {}),
    };
  }

  async function requireForms() {
    const caps = await capabilities();
    if (caps.formBindings !== "v1") throw new HwpEngineError("unavailable", "Form binding requires host capability formBindings v1 and agent-hwp 2.0.0; upgrade the host and rediscover targets.");
  }
  return {
    async discoverForms(document) {
      await requireForms();
      return parseFormDiscovery(await call<unknown>("hwped_discover_forms", { document: ref(document), ...scope() }));
    },
    async applyFormBindings(document, rawPlan, rawValues, rawOptions = {}) {
      await requireForms();
      const plan = parseFormBindingPlan(rawPlan), values = validateFormValues(plan, rawValues), options = formApplyOptions(document, rawOptions);
      return decodeFormResult(await call<unknown>("hwped_apply_form_bindings", { document: ref(document), plan, values, options, ...scope() }), options.dryRun, plan.source_sha256);
    },
    async slots(document) {
      return parseTemplateInputs(await call<unknown>("hwped_slots", { document: ref(document), ...scope() }));
    },

    async fill(document, values) {
      const raw = reportObject(await call<unknown>("hwped_fill", { document: ref(document), values, ...scope() }), "fill.response");
      return { document: decodeTemplateDocument(raw, "fill.document"), report: parseFillReport(raw.report) };
    },

    async template(spec: TemplateSpecV1, data: TemplateDataV1, name: string) {
      const raw = reportObject(await call<unknown>("hwped_template", { spec, data, name, ...scope() }), "template.response");
      const document = decodeTemplateDocument(raw, "template.document");
      return { document, ...(raw.report !== undefined ? { report: parseTemplateReport(raw.report) } : {}) };
    },

    async lint(document, options?: LintProfile | VenueLint) {
      return parseLintReport(await call<unknown>("hwped_lint", { document: ref(document), ...lintOptions(options), ...scope() }));
    },

    async listTemplates() {
      return parseEmbeddedTemplates(await call<unknown>("hwped_list_templates", { ...scope() }));
    },

    async create(templateId, name) {
      return decodeTemplateDocument(await call<unknown>("hwped_create", { templateId, name, ...scope() }), "create.document");
    },

    read(document) {
      return call<CatEnvelope>("hwped_read", {
        document: ref(document),
        ...scope(),
      }).then(validateProjectedMetadata);
    },

    async styles(document) {
      return parseStyleTableResponse(
        await call<unknown>("hwped_styles", { document: ref(document), ...scope() }),
      );
    },

    async paperInspect(document) {
      return parsePaperMap(await call<unknown>("hwped_paper_inspect", { document: ref(document), ...scope() }));
    },

    async paperBuild(request: PaperBuildRequest) {
      if (request.variant !== "review" && request.variant !== "final") throw new Error("Invalid paper build variant; select review or final and retry.");
      const map = parsePaperMap(request.map);
      const assets = request.assets ?? [];
      validateImageAssets(assets, MAX_PAPER_IMAGES);
      const { bibliography } = request;
      if (bibliography !== undefined) validateBibliography(bibliography);
      return decodePaperBuildResponse(await call<unknown>("hwped_paper_build", {
        template: ref(request.template), map, manuscript: request.manuscript, variant: request.variant,
        ...(assets.length === 0 ? {} : { assets: assets.map(({ name, data }) => ({ name, dataBase64: base64.encode(data) })) }),
        ...(bibliography === undefined ? {} : { bibliography: { name: bibliography.name, dataBase64: base64.encode(bibliography.data) } }),
        ...(request.math === undefined ? {} : { math: request.math }), ...scope(),
      }));
    },

    async paperAnonymize(request: PaperAnonymizeRequest) {
      if (typeof request.copy !== "boolean") throw new Error("Invalid paper anonymize copy flag; choose scan or save a blind-review copy and retry.");
      const names = normalizePaperNames(request.names);
      const map = request.map === undefined ? undefined : parsePaperMap(request.map);
      return decodePaperAnonymizeResponse(await call<unknown>("hwped_paper_anonymize", {
        document: ref(request.document), ...(map === undefined ? {} : { map }), names, copy: request.copy, ...scope(),
      }), names.length, request.copy);
    },

    async exportDocument(document, format) {
      assertExportFormat(format);
      // Resolved now: `pathOf` can name another file once the capabilities have been read.
      const args = { document: ref(document), format, ...scope() };
      await requireExportFormat(capabilities, format, "hwped_capabilities", `upgrade the host to agent-hwp ${EXPORT_MIN_VERSION} export support`);
      return decodeExportResponse(await call<unknown>("hwped_export", args), format);
    },

    async render(document, options: RenderOptions = {}) {
      const res = await call<RenderResponse>("hwped_render", {
        document: ref(document),
        options,
        ...scope(),
      });
      return decodePages(res.pages);
    },

    async renderDiagnostics(document, options: RenderOptions = {}): Promise<RenderDiagnostics> {
      // One command, one answer shape: the report is an option on the render
      // request and a field on the render answer, so a host that has not
      // learned it answers pages alone, which `renderDiagnosticsFrom` refuses.
      const res = await call<RenderResponse>("hwped_render", {
        document: ref(document),
        options: { ...options, diagnostics: true },
        ...scope(),
      });
      return renderDiagnosticsFrom(decodePages(res.pages), res.diagnostics);
    },

    async edit(document, ops: EditOp[], options: EditOptions = {}) {
      if (options.assets !== undefined && options.assets.length > 0) {
        // Only the bytes are refused: the JSON op channel carries an
        // insert-image path and the sidecar hands the ops to `hwp edit --ops`
        // unchanged, so an API caller does have a route (#113 item 4). The app
        // UI does not, which is why the word-processor step lives in
        // image.unsupported.
        throw new HwpEngineError("unavailable", "Image-byte uploads are unsupported by this Tauri client; an API caller can send an insert-image op with a local path instead, which the JSON op channel passes to `ahwp edit --ops` unchanged while the legacy argv channel needs workspaceRoot containing the file, and a caller holding only bytes needs the HTTP client with an engine that advertises image-asset uploads (agent-hwp 1.4.0 or newer).");
      }
      const caps = await capabilities();
      const channel = caps.editOps === "v1"
        ? { ops: JSON.parse(opsToJson(ops)) as unknown[] }
        : { opsArgv: opsToArgv(ops) };
      // A `style-tables` op travels inside the ops array like every other op,
      // so nothing here needs a field of its own; its outcome arrives in the
      // report. A preset batch needs `allowPartial` and `report` both, and
      // the rule that says so is the same one the HTTP client obeys
      // (style-batch.ts): a desktop host that asked for the report alone
      // aborted the whole edit on a table-less document, which is t12-a2 on
      // this transport.
      const effective = presetBatchOptions(ops, options);
      const wantsReport = effective.report === true;
      const res = await call<EditResponse>("hwped_edit", {
        document: ref(document),
        ...channel,
        ...(options.verify !== undefined ? { verify: options.verify } : {}),
        ...(effective.allowPartial !== undefined
          ? { allowPartial: effective.allowPartial }
          : {}),
        ...(wantsReport || refusalCodesSupported(caps.version) ? { report: true } : {}),
        // Object-error opt-in is independent of successful-report requests:
        // old engines may need report:true for insertion IDs or preset batches.
        ...(refusalCodesSupported(caps.version) ? { structuredRefusal: true } : {}),
        ...scope(),
      }, ops.some(op => op.kind === "insert-blocks"), { name: document.name });
      let report: EditReport | undefined;
      if (wantsReport && res.report !== undefined) {
        try {
          report = parseEditReport(res.report);
        } catch {
          // A host that answers with an unreadable report is a host whose ids
          // are unknown, not a failed edit: the document itself was published.
          // A preset batch below reads that absence as a refusal, because for
          // it the report IS the outcome.
          report = undefined;
        }
      }
      if (carriesPresetSwitch(ops)) {
        const reading = readPresetBatch(report);
        if (reading.refusal !== null) {
          throw new HwpEngineError(reading.refusal.code, reading.refusal.message);
        }
      }
      // The host's report names the `-o` path it staged the document at, and a
      // caller has no business seeing it: the same rewrite the CLI server's
      // engine and its HTTP route apply.
      const named = report === undefined ? undefined : sanitizeEditReport(report, res.name);
      return { name: decodeDocumentName(res.name), data: base64.decode(res.dataBase64), ...(named === undefined ? {} : { report: named }) };
    },

    async compose(spec: DocumentSpecV2, name: string, options: ComposeOptions = {}): Promise<ComposeResult> {
      const assets = options.assets ?? [];
      // A payload without uploads keeps the pre-assets shape byte for byte
      // (docs/integration-maru.md, compose): a host that decodes its arguments
      // strictly refuses a key it has never seen, and the root is not needed
      // to resolve a spec the host already resolved one against.
      let args: Record<string, unknown> = { spec, name };
      if (assets.length > 0) {
        // The upload shape is new, so it carries the configured root from the
        // start: this host resolves the uploads below the root it resolved the
        // spec against, and refuses a path outside it.
        //
        // The bridge has no staging rules of its own, so the pairing is
        // checked here, exactly as the HTTP client checks it. The host then
        // writes each asset under the path the spec names.
        composeAssetPlacements(spec, assets);
        requireComposeAssets(await capabilities());
        args = {
          spec,
          name,
          ...scope(),
          assets: assets.map(asset => ({ name: asset.name, dataBase64: base64.encode(asset.data) })),
        };
      }
      const res = await call<ComposeResponse>("hwped_compose", args);
      return {
        document: { name: decodeDocumentName(res.name), data: base64.decode(res.dataBase64) },
        ...(res.report !== undefined ? { report: res.report } : {}),
      };
    },

    validate(document) {
      return call<ValidationReport>("hwped_validate", {
        document: ref(document),
        ...scope(),
      });
    },

    capabilities,
  };
}
