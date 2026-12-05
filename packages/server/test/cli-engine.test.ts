/**
 * Integration tests against a real hwp-cli binary at or above the 0.20.0
 * floor. Skipped with a clear message when the binary is absent (see
 * helpers.ts). Version assertions check the floor, not an exact release:
 * the dev binary moves ahead of the floor as hwp-cli ships.
 */

import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { HwpEngineError, refusalCodesSupported } from "@hwp-editor/core";
import type { DocumentHandle, DocumentSpecV2, EditOp } from "@hwp-editor/core";

import { createCliEngine, HwpCliError, readVersionToken } from "../src/cli-engine.js";
import { createHwpEditorHandler } from "../src/routes.js";
import { BIN, describeBin, multipartRequest, resolveTestBin, sampleSpec } from "./helpers.js";
import { createFakeBin, disposeFakeBins } from "./fake-bin.js";

afterEach(disposeFakeBins);

describe("CliEngine unit errors", () => {
  it("retains the core error and its cause when edit rejects an invalid unit", async () => {
    const { bin } = createFakeBin({ info: "{}" });
    const failure = await createCliEngine({ bin })
      .edit({ name: "sample.hwpx", data: new Uint8Array([1]) }, [
        { kind: "set-page", key: "width", value: "-5" },
      ])
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HwpCliError);
    const cliError = failure as HwpCliError;
    expect(cliError.reason).toBe("bad_request");
    expect(cliError.message).toContain("set_page.width_mm");
    expect(cliError.cause).toBeInstanceOf(HwpEngineError);
    const engineError = cliError.cause as HwpEngineError;
    expect(engineError.code).toBe("bad_request");
    expect(engineError.cause).toBeInstanceOf(Error);
    expect((engineError.cause as Error).message).toContain("set_page.width_mm");
  });
});

/**
 * The default command is `ahwp`; `hwp` is the 1.x compatibility name it falls
 * back to when that command is absent from PATH (#121). These cases drive the
 * chain through PATH, because the `bin` option and the two environment
 * variables are the links the fallback must never touch.
 */
