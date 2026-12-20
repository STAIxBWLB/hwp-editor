import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizePaperNames, paperEquationMarkdown, paperFigureMarkdown, paperTableMarkdown, parseAnonymizeReport, parsePaperFrontMatter, sniffDocumentFormat, writePaperFrontMatter, paperReviewVersionSupported, paperVersionSupported, paperBuildVersionSupported, type HwpEngine, type PaperMapV1, type PaperRole, type VenueProfileV1 } from "@hwp-editor/core";
import { createCliEngine, readVersionToken } from "../src/cli-engine.js";
import { createHwpEditorHandler } from "../src/routes.js";
import { createFakeBin, disposeFakeBins } from "./fake-bin.js";
import { BIN, REQUIRE_BIN, hwpBytes, hwpxBytes, multipartRequest, requiredSuiteFailure } from "./helpers.js";

const map = JSON.parse(readFileSync(new URL("../../core/test/fixtures/paper-map-v1.json", import.meta.url), "utf8")) as PaperMapV1;
const document = { name: "source.hwpx", data: hwpxBytes() };
const base = "http://localhost/api/hwp-editor";
const buildReport = {
  contract: "paper-build-report-v1",
  variant: "final",
  roles_used: { title: 1, body: 5, heading1: 3 },
  roles_missing: ["abstract_en"],
  omitted_blocks: [],
  page_count: 4,
};
const anonymizeScanReport = {
  contract: "anonymize-report-v1",
  input: "/private/tmp/input.hwpx",
  output: null,
  needles: 2,
  unresolved_roles: [],
  scrubbed: null,
  findings: [{ kind: "literal", needle: 0, address: "0.1", occurrences: 1 }],
  clean: false,
};
const anonymizeCopyReport = {
  ...anonymizeScanReport,
  output: "/private/tmp/blind-review.hwpx",
  scrubbed: { deleted_paragraphs: 7, removed_strings: 6, metadata: {} },
  findings: [],
  clean: true,
};
const syntheticNames = ["Synthetic, Author", "A: Synthetic Author"];
const manuscript = "---\ntitle: Example\n---\n# 1. Introduction\n\nBody.\n";
const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64"));
const png = (name: string) => ({ name, data: PNG });
const bib = { name: "refs.BIB", data: new TextEncoder().encode("@misc{kim2026, title = {가상 연구}}") };
const withImages = "---\ntitle: Example\n---\n![A](flow.png){#fig:flow}\n\n![B](plot.png)\n";

afterEach(disposeFakeBins);

