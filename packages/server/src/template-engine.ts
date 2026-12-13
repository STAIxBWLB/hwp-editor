import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  TEMPLATE_MIN_VERSION, templateVersionSupported,
  PAPER_MIN_VERSION, paperVersionSupported, parsePaperMap,
  PAPER_BUILD_MIN_VERSION, paperBuildVersionSupported, parsePaperBuildReport,
  PAPER_ANONYMIZE_MIN_VERSION, paperAnonymizeVersionSupported, parseAnonymizeReport, normalizePaperNames, sniffDocumentFormat,
  EXPORT_MIN_VERSION, exportBytesMatch, isExportFormat, supportedExportFormats,
  engineErrorReason, withoutPaths,
  MAX_PAPER_IMAGES, paperImageReferences, validateImageAssets,
  bibliographyExtension, validateBibliography, lintOptions,
  parseFillReport, parseLintReport, parseTemplateReport, parseTemplateInputs, reportSchemaVersion, reportArray, reportCount, reportObject, reportString,
  opsToJson,
  type ComposeResult, type DocumentHandle, type EmbeddedTemplate, type FillResult,
  type ExportFormat, type ExportResult,
  type PaperMapV1,
  type PaperBuildRequest, type PaperBuildResult,
  type PaperAnonymizeRequest, type PaperAnonymizeResult,
  type LintProfile, type LintReport, type VenueLint, type TemplateInputs, type TemplateSpecV1, type TemplateDataV1,
} from "@hwp-editor/core";
import { HwpCliError, type CliCallOptions } from "./cli-engine.js";

interface Dependencies {
  version(): Promise<string>;
  work<T>(fn: (dir: string) => Promise<T>): Promise<T>;
  stage(dir: string, document: DocumentHandle): Promise<string>;
  /** Reads a document the engine wrote; refuses one over the host limit. */
  readOutput(file: string): Promise<Uint8Array>;
  run(args: string[], call?: CliCallOptions): Promise<string>;
}

interface PaperDependencies extends Dependencies {
  runDetailed(args: string[], call?: CliCallOptions): Promise<{ stdout: string; stderr: string; code: number }>;
}

async function inspectMap(deps: Dependencies, input: string, call?: CliCallOptions): Promise<PaperMapV1> {
  const stdout = await deps.run(["paper", "inspect", input, "--json"], call);
  try {
    return parsePaperMap(JSON.parse(stdout));
  } catch (error) {
    throw new HwpCliError("failed", error instanceof SyntaxError
      ? `ahwp paper inspect returned invalid JSON; check ahwp --version, use agent-hwp ${PAPER_MIN_VERSION} or newer, and retry.`
      : error instanceof Error ? error.message : `Invalid paper map; upgrade to agent-hwp ${PAPER_MIN_VERSION} and retry.`);
  }
}

function bad(message: string): never {
  throw new HwpCliError("bad_request", message);
}

/**
 * Every image a paper build opens must be one the caller uploaded. A path,
 * a URL or HTML image syntax is refused here, before the engine can read a host
 * file; `--root` on the build keeps the engine to the same directory.
 */
export function assertPaperBuildImages({ manuscript, assets = [] }: Pick<PaperBuildRequest, "manuscript" | "assets">): void {
  validateImageAssets(assets, MAX_PAPER_IMAGES);
  const { names, unsupported } = paperImageReferences(manuscript);
  if (unsupported) bad("The manuscript has an image reference this build cannot use; write each image as ![caption](name.png) with the name of an uploaded PNG or JPEG image, and retry.");
  const uploaded = new Set(assets.map(asset => asset.name));
  const missing = names.filter(name => !uploaded.has(name));
  if (missing.length > 0) bad(`The manuscript names images that were not uploaded: ${missing.join(", ")}. Attach them or remove the references, and retry.`);
  const unused = assets.filter(asset => !names.includes(asset.name)).map(asset => asset.name);
  if (unused.length > 0) bad(`The manuscript does not use these uploaded images: ${unused.join(", ")}. Remove them or add a reference, and retry.`);
  // A case-insensitive file system would keep one staged file for both names.
  if (new Set(assets.map(asset => asset.name.toLowerCase())).size !== assets.length) bad("Two uploaded images have names that differ only in letter case; rename one and retry.");
}
/**
 * Parse a template-family command's JSON output. `command` is the hwp
 * subcommand that produced it (slots, fields, fill, template, lint), so an
 * invalid-JSON failure names the command that actually returned bad output.
 */
