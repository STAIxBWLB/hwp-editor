import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { paperVersionSupported, type PaperMapV1 } from "@hwp-editor/core";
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