describe("paper inspect CLI", () => {
  it("uses the paper inspect argv and preserves the complete engine map", async () => {
    const { bin, log } = createFakeBin({ version: "2.5.0", stdout: JSON.stringify(map) });
    await expect(createCliEngine({ bin }).paperInspect(document)).resolves.toEqual(map);
    expect(log().split("\n")).toContainEqual(expect.stringMatching(/^paper inspect \/.+\/in\.hwpx --json$/));
  });

  it("refuses a malformed map and an engine below 2.5.0 before invoking paper inspect", async () => {
    const invalid = createFakeBin({ version: "2.5.0", stdout: JSON.stringify({ ...map, contract: "paper-map-v2" }) });
    await expect(createCliEngine({ bin: invalid.bin }).paperInspect(document)).rejects.toThrow(/Invalid paper map: contract/);

    const old = createFakeBin({ version: "2.4.0", stdout: JSON.stringify(map) });
    await expect(createCliEngine({ bin: old.bin }).paperInspect(document)).rejects.toMatchObject({ reason: "version" });
    expect(old.log().split("\n").some(line => line.startsWith("paper inspect "))).toBe(false);
  });

  it("replaces a failed CLI diagnostic with a safe next step", async () => {
    const { bin } = createFakeBin({ version: "2.5.0", mode: "fail" });
    const error = await createCliEngine({ bin }).paperInspect(document).then(() => null, (reason: unknown) => reason);
    expect(error).toMatchObject({ reason: "failed" });
    expect((error as Error).message).toContain("ahwp info");
    expect((error as Error).message).not.toContain("/private/fake/document.hwpx");
  });
});
describe("paper inspect route", () => {
  it("advertises and returns the validated engine map unchanged", async () => {
    const { bin } = createFakeBin({ version: "2.5.0", stdout: JSON.stringify(map) });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const capabilities = await handler(new Request(`${base}/capabilities`));
    expect((await capabilities.json()).paperMethods).toEqual(["inspect"]);
    const response = await handler(multipartRequest(`${base}/paper-inspect`, { file: document }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(map);
  });

  it("returns a version refusal without buffering the upload on an older engine", async () => {
    const { bin } = createFakeBin({ version: "2.4.0", stdout: JSON.stringify(map) });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const request = multipartRequest(`${base}/paper-inspect`, { file: document });
    const response = await handler(request);
    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toMatch(/2\.5\.0/);
    expect(request.bodyUsed).toBe(false);
  });
});

describe("paper build CLI and route", () => {
  it("uses the v2.7.0 argv and returns the built HWPX bytes with its parsed report", async () => {
    const { bin, log } = createFakeBin({ version: "2.7.0", paperBuildReport: JSON.stringify(buildReport) });
    const result = await createCliEngine({ bin }).paperBuild({ template: document, map, manuscript, variant: "final" });
    expect(result.document).toEqual(document.data);
    expect(result.report).toEqual(buildReport);
    expect(log()).toMatch(/paper build --template .+\/in\.hwpx --map .+\/paper-map\.json --from .+\/manuscript\.md -o .+\/paper-build\.hwpx --variant final --root .+ --report/);
  });

  it("refuses an image reference that is not an uploaded name before invoking the binary", async () => {
    for (const image of [
      "![x](/private/secret.png)",
      "![x][secret]\n\n[secret]: ../private/secret.png",
      '<IMG src="../private/secret.png">',
      '<p><x:img src="../private/secret.png"/></p>',
      "![a `](flow.png) `](</private/secret.png>)",
      '![a <i x="](flow.png) "> ](</private/secret.png>)',
    ]) {
      const { bin, log } = createFakeBin({ version: "2.7.0", paperBuildReport: JSON.stringify(buildReport) });
      const error = await createCliEngine({ bin }).paperBuild({
        template: document,
        map,
        manuscript: `---\ntitle: Example\n---\n${image}\n`,
        variant: "final",
        assets: [png("flow.png")],
      }).then(() => null, cause => cause as Error);
      expect(error?.message).toContain("image reference this build cannot use");
      expect(error?.message).toContain("![caption](name.png)");
      expect(error?.message).not.toContain("secret");
      expect(log()).toBe("");
    }
  });

  it("stages uploaded images beside the manuscript and passes the manuscript unchanged", async () => {
    const { bin, log } = createFakeBin({ version: "2.7.0", paperBuildReport: JSON.stringify(buildReport) });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    expect((await (await handler(new Request(`${base}/capabilities`))).json()).paperImages).toBe("v1");
    const response = await handler(multipartRequest(`${base}/paper-build`, {
      template: document, map: JSON.stringify(map), manuscript: withImages, variant: "final", asset: [png("flow.png"), png("plot.png")],
    }));
    expect(response.status).toBe(200);
    expect(log().split("\n").filter(line => line.startsWith("staged "))).toEqual([`staged flow.png ${PNG.length}`, `staged plot.png ${PNG.length}`]);
    expect(await response.text()).not.toMatch(/hwp-editor-|\/tmp|\/var\//);
  });

  it.each<[string, string, { name: string; data: Uint8Array }[], RegExp]>([
    ["a missing upload", withImages, [png("flow.png")], /not uploaded: plot\.png/],
    ["an unused upload", manuscript, [png("flow.png")], /does not use these uploaded images: flow\.png/],
    ["names that differ only in case", "---\ntitle: A\n---\n![a](a.png) ![b](A.png)\n", [png("a.png"), png("A.png")], /differ only in letter case/],
    ["bytes that are not an image", withImages, [png("flow.png"), { name: "plot.png", data: new Uint8Array([1, 2]) }], /PNG\/JPEG/],
    ["an unsafe name", withImages, [png("flow.png"), png("..plot.png")], /safe basename/],
    ["a repeated name", withImages, [png("flow.png"), png("flow.png")], /duplicate/],
    ["too many images", withImages, Array.from({ length: 33 }, (_, index) => png(`a${index}.png`)), /at most 32/],
    ["an oversized image", withImages, [png("flow.png"), { name: "plot.png", data: new Uint8Array(10 * 1024 * 1024 + 1) }], /exceeds 10485760 bytes/],
  ])("refuses %s over the route without starting the engine", async (_name, source, asset, message) => {
    const { bin, log } = createFakeBin({ version: "2.7.0", paperBuildReport: JSON.stringify(buildReport) });
    const response = await createHwpEditorHandler({ bin, sessions: false })(multipartRequest(`${base}/paper-build`, {
      template: document, map: JSON.stringify(map), manuscript: source, variant: "final", asset,
    }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toMatch(message);
    expect(log()).not.toContain("paper build");
  });

  it("refuses images for a custom engine that does not advertise them", async () => {
    const paperBuild = vi.fn(async () => ({ document: document.data, report: buildReport }));
    const capabilities = { version: "2.7.0", editable: true, formats: ["hwpx"], paperMethods: ["build"] };
    const run = (extra: object, source = withImages, asset = [png("flow.png"), png("plot.png")]) => createHwpEditorHandler({
      engine: { capabilities: async () => ({ ...capabilities, ...extra }), paperBuild } as unknown as HwpEngine, sessions: false,
    })(multipartRequest(`${base}/paper-build`, { template: document, map: JSON.stringify(map), manuscript: source, variant: "final", asset }));
    const refused = await run({});
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toContain("paperImages v1");
    expect(paperBuild).not.toHaveBeenCalled();
    expect((await run({}, manuscript, [])).status).toBe(200);
    expect((await run({ paperImages: "v1" })).status).toBe(200);
    expect(paperBuild).toHaveBeenLastCalledWith(expect.objectContaining({ assets: [png("flow.png"), png("plot.png")] }));
  });

  it("stages the bibliography under its own name and passes it to the engine", async () => {
    const { bin, log } = createFakeBin({ version: "2.7.0", paperBuildReport: JSON.stringify(buildReport) });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    expect((await (await handler(new Request(`${base}/capabilities`))).json()).paperFeatures).toEqual(["bibliography", "math", "venue-lint"]);
    const fields = { template: document, map: JSON.stringify(map), manuscript, variant: "final" };
    expect((await handler(multipartRequest(`${base}/paper-build`, { ...fields, bibliography: bib }))).status).toBe(200);
    expect(log()).toMatch(/--variant final --root (\S+) --bib \1\/bibliography\.bib --report/);
    const before = log();
    for (const [bibliography, message] of [
      ["text", /must be one file/],
      [[bib, bib], /must be one file/],
      [{ ...bib, name: "refs.txt" }, /extension/],
      [{ ...bib, data: new Uint8Array() }, /empty/],
      [{ ...bib, data: new Uint8Array(4 * 1024 * 1024 + 1) }, /exceeds 4194304 bytes/],
    ] as const) {
      const response = await handler(multipartRequest(`${base}/paper-build`, { ...fields, bibliography: bibliography as never }));
      expect(response.status).toBe(400);
      expect((await response.json()).error.message).toMatch(message);
    }
    expect(log().slice(before.length)).not.toContain("paper build");
  });

  it("refuses a bibliography for a custom engine that does not advertise it", async () => {
    const paperBuild = vi.fn(async () => ({ document: document.data, report: buildReport }));
    const run = (extra: object) => createHwpEditorHandler({
      engine: { capabilities: async () => ({ version: "2.7.0", editable: true, formats: ["hwpx"], paperMethods: ["build"], ...extra }), paperBuild } as unknown as HwpEngine, sessions: false,
    })(multipartRequest(`${base}/paper-build`, { template: document, map: JSON.stringify(map), manuscript, variant: "final", bibliography: bib }));
    const refused = await run({});
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toContain("bibliography in paperFeatures");
    expect(paperBuild).not.toHaveBeenCalled();
    expect((await run({ paperFeatures: ["bibliography"] })).status).toBe(200);
    expect(paperBuild).toHaveBeenLastCalledWith(expect.objectContaining({ bibliography: bib }));
  });

  it("passes math to the engine only when asked and only when it is advertised", async () => {
    const { bin, log } = createFakeBin({ version: "2.7.0", paperBuildReport: JSON.stringify(buildReport) });
    const fields = { template: document, map: JSON.stringify(map), manuscript, variant: "final" };
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const run = (extra: object) => handler(multipartRequest(`${base}/paper-build`, { ...fields, ...extra }));
    expect((await run({})).status).toBe(200);
    expect(log()).not.toContain("--math");
    expect((await run({ math: "latex" })).status).toBe(200);
    expect(log()).toContain("--math latex --report");
    expect((await run({ math: "hwp" })).status).toBe(400);

    const paperBuild = vi.fn(async () => ({ document: document.data, report: buildReport }));
    const custom = (paperFeatures?: string[]) => createHwpEditorHandler({
      engine: { capabilities: async () => ({ version: "2.7.0", editable: true, formats: ["hwpx"], paperMethods: ["build"], ...(paperFeatures && { paperFeatures }) }), paperBuild } as unknown as HwpEngine, sessions: false,
    })(multipartRequest(`${base}/paper-build`, { ...fields, math: "latex" }));
    const refused = await custom(["bibliography"]);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toContain("math in paperFeatures");
    expect(paperBuild).not.toHaveBeenCalled();
    expect((await custom(["math"])).status).toBe(200);
    expect(paperBuild).toHaveBeenLastCalledWith(expect.objectContaining({ math: "latex" }));
  });

  it("refuses below stable 2.7.0 before invoking paper build", async () => {
    const { bin, log } = createFakeBin({ version: "2.6.0", paperBuildReport: JSON.stringify(buildReport) });
    await expect(createCliEngine({ bin }).paperBuild({ template: document, map, manuscript, variant: "final" })).rejects.toMatchObject({ reason: "version" });
    expect(log().split("\n").some(line => line.startsWith("paper build "))).toBe(false);
  });

  it("keeps the engine refusal cause and gives the next step", async () => {
    const { bin } = createFakeBin({ version: "2.7.0", paperBuildStderr: "Error: template_sha256 does not match template bytes" });
    const error = await createCliEngine({ bin }).paperBuild({ template: document, map, manuscript, variant: "final" }).then(() => null, reason => reason as Error);
    expect(error?.message).toContain("template_sha256 does not match template bytes");
    expect(error?.message).toContain("refresh the map from the current template");
  });

  it("keeps safe non-Error engine refusals and redacts staged paths", async () => {
    const { bin } = createFakeBin({ version: "2.7.0", paperBuildStderr: "ahwp: warning: Uncited entries were omitted\nahwp: command failed: table_text role missing at /private/fake/paper-map.json" });
    const error = await createCliEngine({ bin }).paperBuild({ template: document, map, manuscript, variant: "final" }).then(() => null, reason => reason as Error);
    expect(error?.message).toContain("table_text role missing");
    expect(error?.message).toContain("Correct the manuscript or refresh the map");
    expect(error?.message).not.toContain("/private/fake");
  });

  it("advertises build only on stable 2.7.0 and validates the multipart response", async () => {
    const { bin: oldBin } = createFakeBin({ version: "2.5.0" });
    const oldHandler = createHwpEditorHandler({ bin: oldBin, sessions: false });
    expect((await (await oldHandler(new Request(`${base}/capabilities`))).json()).paperMethods).toEqual(["inspect"]);

    const { bin } = createFakeBin({ version: "2.7.0", paperBuildReport: JSON.stringify({ ...buildReport, variant: "review" }) });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    expect((await (await handler(new Request(`${base}/capabilities`))).json()).paperMethods).toEqual(["inspect", "build", "anonymize"]);
    const response = await handler(multipartRequest(`${base}/paper-build`, {
      template: document,
      map: JSON.stringify(map),
      manuscript,
      variant: "review",
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.name).toBe("source.hwpx");
    expect(Buffer.from(body.dataBase64, "base64")).toEqual(Buffer.from(document.data));
    expect(body.report).toEqual({ ...buildReport, variant: "review" });

    const hwpTemplate = { name: "source.hwpx", data: hwpBytes() };
    const hwpResponse = await handler(multipartRequest(`${base}/paper-build`, {
      template: hwpTemplate,
      map: JSON.stringify(map),
      manuscript,
      variant: "review",
    }));
    expect(hwpResponse.status).toBe(200);
    expect((await hwpResponse.json()).name).toBe("source.hwp");
  });

  it("gates before buffering on 2.7.0 prereleases", async () => {
    const { bin } = createFakeBin({ version: "2.7.0-rc.1", paperBuildReport: JSON.stringify(buildReport) });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const request = multipartRequest(`${base}/paper-build`, {
      template: document,
      map: JSON.stringify(map),
      manuscript,
      variant: "final",
    });
    const response = await handler(request);
    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toMatch(/stable agent-hwp 2\.7\.0/);
    expect(request.bodyUsed).toBe(false);
  });
});

describe("paper anonymize CLI", () => {
  it("treats exit 1 with a valid findings report as a scan result and keeps names out of argv", async () => {
    const { bin, log } = createFakeBin({
      version: "2.6.0",
      paperAnonymizeReport: JSON.stringify(anonymizeScanReport),
      paperAnonymizeExitCode: 1,
    });
    const result = await createCliEngine({ bin }).paperAnonymize({
      document,
      map,
      names: syntheticNames,
      copy: false,
    });
    expect(result.report).toMatchObject({ contract: "anonymize-report-v1", needles: 2, clean: false });
    expect(result.document).toBeNull();
    expect(log()).toMatch(/paper anonymize --map .+\/paper-map\.json --from .+\/authors\.md --json .+\/in\.hwpx/);
    expect(log()).not.toContain(syntheticNames[0]);
    expect(log()).not.toContain(syntheticNames[1]);
    expect(JSON.stringify(result)).not.toContain("/private/tmp");
  });

  it.each([0, 1])("names malformed JSON reports on exit %i without echoing stdout", async exitCode => {
    const malformed = `{"author":"${syntheticNames[0]}",`;
    const { bin } = createFakeBin({
      version: "2.6.0",
      paperAnonymizeReport: malformed,
      paperAnonymizeExitCode: exitCode,
    });
    const error = await createCliEngine({ bin }).paperAnonymize({ document, names: syntheticNames, copy: false })
      .then(() => null, cause => cause as Error);
    expect(error?.message).toMatch(/returned invalid JSON/);
    expect(error?.message).not.toContain(syntheticNames[0]);
  });

  it("uses the same neutral output name for a clean copy and redacts a hard failure", async () => {
    const { bin, log } = createFakeBin({ version: "2.6.0", paperAnonymizeReport: JSON.stringify(anonymizeCopyReport) });
    const result = await createCliEngine({ bin }).paperAnonymize({ document, names: syntheticNames, copy: true });
    expect(result.document?.name).toBe("blind-review.hwpx");
    expect(result.document?.data).toEqual(document.data);
    expect(log()).toMatch(/paper anonymize --from .+\/authors\.md -o .+\/blind-review\.hwpx --json .+\/in\.hwpx/);
    expect(log()).not.toContain(syntheticNames[0]);
    expect(log()).not.toContain(syntheticNames[1]);
    expect(JSON.stringify(result)).not.toContain("/private/tmp");

    const failed = createFakeBin({
      version: "2.6.0",
      paperAnonymizeStderr: "Error: Synthetic, Author could not be removed at /private/fake/document.hwpx",
      paperAnonymizeExitCode: 1,
    });
    const error = await createCliEngine({ bin: failed.bin }).paperAnonymize({ document, names: syntheticNames, copy: false })
      .then(() => null, cause => cause as Error & { stderr?: string });
    expect(error?.message).toContain("could not be removed");
    expect(error?.message).not.toContain("Synthetic, Author");
    expect(error?.message).not.toContain("/private/fake");
    expect(error?.stderr).not.toContain("Synthetic, Author");
    expect(error?.stderr).not.toContain("/private/fake");
  });

  it("requires stable 2.6.0 before invoking paper anonymize", async () => {
    const { bin, log } = createFakeBin({ version: "2.6.0-rc.1", paperAnonymizeReport: JSON.stringify(anonymizeScanReport) });
    await expect(createCliEngine({ bin }).paperAnonymize({ document, names: syntheticNames, copy: false })).rejects.toMatchObject({ reason: "version" });
    expect(log().split("\n").some(line => line.startsWith("paper anonymize "))).toBe(false);
  });
});

describe("paper anonymize route", () => {
  it("returns a findings report from exit 1 and a clean copy under a neutral filename", async () => {
    const { bin: scanBin } = createFakeBin({
      version: "2.6.0", paperAnonymizeReport: JSON.stringify(anonymizeScanReport), paperAnonymizeExitCode: 1,
    });
    const scanHandler = createHwpEditorHandler({ bin: scanBin, sessions: false });
    const capabilities = await scanHandler(new Request(`${base}/capabilities`));
    expect((await capabilities.json()).paperMethods).toEqual(["inspect", "anonymize"]);
    const scanResponse = await scanHandler(multipartRequest(`${base}/paper-anonymize`, {
      file: document,
      names: JSON.stringify(syntheticNames),
      copy: "false",
    }));
    expect(scanResponse.status, JSON.stringify(await scanResponse.clone().json())).toBe(200);
    const scan = await scanResponse.json();
    expect(scan.report).toMatchObject({ clean: false, needles: 2 });
    expect(JSON.stringify(scan)).not.toContain("/private/tmp");
    expect(JSON.stringify(scan)).not.toContain("Synthetic");

    const { bin: copyBin } = createFakeBin({ version: "2.6.0", paperAnonymizeReport: JSON.stringify(anonymizeCopyReport) });
    const copyHandler = createHwpEditorHandler({ bin: copyBin, sessions: false });
    const copyResponse = await copyHandler(multipartRequest(`${base}/paper-anonymize`, {
      file: document,
      names: JSON.stringify(syntheticNames),
      copy: "true",
    }));
    expect(copyResponse.status).toBe(200);
    const copy = await copyResponse.json();
    expect(copy.name).toBe("blind-review.hwpx");
    expect(Buffer.from(copy.dataBase64, "base64")).toEqual(Buffer.from(document.data));
    expect(JSON.stringify(copy)).not.toContain("/private/tmp");
    expect(JSON.stringify(copy)).not.toContain("Synthetic");
  });

  it.each([
    { label: "nothing", scrubbed: null, returned: null },
    { label: "a document without scrub details", scrubbed: null, returned: document },
    { label: "scrub details without a document", scrubbed: anonymizeCopyReport.scrubbed, returned: null },
  ])("refuses a clean copy result from a custom engine that returns $label", async ({ scrubbed, returned }) => {
    const { bin } = createFakeBin({ version: "2.6.0" });
    const engine: HwpEngine = {
      ...createCliEngine({ bin }),
      paperAnonymize: async () => ({ report: { ...parseAnonymizeReport(anonymizeCopyReport), scrubbed }, document: returned }),
    };
    const response = await createHwpEditorHandler({ engine, sessions: false })(multipartRequest(`${base}/paper-anonymize`, {
      file: document, names: JSON.stringify(syntheticNames), copy: "true",
    }));
    expect(response.status).toBe(422);
    expect((await response.json()).error.message).toContain("copy result disagrees with the request");
  });

  it("rejects malformed name lists and keeps an empty-stdout engine failure distinct from findings", async () => {
    const { bin } = createFakeBin({ version: "2.6.0" });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const invalid = await handler(multipartRequest(`${base}/paper-anonymize`, {
      file: document, names: JSON.stringify(["", "Synthetic Author"]), copy: "false",
    }));
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.message).toContain("trimmed, non-empty");

    const failedBin = createFakeBin({
      version: "2.6.0",
      paperAnonymizeStderr: "Error: Synthetic, Author could not be removed at /private/fake/document.hwpx",
      paperAnonymizeExitCode: 1,
    });
    const failedHandler = createHwpEditorHandler({ bin: failedBin.bin, sessions: false });
    const failed = await failedHandler(multipartRequest(`${base}/paper-anonymize`, {
      file: document, names: JSON.stringify(syntheticNames), copy: "false",
    }));
    expect(failed.status).toBe(422);
    const body = await failed.json();
    expect(body.error.message).toContain("could not be removed");
    expect(JSON.stringify(body)).not.toContain("Synthetic, Author");
    expect(JSON.stringify(body)).not.toContain("/private/fake");
  });

  it.each([
    { label: "invalid JSON", names: "not-json", error: /invalid JSON/ },
    { label: "a non-array", names: "{}", error: /JSON array/ },
    { label: "non-string entries", names: "[1]", error: /array of strings/ },
    { label: "untrimmed entries", names: JSON.stringify([" Synthetic Author"]), error: /trimmed, non-empty/ },
    { label: "duplicates", names: JSON.stringify(["Synthetic Author", "Synthetic Author"]), error: /duplicates/ },
    { label: "control characters", names: JSON.stringify(["Synthetic\tAuthor"]), error: /control or line-separator/ },
    { label: "line separators", names: JSON.stringify(["Synthetic Author"]), error: /control or line-separator/ },
    { label: "too many names", names: JSON.stringify(Array.from({ length: 201 }, (_, index) => `Synthetic ${index}`)), error: /at most 200/ },
    { label: "a name over 200 characters", names: JSON.stringify(["S".repeat(201)]), error: /at most 200 characters/ },
  ])("rejects $label in the names field", async ({ names, error }) => {
    const { bin, log } = createFakeBin({ version: "2.6.0" });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const response = await handler(multipartRequest(`${base}/paper-anonymize`, { file: document, names, copy: "false" }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toMatch(error);
    expect(log().split("\n").some(line => line.startsWith("paper anonymize "))).toBe(false);
  });

  it.each([
    { label: "an invalid copy flag", fields: { names: JSON.stringify(syntheticNames), copy: "yes" }, error: /must be "true" or "false"/ },
    { label: "an invalid map", fields: { map: JSON.stringify({ contract: "paper-map-v2" }), names: JSON.stringify(syntheticNames), copy: "false" }, error: /map.*invalid/ },
  ])("rejects $label", async ({ fields, error }) => {
    const { bin, log } = createFakeBin({ version: "2.6.0" });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const response = await handler(multipartRequest(`${base}/paper-anonymize`, { file: document, ...fields }));
    expect(response.status).toBe(400);
    const message = (await response.json()).error.message as string;
    expect(message).toMatch(error);
    expect(message).toMatch(/retry/);
    expect(log().split("\n").some(line => line.startsWith("paper anonymize "))).toBe(false);
  });

  it.each([
    { label: "a missing file", fields: { names: JSON.stringify(syntheticNames), copy: "false" }, error: /upload one valid file/ },
    { label: "an empty upload", fields: { file: { name: "empty.hwpx", data: new Uint8Array() }, names: JSON.stringify(syntheticNames), copy: "false" }, error: /non-empty document/ },
    { label: "an unsupported upload", fields: { file: { name: "unsupported.txt", data: new Uint8Array([1, 2, 3]) }, names: JSON.stringify(syntheticNames), copy: "false" }, error: /upload a valid HWP or HWPX/ },
  ])("gives a next step for $label", async ({ fields, error }) => {
    const { bin, log } = createFakeBin({ version: "2.6.0" });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const response = await handler(multipartRequest(`${base}/paper-anonymize`, fields));
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toMatch(error);
    expect(log().split("\n").some(line => line.startsWith("paper anonymize "))).toBe(false);
  });
});

let paperBinaryAvailable = false;
let paperProbe = "";
try {
  const out = execFileSync(BIN, ["--version"], { encoding: "utf8" });
  paperBinaryAvailable = paperVersionSupported(readVersionToken(out)?.token ?? "");
  if (!paperBinaryAvailable) paperProbe = `${BIN} --version printed ${JSON.stringify(out.trim())}, and paper inspection needs agent-hwp >= 2.5.0`;
} catch (error) {
  paperProbe = `${BIN} --version failed (${(error as Error).message.split("\n")[0]}); paper inspection needs agent-hwp >= 2.5.0`;
}
const describeRealPaper = paperBinaryAvailable
  ? describe
  : REQUIRE_BIN
    ? (name: string, _fn: () => void) => requiredSuiteFailure(name, paperProbe)
    : describe.skip;

describeRealPaper("paper inspect with real agent-hwp >= 2.5.0", () => {
  it("inspects the seeded paper template and retains its source hash", async () => {
    const source = await readFile(join(process.cwd(), "../../apps/playground/fixtures/paper-template-demo.hwpx"));
    const sourceHash = createHash("sha256").update(source).digest("hex");
    const result = await createCliEngine({ bin: BIN }).paperInspect({
      name: "paper-template-demo.hwpx",
      data: new Uint8Array(source),
    });
    expect(result.contract).toBe("paper-map-v1");
    expect(result.roles.title_en?.style.name).toBe("title_en");
    expect(result.template_sha256).toBe(sourceHash);
  });
});

let paperReviewBinaryAvailable = false;
let paperReviewProbe = "";
try {
  const out = execFileSync(BIN, ["--version"], { encoding: "utf8" });
  paperReviewBinaryAvailable = paperReviewVersionSupported(readVersionToken(out)?.token ?? "");
  if (!paperReviewBinaryAvailable) paperReviewProbe = `${BIN} --version printed ${JSON.stringify(out.trim())}, and reviewed paper maps need agent-hwp >= 2.6.0`;
} catch (error) {
  paperReviewProbe = `${BIN} --version failed (${(error as Error).message.split("\n")[0]}); reviewed paper maps need agent-hwp >= 2.6.0`;
}
const describeRealPaperReview = paperReviewBinaryAvailable
  ? describe
  : REQUIRE_BIN
    ? (name: string, _fn: () => void) => requiredSuiteFailure(name, paperReviewProbe)
    : describe.skip;

describeRealPaperReview("paper build with real agent-hwp >= 2.6.0", () => {
  it("accepts a corrected role carrying reviewed evidence", async () => {
    const templatePath = join(process.cwd(), "../../apps/playground/fixtures/paper-template-demo.hwpx");
    const source = await readFile(templatePath);
    const inspected = await createCliEngine({ bin: BIN }).paperInspect({
      name: "paper-template-demo.hwpx",
      data: new Uint8Array(source),
    });
    const reviewedRole: PaperRole = "heading3";
    expect(inspected.missing).toContain(reviewedRole);
    const candidate = inspected.unmapped.find(style => style.kind === "paragraph" && style.name === "개요 3");
    expect(candidate).toBeDefined();

    const corrected: PaperMapV1 = {
      ...inspected,
      roles: {
        ...inspected.roles,
        [reviewedRole]: { style: candidate!, confidence: "high", evidence: "reviewed" },
      },
      missing: inspected.missing.filter(role => role !== reviewedRole),
    };
    expect(corrected.roles[reviewedRole]?.evidence).toBe("reviewed");

    const directory = await mkdtemp(join(tmpdir(), "hwp-editor-paper-review-"));
    try {
      const mapPath = join(directory, "corrected-map.json");
      const manuscriptPath = join(directory, "manuscript.md");
      const outputPath = join(directory, "built.hwpx");
      await writeFile(mapPath, JSON.stringify(corrected));
      await writeFile(manuscriptPath, "---\ntitle: Reviewed role acceptance\n---\n\n# 1 Introduction\n\nA short paper build check.\n");

      execFileSync(BIN, ["paper", "build", "--template", templatePath, "--map", mapPath, "--from", manuscriptPath, "-o", outputPath, "--report"], {
        encoding: "utf8",
      });
      expect((await readFile(outputPath)).byteLength).toBeGreaterThan(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("document export", () => {
  const pdf = "%PDF-1.4\nfake";
  const warning = "font_resolution/warning/font_substituted count=2";
  const post = (handler: (req: Request) => Promise<Response>, fields: Record<string, unknown>) =>
    handler(multipartRequest(`${base}/export`, { file: document, ...fields } as Parameters<typeof multipartRequest>[1]));

  it("runs ahwp convert and returns the bytes with the warnings, host paths removed", async () => {
    const { bin, log } = createFakeBin({ version: "2.7.0", convert: {
      output: pdf, stderr: `ahwp: warning: Document write: ${warning}\nprogress @OUT@\nahwp: warning: wrote @OUT@\n`,
    } });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    expect((await (await handler(new Request(`${base}/capabilities`))).json()).exportFormats).toEqual(["pdf", "hwp"]);
    const response = await post(handler, { format: "pdf" });
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.name).toBe("source.pdf");
    expect(Buffer.from(body.dataBase64, "base64").toString()).toBe(pdf);
    expect(body.warnings).toHaveLength(2);
    expect(body.warnings[0]).toBe(`Document write: ${warning}`);
    expect(body.warnings[1]).toMatch(/^wrote <(?:work dir|path)>/);
    expect(JSON.stringify(body)).not.toContain(tmpdir());
    expect(log().split("\n")).toContainEqual(expect.stringMatching(/^convert \/.+\/in\.hwpx -o \/.+\/export\.pdf$/));
  });

  it("keeps the warnings of an engine that runs in Korean", async () => {
    const { bin } = createFakeBin({ version: "2.7.0", convert: { output: pdf, stderr: `ahwp: 경고: 문서 저장: ${warning}\n` } });
    expect((await createCliEngine({ bin, locale: "ko" }).exportDocument(document, "pdf")).warnings).toEqual([`문서 저장: ${warning}`]);
  });

  it("refuses an unknown, missing or repeated format before the engine starts", async () => {
    const { bin, log } = createFakeBin({ version: "2.7.0", convert: { output: pdf } });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    for (const fields of [{ format: "docx" }, { format: "../x" }, {}, { format: ["pdf", "hwp"] }]) {
      const response = await post(handler, fields);
      expect(response.status).toBe(400);
      expect((await response.json()).error.message).toMatch(/"pdf" or "hwp"/);
    }
    await expect(createCliEngine({ bin }).exportDocument(document, "docx" as never)).rejects.toMatchObject({ reason: "bad_request" });
    expect(log()).not.toContain("convert");
  });

  it("refuses wrong output, a missing file and an engine failure without naming a temp path", async () => {
    for (const [convert, message] of [
      [{ output: "PK not a pdf" }, /did not write a PDF file/],
      [{ output: null }, /wrote no file/],
      [{ output: null, exitCode: 1, stderr: "ahwp: warning: first\nahwp: command failed: cannot open @OUT@\n" }, /ahwp convert failed: cannot open/],
      [{ output: null, exitCode: 1 }, /without an engine cause/],
    ] as const) {
      const { bin } = createFakeBin({ version: "2.7.0", convert });
      const response = await post(createHwpEditorHandler({ bin, sessions: false }), { format: "pdf" });
      const text = await response.text();
      expect(response.ok).toBe(false);
      expect(JSON.parse(text).error.message).toMatch(message);
      expect(text).not.toContain(tmpdir());
    }
  });

  it("neither advertises nor runs export on an older engine or a host without the command", async () => {
    const { bin, log } = createFakeBin({ version: "2.6.0", convert: { output: pdf } });
    const old = createHwpEditorHandler({ bin, sessions: false });
    expect(await (await old(new Request(`${base}/capabilities`))).json()).not.toHaveProperty("exportFormats");
    expect((await post(old, { format: "pdf" })).status).toBe(503);
    await expect(createCliEngine({ bin }).exportDocument(document, "pdf")).rejects.toMatchObject({ reason: "version" });
    expect(log()).not.toContain("convert");

    const host = {
      capabilities: async () => ({ version: "2.7.0", editable: true, formats: ["hwpx"], exportFormats: ["pdf"] }),
    } as unknown as HwpEngine;
    const without = createHwpEditorHandler({ engine: host, sessions: false });
    expect(await (await without(new Request(`${base}/capabilities`))).json()).not.toHaveProperty("exportFormats");
    expect((await post(without, { format: "pdf" })).status).toBe(503);

    host.exportDocument = vi.fn(async () => ({ document: { name: "x.pdf", data: new Uint8Array([1]) }, warnings: [] }));
    const lying = createHwpEditorHandler({ engine: host, sessions: false });
    expect((await (await lying(new Request(`${base}/capabilities`))).json()).exportFormats).toEqual(["pdf"]);
    expect((await (await post(lying, { format: "pdf" })).json()).error.message).toMatch(/did not return a PDF file/);
    expect((await post(lying, { format: "hwp" })).status).toBe(503);
  });
});

let paperBuildBinaryAvailable = false;
let paperBuildProbe = "";
let paperBuildVersion = "";
try {
  const out = execFileSync(BIN, ["--version"], { encoding: "utf8" });
  paperBuildVersion = readVersionToken(out)?.token ?? "";
  paperBuildBinaryAvailable = paperBuildVersionSupported(paperBuildVersion);
  if (!paperBuildBinaryAvailable) paperBuildProbe = `${BIN} --version printed ${JSON.stringify(out.trim())}, and paper build needs stable agent-hwp >= 2.7.0`;
} catch (error) {
  paperBuildProbe = `${BIN} --version failed (${(error as Error).message.split("\n")[0]}); paper build needs stable agent-hwp >= 2.7.0`;
}
const describeRealPaperBuild = paperBuildBinaryAvailable
  ? describe
  : REQUIRE_BIN
    ? (name: string, _fn: () => void) => requiredSuiteFailure(name, paperBuildProbe)
    : describe.skip;

// 2.7 wrote HWP even for -o paper-build.hwpx. From 2.8 the requested
// extension is honoured, and the HWPX copy has no HWP preview image.
const legacyPaper = paperBuildVersion.startsWith("2.7.");
const paperFormat = legacyPaper ? "hwp" : "hwpx";

/** The markdown of `cat` leaves captions out; the text conversion has them. */
async function builtLines(data: Uint8Array): Promise<string[]> {
  const directory = await mkdtemp(join(tmpdir(), "paper-built-"));
  try {
    const path = join(directory, `built.${paperFormat}`), output = join(directory, "built.txt");
    await writeFile(path, data);
    execFileSync(BIN, ["convert", path, "-o", output], { stdio: "ignore" });
    return (await readFile(output, "utf8")).split("\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const venue: VenueProfileV1 = {
  contract: "venue-profile-v1", id: "demo", source: { url: "https://example.org/guide", read_date: "2026-12-13" },
  keyword_count: { unit: "items", max: 2 },
};

describe("venue lint", () => {
  const form = { file: document, venue: JSON.stringify(venue), variant: "review" };

  it("lints against the venue with a map inspected from the document itself", async () => {
    // Naming another command to fail is what makes the fake answer `lint` with a report.
    const { bin, log } = createFakeBin({ version: "2.7.0", stdout: JSON.stringify(map), failTemplateCommand: "create" });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    expect((await handler(multipartRequest(`${base}/lint`, form))).status).toBe(200);
    expect(log()).toMatch(/^paper inspect (\S+)\/in\.hwpx --json\n(?:.*\n)*lint \1\/in\.hwpx --json --profile gongmun --venue \1\/venue-profile\.json --variant review --map \1\/paper-map\.json$/m);
    let before = log();
    const part = (value: string) => ({ name: "field.txt", data: new TextEncoder().encode(value) });
    // A map of the caller has the roles a person assigned, so nothing is inspected.
    expect((await handler(multipartRequest(`${base}/lint`, { ...form, map: JSON.stringify(map) }))).status).toBe(200);
    expect(log().slice(before.length)).toMatch(/^lint .* --map \S+\/paper-map\.json$/m);
    expect(log().slice(before.length)).not.toMatch(/^paper /m);
    before = log();
    for (const [extra, message] of [
      [{ variant: undefined }, /both fields/], [{ variant: "draft" }, /both fields/], [{ venue: undefined }, /both fields/],
      [{ venue: "{" }, /valid JSON/], [{ venue: JSON.stringify({ ...venue, page_limt: 3 }) }, /profile\.page_limt/],
      [{ map: "{}" }, /"map" is invalid/], [{ map: "" }, /field "map" must be one non-empty string/], [{ venue: "" }, /field "venue" must be/],
      [{ venue: [form.venue, form.venue] }, /field "venue" must be one/], [{ variant: ["review", "final"] }, /field "variant" must be one/],
      [{ map: [JSON.stringify(map), JSON.stringify(map)] }, /field "map" must be one/],
      [{ map: part(JSON.stringify(map)) }, /field "map" must be one non-empty string/],
      [{ venue: part(form.venue) }, /field "venue" must be one non-empty string/], [{ variant: part("final") }, /field "variant" must be one non-empty string/],
      [{ venue: [form.venue, part(form.venue)] }, /field "venue" must be one/], [{ variant: [part("final"), "final"] }, /field "variant" must be one/],
      [{ map: [JSON.stringify(map), part(JSON.stringify(map))] }, /field "map" must be one/],
      [{ venue: undefined, variant: undefined, map: JSON.stringify(map) }, /both fields/],
    ] as const) {
      const response = await handler(multipartRequest(`${base}/lint`, { ...form, ...extra } as never));
      expect(response.status).toBe(400);
      expect((await response.json()).error.message).toMatch(message);
    }
    expect(log().slice(before.length)).not.toMatch(/^(?:paper|lint) /m);
  });

  it("gives the engine's cause when the venue lint fails", async () => {
    const { bin } = createFakeBin({ version: "2.7.0", stdout: JSON.stringify(map), failTemplateCommand: "lint", templateFailureCode: 1, templateStderrLines: ["ahwp: command failed: --map 파일이 유효하지 않습니다"] });
    await expect(createCliEngine({ bin }).lint(document, { venue, variant: "final" })).rejects.toThrow(/venue profile: --map 파일이 유효하지 않습니다/);
  });

  it("stops before the lint when the document gives no usable map", async () => {
    for (const [fake, message] of [
      [{ mode: "fail" }, /paper inspect could not read the roles of this document/],
      [{ stdout: "{" }, /paper inspect returned invalid JSON/],
      [{ stdout: JSON.stringify({ ...map, contract: "paper-map-v2" }) }, /Invalid paper map: contract/],
    ] as const) {
      const { bin, log } = createFakeBin({ version: "2.7.0", failTemplateCommand: "create", ...fake });
      await expect(createCliEngine({ bin }).lint(document, { venue, variant: "final" })).rejects.toThrow(message);
      expect(log()).not.toMatch(/^lint /m);
    }
  });

  it("needs agent-hwp 2.7.0 and an engine that advertises it", async () => {
    const { bin, log } = createFakeBin({ version: "2.6.0", stdout: JSON.stringify(map) });
    await expect(createCliEngine({ bin }).lint(document, { venue, variant: "final" })).rejects.toThrow(/agent-hwp >= 2\.7\.0/);
    expect(log()).not.toMatch(/^(?:paper|lint) /m);

    const lint = vi.fn(async () => ({ findings: [] }));
    const custom = (extra: object) => createHwpEditorHandler({
      engine: { capabilities: async () => ({ version: "2.7.0", editable: true, formats: ["hwpx"], templateMethods: ["lint"], ...extra }), lint } as unknown as HwpEngine, sessions: false,
    });
    const refused = await custom({})(multipartRequest(`${base}/lint`, form));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toContain("venue-lint in paperFeatures");
    expect(lint).not.toHaveBeenCalled();
    // Linting needs no paper build, so the feature is kept without it; math is not.
    const ready = custom({ paperFeatures: ["math", "venue-lint"] });
    expect((await (await ready(new Request(`${base}/capabilities`))).json()).paperFeatures).toEqual(["venue-lint"]);
    expect((await ready(multipartRequest(`${base}/lint`, form))).status).toBe(200);
    expect(lint).toHaveBeenLastCalledWith(expect.objectContaining({ name: "source.hwpx" }), { venue, variant: "review" });
  });
});

describeRealPaperBuild("paper build with real agent-hwp >= 2.7.0", () => {
  it("names the venue rule a built paper breaks and is clean once the limit fits", async () => {
    const template = { name: "paper-template-demo.hwpx", data: new Uint8Array(await readFile(join(process.cwd(), "../../apps/playground/fixtures/paper-template-demo.hwpx"))) };
    const engine = createCliEngine({ bin: BIN });
    const paperMap = await engine.paperInspect(template);
    const source = await readFile(join(process.cwd(), "../../apps/playground/manuscripts/paper-manuscript-demo.md"), "utf8");
    const rules = async (manuscript: string) => {
      const built = await engine.paperBuild({ template, map: paperMap, manuscript, variant: "final" });
      return (await engine.lint({ name: `final.${paperFormat}`, data: built.document }, { venue, variant: "final" })).findings.map(finding => finding.rule_id);
    };
    expect(await rules(source)).toEqual(["paper/keyword-count"]);
    const { frontMatter } = parsePaperFrontMatter(source);
    const fixed = writePaperFrontMatter(source, { ...frontMatter, keywords: frontMatter.keywords!.slice(0, 2), keywords_en: frontMatter.keywords_en!.slice(0, 2) });
    expect(await rules(fixed)).toEqual([]);
  });

  it("builds the seeded image-free manuscript and parses the engine report", async () => {
    const template = new Uint8Array(await readFile(join(process.cwd(), "../../apps/playground/fixtures/paper-template-demo.hwpx")));
    const handle = { name: "paper-template-demo.hwpx", data: template };
    const engine = createCliEngine({ bin: BIN });
    const paperMap = await engine.paperInspect(handle);
    expect(paperMap.roles.title).toBeDefined();
    expect(paperMap.roles.author_en).toBeDefined();
    expect(paperMap.roles.affiliation_en).toBeDefined();
    expect(paperMap.roles.abstract_heading).toBeDefined();
    expect(paperMap.roles.abstract).toBeDefined();
    expect(paperMap.roles.keywords_en).toBeDefined();
    expect(paperMap.roles.reference_heading).toBeDefined();
    expect(paperMap.roles.bio_heading).toBeDefined();
    expect(paperMap.roles.bio).toBeDefined();
    expect(paperMap.roles.table_text?.style.name).toBe("table_text");
    const source = await readFile(join(process.cwd(), "../../apps/playground/fixtures/paper-manuscript-demo.md"), "utf8");
    const built = await engine.paperBuild({ template: handle, map: paperMap, manuscript: source, variant: "final" });
    expect(built.document.length).toBeGreaterThan(0);
    expect(built.report.contract).toBe("paper-build-report-v1");
    expect(built.report.variant).toBe("final");

    const pdf = await engine.exportDocument({ name: `paper-final.${paperFormat}`, data: built.document }, "pdf");
    expect(pdf.document.name).toBe("paper-final.pdf");
    expect(Buffer.from(pdf.document.data).subarray(0, 5).toString()).toBe("%PDF-");
    const hwp = await engine.exportDocument(handle, "hwp");
    expect(hwp.document.name).toBe("paper-template-demo.hwp");
    expect((await engine.read(hwp.document)).segments.length).toBeGreaterThan(0);
  });

  it("embeds an uploaded figure and resolves captions and references", async () => {
    const template = { name: "paper-template-demo.hwpx", data: new Uint8Array(await readFile(join(process.cwd(), "../../apps/playground/fixtures/paper-template-demo.hwpx"))) };
    const engine = createCliEngine({ bin: BIN });
    const paperMap = await engine.paperInspect(template);
    const figure = paperFigureMarkdown("flow.png", { caption: "처리 [흐름]", captionEn: "Processing flow", id: "flow" });
    const table = paperTableMarkdown({ caption: "실험 결과", id: "result" });
    const source = `---\ntitle: 그림 시험\n---\n# 1. 서론\n\n앞의 @fig:flow 및 @tbl:result 참조.\n\n${figure}\n\n${table}\n`;
    const built = await engine.paperBuild({ template, map: paperMap, manuscript: source, variant: "final", assets: [png("flow.png")] });
    const envelope = await engine.read({ name: `built.${paperFormat}`, data: built.document });
    expect(envelope.segments.some(segment => segment.kind === "image")).toBe(true);
    // The label wording is the template's own caption sample.
    expect(await builtLines(built.document)).toEqual(expect.arrayContaining([
      "앞의 <그림 1> 및 <표 1> 참조.", "<그림 1> 처리 [흐름]", "Processing flow", "<표 1> 실험 결과",
    ]));
  });

  it("numbers citations, lists the cited entries and names an unknown key", async () => {
    const template = { name: "paper-template-demo.hwpx", data: new Uint8Array(await readFile(join(process.cwd(), "../../apps/playground/fixtures/paper-template-demo.hwpx"))) };
    const engine = createCliEngine({ bin: BIN });
    const paperMap = await engine.paperInspect(template);
    const bibliography = { name: "refs.bib", data: new TextEncoder().encode(`@article{kim2026, author = {Kim, Cheol-su}, title = {Template-Driven Formatting}, journal = {Journal of Synthetic Studies}, year = {2026}}
@article{hong2025, author = {홍길동}, title = {문서 서식 자동화의 과제}, journal = {가상정보학회지}, year = {2025}}
@misc{unused2020, title = {Not cited}, year = {2020}}
`) };
    // Image syntax in a front matter value is text, so it must not block the build.
    const build = (text: string) => engine.paperBuild({
      template, map: paperMap, manuscript: `---\ntitle: "![그림](/private/secret.png)"\n---\n# 1. 서론\n\n${text}\n`, variant: "final", bibliography,
    });
    const lines = await builtLines((await build("먼저 [@hong2025]을 보고 [@kim2026; @hong2025]을 본다.")).document);
    expect(lines).toContain("먼저 [1]을 보고 [2, 1]을 본다.");
    expect(lines.filter(line => /^\[\d\] /.test(line))).toEqual([
      expect.stringMatching(/^\[1\] 홍길동.*문서 서식 자동화의 과제/), expect.stringMatching(/^\[2\] Kim.*Template-Driven Formatting/),
    ]);
    expect(lines.join("\n")).not.toContain("Not cited");
    await expect(build("없는 [@nokey] 인용.")).rejects.toThrow(/nokey/);
  });

  it("builds a numbered equation object, resolves its reference and names LaTeX it cannot convert", async () => {
    const template = { name: "paper-template-demo.hwpx", data: new Uint8Array(await readFile(join(process.cwd(), "../../apps/playground/fixtures/paper-template-demo.hwpx"))) };
    const engine = createCliEngine({ bin: BIN });
    const paperMap = await engine.paperInspect(template);
    const build = (body: string, math?: "latex") => engine.paperBuild({
      template, map: paperMap, manuscript: `---\ntitle: 수식 시험\n---\n# 1. 서론\n\n${body}\n`, variant: "final", ...(math && { math }),
    });
    const body = `값 $x^2$과 \\$5는 @eq:acc 참조.\n\n${paperEquationMarkdown("A = \\frac{c}{n}", "acc")}`;
    const built = await build(body, "latex");
    // An equation object reads as its HWP script, which only the conversion writes.
    expect((await engine.read({ name: `built.${paperFormat}`, data: built.document })).markdown).toMatch(/\$x\^\{2\}\$[^]*\$A = \{c\} over \{n\}\$ \(1\)/);
    expect(await builtLines(built.document)).toContain("값 과 $5는 (1) 참조.");
    expect((await builtLines((await build(body)).document)).join("\n")).toContain("$x^2$");
    await expect(build("a $\\foo$ b", "latex")).rejects.toThrow(/foo/);
  });

  it("scans, copies and rescans the seeded final manuscript without changing its input bytes", async () => {
    const templateBytes = new Uint8Array(await readFile(join(process.cwd(), "../../apps/playground/fixtures/paper-template-demo.hwpx")));
    const originalTemplateBytes = Buffer.from(templateBytes);
    const template = { name: "paper-template-demo.hwpx", data: templateBytes };
    const manuscript = await readFile(join(process.cwd(), "../../apps/playground/manuscripts/paper-manuscript-demo.md"), "utf8");
    const parsed = parsePaperFrontMatter(manuscript);
    const names = normalizePaperNames(parsed.frontMatter.authors?.flatMap(author =>
      [author.name, author.name_en, author.email, author.orcid].filter((value): value is string => typeof value === "string"),
    ) ?? []);
    const engine = createCliEngine({ bin: BIN });
    const templateMap = await engine.paperInspect(template);
    const final = await engine.paperBuild({ template, map: templateMap, manuscript, variant: "final" });
    expect(sniffDocumentFormat(final.document)).toBe(paperFormat);
    const finalDocument = { name: `paper-template-demo-final.${paperFormat}`, data: final.document };
    const originalBytes = Buffer.from(final.document);
    const map = await engine.paperInspect(finalDocument);
    const scan = await engine.paperAnonymize({ document: finalDocument, map, names, copy: false });
    expect(scan.report.findings.some(finding => finding.kind === "role_paragraph")).toBe(true);
    expect(scan.report.findings.some(finding => finding.kind === "literal")).toBe(true);
    expect(scan.report.needles).toBe(names.length);

    const copy = await engine.paperAnonymize({ document: finalDocument, map, names, copy: true });
    expect(copy.report.clean).toBe(true);
    expect(copy.report.scrubbed?.deleted_paragraphs).toBe(7);
    expect(copy.document?.name).toBe(`blind-review.${paperFormat}`);
    expect(copy.document).not.toBeNull();
    expect(sniffDocumentFormat(copy.document!.data)).toBe(paperFormat);
    const verified = await engine.paperAnonymize({ document: copy.document!, map, names, copy: false });
    expect(verified.report).toMatchObject({
      clean: !legacyPaper,
      findings: legacyPaper ? [{ kind: "preview_image" }] : [],
      unresolved_roles: [],
      needles: names.length,
    });
    expect(verified.report.findings).toHaveLength(legacyPaper ? 1 : 0);
    expect(Buffer.from(final.document)).toEqual(originalBytes);
    expect(Buffer.from(template.data)).toEqual(originalTemplateBytes);
  });
});
