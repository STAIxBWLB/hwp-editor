import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { sep } from "node:path";

import { describe, it } from "vitest";

/**
 * Which binary the real-binary integration suites run against.
 *
 * This order deliberately mirrors `resolveBin` in
 * `packages/server/src/cli-engine.ts`, minus its first link (the `bin`
 * option, which no test passes): HWP_EDITOR_BIN, then HWP_CLI, then `ahwp`
 * off PATH, and `hwp` only when `ahwp` is not runnable (the 1.x compatibility
 * name, #121). Restating the chain here is a knowing tier violation —
 * binary resolution belongs to `cli-engine.ts` and a test should contribute
 * nothing but an environment variable — but `resolveBin` is a closure inside
 * `createCliEngine` and is not exported, so this file cannot call it. It is
 * named above so that editing the engine's chain surfaces this file in a
 * grep. If the two drift, this helper either skips suites the engine would
 * have run, or runs suites against a binary the engine would not have chosen.
 *
 * HAS_BIN branches on the shape of BIN because `existsSync` cannot answer for
 * a bare name: `existsSync("hwp")` is false even on a machine where hwp is
 * installed on PATH, which would silently skip every integration suite while
 * the run still reported green. So a value carrying a path separator is
 * checked with `existsSync`, and a bare name is probed by actually running it.
 */
export const BIN = resolveTestBin();

/**
 * The default half of the chain: `ahwp` when it runs, and `hwp` only when
 * spawning `ahwp` failed with ENOENT — the single cause the engine's own
 * fallback covers. A found-but-broken `ahwp` stays `ahwp` here, so the suites
 * fail against it visibly rather than being retried under the compatibility
 * name the engine would not have chosen.
 *
 * Exported for the resolution cases in `cli-engine.test.ts`: this file mirrors
 * a chain it cannot call, so the mirror is pinned by its own assertions.
 */
export function resolveTestBin(): string {
  const configured = process.env.HWP_EDITOR_BIN?.trim() || process.env.HWP_CLI?.trim();
  // Truthiness, not `!== undefined`: an empty HWP_EDITOR_BIN with no HWP_CLI
  // comes out of the `||` chain as "", which is not a binary to probe.
  if (configured) return configured;
  const primary = probe("ahwp");
  // Found but broken (anything other than ENOENT) stays `ahwp`: see above.
  if (primary.runs || !primary.absent) return "ahwp";
  return "hwp";
}

/**
 * The probe `HAS_BIN` uses, keeping which way it failed: `absent` is the spawn
 * itself failing with ENOENT, the only way a name means "not installed" rather
 * than "installed and broken".
 */