function parse<T>(command: string, stdout: string, parser: (raw: unknown) => T): T {
  try { return parser(JSON.parse(stdout)); }
  catch (error) {
    throw new HwpCliError("failed", error instanceof SyntaxError
      ? `ahwp ${command} returned invalid JSON; check ahwp --version, use agent-hwp 1.4.0 or newer, and retry.`
      : error instanceof Error ? error.message : "Invalid template report; upgrade agent-hwp and retry.");
  }
}
function outputName(name: string, extension = "hwpx"): string {
  // Caller names cannot name host paths. Template commands create HWPX output.
  const base = path.basename(name).replace(/[^\w.가-힣-]/g, "_") || "document.hwpx";
  return `${base.replace(/\.(?:hwp|hwpx)$/i, "")}.${extension}`;
}
function valuesObject(values: Record<string, string>): void {
  if (typeof values !== "object" || values === null || Array.isArray(values) || Object.values(values).some(value => typeof value !== "string")) {
    bad("Fill values must be an object of strings; enter text values for the template inputs and retry.");
  }
}

function rejectAssetPaths(root: unknown): void {
  const pending: unknown[] = [root];
  const seen = new Set<object>();
  while (pending.length) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);
    if ((value as Record<string, unknown>).type === "image" && Object.hasOwn(value, "path")) bad("Template assets cannot name host files; use self-contained compose data without local asset paths.");
    for (const child of Object.values(value)) pending.push(child);
  }
}

