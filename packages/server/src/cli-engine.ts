import { createFormCommands } from "./form-engine.js";
import { formBindingSupported, type FormDiscovery, type FormBindingPlan, type FormApplyOptions, type FormApplyResult } from "@hwp-editor/core";
import { createPaperCommands, createTemplateCommands, engineCause } from "./template-engine.js";
import { classifyEditRefusal, classifyInsertionRefusal, editRefusalMarker, engineErrorReason, withoutPaths, FILE_LINE_HEAD, insertionRefusalLine, STOPPED_WITHOUT_DIAGNOSTIC, unclassifiedEditLine, type EditRefusalKind, type InsertionRefusal, TEMPLATE_METHODS, templateVersionSupported, PAPER_METHODS, paperVersionSupported, PAPER_BUILD_MIN_VERSION, paperBuildVersionSupported, paperAnonymizeVersionSupported, parseEditReport, refusalCodesSupported, reportRefusalFields, sanitizeEditReport, presetBatchOptions, readPresetBatch, type EditReport, type TemplateInputs, type FillResult, type LintReport, type LintProfile, type VenueLint, type EmbeddedTemplate, type TemplateSpecV1, type TemplateDataV1, type PaperMapV1, type PaperBuildRequest, type PaperBuildResult, type PaperAnonymizeRequest, type PaperAnonymizeResult, EXPORT_FORMATS, supportedExportFormats, PAPER_FEATURES, supportedPaperFeatures, type ExportFormat, type ExportResult } from "@hwp-editor/core";
/**
 * CliEngine — HwpEngine implementation that shells out to the hwp-cli binary.
 *
 * Hardening ported from the ax deployment wrapper (sites/ax/lib/hwp-cli.ts):
 * execFile only (never a shell), an owned 60s budget enforced by this
 * module's own AbortController with SIGTERM-to-SIGKILL escalation (execFile's
 * built-in `timeout` signals once and never escalates, so a signal-ignoring
 * child would hang the request past every budget), a 32MB maxBuffer on every
 * invocation, a scrubbed child environment, and per-call temp directories
 * that are removed on every path including failure. The runCli promise
 * settles ONLY from the execFile callback, which fires after the child has
 * exited; that is what keeps `withWorkDir`'s removal ordered strictly after
 * child exit, so a racing timer must never settle it. Generalizations: the
 * binary is resolved by option/env/PATH instead of a bundled artifact (this
 * package runs on developer machines and servers, not one fixed lambda), and
 * the per-process verification is a minimum-version check instead of a
 * pinned checksum (there is no single reviewed artifact here).
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  HwpEngineError,
  parseRenderLayouts,
  renderDiagnosticsFrom,
  RENDER_LAYOUT_NEXT_STEP,
  RENDER_DIAGNOSTICS_NEXT_STEP,
  composeAssetPlacements,
  composeAssetsVersionSupported,
  COMPOSE_ASSETS_MIN_VERSION,
  renderDiagnosticsVersionSupported,
  opsToJson,
  validateImageAssets,
  imageAssetsMismatch,
  imageAssetMediaType,
  parseCatEnvelope,
  parseStyleTable,
  DISTRIBUTION_NEXT_STEP,
  protectedReasonFromDiagnostics,
  PROTECTED_NEXT_STEP,
  sniffDocumentFormat,
  stylesVersionSupported,
  type Capabilities,
  type CatEnvelope,
  type ComposeOptions,
  type ComposeResult,
  type DocumentHandle,
  type DocumentSpecV2,
  type EditOp,
  type EditOptions,
  type EditResult,
  type HwpEngine,
  type HwpErrorCode,
  type PageImage,
  type PageImageFormat,
  type PageLayout,
  type RenderDiagnostics,
  type RenderOptions,
  type StyleTable,
  type ValidationError,
  type ValidationReport,
} from "@hwp-editor/core";

export const HWP_TIMEOUT_MS = 60_000;
const HWP_MAX_BUFFER = 32 * 1024 * 1024;
/**
 * Grace between SIGTERM and SIGKILL. A convention, not a measurement:
 * hwp-cli does no cleanup on signal, so any value is safe, and the engine's
 * 60s budget makes the exact figure uncritical.
 */
const KILL_GRACE_MS = 3_000;
// v0.20.0 is the first released edit-ops-v1 channel with all nine address ops.
// https://github.com/STAIxBWLB/agent-hwp/releases/tag/v0.20.0
const MIN_VERSION: readonly [number, number, number] = [0, 20, 0];

/**
 * The hwp-cli version the upload grammar was verified against: a staged
 * absolute path in the `--ops` JSON (#58 item 9). MIN_VERSION is below it, so
 * this is a real gate and not a note.
 */
const IMAGE_ASSETS_MIN_VERSION: readonly [number, number, number] = [1, 4, 0];

function imageAssetsVersionSupported(version: string): boolean {
  const parsed = parseVersion(version);
  return parsed !== null && versionAtLeast(parsed, IMAGE_ASSETS_MIN_VERSION);
}

/**
 * Upper bound on the accepted binary, EXCLUSIVE.
 *
 * The floor is hard because a binary below it lacks flags this engine emits.
 * The ceiling is deliberately only a major-version gate too. A major bump is
 * the one signal upstream gives that the contract may have broken; everything
 * below it is carried by the flag handshake, which checks what the binary
 * actually accepts rather than what it calls itself. A tighter numeric ceiling
 * would catch nothing the handshake misses, and would refuse a patch release on
 * a version string alone.
 *
 * Raised from [1, 0, 0] for hwp-cli 1.0.0, which carries 0.20.2's surface plus
 * dependency security fixes: the flag handshake and the real-binary suites pass
 * against it.
 *
 * Raised to [3, 0, 0] for agent-hwp 2.0.0 (#121). agent-hwp#510's Phase 4
 * scopes that release to removing the `hwp` compatibility name, the legacy
 * `hwp-` release assets and the Homebrew formula's rename shim, and its
 * decision table lists every other contract name as unchanged. Waiting for
 * 2.0.0's own changelog to confirm that would be circular: #510 ships 2.0.0
 * only after #121 closes, so that note cannot arrive before the release it
 * describes. The 2.x window is open on two conditions.
 * Any further breaking change in 2.x arrives here as a downstream issue before
 * it ships, so the rename plan is never read as a standing licence for one.
 * And the runtime check stays where it was: the flag handshake below plus the
 * real-binary suites, both of which fail loudly against a binary whose surface
 * moved.
 */
const MAX_VERSION_EXCLUSIVE: readonly [number, number, number] = [3, 0, 0];

/**
 * The command this engine runs when nothing configures one, and the 1.x name
 * it falls back to when that command is absent from `PATH` (#121).
 *
 * The fallback is temporary: 1.x ships `hwp` as a compatibility name and 2.0.0
 * removes it (agent-hwp#510). The ceiling above admits 2.x, so on a host with
 * only 2.x this name never matches and the two-name error below says what is
 * missing; delete LEGACY_COMMAND once the floor is past 1.x. Nothing else in
 * the resolution chain moves.
 */
const DEFAULT_COMMAND = "ahwp";
const LEGACY_COMMAND = "hwp";

/**
 * A long flag as `--help` prints it, matched on both boundaries.
 *
 * The trailing lookahead is the whole point: a naive `help.includes(flag)`
 * passes for any flag that is a prefix of another, and the real `hwp edit
 * --help` contains both `--set-cell` and `--set-cell-by-label`. A binary that
 * dropped the first while keeping the second would sail through a substring
 * test and then fail at edit time.
 */
const FLAG_TOKEN = /(?:^|\s)(--[a-z][a-z0-9-]*)(?=[\s,=<]|$)/gm;

/**
 * The flag surface the resolved binary must accept before this engine will
 * use it: exactly the flags this engine puts on an `edit` argv. `--ops`
 * comes first because the edit path now crosses as an edit-ops-v1 JSON file;
 * the per-op flags the old table checked are ones this engine no longer
 * emits, so a handshake still built from them would verify nothing about
 * the binary it just downloaded.
 *
 * Exported for `lifecycle.test.ts`, which asserts the contents directly so
 * the constant cannot silently rot back to flags the engine retired.
 *
 * Scope is `edit` only. The flags hardcoded on the other subcommands (cat's
 * `--segments`, render's `--layout-json`, compose, validate, info, fields,
 * bookmarks, slots) are a known, accepted gap: `edit` carries the typed ops
 * payload and is the highest-risk surface, and covering the rest would cost
 * more `--help` spawns on every cold serverless start.
 */
export const HANDSHAKE_FLAGS: readonly string[] = [
  "--ops",
  "--verify",
  "--allow-partial",
];


/**
 * The engine half of the published `HwpErrorCode` vocabulary. Derived with
 * `Extract<>` rather than aliased to the full union on purpose: an alias
 * would make `statusFor`'s switch (routes.ts) non-exhaustive by five at
 * once, and the natural fix for that is a `default:` clause, which
 * permanently destroys the exhaustiveness check that must catch the next
 * code addition.
 *
 * `cancelled` and `output_too_large` were added in Phase 4. Both are engine
 * reasons rather than route-layer codes because both are decided inside
 * `runCli`, from a cause this module owns: only the code that started the
 * child knows whether it ended because the caller went away or because it
 * outran the stdout ceiling. A route-layer code would have to re-infer that
 * from an error shape, which is exactly the guessing this rewrite removed.
 */
export type HwpCliErrorReason = Extract<
  HwpErrorCode,
  | "unavailable"
  | "version"
  | "timeout"
  | "failed"
  | "bad_request"
  | "unsupported_format"
  | "protected"
  | "cancelled"
  | "output_too_large"
>;

/**
 * Two channels, and which one you use decides who sees it.
 *
 * `message` is serialized into the `ErrorResponse` body and crosses the wire
 * to an untrusted client, so it carries the operation and the outcome and
 * nothing else — never the resolved binary path, never a staged temp path,
 * never raw CLI stdout or stderr. `stderr` and `detail` are NOT serialized by
 * `routes.ts`; they are where that context is retained.
 *
 * The scrub is a property of construction rather than a filter applied on the
 * way out: a filter has to be remembered at every new throw site, and the one
 * that is forgotten is the one that leaks.
 *
 * There is no logger in this package, per the no-`console` convention that
 * holds across every package source tree. The host catches the error and
 * decides what to do with `stderr` and `detail` — log them, surface them to
 * an operator, discard them. This module does not make that choice for it.
 */
export class HwpCliError extends Error {
  /** The edit wrote no diagnostic, so the engine was stopped (#91). */
  declare readonly stopped?: true;
  /** The engine failed without an `Error:` line, e.g. a panic (#140). */
  declare readonly noCause?: true;

  constructor(
    public readonly reason: HwpCliErrorReason,
    message: string,
    /** Raw child stderr, verbatim. Read by `protectedReasonFromStderr`. */
    public readonly stderr?: string,
    /** Operator-facing context: the resolved binary path, CLI output. */
    public readonly detail?: string,
    /** The classified edit refusal (#82), which routes.ts sends as its own field. */
    public readonly refusal?: EditRefusalKind,
    /** The `insert_blocks` refusal class (#88), sent the same way. */
    public readonly insertion?: InsertionRefusal,
    /** The stopped-without-diagnostic marker (#91), sent the same way. */
    stopped?: true,
    /** The no-Error-line marker (#140), sent the same way. */
    noCause?: true,
    /** Validated report from a refused edit, with staged paths removed. */
    public readonly report?: EditReport,
    /** Actual engine version used for this edit, for legacy fallback gates. */
    public readonly engineVersion?: string,
  ) {
    super(message);
    this.name = "HwpCliError";
    // Conditional like the core error's fields: an error built without the
    // marker has no own `stopped` key, so a wrapper can test for its presence.
    if (stopped !== undefined) this.stopped = stopped;
    if (noCause !== undefined) this.noCause = noCause;
  }
}

/** `true` when stderr is non-empty but holds no `Error:` line (#140). */
function noCauseMarker(stderr: string, workDir?: string): true | undefined {
  return stderr.trim() !== "" && engineErrorReason(stderr, workDir) === undefined ? true : undefined;
}

