/**
 * Compose assets and render diagnostics over HTTP (#244 P0-b).
 *
 * Two blocks. The first drives the routes against an in-memory engine: the
 * request shapes, every refusal they can produce, and the capability lines
 * that decide them, with no binary involved. The second runs the released
 * binary, because only it can say whether a document was really written from
 * an uploaded image, what its own render report holds, and whether the
 * staging directory outlived the call.
 *
 * The staging cases own a private `workRoot` each and list that directory
 * alone, so a neighbouring worker's temp files are never read as leftovers.
 *
 * The two divergences this file pins, both stated in the PR: `POST /compose`
 * chooses its branch by content type rather than by the presence of an
 * `asset` part, so a multipart caller with no uploads takes the asset branch
 * and is treated exactly like the JSON shape; and an absent capability is
 * answered `unavailable` (503), the shared sentence every transport uses,
 * rather than the `bad_request` its neighbouring image gates return.
 */

import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import {
  COMPOSE_ASSETS_MIN_VERSION,
  RENDER_DIAGNOSTICS_MIN_VERSION,
  composeAssetsVersionSupported,
  parseRenderReport,
  renderDiagnosticsVersionSupported,
} from "@hwp-editor/core";
import type {
  Capabilities,
  DocumentHandle,
  DocumentSpecV2,
  HwpEngine,
  PageImage,
  RenderDiagnostics,
  RenderOptions,
} from "@hwp-editor/core";

import { createCliEngine, readVersionToken } from "../src/cli-engine.js";
import { createHwpEditorHandler } from "../src/routes.js";
import { createFakeBin, disposeFakeBins } from "./fake-bin.js";
import {
  BIN,
  REQUIRE_BIN,
  hwpxBytes,
  jsonRequest,
  multipartRequest,
  requiredSuiteFailure,
  sampleSpec,
} from "./helpers.js";

const BASE = "http://localhost/api/hwp-editor";

/** Must pass routes.ts's magic-byte sniff to reach any route that takes a file. */
const DOC: DocumentHandle = { name: "sample.hwpx", data: hwpxBytes() };

/** A 1x1 PNG; the smallest image the engine accepts, and a real signature. */
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/** JPEG magic bytes under a `.png` name: the extension/signature disagreement. */
const MISLABELLED = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

const png = (name = "photo.png") => ({ name, data: PNG });

/**
 * The engine's own report for a one-page render, byte for byte as 2.7.0 wrote
 * it. Borrowed from core's fixtures rather than retyped: it is the artifact
 * `parseRenderReport` was written against, and a host engine's answer is
 * validated by that same function at this boundary.
 */
const REPORT = JSON.parse(
  readFileSync(new URL("../../core/test/fixtures/render-report-v1.json", import.meta.url), "utf8"),
) as RenderDiagnostics["report"];

/** A spec naming exactly one image, as the editor builds it. */
function imageSpec(imagePath = "assets/photo.png") {
  return {
    version: "2.0",
    document: {
      version: "1.0",
      sections: [
        {
          blocks: [
            { type: "paragraph", runs: [{ type: "text", text: "그림" }] },
            { type: "image", path: imagePath, width_mm: 20, height_mm: 20 },
          ],
        },
      ],
    },
  };
}

/**
 * One page of a stub render. Its page number, format and dpi are the ones in
 * `REPORT` above, because the route hands a host's diagnostics back through
 * `renderDiagnosticsFrom`, which refuses a report describing another render
 * than the pages returned: a stub with its own numbers would only ever test
 * that refusal.
 */
const page = (): PageImage => ({
  page: 1,
  width: 100,
  height: 200,
  dpi: 96,
  format: "png",
  data: new Uint8Array([60]),
});

/** In-memory HwpEngine stub: the route shape needs no binary. */
function stubEngine(overrides: Partial<HwpEngine> = {}): HwpEngine {
  return {
    async read() {
      return { markdown: "# hi", segments: [] };
    },
    async render(): Promise<PageImage[]> {
      return [page()];
    },
    async edit(document: DocumentHandle) {
      return { name: document.name, data: new Uint8Array([9]) };
    },
    async compose(_spec, name: string) {
      return { document: { name, data: new Uint8Array([7, 7]) }, report: { ok: true } };
    },
    async validate() {
      return { valid: true, errors: [] };
    },
    async capabilities(): Promise<Capabilities> {
      // A host that advertises both capabilities; the gates are tested by
      // overriding this, never by the default.
      return {
        version: "2.7.0",
        editable: true,
        formats: ["hwp", "hwpx"],
        composeAssets: "v1",
        renderDiagnostics: "v1",
      };
    },
    ...overrides,
  };
}