export function createTemplateCommands(deps: Dependencies) {
  async function requireVersion(): Promise<void> {
    if (!templateVersionSupported(await deps.version())) {
      throw new HwpCliError("version", `Template commands require agent-hwp >= ${TEMPLATE_MIN_VERSION}; upgrade HWP_EDITOR_BIN and retry.`);
    }
  }
  async function rawInputs(input: string, call?: CliCallOptions): Promise<TemplateInputs & { fieldCounts: Map<string, number> }> {
    const slots = parse("slots", await deps.run(["slots", input, "--json", "--forms"], call), raw => {
      const value = reportObject(raw, "slots");
      const placeholders = reportArray(value.placeholders, "slots.placeholders").map(entry => {
        const row = reportObject(entry, "placeholder");
        const key = reportString(row.name, "placeholder.name");
        reportCount(row.occurrences, "placeholder.occurrences");
        return { key, label: key, kind: "slot" as const, required: false };
      });
      const forms = reportArray(value.fields, "slots.fields").map(entry => {
        const row = reportObject(entry, "form");
        const key = reportString(row.key, "form.key");
        const label = reportString(row.label, "form.label");
        const source = reportString(row.source, "form.source");
        reportCount(row.occurrences, "form.occurrences");
        if (typeof row.required !== "boolean" || typeof row.confidence !== "number" || !Number.isFinite(row.confidence)) throw new Error("Invalid template report: form.required/confidence; upgrade agent-hwp to 1.4.0 and retry.");
        return { key, label, kind: source === "placeholder" ? "slot" as const : "form" as const, required: row.required };
      });
      const byKey = new Map<string, TemplateInputs["items"][number]>(placeholders.map(item => [item.key, item]));
      for (const item of forms) byKey.set(item.key, item);
      return { items: [...byKey.values()] } as TemplateInputs;
    });
    const fields = parse("fields", await deps.run(["fields", input, "--json"], call), raw => reportArray(raw, "fields").flatMap(entry => {
      const field = reportObject(entry, "fields[]");
      // Hyperlinks and other unnamed fields cannot be set by name.
      if (field.name === null) return [];
      const key = reportString(field.name, "field.name");
      reportString(field.kind, "field.kind");
      reportString(field.ctrl_id, "field.ctrl_id");
      reportString(field.value, "field.value");
      return [{ key, label: key, kind: "field" as const, required: false }];
    }));
    const fieldCounts = new Map<string, number>();
    // Unnamed native fields cannot be targeted by set_field; never offer an
    // ambiguous empty name as a fill input.
    const namedFields = fields.filter(field => field.key !== "");
    for (const field of namedFields) fieldCounts.set(field.key, (fieldCounts.get(field.key) ?? 0) + 1);
    const uniqueFields = [...new Map(namedFields.map(field => [field.key, field])).values()];
    return { items: [...slots.items, ...uniqueFields.filter(field => !slots.items.some(item => item.key === field.key))], fieldCounts };
  }
  return {
    async slots(document: DocumentHandle, call?: CliCallOptions): Promise<TemplateInputs> {
      await requireVersion();
      return deps.work(async dir => parseTemplateInputs({ items: (await rawInputs(await deps.stage(dir, document), call)).items }));
    },
    async fill(document: DocumentHandle, values: Record<string, string>, call?: CliCallOptions): Promise<FillResult> {
      await requireVersion();
      valuesObject(values);
      return deps.work(async dir => {
        const input = await deps.stage(dir, document);
        if (path.extname(input) !== ".hwpx") bad("ahwp fill accepts HWPX input only; open an HWPX template before filling slots.");
        const inputs = await rawInputs(input, call);
        const keys = new Set(inputs.items.map(item => item.key));
        if (Object.keys(values).some(key => !keys.has(key))) bad("Fill contains an unknown input key; refresh the template inputs and retry.");
        const fieldNames = new Set(inputs.fieldCounts.keys());
        const slotValues = Object.fromEntries(Object.entries(values).filter(([key]) => inputs.items.some(item => item.key === key && item.kind !== "field")));
        const fieldOps = Object.entries(values).filter(([key]) => fieldNames.has(key)).map(([name, value]) => ({ kind: "set-field" as const, name, value }));
        let output = input;
        let report: FillResult["report"] = { replaced: 0, counts: {} };
        if (Object.keys(slotValues).length) {
          const data = path.join(dir, "data.json");
          output = path.join(dir, "filled.hwpx");
          await writeFile(data, JSON.stringify(slotValues), { mode: 0o600 });
          report = parse("fill", await deps.run(["fill", input, "-o", output, "--data", data, "--forms", "--json"], call), parseFillReport);
        }
        if (fieldOps.length) {
          const opsFile = path.join(dir, "fields.json");
          const edited = path.join(dir, "fields.hwpx");
          await writeFile(opsFile, opsToJson(fieldOps), { mode: 0o600 });
          await deps.run(["edit", output, "-o", edited, "--ops", opsFile, "--verify"], call);
          output = edited;
          const counts = { ...report.counts };
          let replaced = report.replaced;
          for (const op of fieldOps) {
            const count = inputs.fieldCounts.get(op.name) ?? 0;
            Object.defineProperty(counts, op.name, { value: (Object.hasOwn(counts, op.name) ? counts[op.name]! : 0) + count, enumerable: true, configurable: true, writable: true });
            replaced += count;
          }
          report = { replaced, counts };
        }
        return { document: { name: outputName(document.name), data: await deps.readOutput(output) }, report };
      });
    },
    async template(spec: TemplateSpecV1, data: TemplateDataV1, name: string, call?: CliCallOptions): Promise<ComposeResult> {
      await requireVersion();
      if (typeof spec !== "object" || spec === null || spec.version !== "1.0" || spec.source?.mode !== "compose") {
        bad("Only self-contained compose-mode TemplateSpec v1 is supported; load a spec with source.mode compose instead of a host file reference.");
      }
      if (typeof data !== "object" || data === null || data.version !== "1.0" || typeof data.values !== "object" || data.values === null || Array.isArray(data.values)) bad("TemplateData v1 requires version 1.0 and a values object; supply form values and retry.");
      rejectAssetPaths(spec);
      rejectAssetPaths(data);
      return deps.work(async dir => {
        const specFile = path.join(dir, "template.json"), dataFile = path.join(dir, "data.json");
        const output = path.join(dir, "template.hwpx");
        await writeFile(specFile, JSON.stringify(spec), { mode: 0o600 });
        await writeFile(dataFile, JSON.stringify(data), { mode: 0o600 });
        const report = parse("template", await deps.run(["template", specFile, "--data", dataFile, "-o", output, "--report"], call), parseTemplateReport);
        return { document: { name: outputName(name), data: await deps.readOutput(output) }, report };
      });
    },
    async lint(document: DocumentHandle, options?: LintProfile | VenueLint, call?: CliCallOptions): Promise<LintReport> {
      await requireVersion();
      const { profile = "gongmun", venue, variant, map } = lintOptions(options);
      if (profile !== "gongmun" && profile !== "report") bad("Unknown lint profile; select gongmun or report and retry.");
      if (venue !== undefined && !paperBuildVersionSupported(await deps.version())) {
        throw new HwpCliError("version", `Venue lint requires agent-hwp >= ${PAPER_BUILD_MIN_VERSION}; upgrade HWP_EDITOR_BIN and retry.`);
      }
      return deps.work(async dir => {
        const input = await deps.stage(dir, document);
        const venueArgs: string[] = [];
        if (venue !== undefined && variant !== undefined) {
          const venueFile = path.join(dir, "venue-profile.json");
          const mapFile = path.join(dir, "paper-map.json");
          await writeFile(venueFile, JSON.stringify(venue), { mode: 0o600 });
          // The engine needs the roles of a built document. Inspecting it finds only the roles
          // that the style names show, so a map with the author's own assignments comes first.
          await writeFile(mapFile, map !== undefined ? JSON.stringify(map) : JSON.stringify(await inspectMap(deps, input, call)), { mode: 0o600 });
          venueArgs.push("--venue", venueFile, "--variant", variant, "--map", mapFile);
        }
        return parse("lint", await deps.run(["lint", input, "--json", "--profile", profile, ...venueArgs], call), raw => {
          const value = reportObject(raw, "lint");
          if (value.contract !== "hwp-lint-report-v1") throw new Error("Invalid lint contract; use agent-hwp 1.4.0 and retry.");
          reportSchemaVersion(value.schema_version, "lint.schema_version");
          return parseLintReport(value);
        });
      });
    },
    async listTemplates(call?: CliCallOptions): Promise<EmbeddedTemplate[]> {
      await requireVersion();
      const stdout = await deps.run(["new", "--list-templates"], call);
      const rows = stdout.trim().split(/\r?\n/).map(line => {
        const [id, label, ...rest] = line.split("\t");
        if (id === undefined || !/^[a-z][a-z0-9-]*$/.test(id) || !label || rest.length) throw new HwpCliError("failed", "Invalid embedded-template list; use agent-hwp 1.4.0 and retry.");
        return { id, label };
      });
      return rows;
    },
    async create(templateId: string, name: string, call?: CliCallOptions): Promise<DocumentHandle> {
      await requireVersion();
      if (!(await this.listTemplates(call)).some(item => item.id === templateId)) bad("Unknown embedded template; select an id from listTemplates and retry.");
      return deps.work(async dir => {
        const output = path.join(dir, "new.hwpx");
        await deps.run(["new", "--template", templateId, "-o", output], call);
        return { name: outputName(name), data: await deps.readOutput(output) };
      });
    },
  };
}