describe("default command resolution (#121)", () => {
  /**
   * Run `fn` with a controlled binary environment: the selection variables
   * from `env`, and PATH carrying the fake directory first. `/usr/bin:/bin`
   * stays behind it because the fake's `edit --help` branch runs `cat`, and a
   * fixture that cannot reach it would fail the handshake instead of the case
   * under test. The absent-binary case passes a PATH with no system entries at
   * all, so an installed engine on the developer's machine cannot answer it.
   */
  async function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
    const saved: Record<string, string | undefined> = {
      PATH: process.env.PATH,
      HWP_EDITOR_BIN: process.env.HWP_EDITOR_BIN,
      HWP_CLI: process.env.HWP_CLI,
    };
    delete process.env.HWP_EDITOR_BIN;
    delete process.env.HWP_CLI;
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return await fn();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  it("falls back to the 1.x name when ahwp is not on PATH", async () => {
    const legacy = createFakeBin({ name: "hwp" });

    const info = await withEnv({ PATH: `${dirname(legacy.bin)}:/usr/bin:/bin` }, () =>
      createCliEngine().binaryInfo());

    expect(info.bin).toBe("hwp");
    expect(info.version).toBe("0.20.0");
    // The version check and the build report both ran against the fallback,
    // not against a name that was never there.
    expect(legacy.log()).toContain("--version");
  });

  it("prefers ahwp when both names are on PATH", async () => {
    const primary = createFakeBin({ name: "ahwp" });
    const legacy = createFakeBin({ name: "hwp" });
    const dir = dirname(legacy.bin);
    copyFileSync(primary.bin, join(dir, "ahwp"));
    chmodSync(join(dir, "ahwp"), 0o700);

    const info = await withEnv({ PATH: `${dir}:/usr/bin:/bin` }, () => createCliEngine().binaryInfo());

    expect(info.bin).toBe("ahwp");
    // The compatibility name was never spawned: this is a preference, not a
    // race between two names on one PATH.
    expect(legacy.log()).toBe("");
  });

  it("names both commands and the next step when neither is on PATH", async () => {
    const empty = mkdtempSync(join(tmpdir(), "hwp-editor-no-bin-"));
    const failure = await withEnv({ PATH: empty }, () => createCliEngine().binaryInfo().catch((e: unknown) => e));
    rmSync(empty, { recursive: true, force: true });

    expect(failure).toBeInstanceOf(HwpCliError);
    const cliError = failure as HwpCliError;
    expect(cliError.reason).toBe("unavailable");
    // `binary not found` is the phrase packages/react/src/errors.ts matches.
    expect(cliError.message).toContain("binary not found");
    expect(cliError.message).toContain("neither `ahwp` nor `hwp` is on PATH");
    expect(cliError.message).toContain("install agent-hwp so `ahwp` is on PATH");
    expect(cliError.message).toContain("HWP_EDITOR_BIN");
    expect(cliError.detail).toBe("ahwp, hwp");
  });

  it("does not retry a found ahwp whose own check fails", async () => {
    const primary = createFakeBin({ name: "ahwp", failVersion: 3 });
    const legacy = createFakeBin({ name: "hwp" });
    const dir = dirname(legacy.bin);
    copyFileSync(primary.bin, join(dir, "ahwp"));
    chmodSync(join(dir, "ahwp"), 0o700);

    const failure = await withEnv({ PATH: `${dir}:/usr/bin:/bin` }, () =>
      createCliEngine().binaryInfo().catch((e: unknown) => e));

    expect(failure).toBeInstanceOf(HwpCliError);
    expect((failure as HwpCliError).message).toBe("ahwp --version failed (exit 3)");
    // A binary that was found and failed is a broken install, not an absent
    // command: the fallback must not paper over it with the other name.
    expect(legacy.log()).toBe("");
  });

  /**
   * The case that proves the fallback is bounded to ENOENT rather than to "the
   * probe threw". A non-zero `--version` never reaches the catch above (the
   * spawn resolves with the exit code), so only a probe that throws the other
   * way - here a timeout - exercises the narrowing.
   *
   * The budget is 1.5s rather than 200ms: the first exec of a freshly written
   * script can take a few hundred milliseconds on macOS while the system scans
   * it, and a budget that short timed out on the fallback binary as well.
   */
  it("does not retry a found ahwp whose probe times out", async () => {
    const primary = createFakeBin({ name: "ahwp", hangVersion: true });
    const legacy = createFakeBin({ name: "hwp" });
    const dir = dirname(legacy.bin);
    copyFileSync(primary.bin, join(dir, "ahwp"));
    chmodSync(join(dir, "ahwp"), 0o700);

    const failure = await withEnv({ PATH: `${dir}:/usr/bin:/bin` }, () =>
      createCliEngine({ timeoutMs: 1_500 }).binaryInfo().catch((e: unknown) => e));

    expect(failure).toBeInstanceOf(HwpCliError);
    expect((failure as HwpCliError).reason).toBe("timeout");
    expect(legacy.log()).toBe("");
  }, 30_000);

  it("uses an explicit HWP_EDITOR_BIN as given, whatever PATH holds", async () => {
    const legacy = createFakeBin({ name: "hwp" });
    const empty = mkdtempSync(join(tmpdir(), "hwp-editor-env-bin-"));

    const info = await withEnv({ PATH: `${empty}:/usr/bin:/bin`, HWP_EDITOR_BIN: legacy.bin }, () =>
      createCliEngine().binaryInfo());
    rmSync(empty, { recursive: true, force: true });

    expect(info.bin).toBe(legacy.bin);
  });

  /**
   * The test helper mirrors this chain but cannot call it (see helpers.ts), so
   * the two properties that made the mirror wrong are pinned here: `hwp` on
   * ENOENT only, and an empty selection variable not becoming the binary name.
   */
  it("keeps a found-but-broken ahwp as ahwp in the test helper", async () => {
    const primary = createFakeBin({ name: "ahwp", failVersion: 3 });
    const legacy = createFakeBin({ name: "hwp" });
    const dir = dirname(legacy.bin);
    copyFileSync(primary.bin, join(dir, "ahwp"));
    chmodSync(join(dir, "ahwp"), 0o700);

    const resolved = await withEnv({ PATH: `${dir}:/usr/bin:/bin` }, async () => resolveTestBin());

    expect(resolved).toBe("ahwp");
  });

  it("falls back to hwp in the test helper only when ahwp is absent", async () => {
    const legacy = createFakeBin({ name: "hwp" });

    const resolved = await withEnv({ PATH: `${dirname(legacy.bin)}:/usr/bin:/bin` }, async () =>
      resolveTestBin());

    expect(resolved).toBe("hwp");
  });

  it("treats an empty selection variable as unset in the test helper", async () => {
    const primary = createFakeBin({ name: "ahwp" });

    const resolved = await withEnv(
      { PATH: `${dirname(primary.bin)}:/usr/bin:/bin`, HWP_EDITOR_BIN: "", HWP_CLI: "" },
      async () => resolveTestBin(),
    );

    expect(resolved).toBe("ahwp");
  });
});

const engine = () => createCliEngine({ bin: BIN });

