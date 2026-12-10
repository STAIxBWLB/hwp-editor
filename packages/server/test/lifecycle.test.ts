/**
 * Subprocess lifecycle: how a CLI invocation ends (SEC-08, SEC-09, SEC-10).
 * Deliberately NOT wrapped in describeBin — running with no real binary is
 * the requirement (TEST-02), not a convenience. Every case is driven by the
 * fake `hwp` in `fake-bin.ts`, so a stdout overflow, a timeout, a
 * SIGTERM-ignoring child and a cancelled request are all reachable without
 * an hwp-cli install.
 *
 * The `edit --help` fixture these fakes serve reproduces `hwp 0.20.0` output
 * byte for byte, captured from the v0.20.0 release binary.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { createCliEngine, HANDSHAKE_FLAGS, HwpCliError } from "../src/cli-engine.js";
import { createHwpEditorHandler } from "../src/routes.js";
import { createFakeBin, disposeFakeBins } from "./fake-bin.js";
import { hwpxBytes, multipartRequest } from "./helpers.js";

// Cleanup assertions observe only the engine under test (#58 item 5): each
// such engine gets its own `workRoot`, and `workDirs(root)` lists that
// directory alone, never the shared system temp directory another worker
// may be writing to at the same moment.
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A private work root for one engine. */
function ownRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "hwp-lifecycle-root-"));
  roots.push(root);
  return root;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Must pass routes.ts's magic-byte sniff to reach the fake binary at all. */
const DOC = { name: "sample.hwpx", data: hwpxBytes() };

/** The 32 MiB stdout ceiling `runCli` hands to execFile as `maxBuffer`. */
const MAX_BUFFER = 32 * 1024 * 1024;

/** `KILL_GRACE_MS` in cli-engine.ts; module-private there, mirrored here. */
const KILL_GRACE_MS = 3_000;

/**
 * Budget for the timeout cases. Far below the `slow` and `hang` fakes' own
 * durations (5 s and 60 s), so what times out is always the subcommand.
 *
 * It is NOT comfortably above the cost of spawning a `#!/bin/sh` fake, which is
 * what the earlier wording assumed. Measured on an idle 14-core machine, the
 * FIRST execution of a freshly written fake costs 431-608 ms and a second
 * execution of the same file costs 17-32 ms - a first-execution security scan,
 * not shell startup. So a fresh fake's handshake ate up to 60% of this budget
 * with nothing else running, and sampling it while the rest of the suite ran
 * put 8 of 29 handshakes over 1000 ms, peaking at 1582 ms. That is what turned
 * these four cases red intermittently, always with `hwp --version timed out
 * after 1000ms` - the SETUP failing, never the behaviour under test.
 *
 * The budget is unchanged. `warmBin` below moves the first execution out from
 * under it instead, which is the actual defect: a setup step should not share
 * the deadline of the thing it is setting up.
 */
const TIMEOUT_MS = 1_000;

/**
 * Execute a freshly created fake once, under a budget that is not the one being
 * measured, so the run that follows pays ~20 ms rather than ~430 ms.
 *
 * Every caller pairs a fake bin with TIMEOUT_MS; those four are the only places
 * in this package that give an engine a budget under 30 s, so this is the whole
 * blast radius.
 */
async function warmBin(bin: string): Promise<void> {
  await createCliEngine({ bin, timeoutMs: 30_000 }).capabilities();
}

/**
 * Per-call work directories only: `hwp-editor-sessions-*` belongs to the
 * session store and `hwp-editor-fake-*` to the fakes themselves, and stale
 * ones from other suites are not this file's business.
 */
function workDirs(root: string): Set<string> {
  return new Set(readdirSync(root).filter((name) => name.startsWith("hwp-editor-")));
}

