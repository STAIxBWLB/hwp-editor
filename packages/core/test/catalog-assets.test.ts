import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  type CatalogEntry,
  type CatalogManifest,
  catalogAssetSha256,
  checkCatalogFields,
  validateCatalog,
  verifyCatalogAsset,
} from "../src/catalog.js";
import { reportSchemaVersion } from "../src/templates.js";

/** `packages/core/catalog/manifest.json`. */
const shipped = (): any => JSON.parse(readFileSync(new URL("../catalog/manifest.json", import.meta.url), "utf8"));
const manifest = (): CatalogManifest => validateCatalog(shipped());
const fixed = (): CatalogEntry[] => manifest().entries.filter(item => item.variant === "fixed");
/** A manifest path (`catalog/forms/x.hwpx`) as a URL beside this test. */
const at = (path: string): URL => new URL(`../${path}`, import.meta.url);
/** The same path as the engine expects it on its command line. */
const file = (entry: CatalogEntry, asset: "sample" | "blank"): string => fileURLToPath(at(entry.assets![asset].path));

/** The ten package parts every HWPX form here carries, and nothing else. */
const PARTS = [
  "mimetype",
  "version.xml",
  "META-INF/container.rdf",
  "META-INF/container.xml",
  "META-INF/manifest.xml",
  "Contents/content.hpf",
  "Contents/header.xml",
  "Contents/section0.xml",
  "Preview/PrvText.txt",
  "settings.xml",
];
/** Metadata the forms must leave empty: only the creator and the title are set. */
const EMPTY_META = ["subject", "description", "lastsaveby", "CreatedDate", "ModifiedDate", "date", "keyword"];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu;
const URL_IN_TEXT = /(?:https?:\/\/|www\.)/giu;
const PHONE = /0\d{1,2}-\d{3,4}-\d{4}/gu;
/**
 * The only organization names the 58 files may mention. They are invented on
 * purpose: the package is public, and a real institution in a sample form is a
 * claim its authors never agreed to.
 */
const ORGANIZATIONS = ["교육과정위원회", "사업관리위원회", "예시대학교", "운영위원회"];
const ORGANIZATION = /[가-힣A-Za-z0-9]+(?:대학교|대학|연구원|연구소|센터|협회|재단|공사|공단|시청|도청|교육청|학교|병원|주식회사|은행|기관|위원회|진흥원|출판사|도서관|기업)/gu;

interface ZipPart {
  name: string;
  /** 0 for a STORED part, 8 for a deflated one. */
  compression: number;
  data: Uint8Array;
}

/**
 * The parts of a zip, read from its central directory.
 *
 * The repository carries no zip reader and no archiver, and an HWPX package is
 * the only place this test needs one: the central directory names the entries
 * and `node:zlib` inflates the eight deflated parts.
 */
function readZip(bytes: Uint8Array): ZipPart[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const EOCD = 0x06054b50;
  let tail = -1;
  for (let offset = bytes.byteLength - 22; offset >= 0; offset--) {
    if (view.getUint32(offset, true) === EOCD) { tail = offset; break; }
  }
  if (tail < 0) throw new Error("no end-of-central-directory record");
  const count = view.getUint16(tail + 10, true);
  const parts: ZipPart[] = [];
  let cursor = view.getUint32(tail + 16, true);
  for (let index = 0; index < count; index++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error("bad central directory entry");
    const compression = view.getUint16(cursor + 10, true);
    const compressed = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const local = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + extraLength + commentLength;
    if (view.getUint32(local, true) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    // The local header's own name and extra lengths decide where its data starts.
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + compressed);
    parts.push({ name, compression, data: compression === 0 ? data : new Uint8Array(inflateRawSync(data)) });
  }
  if (parts.length !== count) throw new Error(`${parts.length} of ${count} parts read`);
  return parts;
}

const text = (part: ZipPart): string => new TextDecoder("utf-8").decode(part.data);