/**
 * The command itself is absent: the spawn failed with ENOENT, so there was no
 * binary to run and nothing to report about one.
 *
 * Separate from `HwpCliError` because the default command name falls back from
 * `ahwp` to `hwp`, and that fallback is legal for exactly this cause. A binary
 * that was found and then failed its own check arrives as a plain
 * `HwpCliError`, so an installed-but-broken `ahwp` is never retried under the
 * compatibility name. Callers catching `HwpCliError` see this as one, and
 * routes.ts maps it by the same `code`.
 */
class HwpCliNotFound extends HwpCliError {}

/** `bin` alone, or `bin: output` — the standard shape of a `detail`. */
function detailFor(bin: string, output?: string): string {
  const trimmed = output?.trim() ?? "";
  return trimmed === "" ? bin : `${bin}: ${trimmed}`;
}

export interface CliEngineOptions {
  /**
   * Explicit path to the engine binary. Resolution order: this option ->
   * HWP_EDITOR_BIN env -> HWP_CLI env -> `ahwp` on PATH, and `hwp` only when
   * `ahwp` is not there (the 1.x compatibility name, #121).
   */
  bin?: string;
  /**
   * Per-invocation timeout in ms, default HWP_TIMEOUT_MS. Hosts with a hard
   * request budget (e.g. a 60s serverless function) should set this a few
   * seconds below it so the engine's 504 beats the platform's kill.
   */
  timeoutMs?: number;
  /**
   * Language passed to the child as HWP_LANG, default `en`. Accepts
   * `en`/`eng`/`english`/`c`/`posix` and `ko`/`kor`/`korean`. This sets
   * HWP_LANG only: LANG, LC_ALL and LC_MESSAGES stay pinned to `C.UTF-8`
   * regardless, so a host cannot accidentally change the child's encoding
   * while changing its language.
   */
  locale?: string;
  /**
   * Directory the per-call work dirs are created in, default `os.tmpdir()`.
   * A host (or a test) that needs to observe or confine its own staging sets
   * this rather than relying on the shared system temp directory.
   */
  workRoot?: string;
  /**
   * Largest document read back from the engine, in bytes; default
   * `DEFAULT_MAX_DOCUMENT_BYTES`. Checked on the file before it is read, for
   * every method that returns a document. Rendered pages are not documents.
   */
  maxDocumentBytes?: number;
}

/**
 * 100 MiB: twice the default request limit, because a PDF of an accepted
 * document can be larger than the document.
 */
export const DEFAULT_MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;

/** Everything `read` gathers beyond the pinned CatEnvelope wire shape. */
export interface DocumentInspection {
  envelope: CatEnvelope;
  /** Raw `hwp fields --json` payload (array), null on failure. */
  fields: unknown;
  /** Raw `hwp bookmarks --json` payload (array), null on failure. */
  bookmarks: unknown;
  /** Raw `hwp slots --json` payload (object), null on failure. */
  slots: unknown;
  /** Raw `hwp info --json --body-stats` payload, or the plain `info --json` one when the stats probe failed; null on both failing. */
  info: unknown;
  /** Per-document editability derived from `info` (see below). */
  capabilities: { editable: boolean; reason?: string };
}

/**
 * Per-call options this transport accepts beyond the `HwpEngine` contract.
 *
 * Carried as an extra OPTIONAL trailing parameter on every spawning method,
 * which keeps each method assignable to its `HwpEngine` counterpart: the
 * shared interface in `packages/core` is not widened, so the three
 * transports stay interchangeable.
 */
export interface CliCallOptions {
  /**
   * Aborting this terminates the child (SIGTERM, then SIGKILL after the
   * grace) and rejects with reason `cancelled`. Route handlers pass
   * `req.signal` so a client that disconnects does not leave an orphan.
   */
  signal?: AbortSignal;
  /**
   * Tenant scope from the server's `authorize` hook, salted into every cache
   * key this engine owns (SEC-04, D-07). One engine instance serves every
   * request a handler sees, so `inspections` and `snapshots` are otherwise a
   * cross-tenant channel: two callers uploading identical bytes would share
   * both entries.
   *
   * The engine RECEIVES a scope and never derives one — the single
   * `authorize` call in routes.ts is the only place it is decided. Omitting
   * it uses `DEFAULT_CALL_SCOPE`, so a direct `CliEngine` consumer with no
   * tenancy of its own keeps working unchanged.
   */
  scope?: string;
}

/**
 * Whether a compose third argument is the trailing `CliCallOptions` callers
 * passed there before compose carried options of its own.
 *
 * Both shapes are all-optional objects, so the value is read as call options
 * only when it names `signal` or `scope` and does not name `assets`. A caller
 * that uploads assets and passes a signal keeps the two apart by using the
 * fourth argument, which never reaches this test.
 */
function composeCallOptions(
  third: ComposeOptions | CliCallOptions | undefined,
): CliCallOptions | undefined {
  if (third === null || typeof third !== "object") return undefined;
  const record = third as Record<string, unknown>;
  if ("assets" in record) return undefined;
  return "signal" in record || "scope" in record ? (third as CliCallOptions) : undefined;
}

export interface CliEngine extends HwpEngine {
  discoverForms(document: DocumentHandle, call?: CliCallOptions): Promise<FormDiscovery>;
  applyFormBindings(document: DocumentHandle, plan: FormBindingPlan, values: Record<string, string>, options?: FormApplyOptions, call?: CliCallOptions): Promise<FormApplyResult>;
  slots(document: DocumentHandle, call?: CliCallOptions): Promise<TemplateInputs>;
  fill(document: DocumentHandle, values: Record<string, string>, call?: CliCallOptions): Promise<FillResult>;
  template(spec: TemplateSpecV1, data: TemplateDataV1, name: string, call?: CliCallOptions): Promise<ComposeResult>;
  lint(document: DocumentHandle, options?: LintProfile | VenueLint, call?: CliCallOptions): Promise<LintReport>;
  listTemplates(call?: CliCallOptions): Promise<EmbeddedTemplate[]>;
  create(templateId: string, name: string, call?: CliCallOptions): Promise<DocumentHandle>;
  /**
   * Named styles (`hwp styles <file> --format json`, hwp-cli 1.4.0+). Refuses
   * with reason `version` below that floor rather than spawning a subcommand
   * the binary does not have.
   */
  styles(document: DocumentHandle, call?: CliCallOptions): Promise<StyleTable>;
  /** Paper-map inspection requires agent-hwp >= 2.5.0. */
  paperInspect(document: DocumentHandle, call?: CliCallOptions): Promise<PaperMapV1>;
  /** Paper manuscript build requires a stable agent-hwp >= 2.7.0. */
  paperBuild(request: PaperBuildRequest, call?: CliCallOptions): Promise<PaperBuildResult>;
  /** Blind-review scanning and copy generation require stable agent-hwp >= 2.6.0. */
  paperAnonymize(request: PaperAnonymizeRequest, call?: CliCallOptions): Promise<PaperAnonymizeResult>;
  /** PDF and HWP export (`ahwp convert`) requires stable agent-hwp >= 2.7.0. */
  exportDocument(document: DocumentHandle, format: ExportFormat, call?: CliCallOptions): Promise<ExportResult>;

  /**
   * Full read pipeline: cat --with-segments plus fields/bookmarks/slots/info.
   * `read()` is this with the extras dropped, per the pinned wire contract.
   */
  describe(document: DocumentHandle, call?: CliCallOptions): Promise<DocumentInspection>;
  read(document: DocumentHandle, call?: CliCallOptions): Promise<CatEnvelope>;
  render(
    document: DocumentHandle,
    options?: RenderOptions,
    call?: CliCallOptions,
  ): Promise<PageImage[]>;
  /** `render` plus the engine's `hwp-render-report-v1` (agent-hwp >= 2.7.0). */
  renderDiagnostics(
    document: DocumentHandle,
    options?: RenderOptions,
    call?: CliCallOptions,
  ): Promise<RenderDiagnostics>;
  edit(
    document: DocumentHandle,
    ops: EditOp[],
    options?: EditOptions,
    call?: CliCallOptions,
  ): Promise<EditResult>;
  /**
   * Compose a spec, uploading image assets for it when `options.assets` names
   * any (agent-hwp >= 2.7.0).
   *
   * The third argument also accepts the trailing `CliCallOptions` this method
   * took there before compose carried options: a third argument with `signal`
   * or `scope` and no `assets` is read as call options, so a caller compiled
   * against the old signature keeps aborting its compose instead of losing
   * the signal. Pass `assets` and call options together as four arguments.
   */
  compose(
    spec: DocumentSpecV2,
    name: string,
    options?: ComposeOptions | CliCallOptions,
    call?: CliCallOptions,
  ): Promise<ComposeResult>;
  validate(document: DocumentHandle, call?: CliCallOptions): Promise<ValidationReport>;
  /**
   * Return the pre-edit snapshot of a document this engine edited, or null.
   * Keyed by the edited document's content hash SALTED WITH THE CALL SCOPE;
   * consumed on use. Takes the same trailing options as the spawning methods
   * (it spawns nothing, but its read must salt exactly as `edit`'s write did,
   * or a scoped write is findable by nobody).
   */
  undo(document: DocumentHandle, call?: CliCallOptions): DocumentHandle | null;
  /** Resolved binary path and verified version. */
  binaryInfo(): Promise<{ bin: string; version: string }>;
}

/**
 * The only `HWP_*` variables copied from the operator's environment.
 *
 * An explicit list of one rather than the `HWP_` prefix it replaces: hwp-cli
 * 0.14.0 reads roughly two dozen `HWP_*` variables, the prefix is upstream's
 * namespace, and upstream adds to it freely — so a prefix match silently
 * admits whatever the next release invents. `HWP_CERTIFY_ORACLE_RUNTIME` is
 * the illustration: hwp-cli reads it as a path to an executable
 * (crates/hwp-cli/src/certification.rs), reachable only through `hwp
 * certify`, which this engine never invokes.
 *
 * Of the whole set exactly two matter here, and one of them (`HWP_LANG`) is
 * pinned unconditionally below, so the pass-through gave it nothing. A host
 * that needs another variable should get a new option for it rather than a
 * wider window onto the ambient environment.
 */
const HWP_ENV_ALLOWLIST = ["HWP_FONT_DIR"] as const;

export function scrubbedEnv(locale?: string): Record<string, string> {
  // An inherited env is the usual way a subprocess reaches credentials it has
  // no business with. The CLI needs PATH (for helpers) and little else;
  // HWP_* is the CLI's own configuration surface (HWP_LANG, HWP_FONT_DIR...).
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME"]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  for (const key of HWP_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  // The four locale variables are pinned AFTER the allow-list, which is the
  // only thing that could copy an inherited HWP_LANG in. hwp-cli's precedence
  // chain is --lang -> HWP_LANG -> LC_ALL -> LC_MESSAGES -> LANG
  // (i18n.rs:36-68); LC_MESSAGES is pinned alongside the other two so no link
  // is left open for whoever adds an entry to HWP_ENV_ALLOWLIST later. C.UTF-8 over
  // en_US.UTF-8 because it exists in slim container images, where an
  // ungenerated en_US.UTF-8 silently degrades to C and breaks UTF-8 handling.
  // hwp-cli's Lang::parse splits on `.`, `_`, `-`, `@` and lowercases the
  // head, so `c` and `posix` also resolve to English; `en` is just canonical.
  env.LANG = "C.UTF-8";
  env.LC_ALL = "C.UTF-8";
  env.LC_MESSAGES = "C.UTF-8";
  env.HWP_LANG = locale?.trim() || "en";
  return env;
}

interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * Every terminal cause below is a value this module chose. Nothing is
 * inferred from `error.signal`: measured, a built-in timeout and a foreign
 * SIGTERM are byte-identical there, while a maxBuffer overflow and an abort
 * set no signal at all.
 */