function newWorkDirs(root: string, before: Set<string>): string[] {
  return [...workDirs(root)].filter((name) => !before.has(name));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Capture a settlement instead of awaiting it. Cases that abort mid-flight
 * must attach their handler before the abort, or the rejection is unhandled
 * for as long as the test takes to get around to asserting on it.
 */
function settled<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

/**
 * Wait until the fake has logged the named subcommand. Spawning a `#!/bin/sh`
 * fake costs a few hundred ms under vitest, so a fixed delay before the abort
 * races the spawn: what these cases must abort is a child that is already
 * running.
 */
async function waitForSpawn(log: () => string, subcommand: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (new RegExp(`^${subcommand}\\b`, "m").test(log())) return;
    await sleep(25);
  }
  throw new Error(`fake hwp never ran ${subcommand}; log: ${log()}`);
}

const helpDirs: string[] = [];

/**
 * The captured `edit --help` with the `--ops` flag renamed while the other
 * handshake flags (`--verify`, `--allow-partial`) remain: a binary whose flag
 * surface predates the typed ops channel. The engine must refuse it by naming
 * the missing flag, never by running the edit. Renaming rather than deleting
 * keeps the rest of the fixture byte-identical.
 *
 * The dir lives in the shared temp dir, never in an engine's own work root.
 */
function helpWithoutOps(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hwp-editor-fake-help-"));
  helpDirs.push(dir);
  const source = readFileSync(path.join(HERE, "fixtures", "edit-help.txt"), "utf8");
  const file = path.join(dir, "edit-help.txt");
  writeFileSync(file, source.replace("--ops <FILE>", "--dropped-flag <FILE>"));
  return file;
}

afterEach(() => {
  disposeFakeBins();
  while (helpDirs.length > 0) rmSync(helpDirs.pop()!, { recursive: true, force: true });
});