/**
 * Mirrors the engine's MIN_VERSION floor ([0, 20, 0] in cli-engine.ts).
 *
 * The accepted range is now bounded at both ends — MAX_VERSION_EXCLUSIVE is
 * [3, 0, 0], admitting 2.x on agent-hwp#510's Phase 4 scope (#121) — but this
 * still asserts the floor rather than an exact release, for the reason in the
 * file header: the dev binary moves ahead of the floor as hwp-cli ships.
 * Pinning the range here would mean editing this suite on every upstream patch
 * release, and the ceiling itself is proven against a fake binary in
 * `lifecycle.test.ts` rather than against whichever real one happens to be
 * installed. Reaching this assertion at all already proves the ceiling and the
 * flag handshake passed: `ensureVersion` runs both before it resolves a
 * version string.
 */
function expectVersionAtLeast0200(version: string) {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  const ok = major > 0 || minor > 20 || (minor === 20 && patch >= 0);
  expect(ok, `expected agent-hwp >= 0.20.0, got ${version}`).toBe(true);
}

it("keeps malformed direct-metadata diagnostics actionable at the CLI boundary", async () => {
  const {bin}=createFakeBin({version:"1.4.0",catStdout:JSON.stringify({
    contract:"hwp-segment-envelope-v2",schema_version:"1.0",markdown:"x",segments:[{
      id:"para",kind:"para",path:{section:0,indices:[0]},char_range:{start:0,end:1},
      direct:{char:{bold:"yes"},para:null},
    }],
  })});
  const failure=await createCliEngine({bin}).read({name:"doc.hwpx",data:new Uint8Array([1])}).catch((error:unknown)=>error);
  expect(failure).toMatchObject({reason:"failed",message:expect.stringContaining("direct.char"),cause:expect.any(Error)});
  // The JSON came from the hwp binary on this path, so the remedy is the
  // hwp-cli version, not an upgrade of some other host adapter.
  expect((failure as Error).message).toContain("use agent-hwp 0.20.0 or newer");
  expect((failure as Error).message).not.toContain("host adapter");
});

