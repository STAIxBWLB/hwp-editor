import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  COMPOSE_ASSETS_MIN_VERSION,
  composeAssetPlacements,
  composeAssetsVersionSupported,
  composeImagePaths,
  composeSvgPaths,
  MAX_COMPOSE_ASSET_PLACEMENTS,
  MAX_IMAGE_ASSETS,
  requireComposeAssets,
} from "../src/assets.js";
import { isHwpEngineError } from "../src/errors.js";
import { base64, createHttpEngine } from "../src/http-engine.js";
import type { DocumentSpecV2 } from "../src/spec.js";
import { createTauriEngine, type TauriInvoke } from "../src/tauri.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0, 0]);

/** An upload whose signature matches the extension in its name. */
const upload = (name: string) => ({ name, data: name.toLowerCase().endsWith(".png") ? PNG : JPEG });

/** A spec that names one image path per entry, in order. */
const specWith = (...paths: string[]) => ({
  version: "2.0",
  document: {
    version: "1.0",
    sections: [{ blocks: paths.map(path => ({ type: "image", path })) }],
  },
}) as unknown as DocumentSpecV2;

const REPORT = JSON.parse(
  readFileSync(new URL("./fixtures/render-report-v1.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

describe("the spec walker", () => {
  const full = {
    version: "2.0",
    document: {
      version: "1.0",
      sections: [
        {
          header: { blocks: [{ type: "paragraph", runs: [{ type: "image", path: "assets/header.png" }] }] },
          footer: { blocks: [{ type: "image", path: "footer.jpeg" }] },
          blocks: [
            { type: "paragraph", runs: [{ type: "text", text: "x" }, { type: "image", path: "assets/run.png" }] },
            { type: "image", path: "assets/block.png" },
            {
              type: "table",
              columns: [],
              rows: [{ cells: [{ blocks: [{ type: "image", path: "nested.png" }] }] }],
            },
            // Named twice, staged once.
            { type: "image", path: "assets/block.png" },
            // A data URI is not a local path and needs no upload.
            { type: "paragraph", runs: [{ type: "image", path: "" }] },
          ],
        },
      ],
    },
    visuals: [
      { content: { type: "image", path: "chart.png" } },
      { content: { type: "svg", path: "logo.svg" } },
    ],
  } as unknown as DocumentSpecV2;

  it("collects every local raster path in document order, deduplicated", () => {
    expect(composeImagePaths(full)).toEqual([
      "assets/header.png",
      "footer.jpeg",
      "assets/run.png",
      "assets/block.png",
      "nested.png",
      "chart.png",
    ]);
  });

  it("keeps an svg visual content apart, because an upload cannot carry one", () => {
    expect(composeSvgPaths(full)).toEqual(["logo.svg"]);
    expect(composeImagePaths(full)).not.toContain("logo.svg");
  });

  it("yields the paths it can read from a malformed spec and leaves the refusal to the engine", () => {
    expect(composeImagePaths(null)).toEqual([]);
    expect(composeImagePaths({ document: { sections: [null, { blocks: [null, { type: "image" }] }] } })).toEqual([]);
    expect(composeSvgPaths({ visuals: [null, { content: null }, { content: { type: "svg" } }] })).toEqual([]);
  });
});

describe("compose asset pairing", () => {
  const paths = ["assets/photo.png", "assets/photo.png", "chart.jpeg"];
  const assets = [upload("photo.png"), upload("chart.jpeg")];

  it("pairs each reference with the upload of the same basename, once per path", () => {
    const placements = composeAssetPlacements(specWith(...paths), assets);
    expect(placements.map(placement => placement.path)).toEqual(["assets/photo.png", "chart.jpeg"]);
    expect(placements.map(placement => placement.asset.name)).toEqual(["photo.png", "chart.jpeg"]);
  });

  it("refuses a reference no upload supplies, naming the path and the file", () => {
    const error = (() => {
      try {
        composeAssetPlacements(specWith("assets/photo.png"), [upload("other.png")]);
        return null;
      } catch (cause) {
        return cause;
      }
    })();
    expect(isHwpEngineError(error) && error.code).toBe("bad_request");
    expect((error as Error).message).toContain('"assets/photo.png"');
    expect((error as Error).message).toContain('"photo.png"');
  });

  it("refuses an upload no reference names", () => {
    expect(() => composeAssetPlacements(specWith("photo.png"), [upload("photo.png"), upload("extra.png")]))
      .toThrow(/"extra\.png" is not referenced/);
  });

  it.each([
    "/etc/photo.png",
    "../photo.png",
    "assets/../photo.png",
    "assets//photo.png",
    "./photo.png",
    "assets\\photo.png",
    "C:/photo.png",
    "\u0000photo.png",
  ])("refuses the unsafe path %j even when nothing was uploaded", path => {
    expect(() => composeAssetPlacements(specWith(path), [])).toThrow(/must be a relative path of normal components/);
  });

  it("refuses an svg visual content when assets are being staged", () => {
    const spec = {
      version: "2.0",
      document: { version: "1.0", sections: [{ blocks: [{ type: "image", path: "photo.png" }] }] },
      visuals: [{ content: { type: "svg", path: "logo.svg" } }],
    } as unknown as DocumentSpecV2;
    expect(() => composeAssetPlacements(spec, [upload("photo.png")])).toThrow(/"logo\.svg" as an uploaded asset/);
    // This function runs in upload mode only, so with no uploads at all the
    // reference is unsupplied rather than exempt: but there is no svg refusal
    // to make, and the missing upload is what it reports.
    expect(() => composeAssetPlacements(spec, [])).toThrow(/names no uploaded asset/);
  });

  it("validates the uploads before pairing them", () => {
    expect(() => composeAssetPlacements(specWith("photo.png"), [{ name: "photo.jpeg", data: PNG }]))
      .toThrow(/extension does not match/);
    const nine = Array.from({ length: MAX_IMAGE_ASSETS + 1 }, (_, index) => `image-${index}.png`);
    expect(() => composeAssetPlacements(specWith(...nine), nine.map(upload))).toThrow(/at most 8/);
  });

  it("pairs two directories' same basename to the one upload, as basename matching says", () => {
    const placements = composeAssetPlacements(specWith("a/photo.png", "b/photo.png"), [upload("photo.png")]);
    expect(placements.map(placement => placement.path)).toEqual(["a/photo.png", "b/photo.png"]);
    expect(placements.every(placement => placement.asset.name === "photo.png")).toBe(true);
  });

  it("refuses two staged paths that differ only by letter case, in a file or a directory", () => {
    expect(() => composeAssetPlacements(specWith("Photo.png", "photo.png"), [upload("Photo.png"), upload("photo.png")]))
      .toThrow(/"Photo\.png", which differs only by letter case/);
    expect(() => composeAssetPlacements(specWith("A/photo.png", "a/photo.png"), [upload("photo.png")]))
      .toThrow(/"A\/photo\.png", which differs only by letter case/);
  });

  it("refuses a path that would land on the staged spec file, or both a file and a directory", () => {
    expect(() => composeAssetPlacements(specWith("spec.json/photo.png"), [upload("photo.png")]))
      .toThrow(/staged spec file "spec\.json"/);
    expect(() => composeAssetPlacements(specWith("assets/photo.png", "assets/photo.png/nested.png"), [upload("photo.png"), upload("nested.png")]))
      .toThrow(/staged below "assets\/photo\.png"/);
  });

  it("bounds how many paths one document may name", () => {
    // The fixture is written against the number, not against the constant: a
    // case that built `MAX_COMPOSE_ASSET_PLACEMENTS + 1` paths would move with
    // the bound and pass whatever it became.
    expect(MAX_COMPOSE_ASSET_PLACEMENTS).toBe(64);
    const paths = Array.from({ length: 65 }, (_, index) => `d${index}/photo.png`);
    expect(() => composeAssetPlacements(specWith(...paths), [upload("photo.png")]))
      .toThrow(/more than the 64 allowed/);
    expect(composeAssetPlacements(specWith(...paths.slice(0, 64)), [upload("photo.png")])).toHaveLength(64);
  });

  it("refuses a path over the contract's UTF-8 byte bound that the scalar count alone lets through", () => {
    // Three-byte characters: 1366 of them in the directory, then "photo.png".
    // 1376 scalars, well inside the 4096-scalar bound, and 4108 UTF-8 bytes,
    // past the byte one a filesystem refuses. The fixture is sized by its byte
    // length, not by a character count, so it cannot pass whatever the byte
    // bound became.
    const wide = `${"가".repeat(1366)}/photo.png`;
    expect(wide.length).toBe(1376);
    expect(new TextEncoder().encode(wide).length).toBe(4108);
    expect(() => composeAssetPlacements(specWith(wide), [upload("photo.png")]))
      .toThrow(/must be a relative path of normal components/);

    // A control at the bound itself, where both units agree: 4096 bytes of
    // ASCII is accepted, so the refusal above is the byte bound and not an
    // off-by-one in the scalar count. It takes 17 components to reach 4096
    // without any of them passing the per-name limit below.
    const atBound = [
      ...Array.from({ length: 16 }, () => "a".repeat(239)),
      "a".repeat(246),
      "photo.png",
    ].join("/");
    expect(new TextEncoder().encode(atBound).length).toBe(4096);
    expect(composeAssetPlacements(specWith(atBound), [upload("photo.png")])).toHaveLength(1);
  });

  it("refuses one path component over the 255-byte name limit, in ASCII and in multi-byte characters", () => {
    // 256 ASCII bytes in one directory component: one past the limit a
    // directory entry takes, and nowhere near the whole-path bound, so only a
    // per-component check refuses it. Staging would otherwise fail with
    // ENAMETOOLONG, which the route reports as its own failure.
    const ascii = `${"a".repeat(256)}/photo.png`;
    expect(new TextEncoder().encode(ascii).length).toBe(266);
    expect(() => composeAssetPlacements(specWith(ascii), [upload("photo.png")]))
      .toThrow(/component of 256 UTF-8 bytes, over the 255-byte limit/);

    // 128 two-byte characters are 128 scalars and 128 UTF-16 code units, so a
    // bound counted in either one lets this through; as UTF-8 it is 256 bytes.
    const wide = `${"é".repeat(128)}/photo.png`;
    expect(wide.length).toBe(138);
    expect(new TextEncoder().encode(wide).length).toBe(266);
    expect(() => composeAssetPlacements(specWith(wide), [upload("photo.png")]))
      .toThrow(/component of 256 UTF-8 bytes, over the 255-byte limit/);

    // Controls at the bound, in both widths: 255 ASCII bytes and 85 three-byte
    // characters are staged, so the refusals above are the limit and not an
    // off-by-one.
    expect(composeAssetPlacements(specWith(`${"a".repeat(255)}/photo.png`), [upload("photo.png")])).toHaveLength(1);
    expect(composeAssetPlacements(specWith(`${"가".repeat(85)}/photo.png`), [upload("photo.png")])).toHaveLength(1);
  });

  it("refuses a component NTFS would accept, which is why the code's own per-component bound is narrower", () => {
    // 86 Korean characters are 86 UTF-16 code units and 258 UTF-8 bytes: a
    // valid name on NTFS, exFAT and FAT32, which count 255 characters, and
    // over this bound. The narrowing is deliberate rather than a prediction of
    // one filesystem's refusal, because a spec carries no host: what is
    // accepted here has to stage on every supported one. Pinned here so the
    // bound the doc comments of `composeAssetPlacements` and
    // `MAX_ASSET_COMPONENT_BYTES` state has a case behind it; the bound itself
    // is already red-first covered by the case above.
    const korean = `${"가".repeat(86)}/photo.png`;
    expect(korean.split("/")[0]).toHaveLength(86);
    expect(new TextEncoder().encode(korean).length).toBe(268);
    expect(() => composeAssetPlacements(specWith(korean), [upload("photo.png")]))
      .toThrow(/component of 258 UTF-8 bytes, over the 255-byte limit/);
  });

  it("refuses a path that would make the composed document's own output a directory", () => {
    // The caller writes the composed document into the same staged directory,
    // under the sanitized name it asked for. A path below that name creates a
    // directory there, and the engine has nowhere to write its result.
    expect(() => composeAssetPlacements(specWith("assets.hwpx/photo.png"), [upload("photo.png")], { outputName: "assets.hwpx" }))
      .toThrow(/collides with the composed document "assets\.hwpx"/);
    // Case-folded for the same reason staged paths are: on a case-insensitive
    // filesystem the two spellings are one name.
    expect(() => composeAssetPlacements(specWith("ASSETS.HWPX/photo.png"), [upload("photo.png")], { outputName: "assets.hwpx" }))
      .toThrow(/collides with the composed document "assets\.hwpx"/);
    // Without the output name the same path is an ordinary subdirectory.
    expect(composeAssetPlacements(specWith("assets.hwpx/photo.png"), [upload("photo.png")])).toHaveLength(1);
  });

  it("bounds the bytes staging copies, which one bounded upload can repeat at every path", () => {
    const big = new Uint8Array(10 * 1024 * 1024);
    big.set(PNG);
    const nine = Array.from({ length: 9 }, (_, index) => `d${index}/big.png`);
    // Nine placements are inside the count bound and the upload is inside its
    // own byte bound, so only the staged-byte budget can refuse this.
    expect(() => composeAssetPlacements(specWith(...nine), [{ name: "big.png", data: big }]))
      .toThrow(new RegExp(`would stage ${9 * 10 * 1024 * 1024} bytes of images, more than the`));
    expect(composeAssetPlacements(specWith("d0/big.png", "d1/big.png"), [{ name: "big.png", data: big }]))
      .toHaveLength(2);
  });
});

describe("the compose assets version floor", () => {
  it("admits stable releases at or above 2.7.0", () => {
    for (const version of ["2.7.0", "2.7.1", "2.10.0", "3.0.0", "2.7.0+build.5"]) {
      expect(composeAssetsVersionSupported(version), version).toBe(true);
    }
    expect(COMPOSE_ASSETS_MIN_VERSION).toBe("2.7.0");
  });

  it("refuses an older release, a pre-release, and a version it cannot read", () => {
    for (const version of ["2.6.9", "2.0.0", "1.99.99", "2.7.0-rc.1", "v2.7.0", "2.7", "", "ahwp 2.7.0"]) {
      expect(composeAssetsVersionSupported(version), version).toBe(false);
    }
  });

  it("requires the host's own composeAssets v1 and names the remedy", () => {
    expect(() => requireComposeAssets({ version: "2.7.0", editable: true, formats: [] })).toThrow(/compose assets v1/);
    expect(() => requireComposeAssets({ version: "2.7.0", editable: true, formats: [], composeAssets: "v1" })).not.toThrow();
    expect(() => requireComposeAssets({ version: "2.7.0", editable: true, formats: [] }))
      .toThrow(/2\.7\.0 or newer/);
  });
});

const SPEC = specWith("assets/photo.png");

describe("the HTTP compose transport", () => {
  type Call = { url: string; init: RequestInit };

  /** A host that answers capabilities, then composes. */
  function host(capabilities: unknown) {
    const calls: Call[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/capabilities")) return new Response(JSON.stringify(capabilities));
      return new Response(JSON.stringify({
        name: "composed.hwpx",
        dataBase64: base64.encode(new Uint8Array([1, 2])),
        report: { ok: true },
      }));
    });
    return { engine: createHttpEngine("/api", { fetch: fetch as unknown as typeof globalThis.fetch }), calls };
  }

  const modern = { version: "2.7.0", editable: true, formats: ["hwpx"], composeAssets: "v1" };

  it("sends the old JSON body byte for byte when there are no assets", async () => {
    const { engine, calls } = host(modern);
    const result = await engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/api/compose");
    expect(calls[0]!.init.body).toBe(JSON.stringify({ spec: SPEC, name: "composed.hwpx" }));
    expect(calls[0]!.init.headers).toEqual({ "content-type": "application/json" });
    expect(result.report).toEqual({ ok: true });
  });

  it("treats an empty asset array as no uploads, not as an upload request", async () => {
    const { engine, calls } = host(modern);
    await engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx", { assets: [] });
    expect(calls).toHaveLength(1);
    expect(typeof calls[0]!.init.body).toBe("string");
  });

  it("sends a multipart request with the spec, the name and one part per asset", async () => {
    const { engine, calls } = host(modern);
    await engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx", { assets: [upload("photo.png")] });
    expect(calls.map(call => call.url)).toEqual(["/api/capabilities", "/api/compose"]);
    const form = calls[1]!.init.body as FormData;
    expect(form.get("spec")).toBe(JSON.stringify(SPEC));
    expect(form.get("name")).toBe("composed.hwpx");
    const asset = form.get("asset");
    expect(asset).toBeInstanceOf(File);
    expect((asset as File).name).toBe("photo.png");
  });

  it("refuses a mismatched pairing before it contacts the host at all", async () => {
    const fetch = vi.fn();
    const engine = createHttpEngine("/api", { fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx", {
      assets: [upload("other.png")],
    })).rejects.toMatchObject({ code: "bad_request" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses assets on a host that does not advertise composeAssets v1, and still composes without them", async () => {
    const { engine, calls } = host({ version: "2.7.0", editable: true, formats: ["hwpx"] });
    await expect(engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx", {
      assets: [upload("photo.png")],
    })).rejects.toMatchObject({ code: "unavailable", message: expect.stringMatching(/compose assets v1/) });
    // Only the capability read was made: nothing with an asset reached the host.
    expect(calls.map(call => call.url)).toEqual(["/api/capabilities"]);

    await engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx");
    expect(calls[calls.length - 1]!.url).toBe("/api/compose");
  });
});

describe("the HTTP render diagnostics transport", () => {
  const pages = [{ page: 1, width: 10, height: 20, dpi: 96, format: "png", dataBase64: base64.encode(PNG) }];

  function host(body: unknown) {
    let form: FormData | null = null;
    const engine = createHttpEngine("/api", {
      fetch: ((_url: string, init: RequestInit) => {
        form = init.body as FormData;
        return Promise.resolve(new Response(JSON.stringify(body)));
      }) as unknown as typeof globalThis.fetch,
    });
    return { engine, form: () => form };
  }

  it("renders without asking for a report, so an old host answers what it always did", async () => {
    const { engine, form } = host({ pages });
    const result = await engine.render({ name: "doc.hwpx", data: PNG }, { pages: "1" });
    expect(result).toHaveLength(1);
    expect(form()!.get("diagnostics")).toBeNull();
  });

  it("asks for the report with diagnostics=true and pairs it with the same pages", async () => {
    const { engine, form } = host({ pages, diagnostics: { version: 1, report: REPORT } });
    const result = await engine.renderDiagnostics!({ name: "doc.hwpx", data: PNG }, { pages: "1" });
    expect(form()!.get("diagnostics")).toBe("true");
    expect(result.version).toBe(1);
    expect(result.pages.map(page => page.page)).toEqual([1]);
    expect(result.report).toEqual(REPORT);
  });

  it("refuses a host that answers pages alone", async () => {
    const { engine } = host({ pages });
    await expect(engine.renderDiagnostics!({ name: "doc.hwpx", data: PNG }))
      .rejects.toMatchObject({ code: "unavailable" });
  });

  it("refuses a diagnostics version it cannot read", async () => {
    const { engine } = host({ pages, diagnostics: { version: 2, report: REPORT } });
    await expect(engine.renderDiagnostics!({ name: "doc.hwpx", data: PNG }))
      .rejects.toMatchObject({ code: "unavailable", message: expect.stringMatching(/version 2/) });
  });
});

describe("the Tauri compose transport", () => {
  interface Call {
    cmd: string;
    args?: Record<string, unknown>;
  }

  function bridge(capabilities: unknown, options?: { workspaceRoot?: string }) {
    const calls: Call[] = [];
    const invoke: TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push(args === undefined ? { cmd } : { cmd, args });
      if (cmd === "hwped_capabilities") return Promise.resolve(capabilities as T);
      if (cmd === "hwped_compose") {
        return Promise.resolve({ name: "composed.hwpx", dataBase64: base64.encode(new Uint8Array([1])) } as T);
      }
      return Promise.reject(new Error(`unexpected command: ${cmd}`));
    };
    return { engine: createTauriEngine(invoke, options), calls };
  }

  const modern = { version: "2.7.0", editable: true, formats: ["hwpx"], composeAssets: "v1" };

  it("sends only the spec and the name when there are no assets", async () => {
    const { engine, calls } = bridge(modern);
    await engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx");
    expect(calls).toEqual([{ cmd: "hwped_compose", args: { spec: SPEC, name: "composed.hwpx" } }]);
  });

  it("sends the assets as base64 beside the spec once the host advertises the capability", async () => {
    const { engine, calls } = bridge(modern);
    await engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx", { assets: [upload("photo.png")] });
    expect(calls.map(call => call.cmd)).toEqual(["hwped_capabilities", "hwped_compose"]);
    expect(calls[1]!.args).toEqual({
      spec: SPEC,
      name: "composed.hwpx",
      assets: [{ name: "photo.png", dataBase64: base64.encode(PNG) }],
    });
  });

  it("refuses a mismatched pairing and a host without the capability before composing", async () => {
    const mismatch = bridge(modern);
    await expect(mismatch.engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx", {
      assets: [upload("other.png")],
    })).rejects.toMatchObject({ code: "bad_request" });
    expect(mismatch.calls).toEqual([]);

    const old = bridge({ version: "2.7.0", editable: true, formats: ["hwpx"] });
    await expect(old.engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx", {
      assets: [upload("photo.png")],
    })).rejects.toMatchObject({ code: "unavailable" });
    expect(old.calls.map(call => call.cmd)).toEqual(["hwped_capabilities"]);
  });

  it("carries capabilities through only when the host claims them", async () => {
    expect((await bridge(modern).engine.capabilities()).composeAssets).toBe("v1");
    expect((await bridge({ version: "2.7.0", editable: true, formats: ["hwpx"] }).engine.capabilities()))
      .not.toHaveProperty("composeAssets");
  });

  it("adds the configured workspace root to the upload shape only, leaving the older payload byte for byte", async () => {
    const { engine, calls } = bridge(modern, { workspaceRoot: "/workspace" });
    await engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx");
    await engine.compose(SPEC as unknown as DocumentSpecV2, "composed.hwpx", { assets: [upload("photo.png")] });
    // A host that decodes its arguments strictly refuses a key it has never
    // seen, so a payload without uploads keeps the pre-assets shape exactly.
    expect(calls[0]!.args).toEqual({ spec: SPEC, name: "composed.hwpx" });
    // The same host resolves the uploads below the root it resolved the spec
    // against, so the capability branch must not build its arguments afresh.
    expect(calls[2]!.args).toEqual({
      spec: SPEC,
      name: "composed.hwpx",
      workspaceRoot: "/workspace",
      assets: [{ name: "photo.png", dataBase64: base64.encode(PNG) }],
    });
  });
});

describe("the Tauri render diagnostics transport", () => {
  function bridge(answer: unknown) {
    const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
    const invoke: TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push(args === undefined ? { cmd } : { cmd, args });
      return Promise.resolve(answer as T);
    };
    return { engine: createTauriEngine(invoke), calls };
  }

  const pages = [{ page: 1, width: 10, height: 20, dpi: 96, format: "png", dataBase64: base64.encode(PNG) }];

  it("asks the render command for the report and refuses an answer without one", async () => {
    const withReport = bridge({ pages, diagnostics: { version: 1, report: REPORT } });
    const result = await withReport.engine.renderDiagnostics!({ name: "doc.hwpx", data: PNG }, { pages: "1" });
    expect(withReport.calls[0]!.args!.options).toEqual({ pages: "1", diagnostics: true });
    expect(result.report).toEqual(REPORT);

    const withoutReport = bridge({ pages });
    await expect(withoutReport.engine.renderDiagnostics!({ name: "doc.hwpx", data: PNG }))
      .rejects.toMatchObject({ code: "unavailable" });
  });
});