describe("runCli terminal causes", () => {
  it("reports a stdout overflow as output_too_large, naming the ceiling", async () => {
    const { bin } = createFakeBin({ mode: "overflow" });
    const engine = createCliEngine({ bin });
    const error = await engine.read(DOC).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HwpCliError);
    expect((error as HwpCliError).reason).toBe("output_too_large");
    expect((error as HwpCliError).message).toContain(String(MAX_BUFFER));
  }, 30_000);

  it("reports an over-budget child as timeout, naming the budget", async () => {
    const { bin } = createFakeBin({ mode: "slow" });
    await warmBin(bin);
    const engine = createCliEngine({ bin, timeoutMs: TIMEOUT_MS });
    // Warm the memo too: `--version` runs under the same budget as the
    // subcommand, so without this the timeout under test could be the
    // handshake's. Cheap now that warmBin has already executed the file.
    await engine.capabilities();
    const error = await engine.read(DOC).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HwpCliError);
    expect((error as HwpCliError).reason).toBe("timeout");
    expect((error as HwpCliError).message).toContain(`${TIMEOUT_MS}ms`);
  }, 30_000);

  it("escalates a SIGTERM-ignoring child to SIGKILL instead of hanging", async () => {
    const { bin } = createFakeBin({ mode: "hang" });
    await warmBin(bin);
    const root = ownRoot();
    const engine = createCliEngine({ bin, timeoutMs: TIMEOUT_MS, workRoot: root });
    await engine.capabilities();
    const before = workDirs(root);
    const started = Date.now();
    // The execFile callback fires only after the child exits, so settling
    // inside the budget IS the proof that the SIGKILL landed: a child that
    // ignored SIGTERM and was never escalated would keep the promise open.
    await expect(engine.read(DOC)).rejects.toMatchObject({ reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(TIMEOUT_MS + KILL_GRACE_MS + 2_000);
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);

  it("reports a caller abort as cancelled, not as a timeout", async () => {
    const { bin, log } = createFakeBin({ mode: "slow" });
    const root = ownRoot();
    const engine = createCliEngine({ bin, timeoutMs: 30_000, workRoot: root });
    const controller = new AbortController();
    const before = workDirs(root);
    const pending = settled(engine.read(DOC, { signal: controller.signal }));
    await waitForSpawn(log, "cat");
    controller.abort();
    expect(await pending).toMatchObject({ reason: "cancelled" });
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);

  it("refuses to spawn at all for a signal that is already aborted", async () => {
    const { bin, log } = createFakeBin({ mode: "slow" });
    const engine = createCliEngine({ bin, timeoutMs: 30_000 });
    // Warm the version memo first; the abort must stop the `cat`, and an
    // aborted signal never re-dispatches, so a listener alone would miss it.
    await engine.capabilities();
    await expect(
      engine.read(DOC, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ reason: "cancelled" });
    expect(log()).not.toMatch(/^cat\b/m);
  }, 30_000);

  it("keeps the first cause when a cancellation follows a timeout", async () => {
    const { bin } = createFakeBin({ mode: "slow" });
    await warmBin(bin);
    const engine = createCliEngine({ bin, timeoutMs: TIMEOUT_MS });
    await engine.capabilities();
    const controller = new AbortController();
    const pending = settled(engine.read(DOC, { signal: controller.signal }));
    await sleep(TIMEOUT_MS + 500);
    controller.abort();
    expect(await pending).toMatchObject({ reason: "timeout" });
  }, 30_000);

  it("reports a missing binary as unavailable", async () => {
    const engine = createCliEngine({ bin: "/nonexistent/hwp" });
    await expect(engine.read(DOC)).rejects.toMatchObject({ reason: "unavailable" });
  }, 30_000);

  it("still resolves a non-zero exit, which validate depends on", async () => {
    const { bin } = createFakeBin({
      mode: "fail",
      stdout: '{"valid":false,"errors":["bad table"]}',
    });
    const engine = createCliEngine({ bin });
    await expect(engine.validate(DOC)).resolves.toEqual({
      valid: false,
      errors: [{ code: "invalid", message: "bad table" }],
    });
  }, 30_000);
});

/** A v2 `cat` envelope the fake can print instantly, so `parseCatEnvelope` passes. */
const ENVELOPE =
  '{"schema_version":"1.0","contract":"hwp-segment-envelope-v2","markdown":"# hi","segments":[]}';

describe("a recorded cause outranks a zero exit status", () => {
  /*
   * Both cases use the `graceful` fake: it writes a complete, parseable
   * envelope, then traps SIGTERM and exits 0 — what a wrapper script that
   * cleans up after itself does. `execFile` therefore calls back with
   * `error === null`, and a callback that reads the exit status before the
   * cause it already recorded reports a blown deadline, or a request the
   * caller abandoned, as a normal 200.
   */
  it("reports a timeout as timeout when the child traps SIGTERM and exits 0", async () => {
    const { bin } = createFakeBin({ mode: "graceful", stdout: ENVELOPE });
    await warmBin(bin);
    const engine = createCliEngine({ bin, timeoutMs: TIMEOUT_MS });
    // Warm the memo: ensureVersion passes no signal and no deadline of its
    // own, and must not be what this case measures.
    await engine.capabilities();
    await expect(engine.read(DOC)).rejects.toMatchObject({ reason: "timeout" });
  }, 30_000);

  it("reports a cancellation as cancelled when the child traps SIGTERM and exits 0", async () => {
    const { bin, log } = createFakeBin({ mode: "graceful", stdout: ENVELOPE });
    const engine = createCliEngine({ bin, timeoutMs: 30_000 });
    await engine.capabilities();
    const controller = new AbortController();
    const pending = settled(engine.read(DOC, { signal: controller.signal }));
    await waitForSpawn(log, "cat");
    controller.abort();
    expect(await pending).toMatchObject({ reason: "cancelled" });
  }, 30_000);
});

describe("cancellation survives the optional metadata probes", () => {
  it("rejects, and caches nothing, when the abort lands after cat", async () => {
    const { bin, log } = createFakeBin({
      mode: "slow",
      delayMs: 3_000,
      catStdout: ENVELOPE,
    });
    const engine = createCliEngine({ bin, timeoutMs: 30_000 });
    await engine.capabilities();
    const controller = new AbortController();
    const pending = settled(engine.describe(DOC, { signal: controller.signal }));
    // `cat` answered instantly from `catStdout`; what is in flight is the
    // fields/bookmarks/slots/info group, which is the window the blanket
    // catch in `tryJson` used to swallow.
    await waitForSpawn(log, "fields");
    controller.abort();
    expect(await pending).toMatchObject({ reason: "cancelled" });
    // The cancelled call must not leave a partial inspection behind: the
    // inspection cache is keyed on scope + bytes and never re-probes a hit,
    // so one abandoned request would otherwise degrade every later request
    // for the same document under the same scope, permanently.
    await engine.describe(DOC);
    const catRuns = log().split("\n").filter((line) => /^cat\b/.test(line));
    expect(catRuns).toHaveLength(2);
  }, 30_000);
});

describe("temp directory outlives the child", () => {
  it("keeps the work directory while the child is alive and removes it after", async () => {
    const { bin, log } = createFakeBin({ mode: "hang" });
    const root = ownRoot();
    const engine = createCliEngine({ bin, timeoutMs: 30_000, workRoot: root });
    await engine.capabilities();
    const before = workDirs(root);
    const controller = new AbortController();
    const pending = settled(engine.read(DOC, { signal: controller.signal }));
    await waitForSpawn(log, "cat");
    let live: string[] = [];
    for (let i = 0; i < 100 && live.length === 0; i++) {
      await sleep(50);
      live = newWorkDirs(root, before);
    }
    expect(live).toHaveLength(1);
    const abortedAt = Date.now();
    controller.abort();
    expect(await pending).toMatchObject({ reason: "cancelled" });
    // The child ignores SIGTERM, so it cannot have exited before the SIGKILL
    // escalation. Settling any sooner would mean the promise settled on the
    // signal rather than on the exit — which is exactly the ordering that
    // lets `withWorkDir` delete a directory the child still holds.
    expect(Date.now() - abortedAt).toBeGreaterThanOrEqual(KILL_GRACE_MS);
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);
});

describe("request cancellation reaches every spawning action", () => {
  it("settles an aborted POST /render as 499 cancelled", async () => {
    const { bin, log } = createFakeBin({ mode: "slow" });
    const root = ownRoot();
    const engine = createCliEngine({ bin, timeoutMs: 30_000, workRoot: root });
    const handler = createHwpEditorHandler({ engine, sessions: false });
    const controller = new AbortController();
    const req = new Request(
      multipartRequest("http://test/api/hwp-editor/render", { file: DOC }),
      { signal: controller.signal },
    );
    const before = workDirs(root);
    const pending = handler(req);
    await waitForSpawn(log, "render");
    controller.abort();
    const response = await pending;
    expect(response.status).toBe(499);
    expect(await response.json()).toMatchObject({ error: { code: "cancelled" } });
    expect(newWorkDirs(root, before)).toEqual([]);
  }, 30_000);
});

describe("handshake", () => {
  it("refuses a binary below the version floor", async () => {
    const { bin } = createFakeBin({ version: "0.7.0" });
    const engine = createCliEngine({ bin });
    const error = await engine.capabilities().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HwpCliError);
    expect((error as HwpCliError).reason).toBe("version");
  }, 30_000);

  it("refuses a binary one patch below the floor, not just an ancient one", async () => {
    // The 0.7.0 case above sat below the *outgoing* floor too, so it stayed
    // green whether or not the constant moved. 0.19.3 straddles: accepted
    // under the old floor, refused under 0.20.0. This is the case that
    // actually tests the floor's current value.
    const { bin } = createFakeBin({ version: "0.19.3" });
    const engine = createCliEngine({ bin });
    const error = await engine.capabilities().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HwpCliError);
    expect((error as HwpCliError).reason).toBe("version");
  }, 30_000);

  it("refuses a binary at the major-version ceiling, not just above it", async () => {
    const { bin } = createFakeBin({ version: "3.0.0" });
    const engine = createCliEngine({ bin });
    const error = await engine.capabilities().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HwpCliError);
    expect((error as HwpCliError).reason).toBe("version");
  }, 30_000);

  it("accepts the 2.x line the raised ceiling admits", async () => {
    // 2.0.0 sat exactly on the old ceiling and was refused; it straddles this
    // change the way 0.19.3 straddles the floor. agent-hwp#510 scopes that
    // release to removing the `hwp` name and the legacy assets (#121).
    const { bin } = createFakeBin({ version: "2.0.0" });
    const engine = createCliEngine({ bin });
    await expect(engine.capabilities()).resolves.toMatchObject({ version: "2.0.0" });
  }, 30_000);

  it("accepts a binary reporting exactly the floor", async () => {
    // The boundary is inclusive: v0.20.0 is the release the floor names, so
    // refusing it here would fail the e2e run against the release binary.
    const { bin } = createFakeBin({ version: "0.20.0" });
    const engine = createCliEngine({ bin });
    await expect(engine.capabilities()).resolves.toMatchObject({ version: "0.20.0" });
  }, 30_000);

  it("checks the flags the engine emits, not the retired per-op ones", async () => {
    // The handshake constant itself: if it ever drifts back to flags the
    // edit path no longer emits, it verifies nothing about the binary it
    // gates. Asserted directly so the rot surfaces here, not in a red e2e.
    expect(HANDSHAKE_FLAGS).toEqual(["--ops", "--verify", "--allow-partial"]);
  });

  it("refuses a binary missing a flag the edit argv uses, naming it", async () => {
    const { bin } = createFakeBin({ helpFixture: helpWithoutOps() });
    const engine = createCliEngine({ bin });
    const error = await engine.capabilities().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HwpCliError);
    expect((error as HwpCliError).reason).toBe("version");
    // Named, and named alone: `--verify` and `--allow-partial` survive in the
    // fixture, so only `--ops` can be the refusal.
    expect((error as HwpCliError).message).toContain("--ops");
    expect((error as HwpCliError).message).not.toContain("--verify");
  }, 30_000);

  it("refuses a binary whose edit --help exits non-zero", async () => {
    const { bin } = createFakeBin({ helpFixture: "/nonexistent/edit-help.txt" });
    const engine = createCliEngine({ bin });
    const error = await engine.capabilities().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HwpCliError);
    expect((error as HwpCliError).reason).toBe("version");
  }, 30_000);

  it("runs once per engine instance", async () => {
    const { bin, log } = createFakeBin();
    const engine = createCliEngine({ bin });
    await engine.capabilities();
    await engine.capabilities();
    await engine.capabilities();
    const helpLines = log()
      .split("\n")
      .filter((line) => /^edit --help\b/.test(line));
    expect(helpLines).toHaveLength(1);
  }, 30_000);
});