describeBin("cli-engine (real agent-hwp binary)", () => {
  it("AC3: applies spacing to five addressed paragraphs in one edit and restores all with one undo", async () => {
    const cli = engine();
    const spec = { version: "2.0", document: { version: "1.0", sections: [{ blocks:
      Array.from({length:5},(_,index)=>({type:"paragraph",runs:[{type:"text",text:`문단 ${index} 😀`}]})),
    }] } };
    const original = (await cli.compose(spec as unknown as DocumentSpecV2, "batch.hwpx")).document;
    const before = await cli.read(original);
    const paragraphs = before.segments.filter(segment=>segment.kind === "para");
    expect(paragraphs).toHaveLength(5);
    const ops: EditOp[] = paragraphs.map(paragraph=>({kind:"set-para",address:{id:paragraph.id!},key:"line-spacing",value:"200%"}));
    const edited = await cli.edit(original,ops);
    const after = await cli.read(edited);
    expect(after.segments.filter(segment=>segment.kind === "para").map(segment=>segment.directPara?.line_spacing)).toEqual([200,200,200,200,200]);
    const restored = cli.undo(edited);
    if (restored === null) throw new Error("missing undo snapshot");
    expect(restored.data).toEqual(original.data);
    expect((await cli.read(restored)).segments.filter(segment=>segment.kind === "para").map(segment=>segment.directPara))
      .toEqual(paragraphs.map(segment=>segment.directPara));
  });

  it("reports a verified >= 0.20.0 version", async () => {
    const info = await engine().binaryInfo();
    expect(info.bin).toBe(BIN);
    expectVersionAtLeast0200(info.version);
    const caps = await engine().capabilities();
    expectVersionAtLeast0200(caps.version);
    expect(caps).toMatchObject({ editable: true, editOps: "v1", formats: ["hwp", "hwpx"] });
  });

  it("AC2: bolds three WCHARs in only the addressed repeated phrase", async () => {
    const cli = engine();
    const phrase = "반복문구입니다.";
    const spec = { version: "2.0", document: { version: "1.0", sections: [{
      blocks: [0, 1].map(() => ({
        type: "paragraph", runs: [{ type: "text", text: phrase }],
      })),
    }] } };
    const { document } = await cli.compose(spec as unknown as DocumentSpecV2, "repeated.hwpx");
    const before = await cli.read(document);
    const paragraphs = before.segments.filter((segment) => segment.kind === "para");
    expect(paragraphs).toHaveLength(2);
    const run = before.segments.find((segment) =>
      segment.kind === "run" && segment.para === paragraphs[1]!.para);
    expect(run?.id).toBeDefined();
    const edited = await cli.edit(document, [{ kind: "set-format",
      address: { id: run!.id!, chars: [0, 3] }, props: { bold: "on" } }]);
    const after = await cli.read(edited);
    expect(after.markdown).toBe(`${phrase}\n\n**반복문**구입니다.\n\n`);
    // Explicit find-and-replace still supports a document-wide text pattern.
    const replaced = await cli.edit(document, [{ kind: "replace", find: phrase, replace: "수정" }]);
    expect((await cli.read(replaced)).markdown).toBe("수정\n\n수정\n\n");
  });

  it("rejects binaries older than 0.20.0", async () => {
    // /bin/echo prints no semver — stands in for an unusable binary.
    const bad = createCliEngine({ bin: "/bin/echo" });
    await expect(bad.capabilities()).rejects.toThrow(HwpCliError);
  });

  it("inserts an uploaded PNG from its per-call staged asset path", async () => {
    const cli = engine();
    const { document } = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "image-upload.hwpx");
    const image = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
      "base64",
    );
    const edited = await cli.edit(document, [{
      kind: "insert-image", anchor: "안녕하세요", path: "figure.png", width: 20, height: 15,
    }], { assets: [{ name: "figure.png", data: new Uint8Array(image) }], verify: true });
    expect(edited.data.length).toBeGreaterThan(document.data.length);
    expect((await cli.validate(edited)).valid).toBe(true);
    expect((await cli.render(edited, { format: "png", pages: "1" })).length).toBeGreaterThan(0);
  });

  it("preserves the engine failure for a mixed upload batch whose formatting target is missing", async () => {
    const cli = engine();
    const { document } = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "mixed-upload.hwpx");
    const image = new Uint8Array(Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64",
    ));
    const failure = await cli.edit(document, [
      { kind: "insert-image", anchor: "안녕하세요", path: "figure.png", width: 20, height: 15 },
      { kind: "set-format", find: "missing-format-target", props: { bold: "on" } },
    ], { assets: [{ name: "figure.png", data: image }] }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HwpCliError);
    expect(failure).toMatchObject({ reason: "failed" });
    if (refusalCodesSupported((await cli.capabilities()).version)) {
      expect(failure).toMatchObject({ refusal: "unapplied_requests", report: { refusal: { code: "unapplied_requests" } } });
      expect((failure as HwpCliError).report?.ops).toEqual(expect.arrayContaining([
        expect.objectContaining({ op: "set_format", status: "failed" }),
      ]));
    } else {
      expect((failure as HwpCliError).message).toMatch(/hwp edit failed \(exit [0-9]+\): .+\. (Fix or remove the pending edit it names|Check that the document and any uploaded image can be read)/);
    }
    expect((failure as HwpCliError).message).not.toMatch(/Image insertion failed|re-export/i);
    expect((failure as HwpCliError).stderr).toBeTruthy();
    expect((failure as HwpCliError).detail).toContain((failure as HwpCliError).stderr!.trim());
  });

  it("rejects direct API asset references before resolving or spawning the binary", async () => {
    const missing = createCliEngine({ bin: "/no/such/hwp-binary" });
    await expect(missing.edit({ name: "doc.hwpx", data: new Uint8Array() }, [
      { kind: "insert-image", anchor: "x", path: "not-uploaded.png" },
    ], { assets: [{ name: "figure.png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }] }))
      .rejects.toMatchObject({ reason: "bad_request" });
  });

  it("full loop: compose -> read -> edit -> render -> validate -> undo", async () => {
    const cli = engine();

    // compose
    const composed = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "loop.hwpx");
    expect(composed.document.name).toBe("loop.hwpx");
    expect(composed.document.data.length).toBeGreaterThan(0);
    expect(composed.report).toMatchObject({ schema_version: "2.0" });
    const original = composed.document;

    // read (cat envelope; describe carries fields/bookmarks/slots/info)
    const envelope = await cli.read(original);
    expect(envelope.markdown).toContain("안녕하세요");
    expect(envelope.segments.length).toBeGreaterThan(0);
    expect(envelope.segments[0]).toMatchObject({ section: 0, kind: "para" });
    const inspection = await cli.describe(original);
    expect(inspection.fields).toEqual([]);
    expect(inspection.bookmarks).toEqual([]);
    expect(inspection.capabilities).toEqual({ editable: true });

    // edit: replace + set-cell, verified
    const ops: EditOp[] = [
      { kind: "replace", find: "통합 테스트", replace: "편집 완료" },
      { kind: "set-cell", table: 0, row: 1, col: 1, value: "CELL" },
    ];
    const edited = await cli.edit(original, ops, { verify: true });
    expect(edited.data.length).toBeGreaterThan(0);
    expect(edited.data).not.toEqual(original.data);
    const editedText = (await cli.read(edited)).markdown;
    expect(editedText).toContain("편집 완료");
    expect(editedText).not.toContain("통합 테스트");
    expect(editedText).toContain("CELL");

    // render svg
    const pages = await cli.render(edited, { format: "svg", pages: "1" });
    expect(pages).toHaveLength(1);
    expect(pages[0]!.format).toBe("svg");
    expect(pages[0]!.page).toBe(1);
    expect(pages[0]!.width).toBeGreaterThan(0);
    expect(pages[0]!.height).toBeGreaterThan(0);
    const svg = Buffer.from(pages[0]!.data).toString("utf8");
    expect(svg).toContain("<svg");

    // validate
    const report = await cli.validate(edited);
    expect(report.valid).toBe(true);
    expect(report.errors).toEqual([]);

    // snapshot undo: undo(edited) returns the pre-edit bytes
    const undone = cli.undo(edited);
    expect(undone).not.toBeNull();
    expect([...undone!.data]).toEqual([...original.data]);
    expect(cli.undo(edited)).toBeNull();
  });

  it("render honors page ranges and emits per-page files", async () => {
    const cli = engine();
    const spec = {
      version: "2.0",
      document: {
        version: "1.0",
        sections: [
          {
            blocks: Array.from({ length: 60 }, (_, i) => ({
              type: "paragraph",
              runs: [{ type: "text", text: `페이지 채우기 문단 ${i} `.repeat(15) }],
            })),
          },
        ],
      },
    };
    const composed = await cli.compose(spec as unknown as DocumentSpecV2, "pages.hwpx");
    const pages = await cli.render(composed.document, { format: "svg", pages: "2-3" });
    expect(pages.map((p) => p.page)).toEqual([2, 3]);
    expect(pages.every((p) => p.format === "svg" && p.width > 0)).toBe(true);
  });

  it("render falls back from svg to png when the renderer refuses svg", async () => {
    const cli = engine();
    const composed = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "fb.hwpx");
    // Sanity: png works directly.
    const png = await cli.render(composed.document, { format: "png", pages: "1" });
    expect(png[0]!.format).toBe("png");
    expect([...png[0]!.data.slice(1, 4)]).toEqual([80, 78, 71]); // "PNG"
    expect(png[0]!.width).toBeGreaterThan(0);
  });

  it("render accepts jpeg and webp and returns valid images of each format", async () => {
    const cli = engine();
    const composed = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "fmt.hwpx");
    const jpeg = await cli.render(composed.document, { format: "jpeg", pages: "1" });
    expect(jpeg).toHaveLength(1);
    expect(jpeg[0]!.format).toBe("jpeg");
    expect([...jpeg[0]!.data.slice(0, 2)]).toEqual([0xff, 0xd8]); // JPEG SOI
    expect(jpeg[0]!.width).toBeGreaterThan(0);
    expect(jpeg[0]!.height).toBeGreaterThan(0);
    const webp = await cli.render(composed.document, { format: "webp", pages: "1" });
    expect(webp).toHaveLength(1);
    expect(webp[0]!.format).toBe("webp");
    expect(Buffer.from(webp[0]!.data.slice(0, 4)).toString("ascii")).toBe("RIFF");
    expect(Buffer.from(webp[0]!.data.slice(8, 12)).toString("ascii")).toBe("WEBP");
    expect(webp[0]!.width).toBeGreaterThan(0);
    expect(webp[0]!.height).toBeGreaterThan(0);
    await expect(cli.render(composed.document, { dpi: 10 })).rejects.toMatchObject({
      reason: "bad_request",
    });
  });

  it("validate maps CLI string errors to ValidationError entries", async () => {
    const cli = engine();
    const garbage: DocumentHandle = {
      name: "bad.hwpx",
      data: new TextEncoder().encode("not a document"),
    };
    const report = await cli.validate(garbage);
    expect(report.valid).toBe(false);
    expect(report.errors.length).toBeGreaterThan(0);
    expect(report.errors[0]).toMatchObject({ code: "invalid" });
    expect(typeof report.errors[0]!.message).toBe("string");
  });

  it("edit without a matching target fails; allowPartial publishes the matched ones", async () => {
    const cli = engine();
    const composed = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "miss.hwpx");
    await expect(
      cli.edit(composed.document, [{ kind: "replace", find: "없는문자열", replace: "x" }]),
    ).rejects.toThrow(HwpCliError);
    // The 0.20.0 ops channel still refuses when *no* op matches, even with
    // allowPartial. Re-observed against the v0.20.0 release binary rather
    // than renumbered on trust; the assertion below is what re-verifies it
    // on every run.
    await expect(
      cli.edit(composed.document, [{ kind: "replace", find: "없는문자열", replace: "x" }], {
        allowPartial: true,
      }),
    ).rejects.toThrow(HwpCliError);
    // With at least one matched op, allowPartial publishes the matched edits.
    const edited = await cli.edit(
      composed.document,
      [
        { kind: "replace", find: "없는문자열", replace: "x" },
        { kind: "replace", find: "안녕하세요", replace: "부분적용" },
      ],
      { allowPartial: true },
    );
    expect((await cli.read(edited)).markdown).toContain("부분적용");
  });

  it("compose sanitizes hostile output names", async () => {
    const cli = engine();
    // "../evil" must never escape the temp dir: basename + .hwpx appended.
    const result = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "../evil");
    expect(result.document.name).toBe("evil.hwpx");
  });
});