/** Character data only: a namespace URI lives in an attribute, not in the body. */
function characterData(markup: string): string {
  return markup
    .replace(/<[^>]*>/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, "\"")
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, "&");
}

/** One `<opf:meta name="…" content="text">` value; the empty string for a self-closing one. */
function meta(hpf: string, name: string): string | null {
  const value = new RegExp(`<opf:meta name="${name}" content="text">(.*?)</opf:meta>`, "su").exec(hpf);
  if (value !== null) return value[1] ?? "";
  return new RegExp(`<opf:meta name="${name}" content="text"\\s*/>`, "u").test(hpf) ? "" : null;
}

/**
 * A budget for one engine call. A version probe answers in milliseconds, so a
 * slow one is a broken one; the scanning cases get the same bound their own
 * `it` carries, so the child dies before the case does and the failure names the
 * command instead of "test timed out".
 */
const PROBE_TIMEOUT = 10_000;
const SLOTS_TIMEOUT = 120_000;
const SCAN_TIMEOUT = 180_000;

/**
 * One engine invocation, under a timer that names what hung.
 *
 * `execFileSync` without a `timeout` waits forever, and two of these calls run
 * at module load: a wedged engine would stall the whole file before a single
 * case was collected, with nothing in the output saying which command was
 * stuck. `SIGKILL` is explicit because a timeout on its own sends a signal the
 * child may trap, and an engine that traps it would outlive the bound. The
 * timeout is in the parameter type, so no call can be added without one.
 */