function runCli(
  bin: string,
  args: string[],
  timeoutMs: number = HWP_TIMEOUT_MS,
  // Required (not optional) on purpose: tsc then enumerates every call site
  // rather than letting one silently keep the default locale.
  locale: string | undefined,
  // Required for the same reason: a once-per-process path (ensureVersion)
  // must pass `undefined` explicitly, because one cancelled request must
  // never poison binary verification for every later request.
  requestSignal: AbortSignal | undefined,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    // Already gone before the child exists: an aborted signal never
    // re-dispatches, so a listener added now would never fire and the child
    // would run to completion for a caller that stopped listening.
    if (requestSignal?.aborted === true) {
      reject(new HwpCliError("cancelled", `ahwp ${args[0] ?? ""} was cancelled by the caller`));
      return;
    }
    let cause: "timeout" | "cancelled" | null = null;
    let escalation: ReturnType<typeof setTimeout> | undefined;

    /**
     * SIGTERM once, then SIGKILL after the grace, because execFile escalates
     * never and `child.killed` means only that a signal was delivered.
     *
     * The kill is done here rather than by handing execFile a `signal`
     * option: measured, Node's abort path destroys the child's stdio and
     * fires the callback the instant it delivers SIGTERM, which would settle
     * this promise — and so run withWorkDir's `finally` — while a
     * signal-ignoring child still held the staged input. Killing the child
     * directly leaves the callback on the real exit, which is what SEC-09's
     * ordering clause needs. `escalation` doubles as the already-signalled
     * guard, so a cancellation after a timeout does not re-send.
     */
    const signalChild = () => {
      if (escalation !== undefined) return;
      child.kill("SIGTERM");
      escalation = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
      escalation.unref();
    };

    const timer = setTimeout(() => {
      cause = "timeout";
      signalChild();
    }, timeoutMs);
    // `??=`: a cancellation arriving after the timeout fired must not
    // relabel it, so two racing causes settle deterministically as whichever
    // was recorded first.
    const onCancel = () => {
      cause ??= "cancelled";
      signalChild();
    };
    requestSignal?.addEventListener("abort", onCancel, { once: true });

    // The only settle site. It fires after the child has exited, which is
    // what keeps withWorkDir's removal ordered after exit (SEC-09): never
    // race this against a timer.
    const child = execFile(
      bin,
      args,
      {
        maxBuffer: HWP_MAX_BUFFER,
        env: scrubbedEnv(locale),
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        clearTimeout(timer);
        if (escalation !== undefined) clearTimeout(escalation);
        requestSignal?.removeEventListener("abort", onCancel);
        // The recorded cause outranks the exit status, and is therefore read
        // FIRST. `cause` is set only by the timer or the abort listener, and
        // each of those also signalled the child - so a zero exit after one
        // of them means the child chose to exit zero on SIGTERM (a wrapper
        // that traps and cleans up), not that the run succeeded. Reading
        // `error === null` first reported a blown deadline, or a request the
        // caller had abandoned, as a normal 200 with a complete body.
        if (cause === "timeout") {
          reject(new HwpCliError("timeout", `ahwp ${args[0] ?? ""} timed out after ${timeoutMs}ms`));
          return;
        }
        if (cause === "cancelled") {
          reject(new HwpCliError("cancelled", `ahwp ${args[0] ?? ""} was cancelled by the caller`));
          return;
        }
        if (error === null) {
          resolve({ stdout, stderr, code: 0 });
          return;
        }
        const raw = (error as { code?: unknown }).code;
        if (raw === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          reject(new HwpCliError(
            "output_too_large",
            `ahwp ${args[0] ?? ""} produced more than ${HWP_MAX_BUFFER} bytes on stdout`,
          ));
          return;
        }
        if (raw === "ENOENT") {
          // `binary not found` is pinned: packages/react/src/errors.ts
          // substring-matches it for the pre-1.0 fallback classifier. The
          // scrub moves the path off the message, it does not reword this.
          // The install hint names the package as it is called now (#121).
          reject(new HwpCliNotFound(
            "unavailable",
            "ahwp binary not found (install agent-hwp, whose command is `ahwp`, or set HWP_EDITOR_BIN / the bin option)",
            undefined,
            detailFor(bin),
          ));
          return;
        }
        // Non-zero exit still carries stdout/stderr; let callers that expect
        // failure output (validate) inspect it instead of always throwing.
        resolve({ stdout, stderr, code: typeof raw === "number" ? raw : 1 });
      },
    );
  });
}

/** Run a command that must succeed; throw a rich error otherwise. */
async function runCliOk(
  bin: string,
  args: string[],
  timeoutMs: number | undefined,
  locale: string | undefined,
  requestSignal: AbortSignal | undefined,
): Promise<RunResult> {
  const result = await runCli(bin, args, timeoutMs, locale, requestSignal);
  if (result.code !== 0) {
    // The subcommand and the exit code, and nothing else: the CLI's own text
    // routinely names the staged input file, so interpolating it here would
    // hand a temp path to whoever made the request.
    // An edit that wrote no stderr was stopped from outside; say so and give
    // the step, the same sentence the Tauri client prints (#88). The marker
    // lets a client show that sentence in its own locale (#91).
    const stopped = args[0] === "edit" && result.stderr.trim() === "";
    const silent = stopped ? `: ${STOPPED_WITHOUT_DIAGNOSTIC}` : "";
    throw new HwpCliError(
      "failed",
      `ahwp ${args[0] ?? ""} failed (exit ${result.code})${silent}`,
      result.stderr,
      detailFor(bin, result.stderr.trim() || result.stdout.trim()),
      undefined,
      undefined,
      stopped ? true : undefined,
    );
  }
  return result;
}

/**
 * The one version-token reader (#201). Unanchored: tolerates a leading `v`, a
 * command name before it and trailing text after it (`ahwp 2.4.0, built x`).
 * Returns the full `x.y.z[-pre][+build]` token, its numbers, and whether a
 * prerelease part exists. Build metadata may contain hyphens; only a `-`
 * directly after the patch number starts a prerelease. A token glued to a
 * version-continuation character on either side (`2.0.0rc1`, `2.0.0.rc1`,
 * `2.4.0.1`) is not a version: null, rather than a released-looking prefix
 * (#203).
 */
export function readVersionToken(text: string): { token: string; numbers: [number, number, number]; prerelease: boolean } | null {
  // Only the first x.y.z candidate counts: a glued or malformed first version
  // must not fall through to a later one (`ahwp 2.0.0rc1 (core 2.4.0)`).
  const first = /(?<![0-9.])\d+\.\d+\.\d+/.exec(text);
  if (first === null) return null;
  // Sticky at that candidate. The lookahead also excludes `-` and `+`, so a
  // prerelease or build part the grammar cannot take whole (`-rc_1`,
  // `-rc.1~git5`, `+build_7`) makes the token null instead of backtracking to
  // a bare, released-looking x.y.z.
  const token = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?(?![0-9A-Za-z._~+-])/y;
  token.lastIndex = first.index;
  const match = token.exec(text);
  if (match === null) return null;
  return {
    token: match[0],
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] !== undefined,
  };
}

function parseVersion(stdout: string): [number, number, number] | null {
  return readVersionToken(stdout)?.numbers ?? null;
}

function versionAtLeast(v: [number, number, number], min: readonly [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (v[i]! > min[i]!) return true;
    if (v[i]! < min[i]!) return false;
  }
  return true;
}

/**
 * Whether `--version` output names a released 2.x engine inside the accepted
 * window: >= 2.0.0 and below MAX_VERSION_EXCLUSIVE, prereleases excluded.
 * Real-binary suites gate on it (#195, #199); not part of the package's public
 * index. The token comes from readVersionToken, the engine's one reader; a
 * prerelease part is rejected because a suite pinned to a released engine
 * must not run against a release candidate.
 */