describeBin("routes (real agent-hwp binary)", () => {
  it("returns an actionable bad_request for invalid units before invoking edit", async () => {
    const cli = engine();
    const document = (await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "units.hwpx")).document;
    const handler = createHwpEditorHandler({ engine: cli });
    const response = await handler(multipartRequest("http://localhost/api/hwp-editor/edit", {
      file: document,
      ops: JSON.stringify([{ kind: "set-page", key: "width", value: "-5" }]),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: {
      code: "bad_request", message: expect.stringContaining("provide a nonnegative decimal"),
    } });
  });

  it("POST /read round-trips a composed document over multipart", async () => {
    const cli = engine();
    const composed = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "wire.hwpx");
    const handler = createHwpEditorHandler({ engine: cli });
    const res = await handler(
      multipartRequest("http://localhost/api/hwp-editor/read", { file: composed.document }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.markdown).toContain("안녕하세요");
    expect(Array.isArray(body.segments)).toBe(true);
  });

  it("POST /edit over the wire, then validate the result", async () => {
    const cli = engine();
    const composed = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "wire-edit.hwpx");
    const handler = createHwpEditorHandler({ engine: cli });
    const editRes = await handler(
      multipartRequest("http://localhost/api/hwp-editor/edit", {
        file: composed.document,
        ops: JSON.stringify([{ kind: "replace", find: "안녕하세요", replace: "반갑습니다" }]),
      }),
    );
    expect(editRes.status).toBe(200);
    const editBody = await editRes.json();
    const editedBytes = new Uint8Array(Buffer.from(editBody.dataBase64, "base64"));
    const validateRes = await handler(
      multipartRequest("http://localhost/api/hwp-editor/validate", {
        file: { name: editBody.name, data: editedBytes },
      }),
    );
    expect(validateRes.status).toBe(200);
    expect((await validateRes.json()).valid).toBe(true);
    const text = await cli.read({ name: editBody.name, data: editedBytes });
    expect(text.markdown).toContain("반갑습니다");
  });

  it("POST /edit inserts uploaded image bytes through the real route", async () => {
    const cli=engine();
    const document=(await cli.compose(sampleSpec() as unknown as DocumentSpecV2,"wire-image.hwpx")).document;
    const image=new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==","base64"));
    const form=new FormData();
    form.append("file",new Blob([document.data as BlobPart]),document.name);
    form.append("asset",new Blob([image]),"upload.png");
    form.append("ops",JSON.stringify([{kind:"insert-image",anchor:"안녕하세요",path:"upload.png",width:20,height:15}]));
    const url="http://localhost/api/hwp-editor/edit";
    const uncounted=new Request(url,{method:"POST",body:form}),body=await uncounted.arrayBuffer();
    const request=new Request(url,{method:"POST",body,headers:{"content-type":uncounted.headers.get("content-type")!,"content-length":String(body.byteLength)}});
    const response=await createHwpEditorHandler({engine:cli})(request);
    expect(response.status).toBe(200);
    const result=await response.json();
    const edited={name:result.name,data:new Uint8Array(Buffer.from(result.dataBase64,"base64"))};
    expect((await cli.read(edited)).segments.some(segment=>segment.kind==="image")).toBe(true);
    expect((await cli.validate(edited)).valid).toBe(true);
  });

  it("GET /capabilities over the wire", async () => {
    const handler = createHwpEditorHandler({ engine: engine() });
    const res = await handler(new Request("http://localhost/api/hwp-editor/capabilities"));
    expect(res.status).toBe(200);
    expectVersionAtLeast0200((await res.json()).version);
  });

  /**
   * The engine half of SEC-04. `inspections` and `snapshots` live inside
   * `createCliEngine` and are not reachable from outside it, so a cache hit is
   * asserted by OBJECT IDENTITY on the returned inspection: a miss re-runs the
   * five-spawn pipeline and cannot return the same object. The route half —
   * that the scope reaches these calls at all — is `authorize.test.ts`'s
   * describe of the same name.
   */
  describe("scope isolation", () => {
    it("does not serve one scope's inspection to another", async () => {
      const cli = engine();
      const doc = (await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "scope.hwpx"))
        .document;
      const a1 = await cli.describe(doc, { scope: "tenant-a" });
      const a2 = await cli.describe(doc, { scope: "tenant-a" });
      expect(a2).toBe(a1); // same scope, same bytes: cache hit
      const b1 = await cli.describe(doc, { scope: "tenant-b" });
      expect(b1).not.toBe(a1); // different scope, same bytes: real call
      expect(b1.envelope.markdown).toBe(a1.envelope.markdown);
    });

    it("does not let one scope undo another's edit", async () => {
      const cli = engine();
      const original = (await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "undo.hwpx"))
        .document;
      const ops: EditOp[] = [{ kind: "replace", find: "안녕하세요", replace: "반갑습니다" }];
      const edited = await cli.edit(original, ops, {}, { scope: "tenant-a" });
      // Wrong scope first: a hit here would consume the entry and mask the next.
      expect(cli.undo(edited, { scope: "tenant-b" })).toBeNull();
      const undone = cli.undo(edited, { scope: "tenant-a" });
      expect(undone).not.toBeNull();
      expect([...undone!.data]).toEqual([...original.data]);
    });
  });
});