describe("capabilities", () => {
  it("reports the resolved binary version with no hwp-cli installed", async () => {
    const { bin } = createFakeBin({ version: "0.20.0" });
    const engine = createCliEngine({ bin });
    // Below 1.4.0, the version the upload grammar was verified against, no
    // imageAssets is advertised (#58 item 9), like templateMethods; paper
    // inspection is not advertised below the 2.5.0 floor.
    await expect(engine.capabilities()).resolves.toEqual({
      version: "0.20.0",
      editable: true,
      templateMethods: [],
      paperMethods: [],
      editOps: "v1",
      formats: ["hwp", "hwpx"],
    });
  }, 30_000);

  it("advertises imageAssets v1 from hwp-cli 1.4.0, the verified version (#58 item 9)", async () => {
    const { bin } = createFakeBin({ version: "1.4.0" });
    await expect(createCliEngine({ bin }).capabilities()).resolves.toMatchObject({ imageAssets: "v1" });
  }, 30_000);
});

/** The tmpdir roots a staged path or a resolved binary path would sit under. */
const ABSOLUTE_PATH = /\/(tmp|var|Users|home|opt)\//;

async function thrown(promise: Promise<unknown>): Promise<HwpCliError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HwpCliError);
  return error as HwpCliError;
}

describe("no leak: engine messages carry no path and no CLI output", () => {
  it("names the subcommand and exit code, keeping CLI output on stderr and detail", async () => {
    const { bin } = createFakeBin({
      mode: "fail",
      info: "{}",
      editStderr: "boom on stderr",
      stdout: "chatter on stdout",
    });
    const error = await thrown(createCliEngine({ bin }).edit(DOC, []));
    expect(error.reason).toBe("failed");
    expect(error.message).toContain("edit");
    expect(error.message).toContain("exit 3");
    expect(error.message).not.toContain("boom on stderr");
    expect(error.message).not.toContain("chatter on stdout");
    // stderr is what protectedReasonFromStderr reads; it must survive verbatim.
    expect(error.stderr).toContain("boom on stderr");
    expect(error.detail).toContain("boom on stderr");
    expect(error.detail).toContain(bin);
  }, 30_000);

  it("shows the engine's own Error: line, paths removed, and never other CLI output (#88)", async () => {
    const { bin } = createFakeBin({
      mode: "fail",
      info: "{}",
      editStderrLines: ["progress: /tmp/stage x/in.hwpx", "Error: 이미지 읽기 실패 /Users/a b/Library/in.png: Permission denied (os error 13)"],
      stdout: "chatter on stdout",
    });
    const error = await thrown(createCliEngine({ bin }).edit(DOC, []));
    expect(error.message).toBe(
      "ahwp edit failed (exit 3): 이미지 읽기 실패 <path>: Permission denied (os error 13). Check that the document and any uploaded image can be read, reopen the document, then apply again.",
    );
    expect(error.message).not.toContain("progress");
    expect(error.message).not.toContain("chatter");
    expect(error.stderr).toContain("/Users/a b/Library/in.png");
  }, 30_000);

  it("reports a missing binary without naming the path it tried", async () => {
    const error = await thrown(createCliEngine({ bin: "/nonexistent/hwp" }).capabilities());
    expect(error.reason).toBe("unavailable");
    // Pinned by packages/react/src/errors.ts's fallback classifier.
    expect(error.message).toContain("binary not found");
    expect(error.message).not.toContain("/nonexistent/hwp");
    expect(error.detail).toContain("/nonexistent/hwp");
  }, 30_000);

  it("reports an unparseable version without quoting the output", async () => {
    const { bin } = createFakeBin({ version: "no semver here" });
    const error = await thrown(createCliEngine({ bin }).capabilities());
    expect(error.reason).toBe("version");
    expect(error.message).toMatch(/parse/i);
    expect(error.message).not.toContain("no semver here");
    expect(error.detail).toContain("no semver here");
  }, 30_000);

  it("produces no message matching an absolute filesystem path", async () => {
    const messages: string[] = [];
    const collect = async (promise: Promise<unknown>): Promise<void> => {
      const error = await promise.then(
        () => null,
        (e: unknown) => e,
      );
      if (error instanceof Error) messages.push(error.message);
    };
    // The fakes themselves live under the tmpdir, so a leaked `bin` trips the
    // pattern as surely as a leaked staged input path does.
    const failing = createFakeBin({
      mode: "fail",
      info: "{}",
      editStderr: "cannot open /var/folders/xx/in.hwpx",
    });
    await collect(createCliEngine({ bin: failing.bin }).edit(DOC, []));
    await collect(createCliEngine({ bin: failing.bin }).validate(DOC));
    await collect(createCliEngine({ bin: createFakeBin({ version: "none" }).bin }).capabilities());
    await collect(createCliEngine({ bin: createFakeBin({ version: "0.7.0" }).bin }).capabilities());
    await collect(
      createCliEngine({ bin: createFakeBin({ helpFixture: helpWithoutOps() }).bin }).capabilities(),
    );
    await collect(createCliEngine({ bin: "/nonexistent/hwp" }).capabilities());
    expect(messages.length).toBeGreaterThanOrEqual(4);
    for (const message of messages) expect(message).not.toMatch(ABSOLUTE_PATH);
  }, 60_000);
});