function redactNames(text: string, names: readonly string[]): string {
  return names.reduce((safe, name) => name === "" ? safe : safe.split(name).join("[redacted]"), text);
}

/** The engine prints this word in the host's `locale`. */
const WARNING_HEAD = /^ahwp: (?:warning|경고):\s*/u;

/** The engine's own cause with host paths removed: its error line, or else its first line that is not a warning. */
export function engineCause(stderr: string, dir?: string): string | undefined {
  const firstLine = stderr.split(/\r?\n/u).find(line => line.trim() !== "" && !WARNING_HEAD.test(line)) ?? "";
  return engineErrorReason(stderr, dir)
    ?? (firstLine === "" ? undefined : withoutPaths(firstLine, dir).replace(/^ahwp: command failed:\s*/u, "").trim());
}

function anonymizeFailure(result: { stderr: string; stdout: string; code: number }, dir: string, names: readonly string[]): HwpCliError {
  const rawCause = engineCause(result.stderr, dir);
  const cause = rawCause === undefined ? undefined : redactNames(rawCause, names);
  const message = cause === undefined || cause === ""
    ? `ahwp paper anonymize failed without an engine cause; check that the document opens with ahwp info, then retry with agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION}.`
    : `ahwp paper anonymize failed: ${cause}. Check the document and map, remove remaining identifiers in Hancom, then retry with agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION}.`;
  return new HwpCliError("failed", message, redactNames(withoutPaths(result.stderr, dir), names));
}