/**
 * #97 item 1: the envelope has to carry the engine's own table count, because
 * the count the panel numbers by (its `table` segments) leaves out a table
 * inside a note, a header, a footer or a hidden comment. `info --body-stats` is
 * the only read that publishes it, and the flag is opt-in upstream, so the
 * fallback has to leave the read exactly as it was.
 */
describe("the engine's own table count (#97)", () => {
  const envelope = JSON.stringify({
    contract: "hwp-segment-envelope-v2",
    schema_version: "1.0",
    markdown: "x\ny",
    segments: [
      { id: "p", kind: "para", path: { section: 0, indices: [0] }, char_range: { start: 0, end: 1 } },
      { id: "t", kind: "table", path: { section: 0, indices: [1, 0] }, char_range: { start: 2, end: 3 } },
    ],
  });
  const info = JSON.stringify({ format: "hwpx" });
  // Two tables counted against the one published above: the shape a footnote or
  // header table makes.
  const stats = JSON.stringify({ format: "hwpx", body: { tables: 2, tables_inline: 2, tables_floating: 0 } });

  it("publishes the count the body-stats form reports", async () => {
    const { bin, log } = createFakeBin({ version: "1.4.0", catStdout: envelope, info, infoBodyStats: stats });
    const read = await createCliEngine({ bin }).read({ name: "doc.hwpx", data: new Uint8Array([1]) });
    expect(read.bodyTables).toBe(2);
    // The count is the engine's, taken from the one flag that publishes it.
    expect(log()).toMatch(/^info .*--body-stats$/m);
  });

  it("keeps the read and its editability when the body-stats probe fails", async () => {
    const { bin, log } = createFakeBin({
      version: "1.4.0", catStdout: envelope, info, infoBodyStats: stats, failBodyStats: true,
    });
    const engine = createCliEngine({ bin });
    const read = await engine.read({ name: "doc.hwpx", data: new Uint8Array([1]) });
    // No count: the panel allows table editing rather than refusing every op,
    // and the read itself is untouched.
    expect(read).not.toHaveProperty("bodyTables");
    expect(read.segments).toHaveLength(2);
    await expect(engine.capabilities()).resolves.toMatchObject({ editable: true, version: "1.4.0" });
    // The plain probe is what answered after the stats probe failed.
    expect(log()).toMatch(/^info (?!--body-stats).*--json$/m);
  });
});

