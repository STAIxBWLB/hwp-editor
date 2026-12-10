import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { paperReviewVersionSupported, paperVersionSupported, type PaperMapV1, type PaperRole } from "@hwp-editor/core";
import { createCliEngine, readVersionToken } from "../src/cli-engine.js";
import { createHwpEditorHandler } from "../src/routes.js";
import { createFakeBin, disposeFakeBins } from "./fake-bin.js";
import { BIN, REQUIRE_BIN, hwpxBytes, multipartRequest, requiredSuiteFailure } from "./helpers.js";

const map = JSON.parse(readFileSync(new URL("../../core/test/fixtures/paper-map-v1.json", import.meta.url), "utf8")) as PaperMapV1;
const document = { name: "source.hwpx", data: hwpxBytes() };
const base = "http://localhost/api/hwp-editor";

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
    const reviewedRole: PaperRole = "title";
    expect(inspected.missing).toContain(reviewedRole);
    const candidate = inspected.unmapped.find(style => style.kind === "paragraph" && style.name === "title_ko");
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