export function inReleased2xWindow(versionStdout: string): boolean {
  const read = readVersionToken(versionStdout);
  if (read === null || read.prerelease) return false;
  return versionAtLeast(read.numbers, [2, 0, 0]) && !versionAtLeast(read.numbers, MAX_VERSION_EXCLUSIVE);
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Scope used when a caller supplies none; see `CliCallOptions.scope`. */
const DEFAULT_CALL_SCOPE = "default";

/**
 * The key for every entry in this engine's two caches: the content hash
 * salted with the tenant scope (SEC-04, D-07).
 *
 * Written once so `inspections` and `snapshots` cannot disagree about the
 * separator, and so `edit`'s snapshot write and `undo`'s read are the same
 * expression. The `\0` separator is what makes the pair unambiguous: without
 * it a scope ending in hex digits could produce the key some other scope
 * produces for different content.
 */
function cacheKey(scope: string | undefined, data: Uint8Array): string {
  return createHash("sha256")
    .update(`${scope ?? DEFAULT_CALL_SCOPE}\0${sha256(data)}`)
    .digest("hex");
}

/**
 * The extension to give an output file: the one the name carries, or - for a
 * name that carries none - the one the container says, read by the same
 * `sniffDocumentFormat` the upload gate and the editor use. A header that
 * names no container gets `.hwpx`, the engine's own output format, rather than
 * a refusal: this decides a file name, not an admission.
 */
function sniffExtension(document: DocumentHandle): ".hwp" | ".hwpx" {
  const ext = path.extname(document.name).toLowerCase();
  if (ext === ".hwp" || ext === ".hwpx") return ext;
  return sniffDocumentFormat(document.data) === "hwp" ? ".hwp" : ".hwpx";
}

/**
 * Basename + validated extension, so a hostile name can never escape tmp.
 * Exported for the HTTP route, which reserves the same file name before it
 * hands a compose with uploads to this engine.
 */
export function safeOutputName(name: string, fallbackExt: ".hwp" | ".hwpx"): string {
  const base = path.basename(name).replace(/[^\w.가-힣-]/g, "_") || `document${fallbackExt}`;
  const ext = path.extname(base).toLowerCase();
  if (ext === ".hwp" || ext === ".hwpx") return base;
  return `${base}${fallbackExt}`;
}

async function tryJson(
  bin: string,
  args: string[],
  timeoutMs: number | undefined,
  locale: string | undefined,
  requestSignal: AbortSignal | undefined,
): Promise<unknown> {
  try {
    const result = await runCliOk(bin, args, timeoutMs, locale, requestSignal);
    return JSON.parse(result.stdout) as unknown;
  } catch (error) {
    // Best-effort covers this probe failing, not the whole request ending. A
    // cancellation belongs to the request: swallowing it let describe()
    // resolve - and then CACHE - an all-null inspection for a caller that was
    // already gone, and answer 200 where the contract says 499. The cache
    // never re-probes a hit, so that entry degraded every later request for
    // the same document under the same scope. Rethrowing here is what keeps
    // describe()'s cache write unreachable on a cancelled call.
    if (error instanceof HwpCliError && error.reason === "cancelled") throw error;
    return null;
  }
}

/**
 * hwp5 protection labels exactly as `hwp info --json` emits them in
 * `attributes[]` (hwp-cli/crates/hwp5/src/file_header.rs:220-236).
 * `check_body_readable()` refuses five conditions (Encrypted, CertEncrypted,
 * CertDrm, Drm, Signed) but `info --json` exposes only two of them as
 * booleans, so without this table four protection kinds pass the pre-flight
 * silently. Best-effort only: the 0.8.7 changelog, which introduced these
 * refusals, states the certificate/DRM/signature branches are unverified
 * against a genuine protected file, and no release through 0.16.1 has since
 * verified them - 0.11.0 added password-protected read and left those three
 * on "their existing typed refusals". So the refusal table behind
 * `protectedReasonFromStderr` (the stderr backstop, shared from core) is what
 * actually carries the requirement.
 */
const PROTECTED_ATTRIBUTES: Readonly<Record<string, string>> = {
  "DRM 보안": "DRM-protected document (DRM 보안)",
  "공인 인증서 암호화": "certificate-encrypted document (공인 인증서 암호화)",
  "공인 인증서 DRM 보안": "certificate DRM-protected document (공인 인증서 DRM 보안)",
  "전자 서명 정보": "signed document (전자 서명 정보)",
};

/**
 * `body.tables` from `hwp info --json --body-stats`, when the engine published a
 * count this client can read (#97).
 *
 * This is the engine's own table count, taken from the walk `hwp edit`
 * addresses, and never a count of the envelope's `table` segments: the two are
 * compared precisely because they can differ. When they agree, the indices
 * agree too: a table inside a text box sits at the same position in both orders
 * (`test/textbox-table-order.test.ts`, #119 item 2).
 */
export function bodyTableCount(info: unknown): number | undefined {
  if (typeof info !== "object" || info === null) return undefined;
  const body = (info as { body?: unknown }).body;
  if (typeof body !== "object" || body === null) return undefined;
  const tables = (body as { tables?: unknown }).tables;
  return typeof tables === "number" && Number.isInteger(tables) && tables >= 0
    ? tables
    : undefined;
}

/**
 * Distribution/encrypted documents: hwp-cli reads them but refuses edit/fill.
 *
 * The origin is the 0.8.7 changelog, not a later one. 0.8.7 added reading of
 * Hancom distribution documents to `cat`/`convert`/`render` and stated that
 * the source-preserving edit path (`hwp edit`, `hwp fill`) still refuses
 * them, because their content lives in ViewText streams rather than BodyText,
 * so there is no source structure to rewrite against. Every section through
 * 0.16.1 was checked and none reverses it; 0.11.0 corrects its own READMEs
 * for having described these documents as refused "although they have been
 * read since v0.8.7", which is about the read path, not the edit path.
 *
 * The evidence is upstream's, not ours. Besides the changelog, hwp-cli's
 * own `crates/hwp-cli/src/commands/cat.rs` at tag v0.16.0 records that
 * "the source-preserving edit path fails closed on a /ViewText-only
 * document instead of writing anything", attributed to a 2026-08-20
 * measurement against a genuine distribution document. This repository
 * has no distribution-document fixture and hwp-cli cannot synthesize one,
 * so the refusal has not been observed here. The reason strings below name no
 * version on purpose: they reach the host as `capabilities.reason`, where a
 * version number is a maintenance liability with no reader benefit.
 */
export function documentEditability(info: unknown): { editable: boolean; reason?: string } {
  if (typeof info !== "object" || info === null) return { editable: true };
  const record = info as Record<string, unknown>;
  if (record["encrypted"] === true) {
    return { editable: false, reason: `encrypted document; ${PROTECTED_NEXT_STEP}` };
  }
  if (record["distribution"] === true) {
    return {
      editable: false,
      // Not the shared step: a 배포용 document is opened by a word processor
      // without becoming editable there (#105 item 2 review).
      reason: `distribution (배포용) document; ${DISTRIBUTION_NEXT_STEP}`,
    };
  }
  const attributes = record["attributes"];
  if (Array.isArray(attributes)) {
    for (const attribute of attributes) {
      const label = typeof attribute === "string" ? PROTECTED_ATTRIBUTES[attribute] : undefined;
      if (label !== undefined) {
        return { editable: false, reason: `${label}; ${PROTECTED_NEXT_STEP}` };
      }
    }
  }
  return { editable: true };
}

/**
 * The stderr backstop for this transport, kept under its stderr-specific
 * name because that is what this transport actually reads. The refusal table
 * itself lives in `@hwp-editor/core`: hwp-cli's Korean diagnostics are its
 * vocabulary, not the CLI server's, and the Tauri bridge needs the same
 * table for the same reason (a second copy would drift the moment hwp-cli
 * rewords a message).
 *
 * The stderr argument is never interpolated into the result: raw CLI output
 * stays on the non-serialized `HwpCliError.stderr` field, so this path adds
 * no new CLI-output-to-client leak (Phase 4 SEC-06 owns the pre-existing one
 * in `runCliOk`).
 */
export function protectedReasonFromStderr(stderr: string): string | null {
  return protectedReasonFromDiagnostics(stderr);
}

/**
 * `ahwp <subcommand> failed (exit N)`, the whole of it. `runCliOk` writes the
 * subcommand and the exit code and nothing else, so the match cannot reach
 * past the head into anything a later wrapper appended.
 */
const CLI_EXIT_HEAD = /^ahwp \S+ failed \(exit -?\d+\)/u;

/**
 * The `ahwp <subcommand> failed (exit N)` head of a failure's message, or null.
 *
 * The protected sentence prints this head rather than the whole message
 * (#105 item 2): a failure's message can carry a wrapper's added text, and
 * some of those name the engine's stderr or a staged path. What this returns
 * is transport-authored for certain; anything after the head is not.
 */
export function cliExitHead(message: string): string | null {
  const head = CLI_EXIT_HEAD.exec(message);
  return head === null ? null : head[0];
}

/**
 * Rethrow a generic CLI failure as `protected` when its stderr carries a
 * protection refusal. Applied at every call site that runs a command this
 * transport refuses on a protected document, never inside `runCliOk`: that is
 * what keeps `read` and `render` succeeding on protected documents hwp-cli
 * can still read (D-11).
 *
 * The sentence names the command that was refused (lint, slots, fields, fill,
 * edit, compose) by keeping `runCliOk`'s head in front, and takes only that
 * head, never the rest of the message (#105 item 2). A failure with no
 * readable head gets the kind and the next step alone: a neutral subject, as
 * the issue allows, rather than text of unknown provenance.
 */
function rethrowProtected(error: unknown): never {
  if (error instanceof HwpCliError && error.reason === "failed") {
    const reason = protectedReasonFromStderr(error.stderr ?? "");
    if (reason !== null) {
      const head = cliExitHead(error.message);
      throw new HwpCliError("protected", head === null ? reason : `${head}: ${reason}`, error.stderr);
    }
  }
  throw error;
}

/**
 * A failed edit batch that carried uploaded images. The engine's own line
 * stays (#93), as the Tauri client prints it: an image-only batch whose line
 * names no file gets the image step instead of the edit step, and any other
 * batch gets unclassifiedEditLine's step. A batch with an insertion is left to
 * rethrowInsertBlocksRefusal, which writes the insertion line itself.
 */
function rethrowUploadedImageFailure(error: unknown, imageOnly: boolean, insertion: boolean, workDir: string): never {
  try { return rethrowProtected(error); }
  catch (failure) {
    if (failure instanceof HwpCliError && failure.reason === "failed" && !insertion) {
      // A refusal the classifier knows (#76) carries its own next step; an
      // image remedy beside it would be a second, wrong one.
      if (failure.stderr !== undefined && classifyEditRefusal(failure.stderr) !== undefined) throw failure;
      if (failure.stderr === undefined || failure.stderr.trim() === "") throw failure;
      const reason = engineErrorReason(failure.stderr, workDir);
      const line = imageOnly && reason !== undefined && !FILE_LINE_HEAD.test(reason)
        ? `${reason}. ${IMAGE_ONLY_STEP}`
        : unclassifiedEditLine(failure.stderr, workDir);
      throw new HwpCliError("failed", `${failure.message}: ${line}`, failure.stderr, failure.detail,
        undefined, undefined, undefined, noCauseMarker(failure.stderr ?? "", workDir));
    }
    throw failure;
  }
}

/** The step for an image-only upload batch whose engine line names no file. */
const IMAGE_ONLY_STEP = "Re-export valid PNG/JPEG image bytes and confirm the anchor text exists, then apply again.";

/**
 * Report an insertion's refusal as its cause class. A batch without an
 * insertion, and a non-insertion failure, keep the bare exit line, and a
 * protected document's refusal was already remapped before this runs.
 */
function rethrowInsertBlocksRefusal(error: unknown, insertion: boolean, workDir: string): never {
  if (insertion && error instanceof HwpCliError && error.reason === "failed" && error.stderr !== undefined) {
    // A refusal the shared classifier knows carries its own cause and next
    // step (#80), as the image wrapper already does: no insertion prefix.
    if (classifyEditRefusal(error.stderr) !== undefined) throw error;
    // An empty stderr already carries STOPPED_WITHOUT_DIAGNOSTIC (runCliOk).
    if (error.stderr.trim() === "") throw error;
    // Same line and class as the Tauri client (core insertion-refusals, #88).
    const insertion = classifyInsertionRefusal(error.stderr);
    throw new HwpCliError(
      "failed",
      `${error.message}: ${insertionRefusalLine(error.stderr, workDir)}`,
      error.stderr,
      error.detail,
      error.refusal,
      insertion,
      undefined,
      insertion === undefined ? noCauseMarker(error.stderr, workDir) : undefined,
    );
  }
  throw error;
}

/**
 * Report a classified edit refusal as its stable marker (`edit refused:
 * <kind>`), which the editor renders as its own localized sentence. The rule
 * lives in core (`classifyEditRefusal`) so the Tauri transport applies the
 * same one (#80). The wrapper keeps the original reason, which `routes.ts`
 * turns into the wire code, and the engine's stderr and detail.
 */
function rethrowUnmatchedEditRefusal(error: unknown, workDir?: string): never {
  if (error instanceof HwpCliError && error.reason === "failed" && error.stderr !== undefined) {
    const kind = classifyEditRefusal(error.stderr);
    if (kind !== undefined) {
      throw new HwpCliError(error.reason, `${error.message}: ${editRefusalMarker(kind)}`, error.stderr, error.detail, kind, error.insertion);
    }
    // No wrapper named a cause: show the engine's own first Error: line,
    // paths removed, then the step, the same line the Tauri client prints
    // (#88). Display only; nothing classifies from it.
    if (BARE_EDIT_EXIT.test(error.message) && error.stderr.trim() !== "") {
      throw new HwpCliError(
        error.reason,
        `${error.message}: ${unclassifiedEditLine(error.stderr, workDir)}`,
        error.stderr,
        error.detail,
        undefined,
        error.insertion,
        undefined,
        noCauseMarker(error.stderr, workDir),
      );
    }
  }
  throw error;
}

type RefusedReportRead =
  | { state: "unavailable" }
  | { state: "malformed" }
  | { state: "valid"; report: EditReport };

/** Distinguish unavailable host metadata from present-but-invalid report data. */
async function readEditReport(file: string, name: string, workDir: string): Promise<RefusedReportRead> {
  let text: string;
  try {
    if ((await stat(file)).size > HWP_MAX_BUFFER) return { state: "malformed" };
    text = await readFile(file, "utf8");
  } catch {
    // A host can omit or fail to expose the report even with a modern engine.
    return { state: "unavailable" };
  }
  try {
    return { state: "valid", report: sanitizeEditReport(parseEditReport(JSON.parse(text)), name, workDir) };
  } catch {
    return { state: "malformed" };
  }
}

/** A valid refusal report is authoritative; absent metadata keeps host fallback. */
async function rethrowReportedEditFailure(error: unknown, file: string, name: string, version: string, workDir: string, ops: EditOp[], uploads: boolean): Promise<never> {
  if (!(error instanceof HwpCliError) || (error.reason !== "failed" && error.reason !== "protected")) throw error;
  const reading = await readEditReport(file, name, workDir);
  if (reading.state === "unavailable" || (reading.state === "valid" && reading.report.refusal === undefined)) {
    return rethrowLegacyEditFailure(error, version, workDir, ops, uploads,
      reading.state === "valid" ? reading.report : undefined);
  }
  if (reading.state === "malformed") {
    throw new HwpCliError("failed", `${error.message}: Invalid refused edit report; upgrade the host adapter and retry the edit.`,
      error.stderr, error.detail, undefined, undefined, undefined, undefined, undefined, version);
  }
  const report = reading.report;
  const fields = reportRefusalFields(report);
  // Schema1.1 did not encode protection: preserve only that older backstop.
  if (fields.code === undefined) {
    try { return rethrowProtected(error); }
    catch (failure) { if (!(failure instanceof HwpCliError) || failure.reason !== "failed") throw failure; }
  }
  const line = fields.message ?? (fields.refusal !== undefined ? editRefusalMarker(fields.refusal)
    : fields.insertion !== undefined ? `insert_blocks refused: ${fields.insertion.kind}`
    : unclassifiedEditLine(error.stderr ?? "", workDir));
  throw new HwpCliError(fields.code ?? "failed", `${error.message}: ${line}`, error.stderr, error.detail,
    fields.refusal, fields.insertion, undefined, undefined, report, version);
}

/** Preserve the established fallback when the host supplies no refusal code. */
async function rethrowLegacyEditFailure(error: unknown, version: string, workDir: string, ops: EditOp[], uploads: boolean, report?: EditReport): Promise<never> {
  return Promise.reject(error).catch(uploads
    ? failure => rethrowUploadedImageFailure(failure, ops.every(op => op.kind === "insert-image"), ops.some(op => op.kind === "insert-blocks"), workDir)
    : rethrowProtected).catch(failure => rethrowInsertBlocksRefusal(failure, ops.some(op => op.kind === "insert-blocks"), workDir))
    .catch(failure => rethrowUnmatchedEditRefusal(failure, workDir))
    .catch((failure: unknown) => {
      if (failure instanceof HwpCliError) {
        throw new HwpCliError(failure.reason, failure.message, failure.stderr, failure.detail,
          failure.refusal, failure.insertion, failure.stopped, failure.noCause, report, version);
      }
      throw failure;
    });
}

/** runCliOk's edit exit line with nothing after it. */
const BARE_EDIT_EXIT = /^ahwp edit failed \(exit -?\d+\)$/u;

/**
 * Refuse a batch a preset dragged through with `--allow-partial` intact.
 *
 * The rule itself lives in core (`readPresetBatch`), because every transport
 * owes it and the HTTP client and the Tauri client call the same function:
 * a preset batch is published under `--allow-partial`, so the process status
 * no longer answers "did the whole batch land" and the report does. Two cases
 * are NOT acceptable, and the published bytes are discarded by this engine's
 * own error path:
 *
 * - any op other than `style_tables` unapplied — a queued edit silently
 *   dropped is the failure the whole batch is one call to prevent;
 * - no readable report at all — the outcome of the preset, and of every other
 *   op in the batch, is then unknown, and a host that cannot report cannot
 *   promise the batch was applied.
 *
 * One `style_tables` outcome on its own is not an error: "no styleable table"
 * is a fact about the document (it has no table, or only one-column frame
 * tables), the rest of the batch was published, and the report the caller
 * holds says so.
 */
function rethrowPartialPresetBatch(report: EditReport | undefined): void {
  const { refusal } = readPresetBatch(report);
  if (refusal !== null) throw new HwpCliError(refusal.code, refusal.message);
}


/**
 * A page dimension is only trustworthy when it is finite and strictly
 * positive. `PageCanvas`'s `aspectRatio` collapses on a zero, and
 * `page.width_pt` upstream is an `f32`, so a degenerate value means the
 * producer emitted corruption rather than that this parser mis-read it.
 */
function positiveSize(width: number, height: number): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/**
 * Dimensions from a PNG IHDR. Exported for `render-size.test.ts`; deliberately
 * NOT re-exported from `src/index.ts` — this is engine-internal parsing.
 *
 * The signature AND the `IHDR` chunk type are both validated before any
 * integer is read: a length check alone lets any payload of 24 bytes or more
 * yield two arbitrary uint32s presented to the client as real dimensions,
 * which fails invisibly and so is worse than the 0x0 BUG-04 names.
 */
export function pngSize(data: Uint8Array): { width: number; height: number } | null {
  if (data.length < 24) return null;
  if (imageAssetMediaType(data) !== "image/png") return null;
  // ASCII "IHDR" must be the first chunk type, at offsets 12-15.
  if (data[12] !== 0x49 || data[13] !== 0x48 || data[14] !== 0x44 || data[15] !== 0x52) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return positiveSize(view.getUint32(16), view.getUint32(20));
}

/**
 * Dimensions from a JPEG SOF marker. Exported for `render-size.test.ts`;
 * engine-internal like `pngSize`.
 *
 * The SOI marker (`FF D8`) is validated before any segment is walked, and
 * every segment's declared length bounds the walk, so a truncated or
 * non-JPEG payload returns null instead of yielding two arbitrary uint16s.
 */
export function jpegSize(data: Uint8Array): { width: number; height: number } | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 2;
  while (offset + 1 < data.length) {
    if (data[offset] !== 0xff) return null;
    const marker = data[offset + 1]!;
    // Standalone markers carry no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > data.length) return null;
    const length = view.getUint16(offset + 2);
    if (length < 2 || offset + 2 + length > data.length) return null;
    // SOF0-SOF15, excluding the DHT/C4, JPG/C8 and DAC/CC slots.
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (length < 7) return null;
      // SOF payload: precision (1), height (2), width (2), all big-endian.
      return positiveSize(view.getUint16(offset + 7), view.getUint16(offset + 5));
    }
    offset += 2 + length;
  }
  return null;
}