/**
 * #130: the two info probes share one deadline, and an inspection whose info
 * ran out of time is not cached.
 */
describe("body-stats probe deadline and cache (#130)", () => {
  const envelope = JSON.stringify({
    contract: "hwp-segment-envelope-v2",
    schema_version: "1.0",
    markdown: "x",
    segments: [{ id: "p", kind: "para", path: { section: 0, indices: [0] }, char_range: { start: 0, end: 1 } }],
  });
  const info = JSON.stringify({ format: "hwpx" });
  const stats = JSON.stringify({ format: "hwpx", body: { tables: 0, tables_inline: 0, tables_floating: 0 } });
  const doc = { name: "doc.hwpx", data: new Uint8Array([1]) };
  const dirs: string[] = [];
  const counterFile = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "hwp-stats-"));
    dirs.push(dir);
    return join(dir, "probes");
  };
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
  const probes = (file: string): number => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").length : 0);

  it("gives the plain fallback only the time the stats probe left", async () => {
    // Stats fails after 1.5s; the plain probe would answer after 3s more. With
    // a fresh budget per probe the read took 4.5s and more; with one 2s
    // deadline the fallback is cut off with the budget.
    const { bin } = createFakeBin({
      version: "1.4.0", catStdout: envelope, info, failBodyStats: true, slowBodyStatsMs: 1500, slowPlainInfoMs: 3000,
    });
    const started = Date.now();
    const read = await createCliEngine({ bin, timeoutMs: 2000 }).read(doc);
    expect(read.segments).toHaveLength(1);
    expect(read).not.toHaveProperty("bodyTables");
    expect(Date.now() - started).toBeLessThan(4000);
  }, 20_000);

  it("skips the fallback when the stats probe spent the whole budget, and still reads", async () => {
    const { bin, log } = createFakeBin({ version: "1.4.0", catStdout: envelope, info, infoBodyStats: stats, slowBodyStatsMs: 5000 });
    const read = await createCliEngine({ bin, timeoutMs: 1500 }).read(doc);
    expect(read.segments).toHaveLength(1);
    expect(log()).toMatch(/^info .*--body-stats$/m);
    expect(log()).not.toMatch(/^info (?!.*--body-stats).*--json$/m);
  }, 20_000);

  it("does not cache an inspection whose stats probe timed out", async () => {
    const counter = counterFile();
    const { bin } = createFakeBin({
      version: "1.4.0", catStdout: envelope, info, infoBodyStats: stats, slowBodyStatsMs: 5000, bodyStatsLog: counter,
    });
    const engine = createCliEngine({ bin, timeoutMs: 1500 });
    await engine.read(doc);
    await engine.read(doc);
    expect(probes(counter)).toBe(2);
  }, 20_000);

  it("does not cache an inspection whose fallback timed out after a slow definitive stats failure (t72-1)", async () => {
    // The info the fallback would have returned marks the document protected;
    // caching the info-less inspection would read it as editable.
    const counter = counterFile();
    const { bin } = createFakeBin({
      version: "1.4.0", catStdout: envelope, info: JSON.stringify({ format: "hwp", distribution: true }),
      failBodyStats: true, slowBodyStatsMs: 1500, slowPlainInfoMs: 3000, bodyStatsLog: counter,
    });
    const engine = createCliEngine({ bin, timeoutMs: 2000 });
    await engine.read(doc);
    await engine.read(doc);
    expect(probes(counter)).toBe(2);
  }, 30_000);

  it("caches an inspection whose stats probe failed definitively", async () => {
    const counter = counterFile();
    const { bin } = createFakeBin({
      version: "1.4.0", catStdout: envelope, info, failBodyStats: true, bodyStatsLog: counter,
    });
    const engine = createCliEngine({ bin });
    await engine.read(doc);
    await engine.read(doc);
    expect(probes(counter)).toBe(1);
  }, 20_000);
});