function parseAnonymizeStdout(stdout: string): ReturnType<typeof parseAnonymizeReport> {
  let raw: unknown;
  try { raw = JSON.parse(stdout); }
  catch {
    throw new HwpCliError("failed", `ahwp paper anonymize returned invalid JSON; check that HWP_EDITOR_BIN uses agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION}, then retry.`);
  }
  try { return parseAnonymizeReport(raw); }
  catch (cause) {
    const problem = cause instanceof Error ? cause.message : `Invalid paper anonymize report; upgrade to agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION} and retry.`;
    throw new HwpCliError("failed", `${problem} Check that HWP_EDITOR_BIN uses agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION}, then retry.`);
  }
}

export function createPaperCommands(deps: PaperDependencies) {
  async function requireVersion(): Promise<void> {
    if (!paperVersionSupported(await deps.version())) {
      throw new HwpCliError("version", `Paper inspection requires agent-hwp >= ${PAPER_MIN_VERSION}; upgrade HWP_EDITOR_BIN and retry.`);
    }
  }

  return {
    async paperInspect(document: DocumentHandle, call?: CliCallOptions): Promise<PaperMapV1> {
      await requireVersion();
      return deps.work(async dir => {
        const input = await deps.stage(dir, document);
        return inspectMap(deps, input, call);
      });
    },
    async paperBuild(request: PaperBuildRequest, call?: CliCallOptions): Promise<PaperBuildResult> {
      if (typeof request.manuscript !== "string") bad("Paper manuscript must be Markdown text; open a .md file and retry.");
      assertPaperBuildImages(request);
      const { bibliography } = request;
      if (bibliography !== undefined) validateBibliography(bibliography);
      if (!paperBuildVersionSupported(await deps.version())) {
        throw new HwpCliError("version", `Paper build requires agent-hwp >= ${PAPER_BUILD_MIN_VERSION}; upgrade HWP_EDITOR_BIN and retry.`);
      }
      if (request.variant !== "review" && request.variant !== "final") bad("Unknown paper build variant; select review or final and retry.");
      if (request.math !== undefined && request.math !== "latex") bad("Unknown paper build math mode; use latex or leave it out, and retry.");
      const map = parsePaperMap(request.map);
      return deps.work(async dir => {
        const template = await deps.stage(dir, request.template);
        const mapFile = path.join(dir, "paper-map.json");
        const manuscriptFile = path.join(dir, "manuscript.md");
        const output = path.join(dir, "paper-build.hwpx");
        await writeFile(mapFile, JSON.stringify(map), { mode: 0o600 });
        await writeFile(manuscriptFile, request.manuscript, { mode: 0o600 });
        // The engine resolves a relative image path from the manuscript's directory.
        for (const asset of request.assets ?? []) await writeFile(path.join(dir, asset.name), asset.data, { mode: 0o600 });
        const bibliographyArgs: string[] = [];
        if (bibliography !== undefined) {
          const file = path.join(dir, `bibliography${bibliographyExtension(bibliography.name)}`);
          await writeFile(file, bibliography.data, { mode: 0o600 });
          bibliographyArgs.push("--bib", file);
        }
        const stdout = await deps.run([
          "paper", "build", "--template", template, "--map", mapFile,
          "--from", manuscriptFile, "-o", output, "--variant", request.variant,
          "--root", dir, ...bibliographyArgs, ...(request.math === undefined ? [] : ["--math", request.math]), "--report",
        ], call);
        const report = (() => {
          try { return parsePaperBuildReport(JSON.parse(stdout)); }
          catch (error) {
            throw new HwpCliError("failed", error instanceof SyntaxError
              ? `ahwp paper build returned invalid JSON; check ahwp --version, use agent-hwp ${PAPER_BUILD_MIN_VERSION} or newer, and retry.`
              : error instanceof Error ? error.message : `Invalid paper build report; upgrade to agent-hwp ${PAPER_BUILD_MIN_VERSION} and retry.`);
          }
        })();
        return { document: await deps.readOutput(output), report };
      });
    },
    async paperAnonymize(request: PaperAnonymizeRequest, call?: CliCallOptions): Promise<PaperAnonymizeResult> {
      if (typeof request.copy !== "boolean") bad("Paper anonymize copy must be true or false; choose scan or save a blind-review copy and retry.");
      const names = normalizePaperNames(request.names);
      const map = request.map === undefined ? undefined : parsePaperMap(request.map);
      if (!paperAnonymizeVersionSupported(await deps.version())) {
        throw new HwpCliError("version", `Paper anonymize requires stable agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION} or newer; upgrade HWP_EDITOR_BIN and retry.`);
      }
      return deps.work(async dir => {
        const input = await deps.stage(dir, request.document);
        const args = ["paper", "anonymize"];
        if (map !== undefined) {
          const mapFile = path.join(dir, "paper-map.json");
          await writeFile(mapFile, JSON.stringify(map), { mode: 0o600 });
          args.push("--map", mapFile);
        }
        if (names.length > 0) {
          const authorsFile = path.join(dir, "authors.md");
          const frontMatter = `---\n${JSON.stringify({ authors: names.map(name => ({ name })) })}\n---\n`;
          await writeFile(authorsFile, frontMatter, { mode: 0o600 });
          args.push("--from", authorsFile);
        }
        let output = "";
        let outputName = "";
        if (request.copy) {
          const format = sniffDocumentFormat(request.document.data);
          if (format === null) bad("Paper anonymize requires a valid HWP or HWPX document; upload a supported document and retry.");
          outputName = `blind-review.${format}`;
          output = path.join(dir, outputName);
          args.push("-o", output);
        }
        args.push("--json", input);

        const result = await deps.runDetailed(args, call);
        if (result.code === 1 && result.stdout.trim() === "") throw anonymizeFailure(result, dir, names);
        if (result.code !== 0 && result.code !== 1) throw anonymizeFailure(result, dir, names);
        const report = parseAnonymizeStdout(result.stdout);
        if ((result.code === 0) !== report.clean) throw anonymizeFailure(result, dir, names);
        if (!request.copy && report.scrubbed !== null) throw anonymizeFailure(result, dir, names);
        if (request.copy && report.clean && report.scrubbed === null) throw anonymizeFailure(result, dir, names);
        if (!request.copy || report.scrubbed === null) return { report, document: null };
        try {
          return { report, document: { name: outputName, data: await deps.readOutput(output) } };
        } catch (error) {
          if (error instanceof HwpCliError) throw error;
          throw new HwpCliError("failed", `ahwp paper anonymize reported a clean copy but wrote no file; check that the document opens with ahwp info, then retry with agent-hwp ${PAPER_ANONYMIZE_MIN_VERSION}.`);
        }
      });
    },
    async exportDocument(document: DocumentHandle, format: ExportFormat, call?: CliCallOptions): Promise<ExportResult> {
      if (!isExportFormat(format)) bad("Unknown export format; select PDF or HWP and retry.");
      if (!supportedExportFormats([format], await deps.version()).includes(format)) {
        throw new HwpCliError("version", `Export requires stable agent-hwp ${EXPORT_MIN_VERSION} or newer; upgrade HWP_EDITOR_BIN and retry.`);
      }
      return deps.work(async dir => {
        const input = await deps.stage(dir, document);
        const output = path.join(dir, `export.${format}`);
        const result = await deps.runDetailed(["convert", input, "-o", output], call);
        const step = "Check that the document opens with ahwp info, then retry.";
        if (result.code !== 0) {
          const cause = engineCause(result.stderr, dir)?.replace(/[.\s]+$/u, "");
          throw new HwpCliError("failed", cause === undefined || cause === ""
            ? `ahwp convert failed without an engine cause. ${step}`
            : `ahwp convert failed: ${cause}. ${step}`, withoutPaths(result.stderr, dir));
        }
        let data: Uint8Array;
        try { data = await deps.readOutput(output); }
        catch (error) {
          if (error instanceof HwpCliError) throw error;
          throw new HwpCliError("failed", `ahwp convert reported success but wrote no file. ${step}`);
        }
        if (!exportBytesMatch(data, format)) throw new HwpCliError("failed", `ahwp convert did not write a ${format.toUpperCase()} file. ${step}`);
        const warnings = result.stderr.split(/\r?\n/u).filter(line => WARNING_HEAD.test(line))
          .map(line => withoutPaths(line.replace(WARNING_HEAD, "").trim(), dir));
        return { document: { name: outputName(document.name, format), data }, warnings };
      });
    },
  };
}