/**
 * Dimensions from a WebP RIFF header. Exported for `render-size.test.ts`.
 *
 * All three container forms are answered — VP8X (extended), VP8L (lossless,
 * the form hwp-cli emits) and VP8  (lossy) — each validated on its own
 * signature bytes before a dimension is read.
 */
export function webpSize(data: Uint8Array): { width: number; height: number } | null {
  if (data.length < 30) return null;
  // "RIFF" .... "WEBP"
  if (data[0] !== 0x52 || data[1] !== 0x49 || data[2] !== 0x46 || data[3] !== 0x46) return null;
  if (data[8] !== 0x57 || data[9] !== 0x45 || data[10] !== 0x42 || data[11] !== 0x50) return null;
  const fourcc = String.fromCharCode(data[12]!, data[13]!, data[14]!, data[15]!);
  if (fourcc === "VP8X") {
    // Canvas size minus one, 24-bit little-endian each.
    const width = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
    const height = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
    return positiveSize(width, height);
  }
  if (fourcc === "VP8L") {
    if (data[20] !== 0x2f) return null;
    const b0 = data[21]!;
    const b1 = data[22]!;
    const b2 = data[23]!;
    const b3 = data[24]!;
    const width = 1 + (b0 | ((b1 & 0x3f) << 8));
    const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
    return positiveSize(width, height);
  }
  if (fourcc === "VP8 ") {
    // Frame start code 9D 01 2A, then 14-bit little-endian dimensions.
    if (data[23] !== 0x9d || data[24] !== 0x01 || data[25] !== 0x2a) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return positiveSize(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  }
  return null;
}

const SVG_UNITS = "pt|px|mm|in|cm|em|%";

/**
 * Dimensions from an SVG root tag. Exported for `render-size.test.ts` only.
 *
 * The numeric pattern stays `[\d.]+` on purpose: `NaN`, `inf` and a leading
 * minus are exactly the degenerate `f32` spellings this must reject, not
 * gaps to widen away.
 */
export function svgSize(source: string): { width: number; height: number } | null {
  const tag = source.match(/<svg\b[^>]*>/i);
  if (tag === null) return null;
  const width = tag[0].match(new RegExp(`\\bwidth="([\\d.]+)(${SVG_UNITS})?"`, "i"));
  const height = tag[0].match(new RegExp(`\\bheight="([\\d.]+)(${SVG_UNITS})?"`, "i"));
  if (width !== null && height !== null) {
    // The numbers feed PageCanvas's aspectRatio, meaningful only when both
    // dimensions share a unit. A mixed-unit tag (210mm x 841.86pt) must
    // fail loudly here rather than silently render a wrong ratio; no unit
    // conversion — hwp-cli emits pt only.
    if ((width[2] ?? "") !== (height[2] ?? "")) return null;
    return positiveSize(Number(width[1]), Number(height[1]));
  }
  // An attribute that is present but unparseable (`NaN`, `inf`, `-5.00`) is a
  // degenerate producer value, not an absent attribute: reject rather than
  // silently substituting the viewBox, which would resurrect the guess D-16
  // exists to remove.
  if (/\b(?:width|height)="/i.test(tag[0])) return null;
  // Defensive padding against a future upstream change: hwp-cli's only SVG
  // root emission always writes both attributes (hwp-render/src/svg.rs:17-26).
  const viewBox = tag[0].match(/\bviewBox="[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)"/i);
  if (viewBox === null) return null;
  return positiveSize(Number(viewBox[1]), Number(viewBox[2]));
}

/**
 * The render report the engine wrote, as unvalidated JSON, or null when the
 * file is missing or unparseable.
 *
 * Null costs `render()` only the page-numbering fallback it already used; a
 * caller that asked for the diagnostics is refused by name in
 * `renderDiagnostics` instead of being handed pages that read as though they
 * carried a report. Validation itself stays with `parseRenderReport`, so the
 * accept/refuse rule has one owner.
 */
async function readRenderReport(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

async function readRenderLayouts(file: string): Promise<Map<number, PageLayout> | undefined> {
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    // Older hosts/fakes may not emit the optional artifact. A present but
    // invalid artifact is a producer error, never a measured empty page.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return parseRenderLayouts(source);
  } catch (error) {
    if (error instanceof HwpEngineError) throw new HwpCliError("failed", error.message);
    throw error;
  }
}

/** A present artifact must account for every image we return. */
function pageLayoutFields(layouts: Map<number, PageLayout> | undefined, page: number): Pick<PageImage, "layout"> {
  if (layouts === undefined) return {};
  const layout = layouts.get(page);
  if (layout === undefined) {
    throw new HwpCliError("failed", `render layout is missing rendered page ${page}; ${RENDER_LAYOUT_NEXT_STEP}`);
  }
  return { layout };
}

/**
 * The page an unnumbered render output belongs to, read from the request.
 * 2.7.0 keeps the exact `-o` name only when the request selected one page, and
 * `A-B` with A <= B selects `A..min(B, pageCount)`: that is one page only when
 * `A` is its only page, and then the page is `A`. A wider range writes numbered
 * outputs, each carrying its own page, so nothing reads this answer for them;
 * `all` and `undefined` name no page in particular and answer null.
 *
 * Read from the request on purpose, never from the report: the agreement check
 * compares the report against these numbers, so a number taken from the report
 * would leave it checking the report against itself.
 */
function unnumberedOutputPage(pages: string | undefined): number | null {
  if (pages === undefined) return null;
  const digits = /^(\d+)$/.exec(pages);
  if (digits !== null) return Number(digits[1]);
  const range = /^(\d+)-(\d+)$/.exec(pages);
  // Compared as numbers, so `7-9` on a seven-page document (clamped to 7..7)
  // and `02-2` both answer the page they select.
  if (range !== null && Number(range[1]) <= Number(range[2])) return Number(range[1]);
  return null;
}

export function createCliEngine(opts: CliEngineOptions = {}): CliEngine {
  const timeoutMs = opts.timeoutMs ?? HWP_TIMEOUT_MS;
  const maxDocumentBytes = opts.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  // NaN, as Number(undefined) gives, would make every size comparison false.
  if (!Number.isSafeInteger(maxDocumentBytes) || maxDocumentBytes < 0) {
    throw new TypeError(`maxDocumentBytes is ${String(maxDocumentBytes)}, not a whole number of bytes; pass a non-negative integer, or omit the option for the ${DEFAULT_MAX_DOCUMENT_BYTES} byte default`);
  }

  /** What the caller configured: used as given, never second-guessed. */
  function explicitBin(): string | undefined {
    const fromOpts = opts.bin?.trim();
    if (fromOpts) return fromOpts;
    const fromEditorEnv = process.env.HWP_EDITOR_BIN?.trim();
    if (fromEditorEnv) return fromEditorEnv;
    return process.env.HWP_CLI?.trim() || undefined;
  }

  /**
   * The default command name, once the version check has settled it: `ahwp`,
   * or `hwp` where only the 1.x compatibility name is installed (#121).
   * Undefined until then, which is why every spawn site awaits `binPath`.
   */
  let resolvedDefault: string | undefined;

  function resolveBin(): string {
    return explicitBin() ?? resolvedDefault ?? DEFAULT_COMMAND;
  }

  /**
   * The binary to spawn, after the version memo: that memo is where a default
   * name is chosen, so a spawn ordered before it could name a command the
   * check was about to find missing.
   */
  async function binPath(): Promise<string> {
    await ensureVersion();
    return resolveBin();
  }

  /**
   * The `--version` spawn. A throw that is not already an `HwpCliError` means
   * the binary could not be executed at all; ENOENT arrives as
   * `HwpCliNotFound`, rethrown untouched so the caller can tell an absent
   * command from one that ran and failed.
   */
  async function versionProbe(bin: string): Promise<RunResult> {
    try {
      // No request signal, deliberately: this memo is shared by every later
      // request in the process, so one cancellation must not poison binary
      // verification for all of them.
      return await runCli(bin, ["--version"], timeoutMs, opts.locale, undefined);
    } catch (error) {
      if (error instanceof HwpCliError) throw error;
      // `not executable` is pinned: packages/react/src/errors.ts
      // substring-matches it for the pre-1.0 fallback classifier. The path
      // and the underlying error text move to `detail`; the phrase stays.
      throw new HwpCliError(
        "unavailable",
        "ahwp binary is not executable (set HWP_EDITOR_BIN or the bin option)",
        undefined,
        detailFor(bin, error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /** Both names absent: the one error that can name the whole search. */
  function noCommandError(): HwpCliError {
    return new HwpCliError(
      "unavailable",
      `ahwp binary not found: neither \`${DEFAULT_COMMAND}\` nor \`${LEGACY_COMMAND}\` is on PATH ` +
        `(install agent-hwp so \`${DEFAULT_COMMAND}\` is on PATH, or set HWP_EDITOR_BIN / the bin option)`,
      undefined,
      detailFor(`${DEFAULT_COMMAND}, ${LEGACY_COMMAND}`),
    );
  }

  // One version verification per resolved binary per process.
  let verifiedVersion: Promise<string> | null = null;
  function ensureVersion(): Promise<string> {
    verifiedVersion ??= (async () => {
      const explicit = explicitBin();
      let bin = explicit ?? DEFAULT_COMMAND;
      let result: RunResult;
      try {
        result = await versionProbe(bin);
      } catch (error) {
        // The 1.x compatibility name covers exactly one cause: the default
        // command is absent from PATH. An `ahwp` that exists and fails its own
        // check is reported as it is - retrying it as `hwp` would hide a
        // broken install behind a second name.
        if (explicit !== undefined || !(error instanceof HwpCliNotFound)) throw error;
        bin = LEGACY_COMMAND;
        try {
          result = await versionProbe(bin);
        } catch (fallbackError) {
          if (fallbackError instanceof HwpCliNotFound) throw noCommandError();
          throw fallbackError;
        }
      }
      // Recorded once a probe came back, before the version and flag checks
      // below rather than after them: those checks report a failure by name,
      // and a later spawn naming the same binary is the honest one. A binary
      // absent from PATH never reaches this line. The explicit chain bypasses
      // it entirely.
      if (explicit === undefined) resolvedDefault = bin;

      if (result.code !== 0) {
        throw new HwpCliError(
          "unavailable",
          `ahwp --version failed (exit ${result.code})`,
          result.stderr,
          detailFor(bin, result.stderr),
        );
      }
      const read = readVersionToken(result.stdout);
      const version = read?.numbers ?? null;
      if (read === null || version === null) {
        throw new HwpCliError(
          "version",
          "cannot parse a semver from the ahwp --version output; install a released agent-hwp, or point HWP_EDITOR_BIN at one, then retry",
          undefined,
          detailFor(bin, result.stdout),
        );
      }
      // The parsed numbers are this engine's own reading, not CLI output, so
      // stating them is what makes a version message actionable.
      if (!versionAtLeast(version, MIN_VERSION)) {
        throw new HwpCliError(
          "version",
          `agent-hwp ${read.token} is too old; >= ${MIN_VERSION.join(".")} required`,
          undefined,
          detailFor(bin),
        );
      }
      if (versionAtLeast(version, MAX_VERSION_EXCLUSIVE)) {
        throw new HwpCliError(
          "version",
          `agent-hwp ${read.token} is newer than this engine supports; ` +
            `< ${MAX_VERSION_EXCLUSIVE.join(".")} required`,
          undefined,
          detailFor(bin),
        );
      }
      // Flag handshake, inside this same memo rather than a second one: it
      // runs once per process for the same reason the version check does, and
      // with the same explicitly `undefined` request signal, so one cancelled
      // request can never poison binary verification for every later one.
      const help = await runCli(bin, ["edit", "--help"], timeoutMs, opts.locale, undefined);
      if (help.code !== 0) {
        throw new HwpCliError(
          "version",
          `ahwp edit --help failed (exit ${help.code}); the edit flag surface cannot be verified`,
          help.stderr,
          detailFor(bin, help.stderr),
        );
      }
      const present = new Set([...help.stdout.matchAll(FLAG_TOKEN)].map((match) => match[1]!));
      const missing = HANDSHAKE_FLAGS.filter((flag) => !present.has(flag));
      if (missing.length > 0) {
        throw new HwpCliError(
          "version",
          `agent-hwp ${read.token} does not accept ${missing.join(", ")} on edit; ` +
            "the binary does not match this engine's edit grammar",
          undefined,
          detailFor(bin),
        );
      }
      // The full token (#201): a prerelease suffix must reach capabilities,
      // binaryInfo and the form gate, which reject a 2.0.0 release candidate.
      // The MIN/MAX checks above stay numeric.
      return read.token;
    })();
    return verifiedVersion;
  }

  /**
   * Per-call private workspace; removed on every path including failure.
   *
   * The removal is ordered strictly after child exit, and stays so only
   * because `runCli` settles from the execFile callback alone (SEC-09). A
   * racing timer that settled the promise early would run this `finally`
   * while the child still held the directory.
   */
  async function withWorkDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(path.join(opts.workRoot ?? tmpdir(), "hwp-editor-"));
    try {
      return await fn(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function stage(dir: string, document: DocumentHandle): Promise<string> {
    const file = path.join(dir, `in${sniffExtension(document)}`);
    await writeFile(file, document.data, { mode: 0o600 });
    return file;
  }

  /**
   * The one render body behind `render` and `renderDiagnostics`: the same
   * argv, the same page decoding, the same SVG->PNG retry. The report is read
   * either way because the page numbering needs it; only `renderDiagnostics`
   * returns it, so a request without diagnostics is unchanged on the wire.
   */
  async function renderPageImages(
    document: DocumentHandle,
    options: RenderOptions,
    call: CliCallOptions | undefined,
  ): Promise<{ pages: PageImage[]; report: unknown | null }> {
    await ensureVersion();
    const bin = resolveBin();
    const requested = options.format ?? "svg";
    const dpi = options.dpi ?? 96;
    if (!Number.isFinite(dpi) || dpi < 36 || dpi > 600) {
      throw new HwpCliError("bad_request", `dpi must be within 36..=600; got ${options.dpi}`);
    }
    const pages = options.pages ?? "all";
    if (pages !== "all" && !/^\d+(-\d+)?$/.test(pages)) {
      throw new HwpCliError("bad_request", `invalid page range: ${pages}`);
    }
    return withWorkDir(async (dir) => {
      const input = await stage(dir, document);
      // Reassigned by each attempt, so a PNG retry reports the report that
      // matches the pages it returns rather than the SVG attempt's.
      let report: unknown | null = null;
      const attempt = async (format: PageImageFormat): Promise<PageImage[]> => {
        const outBase = path.join(dir, `page.${format}`);
        const reportPath = path.join(dir, "render-report.json");
        const layoutPath = path.join(dir, "render-layout.json");
        // A PNG retry must not reuse a partial SVG attempt's geometry, nor its
        // report: the report returned is the one written beside the pages
        // returned, and neither attempt may read the other's file.
        await rm(layoutPath, { force: true });
        await rm(reportPath, { force: true });
        await runCliOk(bin, [
          "render", input, "-o", outBase,
          "--format", format, "--pages", pages, "--dpi", String(dpi),
          "--report", reportPath, "--layout-json", layoutPath,
        ], timeoutMs, opts.locale, call?.signal);
        // Multi-page renders land as page-<n>.<ext>; a single selected page
        // keeps the exact -o name, so its number comes from the request.
        // The report's selected_pages pins numbers only for the rest.
        const filePattern = new RegExp(`^page-(\\d+)\\.${format}$`);
        const files = (await readdir(dir))
          .filter((f) => f === `page.${format}` || filePattern.test(f))
          .sort((a, b) => {
            const na = Number(filePattern.exec(a)?.[1] ?? 0);
            const nb = Number(filePattern.exec(b)?.[1] ?? 0);
            return na - nb;
          });
        report = await readRenderReport(reportPath);
        const selectedPages = report === null ? undefined : (report as { selected_pages?: unknown }).selected_pages;
        const selected = Array.isArray(selectedPages)
          ? selectedPages.filter((n): n is number => typeof n === "number")
          : null;
        const layouts = await readRenderLayouts(layoutPath);
        const images: PageImage[] = [];
        for (let i = 0; i < files.length; i++) {
          const file = files[i]!;
          const data = new Uint8Array(await readFile(path.join(dir, file)));
          const suffix = file.match(/^page-(\d+)\./);
          // A numbered file carries its own page. An unnumbered one belongs to
          // the page the request selected, read before the report on purpose:
          // `renderDiagnosticsFrom` compares the report against these numbers,
          // so a number taken from the report would leave it checking the
          // report against itself.
          const page =
            suffix !== null
              ? Number(suffix[1])
              : (unnumberedOutputPage(options.pages) ?? selected?.[i] ?? i + 1);
          const size =
            format === "png"
              ? pngSize(data)
              : format === "svg"
                ? svgSize(Buffer.from(data).toString("utf8"))
                : format === "jpeg"
                  ? jpegSize(data)
                  : webpSize(data);
          // Output whose dimensions cannot be read cannot be trusted, so it
          // is discarded rather than handed to PageCanvas, whose aspectRatio
          // collapses on the zero the old fallback substituted (D-16).
          //
          // This composes with the SVG->PNG retry immediately below: that
          // retry fires on `requested === "svg" && reason === "failed"`, so
          // an SVG dimension failure is retried as PNG before it surfaces
          // while a PNG one surfaces directly. That is D-16 meeting the
          // retry D-15 deliberately kept, not a bug to "fix".
          if (size === null) {
            // The page number identifies it for the client; the staged file
            // name would only tell them where this server keeps its temps.
            throw new HwpCliError(
              "failed",
              `unreadable ${format} page dimensions on page ${page}`,
              undefined,
              detailFor(bin, file),
            );
          }
          images.push({
            page,
            width: size.width,
            height: size.height,
            dpi,
            format,
            data,
            ...pageLayoutFields(layouts, page),
          });
        }
        return images;
      };
      try {
        return { pages: await attempt(requested), report };
      } catch (error) {
        // SVG is the default; fall back to PNG when the renderer refuses.
        if (requested === "svg" && error instanceof HwpCliError && error.reason === "failed") {
          return { pages: await attempt("png"), report };
        }
        throw error;
      }
    });
  }

  const inspections = new Map<string, DocumentInspection>();
  const snapshots = new Map<string, DocumentHandle>();

  async function describe(
    document: DocumentHandle,
    call?: CliCallOptions,
  ): Promise<DocumentInspection> {
    await ensureVersion();
    const bin = resolveBin();
    const key = cacheKey(call?.scope, document.data);
    const cached = inspections.get(key);
    if (cached !== undefined) return cached;
    const signal = call?.signal;
    let infoTimedOut = false;
    const inspection = await withWorkDir(async (dir) => {
      const file = await stage(dir, document);
      const cat = await runCliOk(bin, ["cat", file, "--format", "markdown", "--with-segments", "--segments", "v2"], timeoutMs, opts.locale, signal);
      let envelope: CatEnvelope;
      try { envelope = parseCatEnvelope(cat.stdout); }
      catch (cause) {
        // The JSON on this path came out of the hwp binary, so the remedy names
        // hwp-cli and its accepted version. The shared parser can only say
        // "upgrade the host adapter", which is the right advice for a projected
        // envelope and wrong here.
        const problem = cause instanceof Error && cause.message.startsWith("segments envelope:")
          ? cause.message.slice("segments envelope: ".length).split("; ")[0]!
          : "invalid segment JSON";
        const message = `ahwp cat returned segment data this client cannot read (${problem}); check ahwp --version and use agent-hwp ${MIN_VERSION.join(".")} or newer below ${MAX_VERSION_EXCLUSIVE.join(".")}, then reload.`;
        const failure = new HwpCliError("failed", message);
        failure.cause = cause;
        throw failure;
      }
      // Best-effort extras: a document that cats fine but fails fields should
      // still read; the extras inform editing UI, not the wire contract.
      const [fields, bookmarks, slots, info] = await Promise.all([
        tryJson(bin, ["fields", file, "--json"], timeoutMs, opts.locale, signal),
        tryJson(bin, ["bookmarks", file, "--json"], timeoutMs, opts.locale, signal),
        tryJson(bin, ["slots", file, "--json"], timeoutMs, opts.locale, signal),
        // `--body-stats` is what makes info walk the body and publish
        // `body.tables`, the count the table-index guard reads (#97). The flag
        // is opt-in upstream because plain info still answers for a document
        // whose body does not parse, so a failed stats call falls back to the
        // plain probe: the read keeps every field it had, and only the count is
        // missing.
        //
        // Every read shares one deadline across both probes (#130): the
        // fallback gets only the time the stats call left, and none at all
        // once it is spent, so a read never waits two timeouts. An inspection
        // whose info came back empty for want of time says nothing about the
        // document, so it is not cached (infoTimedOut): a timed-out stats or
        // fallback probe, or a fallback skipped for lack of time. A definitive
        // failure (non-zero exit, bad JSON) would fail the same way next time
        // and is cached as before.
        (async () => {
          const deadline = Date.now() + timeoutMs;
          const probe = async (args: string[], budget: number): Promise<unknown> => {
            try {
              const result = await runCliOk(bin, args, budget, opts.locale, signal);
              return JSON.parse(result.stdout) as unknown;
            } catch (error) {
              if (error instanceof HwpCliError && error.reason === "cancelled") throw error;
              if (error instanceof HwpCliError && error.reason === "timeout") infoTimedOut = true;
              return null;
            }
          };
          const stats = await probe(["info", file, "--json", "--body-stats"], timeoutMs);
          if (stats !== null) return stats;
          // A caller that left while the stats probe was being killed is gone:
          // answer as cancelled, as the probe itself would have.
          if (signal?.aborted === true) throw new HwpCliError("cancelled", "ahwp info was cancelled by the caller");
          const left = deadline - Date.now();
          if (left <= 0) { infoTimedOut = true; return null; }
          return probe(["info", file, "--json"], left);
        })(),
      ]);
      const bodyTables = bodyTableCount(info);
      return {
        envelope: bodyTables === undefined ? envelope : { ...envelope, bodyTables },
        fields,
        bookmarks,
        slots,
        info,
        capabilities: documentEditability(info),
      } satisfies DocumentInspection;
    });
    if (!infoTimedOut && inspections.size >= 64) {
      const oldest = inspections.keys().next().value;
      if (oldest !== undefined) inspections.delete(oldest);
    }
    // An info probe that ran out of time leaves the inspection info-less for
    // a reason the next read may not share (no count, and an editability read
    // from nothing), so that read probes again (#130).
    if (infoTimedOut) return inspection;
    inspections.set(key, inspection);
    return inspection;
  }

  /**
   * The only place a document the engine wrote is read back, so one limit covers every method (#225).
   * The size is of the file read next: the engine has exited and the private work directory has no other writer.
   */
  async function readOutput(file: string): Promise<Uint8Array> {
    const { size } = await stat(file);
    if (size === 0) {
      throw new HwpCliError("failed", "the engine wrote an empty document; check the input and the engine version (ahwp --version), and retry");
    }
    if (size > maxDocumentBytes) {
      throw new HwpCliError("failed", `the engine wrote a document of ${size} bytes, over the ${maxDocumentBytes} byte limit; use a smaller document, or raise maxDocumentBytes on the host, and retry`);
    }
    return new Uint8Array(await readFile(file));
  }

  const templateCommands = createTemplateCommands({
    version: ensureVersion, work: withWorkDir, stage, readOutput,
    async run(args, call) {
      const command = args[0] ?? "template";
      const failureMessage = (stderr: string): string => {
        if (command === "paper") {
          return `ahwp paper inspect could not read the roles of this document for the venue lint: ${engineCause(stderr) ?? "no engine cause"}. Check that it opens with ahwp info, then retry with agent-hwp ${PAPER_BUILD_MIN_VERSION}.`;
        }
        if (args.includes("--venue")) {
          return `ahwp lint could not check this document against the venue profile: ${engineCause(stderr) ?? "no engine cause"}. Open a document that paper build wrote, correct the profile, then retry with agent-hwp ${PAPER_BUILD_MIN_VERSION}.`;
        }
        if (command === "slots" || command === "fields") {
          return `ahwp ${command} could not inspect this document with agent-hwp 1.4.0; check that it opens with ahwp info, then retry.`;
        }
        if (command === "fill") {
          return "ahwp fill could not fill this document; check the form values and open an HWPX template with agent-hwp 1.4.0, then retry.";
        }
        if (command === "template") {
          return "ahwp template could not create this document; check the self-contained TemplateSpec and its values, then retry with agent-hwp 1.4.0.";
        }
        if (command === "edit") {
          return "ahwp edit could not set the named fields; check that the field names exist and the document is editable, then retry.";
        }
        if (command === "new" && args[1] === "--list-templates") {
          return "ahwp new --list-templates could not list embedded templates; check ahwp --version and use agent-hwp 1.4.0, then retry.";
        }
        if (command === "new") {
          return "ahwp new could not create the embedded template; choose an id from ahwp new --list-templates, then retry.";
        }
        return "ahwp lint could not inspect this document with agent-hwp 1.4.0; check that it opens with ahwp info, then retry.";
      };
      // An exit 1 from `lint` is NOT a success. `lint::run` returns an anyhow
      // `Result` and exits 1 only on that `Err` (an unreadable document; the
      // 16 MiB cap it also enforces sits on the `-` stdin feeder, and this
      // engine always stages a file), while findings move the code only under
      // `--strict`, which this engine never passes. `lint.rs` is byte-identical
      // at every tag v0.20.0..v1.6.1. Tolerating the exit handed `parse` empty
      // stdout, so an unreadable document reached the host as "hwp lint
      // returned invalid JSON" with an upgrade as its next step.
      //
      // Resolved through the version memo, which is where a default name is
      // chosen: a bare `resolveBin()` returns `ahwp` until that memo records
      // the choice, so on a host with only the 1.x compatibility name it would
      // spawn a command that is not there. Every template method awaits
      // `requireVersion` first, so the memo has already settled here; going
      // through `binPath()` keeps that ordering a property of this site rather
      // than of its callers.
      const bin = await binPath();
      const result = await runCliOk(bin, args, timeoutMs, opts.locale, call?.signal).catch(error => {
        try { return rethrowProtected(error); }
        catch (failure) {
          if (failure instanceof HwpCliError && failure.reason === "failed") {
            throw new HwpCliError("failed", failureMessage(failure.stderr ?? ""), failure.stderr, failure.detail);
          }
          throw failure;
        }
      });
      return result.stdout;
    },
  });
  const paperCommands = createPaperCommands({
    version: ensureVersion, work: withWorkDir, stage, readOutput,
    async run(args, call) {
      const result = await runCliOk(await binPath(), args, timeoutMs, opts.locale, call?.signal).catch(error => {
        try { return rethrowProtected(error); }
        catch (failure) {
          if (failure instanceof HwpCliError && failure.reason === "failed") {
            if (args[1] === "build") {
              const cause = engineCause(failure.stderr ?? "");
              const message = cause === undefined
                ? `ahwp paper build failed without an engine cause; correct the manuscript, template or map, then retry with agent-hwp ${PAPER_BUILD_MIN_VERSION}.`
                : `ahwp paper build failed: ${cause}. Correct the manuscript or refresh the map from the current template, then retry with agent-hwp ${PAPER_BUILD_MIN_VERSION}.`;
              throw new HwpCliError("failed", message, failure.stderr, failure.detail);
            }
            throw new HwpCliError("failed", "ahwp paper inspect could not inspect this template; check that it opens with ahwp info, then retry with agent-hwp 2.5.0.", failure.stderr, failure.detail);
          }
          throw failure;
        }
      });
      return result.stdout;
    },
    async runDetailed(args, call) {
      return runCli(await binPath(), args, timeoutMs, opts.locale, call?.signal);
    },
  });
  const formCommands = createFormCommands({
    version: ensureVersion, work: withWorkDir, stage, readOutput,
    async run(args, call) {
      return (await runCliOk(await binPath(), args, timeoutMs, opts.locale, call?.signal)).stdout;
    },
  });
  const engine: CliEngine = {
    ...templateCommands,
    ...paperCommands,
    ...formCommands,
    async read(document, call) {
      return (await describe(document, call)).envelope;
    },

    async styles(document, call) {
      const version = await ensureVersion();
      if (!stylesVersionSupported(version)) {
        // The floor is checked before the spawn, not after: an older binary
        // has no `styles` subcommand, and its exit-2 "unrecognized subcommand"
        // is a worse answer than naming the version this engine needs.
        throw new HwpCliError(
          "version",
          `agent-hwp ${version} has no styles command; >= 1.4.0 required for named styles`,
        );
      }
      const bin = resolveBin();
      return withWorkDir(async (dir) => {
        const file = await stage(dir, document);
        const result = await runCliOk(bin, ["styles", file, "--format", "json"], timeoutMs, opts.locale, call?.signal);
        try {
          return parseStyleTable(result.stdout);
        } catch (cause) {
          // Same reasoning as `cat`'s envelope rewrite: this JSON came out of
          // the hwp binary, so the remedy names hwp-cli rather than "upgrade
          // the host adapter".
          const problem = cause instanceof Error && cause.message.startsWith("Invalid styles-v1 table: ")
            ? cause.message.slice("Invalid styles-v1 table: ".length).split("; ")[0]!
            : "invalid style JSON";
          const failure = new HwpCliError(
            "failed",
            `ahwp styles returned a style table this client cannot read (${problem}); check ahwp --version and use agent-hwp 1.4.0 or newer, then retry.`,
          );
          failure.cause = cause;
          throw failure;
        }
      });
    },

    describe,

    async render(document, options = {}, call) {
      return (await renderPageImages(document, options, call)).pages;
    },

    async renderDiagnostics(document, options = {}, call): Promise<RenderDiagnostics> {
      const { pages, report } = await renderPageImages(document, options, call);
      // A host that wrote no readable report is refused by name here, not
      // reported as an absent one: the binary did write a file, so the remedy
      // is the artifact this adapter reads, not the host's version.
      if (report === null) {
        throw new HwpCliError(
          "failed",
          `ahwp render wrote no readable render report; ${RENDER_DIAGNOSTICS_NEXT_STEP}`,
        );
      }
      // The same rule the host transports apply: a report is this render's
      // diagnostics only if it describes the pages returned beside it, so a
      // stale or partial one is refused rather than published as theirs.
      try {
        return renderDiagnosticsFrom(pages, { version: 1, report });
      } catch (error) {
        if (error instanceof HwpEngineError) throw new HwpCliError("failed", error.message);
        throw error;
      }
    },

    async edit(document, ops: EditOp[], options: EditOptions = {}, call?: CliCallOptions) {
      if (!Array.isArray(ops)) {
        throw new HwpCliError("bad_request", "ops must be an array of edit operations");
      }
      let stagedOps = ops;
      // Upload mode is `assets?.length`, as the Tauri client and the HTTP
      // route read it: an empty list is no uploads, so a local insert-image
      // path still works (#58 item 6).
      const uploads = options.assets !== undefined && options.assets.length > 0 ? options.assets : undefined;
      let hostVersion: string | undefined;
      if (uploads !== undefined) {
        try {
          validateImageAssets(uploads);
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : "invalid image assets";
          throw new HwpCliError("bad_request", reason);
        }
        if (ops.some(op => op?.kind === "seal")) {
          throw new HwpCliError("bad_request", "seal cannot be combined with uploaded assets; run seal without uploaded assets through a local host");
        }
        const mismatch = imageAssetsMismatch(ops, uploads);
        switch (mismatch) {
          case null:
            break;
          // Split as the HTTP route splits it (#58 item 31): an op naming an
          // image nobody uploaded and an upload no op references are two
          // different mistakes, and one sentence for both left the second
          // case telling the caller to upload files it had already uploaded.
          // Which one it is decided once, in core (#105 item 3).
          case "op_without_upload":
            throw new HwpCliError("bad_request", "insert-image paths must name exactly the uploaded assets; attach the PNG/JPEG file for each named path, then retry");
          case "upload_without_op":
            throw new HwpCliError("bad_request", "an uploaded image is not referenced by any insert-image op; remove the unreferenced upload, or add the insert-image op that uses it, then retry");
          default: {
            // Exhaustive on purpose: a new mismatch direction has to say which
            // refusal it becomes, because falling through here would let it
            // past the check with no sentence at all.
            const unhandled: never = mismatch;
            throw new HwpCliError("bad_request", `imageAssetsMismatch: unhandled mismatch ${JSON.stringify(unhandled)}`);
          }
        }
        // The floor below is THIS server's, not a capability the binary lacks:
        // the engine could insert an image from v0.20.0 on, and 1.4.0 is the
        // version this editor's upload path was verified against (#58 item 9),
        // which is also why `capabilities()` withholds `imageAssets` there. A
        // direct engine call never reads capabilities, so the refusal belongs
        // where the upload runs, as styles and the template methods do. Last in
        // this block, which is the order the route uses: a payload mistake is
        // the caller's whatever the binary is.
        hostVersion = await ensureVersion();
        if (!imageAssetsVersionSupported(hostVersion)) {
          throw new HwpCliError(
            "version",
            `this server accepts uploaded images only with agent-hwp 1.4.0 or newer (agent-hwp ${hostVersion} found); upgrade agent-hwp, then retry the edit`,
          );
        }
      }
      // One version for the whole call, awaited at the last moment that keeps
      // the seal refusal above ahead of any spawn.
      hostVersion ??= await ensureVersion();
      const bin = resolveBin();
      const ext = sniffExtension(document);
      // The preset switch is ONE batch, not two calls. `--style-tables` and
      // `--ops` are mutually exclusive, and the flag path has a second trap:
      // the engine pushes the flag to "unapplied" and aborts the whole edit
      // when the document has no multi-column table (measured on ahwp 1.6.1,
      // `style_tables: no styleable table`), which would take the body-style
      // update down with it. As the edit-ops-v1 `style_tables` op it shares
      // the batch atomically, and `--allow-partial` lets the rest of the batch
      // publish while the report says what the preset could not style.
      const presets = ops.filter((op) => op?.kind === "style-tables").length;
      if (presets > 0 && !stylesVersionSupported(hostVersion)) {
        throw new HwpCliError("version", `agent-hwp ${hostVersion} has no style_tables op; >= 1.4.0 required for preset style tables`);
      }
      // The two flags a preset batch owes are decided by the shared rule, not
      // here: core's `presetBatchOptions` is what the HTTP and Tauri clients
      // obey, so this engine cannot drift out of step with them.
      const effective = presetBatchOptions(ops, options);
      const wantsReport = effective.report === true;
      const editVersion = hostVersion;
      const wantsRefusalReport = refusalCodesSupported(editVersion);
      const allowPartial = effective.allowPartial === true;
      const edited = await withWorkDir(async (dir) => {
        const input = await stage(dir, document);
        if (uploads !== undefined) {
          const rewritten = new Map<string, string>();
          for (let i = 0; i < uploads.length; i++) {
            const asset = uploads[i]!;
            const suffix = asset.name.toLowerCase().endsWith(".png") ? ".png" : ".jpg";
            const stagedName = `asset-${i}${suffix}`;
            await writeFile(path.join(dir, stagedName), asset.data, { mode: 0o600 });
            rewritten.set(asset.name, path.join(dir, stagedName));
          }
          stagedOps = ops.map((op) => op?.kind === "insert-image" ? { ...op, path: rewritten.get(op.path)! } : op);
        }
        // Pre-flight: refuse a protected document before spawning `hwp edit`.
        // Reuse the cached inspection when the normal read-then-edit path has
        // already warmed it (routes.ts describes the same pre-edit bytes); on
        // a miss spawn `info` alone, never describe() — that costs five
        // parallel spawns and `info` is the only one this check reads.
        // compose() has no input DocumentHandle to inspect (its signature is
        // (spec, name)), so the pre-flight has no subject there; the stderr
        // backstop below covers it.
        const cached = inspections.get(cacheKey(call?.scope, document.data))?.capabilities;
        const capabilities =
          cached ?? documentEditability(await tryJson(bin, ["info", input, "--json"], timeoutMs, opts.locale, call?.signal));
        if (!capabilities.editable) {
          throw new HwpCliError(
            "protected",
            // The inspection's own reason names the kind and the next step;
            // the fallback names neither command nor kind, since this path
            // reads `info` rather than the command that would be refused.
            capabilities.reason ?? `protected document; ${PROTECTED_NEXT_STEP}`,
          );
        }
        const output = path.join(dir, `out${ext}`);
        // The typed ops channel: op values cross as edit-ops-v1 JSON data,
        // so a `find`/`value` containing `=>`, `=` or `:` is kept verbatim
        // instead of being parsed as a CLI separator. hwp-cli validates the
        // file against the published schema before applying anything.
        //
        // Every op goes through this one file, presets included: the
        // `style_tables` op is how a preset shares a batch with the style ops.
        const opsPath = path.join(dir, "ops.json");
        let encodedOps: string;
        try { encodedOps = opsToJson(stagedOps); }
        catch (cause) {
          if (cause instanceof HwpEngineError && cause.code === "bad_request") {
            const error = new HwpCliError("bad_request", cause.message);
            error.cause = cause;
            throw error;
          }
          throw cause;
        }
        await writeFile(opsPath, encodedOps, { mode: 0o600 });
        const args = ["edit", input, "-o", output, "--ops", opsPath];
        if (options.verify !== false) args.push("--verify");
        if (allowPartial) args.push("--allow-partial");
        // `--report` takes a path on `edit` (unlike compose's bare flag), and
        // only this file names the segment ids an op created. Read before the
        // work dir is removed; a truncated or absent file stays absent rather
        // than becoming empty ids the caller could act on.
        const reportPath = path.join(dir, "edit-report.json");
        if (wantsReport || wantsRefusalReport) args.push("--report", reportPath);
        const invocation = runCliOk(bin, args, timeoutMs, opts.locale, call?.signal);
        if (wantsRefusalReport) {
          await invocation.catch(error => rethrowReportedEditFailure(error, reportPath, document.name, editVersion, dir, ops, uploads !== undefined));
        } else {
          await invocation.catch(error => rethrowLegacyEditFailure(error, editVersion, dir, ops, uploads !== undefined));
        }
        const data = await readOutput(output);
        if (!wantsReport) return { name: document.name, data };
        let report: EditReport | undefined;
        try {
          // The report's `output` is the `-o` path this engine wrote, inside the
          // work dir. A caller has no business seeing where the document was
          // staged (the same rule `runCliOk` enforces on stderr), so the
          // caller's own name replaces it before the report leaves here.
          report = sanitizeEditReport(
            parseEditReport(JSON.parse(await readFile(reportPath, "utf8"))),
            document.name, dir,
          );
        } catch {
          // A host that answers without a readable report is a host whose ids
          // are unknown, not a failed edit: the document itself was published.
          report = undefined;
        }
        if (presets > 0) rethrowPartialPresetBatch(report);
        return { name: document.name, data, ...(report === undefined ? {} : { report }) };
      });
      // Pre-edit snapshot keyed by the edited hash SALTED WITH THIS CALL'S
      // SCOPE: undo(edited, same scope) -> original, and no other scope.
      snapshots.set(cacheKey(call?.scope, edited.data), { name: document.name, data: document.data });
      if (snapshots.size > 256) {
        const oldest = snapshots.keys().next().value;
        if (oldest !== undefined) snapshots.delete(oldest);
      }
      return edited;
    },

    undo(document, call) {
      // Salts identically to the `edit` write above; any divergence here makes
      // every scoped snapshot unreachable rather than merely mis-scoped.
      const key = cacheKey(call?.scope, document.data);
      const snapshot = snapshots.get(key) ?? null;
      if (snapshot !== null) snapshots.delete(key);
      return snapshot;
    },

    async compose(
      spec: DocumentSpecV2,
      name: string,
      third?: ComposeOptions | CliCallOptions,
      call?: CliCallOptions,
    ) {
      const version = await ensureVersion();
      const bin = resolveBin();
      const outName = safeOutputName(name, ".hwpx");
      // Read before anything else looks at `third`: a signal passed where
      // compose used to take call options must abort this run, not be
      // discarded as an unknown field of the compose options.
      const legacy = call === undefined ? composeCallOptions(third) : undefined;
      const callOptions = call ?? legacy;
      const options = (legacy === undefined ? third : undefined) as ComposeOptions | undefined;
      const assets = options?.assets ?? [];
      // Paired before the host is asked anything, and before the version
      // floor: a caller's own mistake is answered by name, not by a version.
      // No assets is the old call exactly, so it is never gated. The output
      // name is reserved here because it is written into the same directory.
      const placements = assets.length === 0 ? [] : composeAssetPlacements(spec, assets, { outputName: outName });
      if (placements.length > 0 && !composeAssetsVersionSupported(version)) {
        throw new HwpCliError(
          "unavailable",
          `agent-hwp ${version} cannot compose uploaded image assets; agent-hwp ${COMPOSE_ASSETS_MIN_VERSION} or newer is required, or compose without uploaded assets, then retry.`,
        );
      }
      return withWorkDir(async (dir) => {
        const specPath = path.join(dir, "spec.json");
        // Each image is written at the exact relative path the spec names, so
        // a nested reference ("assets/photo.png") resolves from the spec's own
        // directory and the engine never reads outside this private dir. The
        // tree is removed on success, error and abort by `withWorkDir`.
        for (const placement of placements) {
          const target = path.join(dir, placement.path);
          await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
          await writeFile(target, placement.asset.data, { mode: 0o600 });
        }
        await writeFile(specPath, JSON.stringify(spec), { mode: 0o600 });
        const outPath = path.join(dir, outName);
        const result = await runCliOk(
          bin,
          ["compose", specPath, "-o", outPath, "--report"],
          timeoutMs,
          opts.locale,
          callOptions?.signal,
        ).catch(rethrowProtected);
        let report: unknown;
        try {
          report = JSON.parse(result.stdout) as unknown;
        } catch {
          report = undefined;
        }
        const data = await readOutput(outPath);
        const composeResult: ComposeResult = { document: { name: outName, data } };
        if (report !== undefined) composeResult.report = report;
        return composeResult;
      });
    },

    async validate(document, call) {
      await ensureVersion();
      const bin = resolveBin();
      return withWorkDir(async (dir) => {
        const file = await stage(dir, document);
        // Exit 1 means "invalid" and still prints the JSON report.
        const result = await runCli(bin, ["validate", file, "--json"], timeoutMs, opts.locale, call?.signal);
        let parsed: { valid?: unknown; errors?: unknown };
        try {
          parsed = JSON.parse(result.stdout) as { valid?: unknown; errors?: unknown };
        } catch {
          // "no JSON report" is what distinguishes this from a plain non-zero
          // validate exit, which is a legitimate "invalid document" result.
          throw new HwpCliError(
            "failed",
            `ahwp validate failed (exit ${result.code}): no JSON report`,
            result.stderr,
            detailFor(bin, result.stderr.trim() || result.stdout.trim()),
          );
        }
        const rawErrors = Array.isArray(parsed.errors) ? parsed.errors : [];
        const errors: ValidationError[] = rawErrors.map((entry) =>
          typeof entry === "string"
            ? { code: "invalid", message: entry }
            : { code: "invalid", message: JSON.stringify(entry) },
        );
        const report: ValidationReport = { valid: parsed.valid === true, errors };
        return report;
      });
    },

    async capabilities(): Promise<Capabilities> {
      const version = await ensureVersion();
      const exportFormats = supportedExportFormats(EXPORT_FORMATS, version);
      const paperFeatures = supportedPaperFeatures(PAPER_FEATURES, version);
      return {
        version,
        editable: true,
        ...(formBindingSupported(version) ? { formBindings: "v1" as const } : {}),
        editOps: "v1",
        // Its own gate, not `templateMethods`': the two command families share
        // the 1.4.0 floor today, but a host can carry one and not the other.
        ...(stylesVersionSupported(version) ? { styles: "v1" as const } : {}),
        formats: ["hwp", "hwpx"],
        templateMethods: templateVersionSupported(version) ? [...TEMPLATE_METHODS] : [],
        paperMethods: PAPER_METHODS.filter(method => method === "inspect"
          ? paperVersionSupported(version)
          : method === "build"
            ? paperBuildVersionSupported(version)
            : paperAnonymizeVersionSupported(version)),
        // Gated like templateMethods (#58 item 9): the upload grammar was
        // verified against 1.4.0 only, so an older host must not advertise it.
        ...(imageAssetsVersionSupported(version) ? { imageAssets: "v1" as const } : {}),
        ...(paperBuildVersionSupported(version) ? { paperImages: "v1" as const } : {}),
        // Its own floors, not `paperImages`': the paper build takes images in
        // one request while compose stages them beside the spec, and an
        // editor must be able to disable only the path its host lacks.
        ...(composeAssetsVersionSupported(version) ? { composeAssets: "v1" as const } : {}),
        ...(renderDiagnosticsVersionSupported(version) ? { renderDiagnostics: "v1" as const } : {}),
        ...(paperFeatures.length > 0 ? { paperFeatures } : {}),
        ...(exportFormats.length > 0 ? { exportFormats } : {}),
      };
    },

    async binaryInfo() {
      // The version first: it decides the command name, which the same object
      // then reports, so the two cannot disagree inside one response.
      const version = await ensureVersion();
      return { bin: resolveBin(), version };
    },
  };

  return engine;
}