function probe(bin: string): { runs: boolean; absent: boolean } {
  try {
    execFileSync(bin, ["--version"], { stdio: "ignore" });
    return { runs: true, absent: false };
  } catch (error) {
    return { runs: false, absent: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
}

function runnable(bin: string): boolean {
  return probe(bin).runs;
}

export const HAS_BIN = BIN.includes(sep) ? existsSync(BIN) : runnable(BIN);

if (!HAS_BIN) {
  console.warn(
    `[hwp-editor/server tests] no runnable engine binary at ${BIN} — ` +
      "real-binary integration tests are skipped. Install agent-hwp so `ahwp` " +
      "is on PATH, or set HWP_EDITOR_BIN / HWP_CLI.",
  );
}

/**
 * HWP_EDITOR_REQUIRE_BIN=1 (#199) turns "no engine" from a skip into a
 * failure. Only the e2e job's real-binary step sets it, so a run that was
 * meant to exercise the engine cannot go green by skipping. Unset, nothing
 * changes.
 */
export const REQUIRE_BIN = process.env.HWP_EDITOR_REQUIRE_BIN === "1";

/** A failing stand-in for a suite that REQUIRE_BIN says must run. */
export function requiredSuiteFailure(name: string, cause: string): void {
  describe(name, () => {
    it("requires the engine binary (HWP_EDITOR_REQUIRE_BIN=1)", () => {
      throw new Error(
        `HWP_EDITOR_REQUIRE_BIN=1 but ${cause}. Install agent-hwp so \`ahwp\` is on PATH, ` +
          "or point HWP_EDITOR_BIN at a released 2.x executable, then rerun.",
      );
    });
  });
}

/**
 * describe block for real-binary suites: skips with a clear message when the
 * binary is absent, or fails when HWP_EDITOR_REQUIRE_BIN=1.
 */
export const describeBin = HAS_BIN
  ? describe
  : REQUIRE_BIN
    ? (name: string, _fn: () => void) => requiredSuiteFailure(name, `no runnable engine binary at ${BIN}`)
    : (name: string, fn: () => void) =>
        describe.skip(`${name} [skipped: no runnable hwp binary at ${BIN}]`, fn);

/** DocumentSpec v2 fixture: one replaceable paragraph + one 2x2 table. */
export function sampleSpec() {
  return {
    version: "2.0",
    document: {
      version: "1.0",
      sections: [
        {
          blocks: [
            {
              type: "paragraph",
              runs: [{ type: "text", text: "안녕하세요, hwp-editor 통합 테스트 문서입니다." }],
            },
            {
              type: "table",
              columns: [{ width_mm: 60 }, { width_mm: 60 }],
              rows: [
                {
                  cells: [
                    { blocks: [{ type: "paragraph", runs: [{ type: "text", text: "A1" }] }] },
                    { blocks: [{ type: "paragraph", runs: [{ type: "text", text: "B1" }] }] },
                  ],
                },
                {
                  cells: [
                    { blocks: [{ type: "paragraph", runs: [{ type: "text", text: "A2" }] }] },
                    { blocks: [{ type: "paragraph", runs: [{ type: "text", text: "B2" }] }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  } as const;
}

/**
 * Minimal HWP5 document bytes: the eight CFBF signature bytes plus padding.
 * Enough to pass `sniffFormat` in routes.ts; not a parseable document, which
 * no stub-engine test needs.
 */
export function hwpBytes(): Uint8Array {
  const out = new Uint8Array(64);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  return out;
}

/**
 * Minimal HWPX document bytes: a zip local file header whose first entry is a
 * STORED `mimetype` reading `application/hwp+zip` — the layout hwp-cli's
 * writer emits and the only one `sniffFormat` in routes.ts admits.
 *
 * Every override exists so a test can build exactly one deviation from that
 * layout (deflated, wrong name, wrong mimetype) and assert the refusal.
 */
export function hwpxBytes(
  opts: { method?: number; name?: string; mimetype?: string; extraLen?: number } = {},
): Uint8Array {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(opts.name ?? "mimetype");
  const mimeBytes = encoder.encode(opts.mimetype ?? "application/hwp+zip");
  const extraLen = opts.extraLen ?? 0;
  const out = new Uint8Array(30 + nameBytes.length + extraLen + mimeBytes.length);
  const view = new DataView(out.buffer);
  out.set([0x50, 0x4b, 0x03, 0x04], 0);
  view.setUint16(8, opts.method ?? 0, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, extraLen, true);
  out.set(nameBytes, 30);
  out.set(mimeBytes, 30 + nameBytes.length + extraLen);
  return out;
}

let boundarySeq = 0;

/**
 * Multipart POST carrying an explicit Content-Length.
 *
 * The body is assembled by hand rather than through `FormData` because
 * `new Request(url, { body: form })` sets no `content-length` — the real
 * fetch transport adds it at send time, and the routes.ts admission gate
 * requires it (measured: a live `fetch` of the same FormData sends the
 * header, an in-process Request does not). A `Blob` exposes `.size`
 * synchronously, so the declared length is exact.
 */
export function multipartRequest(
  url: string,
  fields: { file?: { name: string; data: Uint8Array }; [key: string]: unknown },
): Request {
  const boundary = `----hwpEditorTest${(boundarySeq++).toString(16).padStart(8, "0")}`;
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const text = (s: string) => parts.push(encoder.encode(s));
  for (const [key, value] of Object.entries(fields)) {
    // An array sends the field once for each value.
    const strings = (Array.isArray(value) ? value : [value]).filter(item => typeof item === "string");
    for (const item of strings) text(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${item}\r\n`);
    if (strings.length > 0) continue;
    if (key !== "file" && key !== "template" && key !== "asset" && key !== "bibliography" && key !== "map") continue;
    for (const part of Array.isArray(value) ? value : [value]) {
      if (typeof part !== "object" || part === null || !("name" in part) || !("data" in part)) continue;
      text(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"; ` +
          `filename="${String(part.name)}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      );
      parts.push(part.data as BlobPart);
      text("\r\n");
    }
  }
  text(`--${boundary}--\r\n`);
  const body = new Blob(parts);
  return new Request(url, {
    method: "POST",
    body,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(body.size),
    },
  });
}

/** JSON POST carrying an explicit Content-Length, for the compose route. */
export function jsonRequest(url: string, payload: unknown): Request {
  const body = JSON.stringify(payload);
  return new Request(url, {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
    },
  });
}
