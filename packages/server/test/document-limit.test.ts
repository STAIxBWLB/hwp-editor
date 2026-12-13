import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHttpEngine, type FormBindingPlan, type HwpEngine, type PaperMapV1 } from "@hwp-editor/core";
import { createHwpEditorHandler } from "../src/routes.js";
import { hwpxBytes } from "./helpers.js";

vi.mock("node:fs/promises", async original => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, readFile: vi.fn(real.readFile) };
});

const map = JSON.parse(readFileSync(new URL("../../core/test/fixtures/paper-map-v1.json", import.meta.url), "utf8")) as PaperMapV1;
const document = { name: "서식 문서.hwpx", data: hwpxBytes() };
const SIZE = document.data.length;
const hash = "a".repeat(64);
const occurrence = `occ-${hash}`;
const plan: FormBindingPlan = { version: 1, source_sha256: hash, structural_sha256: hash, bindings: [{ key: "name", targets: [{ occurrence_id: occurrence, max_chars: 10, allow_reflow: true }] }] };

/** Answers every command that writes a document with one of exactly `SIZE` bytes at its `-o` path. */
const fakeSource = `
const fs = require("node:fs");
const args = process.argv.slice(2), out = args[args.indexOf("-o") + 1], has = flag => args.includes(flag);
const hash = ${JSON.stringify(hash)}, print = value => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
if (args[0] === "--version") print("ahwp 2.7.0\\n");
else if (args[0] === "edit" && args[1] === "--help") print(fs.readFileSync(${JSON.stringify(fileURLToPath(new URL("./fixtures/edit-help.txt", import.meta.url)))}, "utf8"));
else {
  if (has("-o")) fs.writeFileSync(out, args[0] === "convert" ? "%PDF-1.4\\n".padEnd(${SIZE}) : Buffer.from(${JSON.stringify(Buffer.from(document.data).toString("base64"))}, "base64"));
  if (args.includes("huge")) fs.truncateSync(out, 104857601);
  if (has("-o") && fs.existsSync(__dirname + "/empty")) fs.truncateSync(out);
  if (args[0] === "edit") {
    const op = JSON.parse(fs.readFileSync(args[args.indexOf("--ops") + 1], "utf8"))[0];
    if (op.op === "apply_form_bindings") {
      const same = { version: 1, source_sha256: hash, plan_sha256: hash, values_sha256: hash };
      fs.writeFileSync(op.receipt, JSON.stringify({ ...same, output_sha256: hash, published: true, occurrence_ids: [${JSON.stringify(occurrence)}], targets: 1, cloned_profiles: 0, native_warning_count: 0, semantic_budget: "selected_text_and_declared_clones_only", render_font_native: "unverified" }));
      fs.writeFileSync(op.preview, JSON.stringify({ ...same, copies: [], changes: [], native_warnings: [] }));
    }
  } else if (args[0] === "slots") print(has("--occurrences") ? { version: 1, source_sha256: hash, structural_sha256: hash, occurrences: [] } : { placeholders: [{ name: "title", occurrences: 1 }], fields: [] });
  else if (args[0] === "fields") print([]);
  else if (args[0] === "fill") print({ replaced: 1, counts: { title: 1 } });
  else if (args[0] === "template") print({ schema_version: "1.0", mode: "compose", deterministic: true });
  else if (args[0] === "new" && has("--list-templates")) print("gongmun-basic\\t공문\\nhuge\\t큰 문서\\n");
  else if (args[0] === "paper" && args[1] === "build") print({ contract: "paper-build-report-v1", variant: "final", roles_used: {}, roles_missing: [], omitted_blocks: [], page_count: 1 });
  else if (args[0] === "paper") print({ contract: "anonymize-report-v1", input: "in", output: "out", needles: 1, unresolved_roles: [], scrubbed: { deleted_paragraphs: 0, removed_strings: 0, metadata: {} }, findings: [], clean: true });
}
`;

let dir = "";
let bin = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hwp-editor-limit-"));
  await writeFile(join(dir, "fake.cjs"), fakeSource);
  bin = join(dir, "hwp");
  await writeFile(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(dir, "fake.cjs"))} "$@"\n`);
  await chmod(bin, 0o700);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

function client(maxDocumentBytes?: number): HwpEngine {
  const handler = createHwpEditorHandler({ bin, sessions: false, ...(maxDocumentBytes === undefined ? {} : { maxDocumentBytes }) });
  return createHttpEngine("http://local/api", {
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.method === "GET") return handler(request);
      const body = await request.arrayBuffer();
      const headers = new Headers(request.headers);
      headers.set("content-length", String(body.byteLength));
      return handler(new Request(request.url, { method: request.method, headers, body }));
    },
  });
}

const spec = { version: "2.0", document: { version: "1.0", sections: [{ blocks: [] }] } } as never;
const routes: [string, (engine: HwpEngine) => Promise<unknown>][] = [
  ["edit", engine => engine.edit(document, [{ kind: "replace", find: "a", replace: "b" }] as never)],
  ["compose", engine => engine.compose(spec, "out.hwpx")],
  ["create", engine => engine.create!("gongmun-basic", "new.hwpx")],
  ["template", engine => engine.template!({ version: "1.0", source: { mode: "compose", document: {} } } as never, { version: "1.0", values: {} }, "made.hwpx")],
  ["fill", engine => engine.fill!(document, { title: "제목" })],
  ["form binding", engine => engine.applyFormBindings!(document, plan, { name: "Lee" })],
  ["paper build", engine => engine.paperBuild!({ template: document, map, manuscript: "---\ntitle: A\n---\nBody\n", variant: "final" })],
  ["paper anonymize", engine => engine.paperAnonymize!({ document, names: ["Synthetic Author"], copy: true })],
  ["export", engine => engine.exportDocument!(document, "pdf")],
];

describe("returned document size (#225)", () => {
  it.each(routes)("%s reads a document at the host limit and refuses one above it", async (_name, call) => {
    await expect(call(client())).resolves.toBeDefined();
    await expect(call(client(SIZE))).resolves.toBeDefined();
    await expect(call(client(SIZE - 1))).rejects.toThrow(new RegExp(`${SIZE} bytes, over the ${SIZE - 1} byte limit.*maxDocumentBytes`));
  });

  it.each(routes)("%s refuses an empty document of the engine", async (_name, call) => {
    await writeFile(join(dir, "empty"), "");
    try {
      await expect(call(client())).rejects.toMatchObject({ code: "failed", message: expect.stringMatching(/wrote an empty document; check the input/) });
    } finally {
      await rm(join(dir, "empty"));
    }
  });

  it("refuses a document over the default limit without reading it", async () => {
    const read = () => vi.mocked(readFile).mock.calls.filter(([file]) => String(file).endsWith("new.hwpx")).length;
    vi.mocked(readFile).mockClear();
    await expect(client().create!("huge", "new.hwpx")).rejects.toThrow(/104857601 bytes, over the 104857600 byte limit/);
    expect(read()).toBe(0);
    await client(SIZE).create!("gongmun-basic", "new.hwpx");
    expect(read()).toBe(1);
  });

  it("refuses a limit that would switch the check off", () => {
    for (const limit of [Number.NaN, Infinity, -1, 1.5]) expect(() => client(limit), String(limit)).toThrow(/maxDocumentBytes is .*pass a non-negative integer/);
  });
});