function run(bin: string, args: readonly string[], options: ExecFileSyncOptionsWithStringEncoding & { timeout: number }): string {
  try {
    return execFileSync(bin, args, { ...options, killSignal: "SIGKILL" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      throw new Error(`\`${bin} ${args.join(" ")}\` was killed after ${options.timeout} ms without finishing`);
    }
    throw error;
  }
}

/**
 * Which binary the engine cases run against. The rule is `components.test.ts`'s
 * and `packages/server/test/helpers.ts`'s, restated because a package cannot
 * import another package's test helpers: `HWP_EDITOR_BIN` then `HWP_CLI`, each
 * as given when non-empty, otherwise `ahwp` on PATH and `hwp` only when
 * spawning `ahwp` failed with ENOENT (the 1.x compatibility name, #121). A
 * found-but-broken `ahwp` stays `ahwp`, so this suite fails against it visibly
 * instead of quietly running under the name the engine would not have chosen.
 */
function resolveTestBin(): string {
  const configured = process.env.HWP_EDITOR_BIN?.trim() || process.env.HWP_CLI?.trim();
  // Truthiness, not `!== undefined`: an empty pair yields "", not a binary.
  if (configured) return configured;
  const primary = probe("ahwp");
  if (primary.runs || !primary.absent) return "ahwp";
  return "hwp";
}

/**
 * Whether a name runs, keeping which way it failed: `absent` is the spawn
 * itself failing with ENOENT, the only way a name means "not installed" rather
 * than "installed and broken".
 */
function probe(bin: string): { runs: boolean; absent: boolean } {
  try {
    run(bin, ["--version"], { stdio: "ignore", encoding: "utf8", timeout: PROBE_TIMEOUT });
    return { runs: true, absent: false };
  } catch (error) {
    return { runs: false, absent: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
}

const BIN = resolveTestBin();

type EngineReport = { ok: true; stdout: string } | { ok: false; error: string };

function engineReport(runner: typeof run = run): EngineReport {
  try {
    const stdout = runner(BIN, ["--version"], { encoding: "utf8", timeout: PROBE_TIMEOUT });
    return { ok: true, stdout };
  } catch (error) {
    // execFileSync includes stderr in the message, which can contain a version line.
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

interface EngineGate {
  /** The released engine the manifest's slot keys were read from, or null. */
  version: string | null;
  /** Why the engine cases are skipped; false when they run. */
  skip: string | false;
  /** Why a required run cannot proceed; null when it can. */
  fatal: string | null;
}

/**
 * Read a probe result into the gate the engine cases run behind.
 *
 * The version token is matched whole and bounded, because the manifest's slot
 * keys were read from one release: a truncated `/(\d+\.\d+\.\d+)/` accepts
 * `2.7.0-rc.1`, which is a build of the source tree, and `3.0.0`, which is past
 * the window `packages/server/src/cli-engine.ts` closes before major 3, so both
 * would run these cases against a scan this manifest was never read against.
 *
 * `HWP_EDITOR_REQUIRE_BIN=1`, which `.github/workflows/e2e.yml` exports for the
 * real-binary step, turns a missing or out-of-window engine into a failure: #199
 * made a vacuous green impossible for the compose suite, and this gate must not
 * pass by truncating either.
 */
function engineGate(report: EngineReport, required: boolean, bin = "ahwp"): EngineGate {
  const reported = report.ok ? /^ahwp (\S+)\s*$/mu.exec(report.stdout) : null;
  const token = reported?.[1] ?? "";
  const read = /^(\d+)\.(\d+)\.(\d+)$/u.exec(token);
  if (read !== null && Number(read[1]) === 2 && Number(read[2]) >= 7) {
    return { version: token, skip: false, fatal: null };
  }
  // The name is the one that was asked, which is `HWP_EDITOR_BIN` when set: a
  // skip that said `ahwp` while probing another path would send a reader to
  // install the engine they already configured.
  const asked = `\`${bin} --version\``;
  const first = (report.ok ? report.stdout : report.error).trim().split("\n", 1)[0]?.trim();
  const why = !report.ok ? `version probe failed: ${first || asked}`
    : first ? `${asked} answered ${first}` : `no engine answered ${asked}`;
  const skip = `no released ahwp 2.7.0 or later 2.x: ${why}`;
  const fatal = required
    ? `HWP_EDITOR_REQUIRE_BIN=1 but ${skip}. Install agent-hwp so \`ahwp\` is on PATH, ` +
      "set HWP_EDITOR_BIN (or HWP_CLI) to a released 2.7.x engine, then rerun."
    : null;
  return { version: null, skip, fatal };
}

const REQUIRE_BIN = process.env.HWP_EDITOR_REQUIRE_BIN === "1";
const GATE = engineGate(engineReport(), REQUIRE_BIN, BIN);

/**
 * The gate, as a suite: run the cases, skip them with the probe's cause, or fail
 * the suite once when an engine was required. The failing and skipping arms are
 * copies of `components.test.ts`'s, which this package cannot import.
 */
const describeEngine: (name: string, fn: () => void) => void = GATE.version !== null
  ? describe
  : GATE.fatal !== null
    ? (name: string, _fn: () => void) => describe(name, () => {
      it("requires a released engine (HWP_EDITOR_REQUIRE_BIN=1)", () => {
        throw new Error(GATE.fatal!);
      });
    })
    : (name: string, fn: () => void) => describe.skip(`${name} [skipped: ${GATE.skip}]`, fn);
if (GATE.version === null && GATE.fatal === null) {
  console.warn(`catalog-assets: skipping the engine cases, ${GATE.skip}`);
}

/**
 * The runner's bound, proved with this process's own child: an engine that
 * never answers must cost 500 ms and a sentence, not the suite's whole run.
 */
describe("engine runner", () => {
  it("kills a command that outlives its bound and names the binary and the command", () => {
    const hang = ["-e", "setTimeout(() => {}, 60_000)"];
    let error: Error | undefined;
    try {
      run(process.execPath, hang, { encoding: "utf8", timeout: 500 });
    } catch (thrown) {
      error = thrown as Error;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toContain(`\`${process.execPath} ${hang.join(" ")}\``);
    expect(error!.message).toContain("500 ms");
  });

  it("returns what a command finished with inside its bound", () => {
    expect(run(process.execPath, ["-e", "process.stdout.write('ok')"], { encoding: "utf8", timeout: PROBE_TIMEOUT })).toBe("ok");
  });
});

describe("engine gate", () => {
  const answered = (stdout: string, required: boolean, bin?: string) =>
    engineGate(engineReport(() => stdout), required, bin);
  const runs = (stdout: string): boolean => answered(stdout, false).version !== null;

  it("admits a released 2.x engine and nothing a truncating match would", () => {
    expect(answered("ahwp 2.7.0\n", false)).toEqual({ version: "2.7.0", skip: false, fatal: null });
    expect(runs("ahwp 2.12.3\n")).toBe(true);
    expect(runs("ahwp 2.6.9\n")).toBe(false);
    expect(runs("ahwp 2.7.0-rc.1\n")).toBe(false);
    expect(runs("ahwp 2.7.0+build.5\n")).toBe(false);
    expect(runs("ahwp 3.0.0\n")).toBe(false);
    expect(runs("")).toBe(false);
    expect(runs("hwp 2.7.0\n")).toBe(false);
  });

  it("fails instead of skipping when the engine is required", () => {
    const missing = answered("", true);
    expect(missing.skip).not.toBe(false);
    expect(missing.fatal).toContain("HWP_EDITOR_REQUIRE_BIN=1");
    expect(answered("ahwp 2.6.0\n", true).fatal).toContain("ahwp 2.6.0");
    expect(answered("ahwp 2.7.0\n", true).fatal).toBeNull();
  });

  it("rejects a version line in stderr when the probe exits unsuccessfully", () => {
    const cause = "Command failed: ahwp --version";
    const report = engineReport(() => { throw new Error(`${cause}\nahwp 2.7.0\n`); });
    const optional = engineGate(report, false);
    expect(optional.version).toBeNull();
    expect(optional.skip).toContain(cause);
    expect(optional.fatal).toBeNull();
    const required = engineGate(report, true);
    expect(required.version).toBeNull();
    expect(required.skip).toContain(cause);
    expect(required.fatal).toContain(cause);
  });

  it("carries a hung probe's own sentence into the gate", () => {
    const hung = "`ahwp --version` was killed after 10000 ms without finishing";
    const report = engineReport(() => { throw Object.assign(new Error(hung), { code: "ETIMEDOUT" }); });
    const required = engineGate(report, true);
    expect(required.skip).toContain(hung);
    expect(required.fatal).toContain(hung);
  });

  it("skips with the probe's own line when the engine is optional", () => {
    const old = answered("ahwp 2.6.0\n", false);
    expect(old.fatal).toBeNull();
    expect(old.skip).toBe("no released ahwp 2.7.0 or later 2.x: `ahwp --version` answered ahwp 2.6.0");
  });

  it("names the binary it actually probed when it skips", () => {
    // A skip that said `ahwp` while probing `HWP_EDITOR_BIN` would send a
    // reader to install what they had already configured.
    expect(answered("", false, "/opt/engine/ahwp").skip).toBe(
      "no released ahwp 2.7.0 or later 2.x: no engine answered `/opt/engine/ahwp --version`",
    );
    expect(answered("hwp 1.6.1\n", false, "/opt/engine/hwp").skip).toContain("`/opt/engine/hwp --version`");
  });

  it("prefers the configured binary over the name on PATH", () => {
    const saved = { bin: process.env.HWP_EDITOR_BIN, cli: process.env.HWP_CLI };
    try {
      process.env.HWP_EDITOR_BIN = "/opt/engine/ahwp";
      expect(resolveTestBin()).toBe("/opt/engine/ahwp");
      // A blank override is not a binary: the next name decides.
      process.env.HWP_EDITOR_BIN = "   ";
      process.env.HWP_CLI = "/opt/engine/hwp";
      expect(resolveTestBin()).toBe("/opt/engine/hwp");
      delete process.env.HWP_EDITOR_BIN;
      expect(resolveTestBin()).toBe("/opt/engine/hwp");
    } finally {
      for (const [name, value] of [
        ["HWP_EDITOR_BIN", saved.bin],
        ["HWP_CLI", saved.cli],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

/**
 * A host without Web Crypto is a real deployment: a page served over plain HTTP
 * in a LAN drops `crypto.subtle`, and the digest call then fails with a
 * TypeError that names neither the cause nor a way out.
 */
describe("asset digest", () => {
  it("names the cause and the remedy when Web Crypto is unavailable", async () => {
    vi.stubGlobal("crypto", undefined);
    try {
      await expect(catalogAssetSha256(new Uint8Array([0]))).rejects.toThrow(
        /Web Crypto is unavailable.*secure context.*Node 22 or later/u,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("catalogue assets", () => {
  it("ships exactly the 58 named files and the manifest under catalog/", () => {
    expect(readdirSync(new URL("../catalog/", import.meta.url)).sort()).toEqual(["forms", "manifest.json"]);
    const expected = fixed().flatMap(item => [`${item.id}-blank.hwpx`, `${item.id}-sample.hwpx`]).sort();
    expect(expected).toHaveLength(58);
    expect(readdirSync(new URL("../catalog/forms/", import.meta.url)).sort()).toEqual(expected);
  });

  it("matches every file to the hash the manifest promised", async () => {
    const hashes: string[] = [];
    for (const item of fixed()) {
      for (const asset of [item.assets!.sample, item.assets!.blank]) {
        const bytes = readFileSync(at(asset.path));
        expect(await catalogAssetSha256(bytes)).toBe(asset.sha256);
        expect(await verifyCatalogAsset(asset, bytes)).toBe(true);
        hashes.push(asset.sha256);
      }
    }
    expect(hashes).toHaveLength(58);
    expect(new Set(hashes).size).toBe(58);
    expect(await verifyCatalogAsset(fixed()[0]!.assets!.blank, new Uint8Array([0]))).toBe(false);
  });

  it("admits each file as a ten-part package with an empty identity block", () => {
    const seen = new Set<string>();
    for (const item of fixed()) {
      for (const path of [item.assets!.sample.path, item.assets!.blank.path]) {
        const parts = readZip(readFileSync(at(path)));
        expect(parts.map(part => part.name)).toEqual(PARTS);
        // OPC wants the package's media type first and uncompressed, so a reader
        // can sniff it without inflating anything.
        expect(parts[0]!.compression).toBe(0);
        const hpf = text(parts.find(part => part.name === "Contents/content.hpf")!);
        expect(meta(hpf, "creator")).toBe("hwp-cli");
        expect(/<opf:title>(.+?)<\/opf:title>/su.exec(hpf)?.[1]?.trim()).toBeTruthy();
        for (const name of EMPTY_META) {
          expect(meta(hpf, name)).toBe("");
        }
        const body = characterData(text(parts.find(part => part.name === "Contents/section0.xml")!));
        const preview = text(parts.find(part => part.name === "Preview/PrvText.txt")!);
        for (const found of (body + "\n" + preview).match(EMAIL) ?? []) {
          throw new Error(`${path} carries an e-mail address: ${found}`);
        }
        expect((body + "\n" + preview).match(URL_IN_TEXT)).toBeNull();
        expect((body + "\n" + preview).match(PHONE)).toBeNull();
        for (const name of body.match(ORGANIZATION) ?? []) seen.add(name);
      }
    }
    expect([...seen].sort()).toEqual(ORGANIZATIONS);
  });

  it("puts every cell field on the physical cell the blank's own address names", () => {
    // The manifest counts 1-based data rows from the first row BELOW a table's
    // title row, while the blank's `<hp:cellAddr>` is 0-based and counts the
    // title row itself, so the two agree only as `rowAddr === row` and
    // `colAddr === column - 1`. Nothing but the file can confirm that a host
    // which reads the mapping as physical coordinates lands on the right cell,
    // so this reads each blank's own addresses.
    let cells = 0;
    let paragraphs = 0;
    for (const item of fixed()) {
      const parts = readZip(readFileSync(at(item.assets!.blank.path)));
      const xml = text(parts.find(part => part.name === "Contents/section0.xml")!);
      const place = new Map<string, { rowAddr: number; colAddr: number } | null>();
      for (const [, cell = ""] of xml.matchAll(/<hp:tc\b[^>]*>([\s\S]*?)<\/hp:tc>/gu)) {
        const address = /<hp:cellAddr colAddr="(\d+)" rowAddr="(\d+)"\s*\/>/u.exec(cell);
        const placed = address === null ? null : { rowAddr: Number(address[2]), colAddr: Number(address[1]) };
        for (const [, name = ""] of cell.matchAll(/\{\{([^{}]+)\}\}/gu)) place.set(name, placed);
      }
      // A slot outside every table is a paragraph slot, and carries no address.
      const prose = xml.replace(/<hp:tc\b[^>]*>[\s\S]*?<\/hp:tc>/gu, "");
      for (const [, name = ""] of prose.matchAll(/\{\{([^{}]+)\}\}/gu)) place.set(name, null);
      for (const field of item.fields!) {
        const found = place.get(field.slot);
        if (field.row === null) {
          expect(found, `${item.id}: ${field.slot} is a paragraph field`).toBeNull();
          paragraphs++;
        } else {
          expect(found, `${item.id}: ${field.slot}`).toEqual({ rowAddr: field.row, colAddr: field.column! - 1 });
          cells++;
        }
      }
    }
    expect({ cells, paragraphs }).toEqual({ cells: 366, paragraphs: 119 });
  });
});

describeEngine("catalogue blanks against the released engine", () => {
  it("discovers in each blank exactly the slots its entry maps", () => {
    for (const item of fixed()) {
      const reported = JSON.parse(run(
        BIN,
        ["slots", file(item, "blank"), "--json"],
        { encoding: "utf8", timeout: SLOTS_TIMEOUT },
      )) as { placeholders: { name: string; occurrences: number }[] };
      const names = reported.placeholders.map(found => found.name);
      expect(names).toHaveLength(item.fields!.length);
      // A name reported twice is one string in `names` and two cells in the
      // file, because the engine only raises `occurrences`; the length check
      // alone cannot see a duplicated slot. Every shipped slot is a single cell.
      expect(reported.placeholders.filter(found => found.occurrences !== 1), `${item.id}: a slot name occurs more than once in its blank`).toEqual([]);
      expect([...names].sort()).toEqual(item.fields!.map(field => field.slot).sort());
      expect(() => checkCatalogFields(item, names)).not.toThrow();
    }
  }, SLOTS_TIMEOUT);

  it("passes validate and lint --strict on all 58 files", () => {
    let checked = 0;
    for (const item of fixed()) {
      for (const asset of ["sample", "blank"] as const) {
        const path = file(item, asset);
        const validated = JSON.parse(run(BIN, ["validate", path, "--json"], {
          encoding: "utf8", timeout: SCAN_TIMEOUT,
        })) as { errors: unknown[] };
        expect(validated.errors).toEqual([]);
        const linted = JSON.parse(run(BIN, ["lint", path, "--strict", "--json"], {
          encoding: "utf8", timeout: SCAN_TIMEOUT,
        })) as {
          contract: string;
          schema_version: string;
          summary: { error_count: number; warning_count: number };
        };
        // The report is parsed the way a host parses it, so its contract and
        // schema major are checked the way `template-engine.ts` checks them
        // (REVIEW.md: supported major, never exact minor) and not only by the
        // counts inside it: a zero-error report of an older or newer contract
        // is not the report this test means to read.
        expect(linted.contract).toBe("hwp-lint-report-v1");
        expect(reportSchemaVersion(linted.schema_version, "lint.schema_version")).toBe(linted.schema_version);
        expect(linted.summary).toEqual({ error_count: 0, warning_count: 0 });
        checked++;
      }
    }
    expect(checked).toBe(58);
  }, SCAN_TIMEOUT);
});
