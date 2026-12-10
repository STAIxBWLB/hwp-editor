import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { paperReviewVersionSupported, paperVersionSupported, paperBuildVersionSupported, type PaperMapV1, type PaperRole } from "@hwp-editor/core";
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
const manuscript = "---\ntitle: Example\n---\n# 1. Introduction\n\nBody.\n";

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
  it("uses the v2.6.0 argv and returns the built HWPX bytes with its parsed report", async () => {
    const { bin, log } = createFakeBin({ version: "2.6.0", paperBuildReport: JSON.stringify(buildReport) });
    const result = await createCliEngine({ bin }).paperBuild({ template: document, map, manuscript, variant: "final" });
    expect(result.document).toEqual(document.data);
    expect(result.report).toEqual(buildReport);
    expect(log()).toMatch(/paper build --template .+\/in\.hwpx --map .+\/paper-map\.json --from .+\/manuscript\.md -o .+\/paper-build\.hwpx --variant final --report/);
  });

  it("refuses Markdown image references before invoking the binary", async () => {
    for (const image of [
      "![x](/private/secret.png)",
      "![x][secret]\n\n[secret]: ../private/secret.png",
      '<IMG src="../private/secret.png">',
      '<p><x:img src="../private/secret.png"/></p>',
    ]) {
      const { bin, log } = createFakeBin({ version: "2.6.0", paperBuildReport: JSON.stringify(buildReport) });
      const error = await createCliEngine({ bin }).paperBuild({
        template: document,
        map,
        manuscript: `---\ntitle: Example\n---\n${image}\n`,
        variant: "final",
      }).then(() => null, cause => cause as Error);
      expect(error?.message).toContain("Image references are not supported in a WP2 paper build");
      expect(error?.message).toContain("remove them and retry");
      expect(error?.message).toContain("WP3");
      expect(log()).toBe("");
    }
  });

  it("refuses below stable 2.6.0 before invoking paper build", async () => {
    const { bin, log } = createFakeBin({ version: "2.5.0", paperBuildReport: JSON.stringify(buildReport) });
    await expect(createCliEngine({ bin }).paperBuild({ template: document, map, manuscript, variant: "final" })).rejects.toMatchObject({ reason: "version" });
    expect(log().split("\n").some(line => line.startsWith("paper build "))).toBe(false);
  });

  it("keeps the engine refusal cause and gives the next step", async () => {
    const { bin } = createFakeBin({ version: "2.6.0", paperBuildStderr: "Error: template_sha256 does not match template bytes" });
    const error = await createCliEngine({ bin }).paperBuild({ template: document, map, manuscript, variant: "final" }).then(() => null, reason => reason as Error);
    expect(error?.message).toContain("template_sha256 does not match template bytes");
    expect(error?.message).toContain("refresh the map from the current template");
  });

  it("keeps safe non-Error engine refusals and redacts staged paths", async () => {
    const { bin } = createFakeBin({ version: "2.6.0", paperBuildStderr: "ahwp: command failed: table_text role missing at /private/fake/paper-map.json" });
    const error = await createCliEngine({ bin }).paperBuild({ template: document, map, manuscript, variant: "final" }).then(() => null, reason => reason as Error);
    expect(error?.message).toContain("table_text role missing");
    expect(error?.message).toContain("Correct the manuscript or refresh the map");
    expect(error?.message).not.toContain("/private/fake");
  });

  it("advertises build only on stable 2.6.0 and validates the multipart response", async () => {
    const { bin: oldBin } = createFakeBin({ version: "2.5.0" });
    const oldHandler = createHwpEditorHandler({ bin: oldBin, sessions: false });
    expect((await (await oldHandler(new Request(`${base}/capabilities`))).json()).paperMethods).toEqual(["inspect"]);

    const { bin } = createFakeBin({ version: "2.6.0", paperBuildReport: JSON.stringify({ ...buildReport, variant: "review" }) });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    expect((await (await handler(new Request(`${base}/capabilities`))).json()).paperMethods).toEqual(["inspect", "build"]);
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

  it("gates before buffering on 2.6.0 prereleases", async () => {
    const { bin } = createFakeBin({ version: "2.6.0-rc.1", paperBuildReport: JSON.stringify(buildReport) });
    const handler = createHwpEditorHandler({ bin, sessions: false });
    const request = multipartRequest(`${base}/paper-build`, {
      template: document,
      map: JSON.stringify(map),
      manuscript,
      variant: "final",
    });
    const response = await handler(request);
    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toMatch(/stable agent-hwp 2\.6\.0/);
    expect(request.bodyUsed).toBe(false);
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

let paperBuildBinaryAvailable = false;
let paperBuildProbe = "";
try {
  const out = execFileSync(BIN, ["--version"], { encoding: "utf8" });
  paperBuildBinaryAvailable = paperBuildVersionSupported(readVersionToken(out)?.token ?? "");
  if (!paperBuildBinaryAvailable) paperBuildProbe = `${BIN} --version printed ${JSON.stringify(out.trim())}, and paper build needs stable agent-hwp >= 2.6.0`;
} catch (error) {
  paperBuildProbe = `${BIN} --version failed (${(error as Error).message.split("\n")[0]}); paper build needs stable agent-hwp >= 2.6.0`;
}
const describeRealPaperBuild = paperBuildBinaryAvailable
  ? describe
  : REQUIRE_BIN
    ? (name: string, _fn: () => void) => requiredSuiteFailure(name, paperBuildProbe)
    : describe.skip;

describeRealPaperBuild("paper build with real agent-hwp >= 2.6.0", () => {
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
  });
});