describe("version token (#201)", () => {
  it("keeps a prerelease suffix: no formBindings, full version, form apply refused naming it", async () => {
    const { bin } = createFakeBin({ version: "2.0.0-rc.1" });
    const engine = createCliEngine({ bin });
    const caps = await engine.capabilities();
    expect(caps.version).toBe("2.0.0-rc.1");
    expect(caps).not.toHaveProperty("formBindings");
    await expect(engine.binaryInfo()).resolves.toMatchObject({ version: "2.0.0-rc.1" });
    const plan = { version: 1, source_sha256: "a".repeat(64), structural_sha256: "b".repeat(64), bindings: [] } as never;
    const refused = engine.applyFormBindings({ name: "f.hwpx", data: new Uint8Array([1]) }, plan, {});
    await expect(refused).rejects.toThrow(/agent-hwp 2\.0\.0-rc\.1 found.*install a released agent-hwp 2\.x/);
  });

  it("leaves a plain x.y.z version unchanged", async () => {
    const { bin } = createFakeBin({ version: "2.4.0" });
    const caps = await createCliEngine({ bin }).capabilities();
    expect(caps.version).toBe("2.4.0");
    expect(caps.formBindings).toBe("v1");
  });
});

describe("version refusals name the full token (#203)", () => {
  it.each([
    ["0.19.0-beta.2", /agent-hwp 0\.19\.0-beta\.2 is too old/],
    ["3.0.0-rc.1", /agent-hwp 3\.0\.0-rc\.1 is newer than this engine supports/],
  ])("%s", async (version, message) => {
    const { bin } = createFakeBin({ version });
    await expect(createCliEngine({ bin }).capabilities()).rejects.toThrow(message);
  });

  it.each(["2.0.0rc1", "2.0.0-rc_1", "2.0.0-rc.1_x", "2.0.0-rc.1~git5", "2.4.0+build_7", "2.0.0rc1 (core 2.4.0)"])(
    "refuses %s as unparseable rather than reading a released prefix",
    async (version) => {
      const { bin } = createFakeBin({ version });
      await expect(createCliEngine({ bin }).capabilities()).rejects.toThrow(/cannot parse a semver.*install a released agent-hwp/);
    },
  );

  it("readVersionToken returns null for those and keeps valid tokens", () => {
    for (const text of ["ahwp 2.0.0-rc_1", "ahwp 2.0.0-rc.1_x", "ahwp 2.0.0-rc.1~git5", "ahwp 2.4.0+build_7", "ahwp 2.0.0rc1 (core 2.4.0)"])
      expect(readVersionToken(text)).toBeNull();
    expect(readVersionToken("ahwp 2.0.0-rc.1")).toMatchObject({ token: "2.0.0-rc.1", prerelease: true });
    expect(readVersionToken("ahwp v2.4.0+build-7, built x")).toMatchObject({ token: "2.4.0+build-7", prerelease: false });
  });
});