/** The base64 a route sends back for a document's bytes. */
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");

describe("compose assets (stub engine)", () => {
  it("composes from a JSON body without reading capabilities, exactly as before", async () => {
    const calls: Parameters<HwpEngine["compose"]>[] = [];
    const engine = stubEngine({
      async capabilities() {
        throw new Error("the JSON shape must not read capabilities");
      },
      async compose(...args) {
        calls.push(args);
        return { document: { name: args[1], data: new Uint8Array([7, 7]) }, report: { ok: true } };
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(jsonRequest(`${BASE}/compose`, { spec: imageSpec(), name: "out.hwpx" }));

    expect(res.status).toBe(200);
    // Two arguments: no options object at all, which is the shape this route
    // has always had and the one an older host is written against.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    expect(calls[0]![0]).toEqual(imageSpec());
    expect(calls[0]![1]).toBe("out.hwpx");
    expect(await res.json()).toEqual({
      name: "out.hwpx",
      dataBase64: b64([7, 7]),
      report: { ok: true },
    });
  });

  it("stages an uploaded image once the host advertises composeAssets v1", async () => {
    const calls: Parameters<HwpEngine["compose"]>[] = [];
    let capabilityReads = 0;
    const engine = stubEngine({
      async capabilities() {
        capabilityReads += 1;
        return { version: "2.7.0", editable: true, formats: ["hwpx"], composeAssets: "v1" };
      },
      async compose(...args) {
        calls.push(args);
        return { document: { name: args[1], data: new Uint8Array([3]) } };
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "figured.hwpx",
        asset: png(),
      }),
    );

    expect(res.status).toBe(200);
    // One read, and only after the pairing passed: the gate is the last thing
    // before the call, not the first thing after the parse.
    expect(capabilityReads).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]![2]).toEqual({ assets: [{ name: "photo.png", data: PNG }] });
    // A compose result with no report sends no `report` key.
    expect(await res.json()).toEqual({ name: "figured.hwpx", dataBase64: b64([3]) });
  });

  it("accepts a multipart request that uploads nothing, gating nothing for it", async () => {
    const calls: Parameters<HwpEngine["compose"]>[] = [];
    const engine = stubEngine({
      async capabilities() {
        throw new Error("no uploads means no capability gate");
      },
      async compose(...args) {
        calls.push(args);
        return { document: { name: args[1], data: new Uint8Array([4]) } };
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(sampleSpec()),
        name: "plain.hwpx",
      }),
    );

    expect(res.status).toBe(200);
    // The branch is chosen by content type, so this caller reaches the asset
    // code with zero uploads: an empty options object, never a gate and never
    // the JSON shape's two arguments.
    expect(calls).toHaveLength(1);
    expect(calls[0]![2]).toEqual({});
    expect(await res.json()).toEqual({ name: "plain.hwpx", dataBase64: b64([4]) });
  });

  it("refuses a multipart compose whose fields are not the three it accepts", async () => {
    const handler = createHwpEditorHandler({ engine: stubEngine(), sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "out.hwpx",
        destination: "/tmp/elsewhere",
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("bad_request");
    expect(body.error.message).toContain('"destination"');
  });

  it("refuses a spec field that is not an object, and a name that is empty", async () => {
    const handler = createHwpEditorHandler({ engine: stubEngine(), sessions: false });

    const badSpec = await handler(
      multipartRequest(`${BASE}/compose`, { spec: "[1, 2]", name: "out.hwpx" }),
    );
    expect(badSpec.status).toBe(400);
    expect((await badSpec.json()).error.message).toMatch(/field "spec" must be a DocumentSpec v2 JSON object/);

    const badName = await handler(
      multipartRequest(`${BASE}/compose`, { spec: JSON.stringify(imageSpec()), name: "" }),
    );
    expect(badName.status).toBe(400);
    expect((await badName.json()).error.message).toMatch(/field "name" must be a non-empty string/);
  });

  it("refuses a spec path no upload supplies, before reading capabilities", async () => {
    const engine = stubEngine({
      async capabilities() {
        throw new Error("a pairing mistake is answered by name, not by a version");
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "out.hwpx",
        asset: png("other.png"),
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("bad_request");
    expect(body.error.message).toContain('"assets/photo.png"');
    expect(body.error.message).toContain('"photo.png"');
  });

  it("refuses an upload the spec never names", async () => {
    const handler = createHwpEditorHandler({ engine: stubEngine(), sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "out.hwpx",
        asset: [png(), png("spare.png")],
      }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/"spare\.png" is not referenced by the spec/);
  });

  it("refuses a spec path that leaves the spec directory, even when an upload matches", async () => {
    const handler = createHwpEditorHandler({ engine: stubEngine(), sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec("../../etc/photo.png")),
        name: "out.hwpx",
        asset: png(),
      }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/must be a relative path of normal components/);
  });

  it("refuses a spec path that would become the composed document's own directory", async () => {
    // The route writes the spec and the images into a private directory and
    // then writes the composed document there too, so a path below the name it
    // was given would leave the result nowhere to be written. Reserved here
    // with the engine's own sanitizer, before the capability read for the same
    // reason a pairing mistake is.
    const engine = stubEngine({
      async capabilities() {
        throw new Error("a path mistake is answered by name, not by a version");
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec("assets.hwpx/photo.png")),
        name: "assets.hwpx",
        asset: png(),
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("bad_request");
    expect(body.error.message).toContain('collides with the composed document "assets.hwpx"');

    // Case-folded, as the staged paths themselves are.
    const folded = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec("ASSETS.HWPX/photo.png")),
        name: "assets.hwpx",
        asset: png(),
      }),
    );
    expect(folded.status).toBe(400);
    expect((await folded.json()).error.message).toContain('collides with the composed document "assets.hwpx"');

    // A directory of another name is composed normally, so the refusal above
    // is the reserved name and not every subdirectory.
    const normal = createHwpEditorHandler({ engine: stubEngine(), sessions: false });
    const other = await normal(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec("assets/photo.png")),
        name: "assets.hwpx",
        asset: png(),
      }),
    );
    expect(other.status).toBe(200);
  });

  it("refuses an upload whose bytes do not match its extension", async () => {
    const handler = createHwpEditorHandler({ engine: stubEngine(), sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "out.hwpx",
        asset: { name: "photo.png", data: MISLABELLED },
      }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/extension does not match its contents/);
  });

  it("refuses assets on a host without the capability, then composes without them", async () => {
    const calls: Parameters<HwpEngine["compose"]>[] = [];
    const engine = stubEngine({
      async capabilities() {
        return { version: "2.6.9", editable: true, formats: ["hwpx"] };
      },
      async compose(...args) {
        calls.push(args);
        return { document: { name: args[1], data: new Uint8Array([5]) } };
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const refused = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "out.hwpx",
        asset: png(),
      }),
    );

    // 503, not 400: an absent capability is the shared `unavailable` sentence
    // every transport uses (the same one the CLI engine answers with).
    expect(refused.status).toBe(503);
    const refusal = await refused.json();
    expect(refusal.error.code).toBe("unavailable");
    expect(refusal.error.message).toContain(`${COMPOSE_ASSETS_MIN_VERSION} or newer`);
    expect(calls).toEqual([]);

    const composed = await handler(jsonRequest(`${BASE}/compose`, { spec: imageSpec(), name: "out.hwpx" }));
    expect(composed.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
  });
});

describe("render diagnostics (stub engine)", () => {
  it("renders without asking for a report when the request does not opt in", async () => {
    let diagnosticsCalls = 0;
    const engine = stubEngine({
      renderDiagnostics: async () => {
        diagnosticsCalls += 1;
        return { version: 1, pages: [page()], report: REPORT } as RenderDiagnostics;
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(multipartRequest(`${BASE}/render`, { file: DOC, pages: "1" }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pages).toHaveLength(1);
    // No key at all, not `diagnostics: undefined`: a legacy client reads this
    // body with a parser that predates the field.
    expect(Object.hasOwn(body, "diagnostics")).toBe(false);
    expect(diagnosticsCalls).toBe(0);
  });

  it("returns the host's report beside the pages when the request opts in", async () => {
    let seen: RenderOptions | undefined;
    const engine = stubEngine({
      async renderDiagnostics(_document: DocumentHandle, options?: RenderOptions) {
        seen = options;
        return { version: 1, pages: [page()], report: REPORT };
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/render`, { file: DOC, pages: "1", dpi: "96", diagnostics: "true" }),
    );

    expect(res.status).toBe(200);
    expect(seen).toEqual({ pages: "1", dpi: 96 });
    const body = await res.json();
    expect(body.diagnostics.version).toBe(1);
    expect(body.diagnostics.report.contract).toBe("hwp-render-report-v1");
    expect(body.pages).toHaveLength(1);
  });

  it("refuses diagnostics from a host that has no renderDiagnostics, and still renders", async () => {
    const handler = createHwpEditorHandler({ engine: stubEngine(), sessions: false });

    const refused = await handler(
      multipartRequest(`${BASE}/render`, { file: DOC, pages: "1", diagnostics: "true" }),
    );

    expect(refused.status).toBe(503);
    const refusal = await refused.json();
    expect(refusal.error.code).toBe("unavailable");
    expect(refusal.error.message).toContain(`${RENDER_DIAGNOSTICS_MIN_VERSION} or newer`);

    const rendered = await handler(multipartRequest(`${BASE}/render`, { file: DOC, pages: "1" }));
    expect(rendered.status).toBe(200);
    const body = await rendered.json();
    expect(body.pages).toHaveLength(1);
    expect(Object.hasOwn(body, "diagnostics")).toBe(false);
  });

  it("refuses a host report that does not validate, rather than publishing it", async () => {
    // A report no host should send: the contract alone and none of the fields
    // `parseRenderReport` reads, so the route's own validation is the refusal.
    const engine = stubEngine({
      async renderDiagnostics() {
        return { version: 1, pages: [page()], report: { contract: "hwp-render-report-v1" } } as RenderDiagnostics;
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(multipartRequest(`${BASE}/render`, { file: DOC, diagnostics: "true" }));

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("failed");
    expect(body.error.message).toMatch(/^invalid render report: /);
  });

  it("refuses a well-formed report that describes another render than the pages it came with", async () => {
    // Nothing here is malformed: the report is core's own 2.7.0 artifact with
    // a two-page selection, and the host returned one image. Publishing its
    // findings above that image would attribute another render's substitutions
    // to it, so the boundary that re-checks a host's answer is the refusal.
    const twoPages = { ...REPORT, total_pages: 2, selected_pages: [1, 2] };
    const engine = stubEngine({
      async renderDiagnostics() {
        return { version: 1, pages: [page()], report: twoPages };
      },
    });
    const handler = createHwpEditorHandler({ engine, sessions: false });

    const res = await handler(multipartRequest(`${BASE}/render`, { file: DOC, pages: "1", diagnostics: "true" }));

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("failed");
    expect(body.error.message).toMatch(
      /^invalid render report: report\.selected_pages names page 2, which the host returned no image for/,
    );
  });

  it("advertises each capability on its own line, so one can be absent alone", async () => {
    // The version admits both, but this host implements no renderDiagnostics:
    // the version alone must not advertise a method that is not there.
    const hostWithout = createHwpEditorHandler({
      engine: stubEngine({ capabilities: async () => ({ version: "2.7.0", editable: true, formats: ["hwpx"], composeAssets: "v1", renderDiagnostics: "v1" }) }),
      sessions: false,
    });
    const one = await (await hostWithout(new Request(`${BASE}/capabilities`))).json();
    expect(one.composeAssets).toBe("v1");
    expect(Object.hasOwn(one, "renderDiagnostics")).toBe(false);

    // Below both floors, the advertisement is withdrawn even when claimed.
    const below = createHwpEditorHandler({
      engine: stubEngine({
        capabilities: async () => ({ version: "2.6.9", editable: true, formats: ["hwpx"], composeAssets: "v1", renderDiagnostics: "v1" }),
        renderDiagnostics: async () => ({ version: 1, pages: [page()], report: REPORT }),
      }),
      sessions: false,
    });
    const two = await (await below(new Request(`${BASE}/capabilities`))).json();
    expect(Object.hasOwn(two, "composeAssets")).toBe(false);
    expect(Object.hasOwn(two, "renderDiagnostics")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The released binary. Only it can answer whether a compose really staged an
// uploaded image, what the engine's own report holds, and whether the staging
// directory outlived the call.
// ---------------------------------------------------------------------------

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
afterEach(disposeFakeBins);

/** A private work root for one engine, so leftovers are read from it alone. */
function ownRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "hwp-compose-assets-root-"));
  roots.push(root);
  return root;
}

/** Per-call work directories only: the fakes have their own prefix. */
function workDirs(root: string): Set<string> {
  return new Set(readdirSync(root).filter((name) => name.startsWith("hwp-editor-")));
}

function newWorkDirs(root: string, before: Set<string>): string[] {
  return [...workDirs(root)].filter((name) => !before.has(name));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait until the fake has logged the named subcommand. Spawning a `#!/bin/sh`
 * fake costs a few hundred ms under vitest, so a fixed delay before the abort
 * races the spawn: what this case must abort is a child that is already
 * running.
 */
async function waitForSpawn(log: () => string, subcommand: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (new RegExp(`^${subcommand}\\b`, "m").test(log())) return;
    await sleep(25);
  }
  throw new Error(`fake hwp never ran ${subcommand}; log: ${log()}`);
}

let binaryProbe = "";
try {
  const out = execFileSync(BIN, ["--version"], { encoding: "utf8" });
  const version = readVersionToken(out)?.token ?? "";
  if (!composeAssetsVersionSupported(version) || !renderDiagnosticsVersionSupported(version)) {
    binaryProbe = `${BIN} --version printed ${JSON.stringify(out.trim())}, and compose assets and render diagnostics need stable agent-hwp >= ${COMPOSE_ASSETS_MIN_VERSION}`;
  }
} catch (error) {
  binaryProbe = `${BIN} --version failed (${(error as Error).message.split("\n")[0]}); compose assets and render diagnostics need stable agent-hwp >= ${COMPOSE_ASSETS_MIN_VERSION}`;
}

const describeReal =
  binaryProbe === ""
    ? describe
    : REQUIRE_BIN
      ? (name: string, _fn: () => void) => requiredSuiteFailure(name, binaryProbe)
      : describe.skip;

describeReal("compose assets and render diagnostics (released binary)", () => {
  it("composes a document from an uploaded image and leaves no staging directory", async () => {
    const root = ownRoot();
    const engine = createCliEngine({ bin: BIN, workRoot: root });
    const handler = createHwpEditorHandler({ engine, sessions: false });
    const before = workDirs(root);

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "figured.hwpx",
        asset: png(),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.name).toBe("figured.hwpx");
    const data = Buffer.from(body.dataBase64, "base64");
    // A real document, not a placeholder: HWPX is a zip container.
    expect(data.subarray(0, 2).toString("latin1")).toBe("PK");
    expect(data.length).toBeGreaterThan(1_000);
    // The engine's own compile report counted the image it found beside the
    // spec — the one fact that separates "staged" from "silently dropped".
    expect(body.report).toMatchObject({ images: 1 });
    // Removed on success, before the response was written.
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 60_000);

  it("returns the engine's own render report when the request opts in", async () => {
    const cli = createCliEngine({ bin: BIN });
    const composed = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "diagnostics.hwpx");
    const handler = createHwpEditorHandler({ engine: cli, sessions: false });

    const res = await handler(
      multipartRequest(`${BASE}/render`, {
        file: composed.document,
        pages: "1",
        format: "png",
        diagnostics: "true",
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pages).toHaveLength(1);
    expect(body.diagnostics.version).toBe(1);
    const report = parseRenderReport(body.diagnostics.report);
    expect(report.contract).toBe("hwp-render-report-v1");
    expect(report.selected_pages).toEqual([1]);
    expect(report.total_pages).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("reads the report of a fractional dpi render instead of failing the call", async () => {
    // The finding's repro, on the engine that writes it: 2.7.0 answers a
    // --dpi 96.000001 request with dpi 96 in its report. Read as an exact
    // inequality, that rounded report was refused as another resolution's
    // after the render had already succeeded.
    const document: DocumentHandle = {
      name: "textbox-table.hwpx",
      data: new Uint8Array(readFileSync(new URL("./fixtures/textbox-table.hwpx", import.meta.url))),
    };
    const diagnostics = await createCliEngine({ bin: BIN }).renderDiagnostics(document, {
      pages: "1",
      format: "png",
      dpi: 96.000001,
    });

    // A single selected page keeps the -o name, so this is the branch where
    // the page number comes from the request; 2.7.0 writes `page.png` here and
    // its report names page 1, so the check still passes on released output.
    expect(diagnostics.pages).toHaveLength(1);
    expect(diagnostics.pages[0]?.page).toBe(1);
    expect(diagnostics.pages[0]?.dpi).toBe(96.000001);
    expect(diagnostics.report.dpi).toBe(96);
  }, 60_000);

  it("renders the same document without a report when the request does not ask", async () => {
    const cli = createCliEngine({ bin: BIN });
    const composed = await cli.compose(sampleSpec() as unknown as DocumentSpecV2, "plain.hwpx");
    const handler = createHwpEditorHandler({ engine: cli, sessions: false });

    const res = await handler(multipartRequest(`${BASE}/render`, { file: composed.document, pages: "1" }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pages).toHaveLength(1);
    expect(Object.hasOwn(body, "diagnostics")).toBe(false);
  }, 60_000);

  it("advertises both capabilities on the released binary", async () => {
    const handler = createHwpEditorHandler({ engine: createCliEngine({ bin: BIN }), sessions: false });

    const body = await (await handler(new Request(`${BASE}/capabilities`))).json();

    expect(body.composeAssets).toBe("v1");
    expect(body.renderDiagnostics).toBe("v1");
  }, 60_000);
});

/**
 * The staging directory's fate when the call does not succeed, driven by the
 * fake binary: the released engine finishes a compose too quickly to abort
 * deterministically, and a refused compose is one argv away either way.
 */
describe("compose staging cleanup (fake binary)", () => {
  it("removes the staging directory when the request is aborted", async () => {
    const { bin, log } = createFakeBin({ version: "2.7.0", mode: "hang" });
    const root = ownRoot();
    const engine = createCliEngine({ bin, timeoutMs: 30_000, workRoot: root });
    const handler = createHwpEditorHandler({ engine, sessions: false });
    const controller = new AbortController();
    const request = new Request(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "aborted.hwpx",
        asset: png(),
      }),
      { signal: controller.signal },
    );
    const before = workDirs(root);

    const pending = handler(request);
    await waitForSpawn(log, "compose");
    controller.abort();
    const res = await pending;

    expect(res.status).toBe(499);
    expect(await res.json()).toMatchObject({ error: { code: "cancelled" } });
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);

  it("removes the staging directory when the engine refuses the compose", async () => {
    const { bin } = createFakeBin({ version: "2.7.0", mode: "fail" });
    const root = ownRoot();
    const engine = createCliEngine({ bin, workRoot: root });
    const handler = createHwpEditorHandler({ engine, sessions: false });
    const before = workDirs(root);

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "refused.hwpx",
        asset: png(),
      }),
    );

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("failed");
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);

  it("refuses assets on a host below the floor without ever running compose", async () => {
    const { bin, log } = createFakeBin({ version: "2.6.0" });
    const root = ownRoot();
    const engine = createCliEngine({ bin, workRoot: root });
    const handler = createHwpEditorHandler({ engine, sessions: false });
    const before = workDirs(root);

    const res = await handler(
      multipartRequest(`${BASE}/compose`, {
        spec: JSON.stringify(imageSpec()),
        name: "stale.hwpx",
        asset: png(),
      }),
    );

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error.code).toBe("unavailable");
    expect(body.error.message).toContain(`${COMPOSE_ASSETS_MIN_VERSION} or newer`);
    // Refused before the subcommand, so neither a document nor a staging
    // directory was produced.
    expect(log().split("\n").some((line) => line.startsWith("compose"))).toBe(false);
    expect(newWorkDirs(root, before)).toEqual([]);

    // And the same host advertises neither capability.
    const capabilities = await (await handler(new Request(`${BASE}/capabilities`))).json();
    expect(Object.hasOwn(capabilities, "composeAssets")).toBe(false);
    expect(Object.hasOwn(capabilities, "renderDiagnostics")).toBe(false);
  }, 30_000);

  it("refuses assets to a direct caller of the CLI engine below the floor", async () => {
    // The route's capability read already refuses such a host, so this pins
    // the engine's own floor for a caller that never goes through the route.
    const { bin, log } = createFakeBin({ version: "2.6.0" });
    const root = ownRoot();
    const cli = createCliEngine({ bin, workRoot: root });
    const before = workDirs(root);

    await expect(cli.compose(imageSpec() as unknown as DocumentSpecV2, "stale.hwpx", { assets: [png()] }))
      .rejects.toMatchObject({
        reason: "unavailable",
        message: expect.stringContaining(`${COMPOSE_ASSETS_MIN_VERSION} or newer`),
      });
    expect(log().split("\n").some((line) => line.startsWith("compose"))).toBe(false);
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);

  it("refuses a spec path that would become the composed document's own directory, without composing", async () => {
    // The engine writes the composed document into the staging directory under
    // the sanitized name, so a path below that name would take the place the
    // document is written to.
    const { bin, log } = createFakeBin({ version: "2.7.0" });
    const root = ownRoot();
    const cli = createCliEngine({ bin, workRoot: root });
    const before = workDirs(root);

    await expect(cli.compose(imageSpec("out.hwpx/photo.png") as unknown as DocumentSpecV2, "out.hwpx", { assets: [png()] }))
      .rejects.toMatchObject({
        code: "bad_request",
        message: expect.stringContaining('collides with the composed document "out.hwpx"'),
      });
    expect(log().split("\n").some((line) => line.startsWith("compose"))).toBe(false);
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);

  it("cancels a compose whose signal arrives in the third argument, as it did before compose took options", async () => {
    // `compose` took call options as its third argument until this change. A
    // caller compiled against that signature passes `{ signal }` in the place
    // the compose options now occupy; reading it as options would drop the
    // signal and let the run outlive the caller that gave up on it.
    const { bin, log } = createFakeBin({ version: "2.7.0", mode: "hang" });
    const root = ownRoot();
    const cli = createCliEngine({ bin, timeoutMs: 30_000, workRoot: root });
    const before = workDirs(root);
    const controller = new AbortController();

    const pending = cli.compose(imageSpec() as unknown as DocumentSpecV2, "stale.hwpx", { signal: controller.signal });
    await waitForSpawn(log, "compose");
    controller.abort();

    // A dropped signal shows up as a run that never ends, so the outcome is
    // read against a deadline of its own rather than the engine's timeout: a
    // case that only fails by timing out says nothing about the signal.
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      pending.then(
        () => "resolved",
        (cause: unknown) => String((cause as { reason?: string }).reason),
      ),
      new Promise<string>(resolve => {
        deadline = setTimeout(() => resolve("still running after abort"), 5_000);
      }),
    ]);
    clearTimeout(deadline);

    expect(outcome).toBe("cancelled");
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// The CLI render path's own report. The released engine writes a report that
// describes the pages it wrote, so a report that disagrees with them, or one
// left behind by an attempt that failed, needs a producer of its own.
// ---------------------------------------------------------------------------

/** What one format's attempt writes: its page files and its report, if any. */
type RenderAttemptPlan = {
  files: string[];
  /** The report this attempt writes, or null to write no report at all. */
  report: RenderDiagnostics["report"] | null;
  /** `<svg>` root for the .svg file this attempt writes. */
  svg?: string;
};

/**
 * A render producer that writes the pages and the report a case names, in the
 * directory `-o` points at. Real 2.7.0 output is consistent by construction,
 * so this is the only way to stand a report beside pages it does not describe.
 */
function renderBin(plans: { svg?: RenderAttemptPlan; png?: RenderAttemptPlan }): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hwp-report-render-"));
  roots.push(dir);
  const bin = path.join(dir, "hwp");
  const help = readFileSync(new URL("./fixtures/edit-help.txt", import.meta.url), "utf8");
  writeFileSync(bin, `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("ahwp 2.7.0"); process.exit(0); }
if (args[0] === "edit" && args[1] === "--help") { console.log(${JSON.stringify(help.trim())}); process.exit(0); }
if (args[0] !== "render") process.exit(1);
const field = flag => args[args.indexOf(flag) + 1];
const plan = ${JSON.stringify(plans)}[field("--format")];
const png = Buffer.alloc(24);
Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
png.write("IHDR", 12); png.writeUInt32BE(200, 16); png.writeUInt32BE(300, 20);
const out = field("-o");
for (const file of plan.files) fs.writeFileSync(path.join(path.dirname(out), file), file.endsWith(".png") ? png : plan.svg);
if (plan.report !== null) fs.writeFileSync(field("--report"), JSON.stringify(plan.report));
`);
  chmodSync(bin, 0o700);
  return bin;
}

describe("render diagnostics consistency (fake binary)", () => {
  it("returns the report of a render that wrote the pages it names", async () => {
    // Control: the same producer with a consistent report, so the refusals
    // below are the disagreement itself and not this fake's own shape.
    const bin = renderBin({
      png: { files: ["page-1.png"], report: { ...REPORT, selected_pages: [1], total_pages: 1 } },
    });
    const diagnostics = await createCliEngine({ bin }).renderDiagnostics(DOC, { format: "png" });
    expect(diagnostics.pages.map((image) => image.page)).toEqual([1]);
    expect(diagnostics.report.selected_pages).toEqual([1]);
  }, 20_000);

  it("accepts the resolution 2.7.0 reports for a fractional dpi request", async () => {
    // The request's double stays on the page image, while the engine
    // validates and serializes the report's dpi through f32: 96.000001 comes
    // back as 96. The report of that render is this render's, so a caller
    // whose render succeeded must not be failed as another resolution's.
    const bin = renderBin({
      png: { files: ["page-1.png"], report: { ...REPORT, selected_pages: [1], total_pages: 1 } },
    });
    const diagnostics = await createCliEngine({ bin }).renderDiagnostics(DOC, { format: "png", dpi: 96.000001 });
    expect(diagnostics.pages[0]?.dpi).toBe(96.000001);
    expect(diagnostics.report.dpi).toBe(96);
  }, 20_000);

  it("refuses a report whose pages disagree with the images it came with", async () => {
    // The route has always checked this through `renderDiagnosticsFrom`, and
    // the CLI path skipped it: a report naming a page no image was returned
    // for would be published as these images' diagnostics.
    const bin = renderBin({
      png: { files: ["page-1.png"], report: { ...REPORT, selected_pages: [1, 2], total_pages: 2 } },
    });
    await expect(createCliEngine({ bin }).renderDiagnostics(DOC, { format: "png" }))
      .rejects.toMatchObject({
        reason: "failed",
        message: expect.stringMatching(/names page 2, which the host returned no image for; .*render-report-v1/),
      });
  }, 20_000);

  it("reads the page of an unnumbered output from the request, not from the report", async () => {
    // 2.7.0 keeps the -o name for a single selected page, so `page.png` has no
    // number of its own. Taken from the report, that number agreed with the
    // report by construction and the agreement check had nothing to compare;
    // the request's page is the independent number.
    const agreeing = renderBin({
      png: { files: ["page.png"], report: { ...REPORT, selected_pages: [1], total_pages: 1 } },
    });
    const diagnostics = await createCliEngine({ bin: agreeing }).renderDiagnostics(DOC, { format: "png", pages: "1" });
    expect(diagnostics.pages.map((image) => image.page)).toEqual([1]);

    const disagreeing = renderBin({
      png: { files: ["page.png"], report: { ...REPORT, selected_pages: [2], total_pages: 2 } },
    });
    await expect(createCliEngine({ bin: disagreeing }).renderDiagnostics(DOC, { format: "png", pages: "1" }))
      .rejects.toMatchObject({
        reason: "failed",
        message: expect.stringMatching(/names page 2, which the host returned no image for; .*render-report-v1/),
      });
  }, 20_000);

  it("reads no report from a retry that wrote none, rather than the failed attempt's", async () => {
    // The SVG attempt leaves a complete report behind and then fails on an
    // SVG whose dimensions cannot be read, which is what advances to PNG. The
    // retry writes its page and no report, so the report beside these pages
    // can only be the previous attempt's.
    const bin = renderBin({
      svg: { files: ["page.svg"], report: REPORT, svg: "<svg></svg>" },
      png: { files: ["page.png"], report: null },
    });
    await expect(createCliEngine({ bin }).renderDiagnostics(DOC))
      .rejects.toMatchObject({
        reason: "failed",
        message: expect.stringContaining("wrote no readable render report"),
      });
  }, 20_000);

  it("reads an equal-endpoint range as the one page it selects, so a report naming another page is refused", async () => {
    // `pages: "2-2"` selects one page, and 2.7.0 writes the unnumbered output
    // for it exactly as it does for "2". Taken from the report, that number
    // agreed with the report by construction; the request's page is the
    // independent number, so the report below names a page this render did
    // not return.
    const bin = renderBin({
      png: { files: ["page.png"], report: { ...REPORT, selected_pages: [3], total_pages: 3 } },
    });
    await expect(createCliEngine({ bin }).renderDiagnostics(DOC, { format: "png", pages: "2-2" }))
      .rejects.toMatchObject({
        reason: "failed",
        message: expect.stringMatching(/names page 3, which the host returned no image for; .*render-report-v1/),
      });
    // The endpoints compare as numbers, so a zero-padded request is the same
    // single page; compared as text it would fall back to the report.
    await expect(createCliEngine({ bin }).renderDiagnostics(DOC, { format: "png", pages: "02-2" }))
      .rejects.toMatchObject({
        reason: "failed",
        message: expect.stringMatching(/names page 3, which the host returned no image for; .*render-report-v1/),
      });
  }, 20_000);

  it("keeps the requested page through a retry that wrote no report", async () => {
    // Nothing but the request says which page `page.png` is once the PNG
    // attempt writes no report: the number cannot fall back to the page index
    // without turning a request for page 2 into page 1.
    const bin = renderBin({
      svg: { files: ["page.svg"], report: REPORT, svg: "<svg></svg>" },
      png: { files: ["page.png"], report: null },
    });
    const pages = await createCliEngine({ bin }).render(DOC, { pages: "2-2" });
    expect(pages.map((image) => image.page)).toEqual([2]);
  }, 20_000);

  it("reads the start of a range the engine clamps to one page, and refuses a report naming another page", async () => {
    // 2.7.0 clamps a range end to the document's page count, so "2-9" on a
    // two-page document selects page 2 alone and keeps the exact -o name, just
    // as "2" and "2-2" do. A report taken as that page's number would agree
    // with itself; the report below names page 3, which this render did not
    // return.
    const bin = renderBin({
      png: { files: ["page.png"], report: { ...REPORT, selected_pages: [3], total_pages: 3 } },
    });
    await expect(createCliEngine({ bin }).renderDiagnostics(DOC, { format: "png", pages: "2-9" }))
      .rejects.toMatchObject({
        reason: "failed",
        message: expect.stringMatching(/names page 3, which the host returned no image for; .*render-report-v1/),
      });
  }, 20_000);

  it("keeps the start of a clamped range through a retry that wrote no report", async () => {
    // Same request with the PNG attempt writing no report: nothing but the
    // request says which page `page.png` is, and the page index would turn a
    // request for page 2 into page 1.
    const bin = renderBin({
      svg: { files: ["page.svg"], report: REPORT, svg: "<svg></svg>" },
      png: { files: ["page.png"], report: null },
    });
    const pages = await createCliEngine({ bin }).render(DOC, { pages: "2-9" });
    expect(pages.map((image) => image.page)).toEqual([2]);
  }, 20_000);
});
