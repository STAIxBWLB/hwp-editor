import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  TEMPLATE_MIN_VERSION, templateVersionSupported,
  PAPER_MIN_VERSION, paperVersionSupported, parsePaperMap,
  PAPER_BUILD_MIN_VERSION, paperBuildVersionSupported, parsePaperBuildReport,
  parseFillReport, parseLintReport, parseTemplateReport, parseTemplateInputs, reportSchemaVersion, reportArray, reportCount, reportObject, reportString,
  opsToJson,
  type ComposeResult, type DocumentHandle, type EmbeddedTemplate, type FillResult,
  type PaperMapV1,
  type PaperBuildRequest, type PaperBuildResult,
  type LintProfile, type LintReport, type TemplateInputs, type TemplateSpecV1, type TemplateDataV1,
} from "@hwp-editor/core";
import { HwpCliError, type CliCallOptions } from "./cli-engine.js";

interface Dependencies {
  version(): Promise<string>;
  work<T>(fn: (dir: string) => Promise<T>): Promise<T>;
  stage(dir: string, document: DocumentHandle): Promise<string>;
  run(args: string[], call?: CliCallOptions): Promise<string>;
}

function bad(message: string): never {
  throw new HwpCliError("bad_request", message);
}

/**
 * WP2 accepts image-free manuscripts only. agent-hwp 2.6.0 resolves Markdown
 * image paths without sandbox roots, so reject image syntax before invoking
 * `paper build` rather than letting the engine read a host-local path.
 */
export function assertPaperBuildManuscriptSupported(manuscript: string): void {
  if (/!\[/u.test(manuscript) || /<\s*(?:[^\s<>\/:]+:)?img\b/iu.test(manuscript)) {
    bad("Image references are not supported in a WP2 paper build; remove them and retry. Image support arrives in WP3.");
  }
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
function outputName(name: string): string {
  // These new commands create HWPX output; caller names cannot name host paths.
  const base = path.basename(name).replace(/[^\w.가-힣-]/g, "_") || "document.hwpx";
  return base.replace(/\.(?:hwp|hwpx)$/i, "") + ".hwpx";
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
        return { document: { name: outputName(document.name), data: new Uint8Array(await readFile(output)) }, report };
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
        return { document: { name: outputName(name), data: new Uint8Array(await readFile(output)) }, report };
      });
    },
    async lint(document: DocumentHandle, profile: LintProfile = "gongmun", call?: CliCallOptions): Promise<LintReport> {
      await requireVersion();
      if (profile !== "gongmun" && profile !== "report") bad("Unknown lint profile; select gongmun or report and retry.");
      return deps.work(async dir => {
        const input = await deps.stage(dir, document);
        return parse("lint", await deps.run(["lint", input, "--json", "--profile", profile], call), raw => {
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
        return { name: outputName(name), data: new Uint8Array(await readFile(output)) };
      });
    },
  };
}

export function createPaperCommands(deps: Dependencies) {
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
        const stdout = await deps.run(["paper", "inspect", input, "--json"], call);
        try {
          return parsePaperMap(JSON.parse(stdout));
        } catch (error) {
          throw new HwpCliError("failed", error instanceof SyntaxError
            ? `ahwp paper inspect returned invalid JSON; check ahwp --version, use agent-hwp ${PAPER_MIN_VERSION} or newer, and retry.`
            : error instanceof Error ? error.message : `Invalid paper map; upgrade to agent-hwp ${PAPER_MIN_VERSION} and retry.`);
        }
      });
    },
    async paperBuild(request: PaperBuildRequest, call?: CliCallOptions): Promise<PaperBuildResult> {
      if (typeof request.manuscript !== "string") bad("Paper manuscript must be Markdown text; open a .md file and retry.");
      assertPaperBuildManuscriptSupported(request.manuscript);
      if (!paperBuildVersionSupported(await deps.version())) {
        throw new HwpCliError("version", `Paper build requires agent-hwp >= ${PAPER_BUILD_MIN_VERSION}; upgrade HWP_EDITOR_BIN and retry.`);
      }
      if (request.variant !== "review" && request.variant !== "final") bad("Unknown paper build variant; select review or final and retry.");
      const map = parsePaperMap(request.map);
      return deps.work(async dir => {
        const template = await deps.stage(dir, request.template);
        const mapFile = path.join(dir, "paper-map.json");
        const manuscriptFile = path.join(dir, "manuscript.md");
        const output = path.join(dir, "paper-build.hwpx");
        await writeFile(mapFile, JSON.stringify(map), { mode: 0o600 });
        await writeFile(manuscriptFile, request.manuscript, { mode: 0o600 });
        const stdout = await deps.run([
          "paper", "build", "--template", template, "--map", mapFile,
          "--from", manuscriptFile, "-o", output, "--variant", request.variant, "--report",
        ], call);
        const report = (() => {
          try { return parsePaperBuildReport(JSON.parse(stdout)); }
          catch (error) {
            throw new HwpCliError("failed", error instanceof SyntaxError
              ? `ahwp paper build returned invalid JSON; check ahwp --version, use agent-hwp ${PAPER_BUILD_MIN_VERSION} or newer, and retry.`
              : error instanceof Error ? error.message : `Invalid paper build report; upgrade to agent-hwp ${PAPER_BUILD_MIN_VERSION} and retry.`);
          }
        })();
        return { document: new Uint8Array(await readFile(output)), report };
      });
    },
  };
}
