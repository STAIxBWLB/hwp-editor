import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { HwpEngine } from "../src/engine.js";
import { HwpEngineError } from "../src/errors.js";
import type { FormBindingPlan } from "../src/forms.js";
import { base64, createHttpEngine } from "../src/http-engine.js";
import type { PaperMapV1 } from "../src/paper.js";
import { createTauriEngine, type TauriInvoke } from "../src/tauri.js";

const map = JSON.parse(readFileSync(new URL("./fixtures/paper-map-v1.json", import.meta.url), "utf8")) as PaperMapV1;
const doc = { name: "서식 문서.hwpx", data: new Uint8Array([1]) };
const hash = "a".repeat(64);
const id = `occ-${hash}`;
const plan: FormBindingPlan = { version: 1, source_sha256: hash, structural_sha256: hash, bindings: [{ key: "name", targets: [{ occurrence_id: id, max_chars: 10, allow_reflow: true }] }] };
const same = { version: 1, source_sha256: hash, plan_sha256: hash, values_sha256: hash };

/** The least that the format check takes for an HWPX: a stored `mimetype` as the first ZIP entry. */
const hwpx = Buffer.alloc(30 + 8 + 19);
hwpx.writeUInt32LE(0x04034b50, 0);
hwpx.writeUInt16LE(8, 26);
hwpx.write("mimetypeapplication/hwp+zip", 30, "latin1");
const hwp = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** What a host answers each command with, beside the document's name and bytes. */
const replies: Record<string, Record<string, unknown>> = {
  edit: {},
  compose: {},
  create: {},
  template: { report: { schema_version: "1.0", mode: "compose", deterministic: true } },
  fill: { report: { replaced: 1, counts: { title: 1 } } },
  form: {
    receipt: { ...same, output_sha256: hash, published: true, occurrence_ids: [id], targets: 1, cloned_profiles: 0, native_warning_count: 0, semantic_budget: "selected_text_and_declared_clones_only", render_font_native: "unverified" },
    preview: { ...same, copies: [], changes: [], native_warnings: [] },
  },
  build: { report: { contract: "paper-build-report-v1", variant: "final", roles_used: {}, roles_missing: [], omitted_blocks: [], page_count: 1 } },
  anonymize: { report: { contract: "anonymize-report-v1", input: "in", output: "out", needles: 1, unresolved_roles: [], scrubbed: { deleted_paragraphs: 0, removed_strings: 0, metadata: {} }, findings: [], clean: true } },
  export: { warnings: [] },
};
const capabilities = {
  version: "2.7.0", editable: true, formats: ["hwpx"], formBindings: "v1", editOps: "v1",
  templateMethods: ["slots", "fill", "lint", "template", "listTemplates", "create"], paperMethods: ["inspect", "build", "anonymize"], exportFormats: ["pdf", "hwp"],
};

const calls: Record<string, (engine: HwpEngine) => Promise<unknown>> = {
  edit: engine => engine.edit(doc, []),
  compose: engine => engine.compose({ version: "2.0" } as never, "out.hwpx"),
  create: engine => engine.create!("gongmun-basic", "new.hwpx"),
  template: engine => engine.template!({} as never, {} as never, "made.hwpx"),
  fill: engine => engine.fill!(doc, { title: "A" }),
  form: engine => engine.applyFormBindings!(doc, plan, { name: "Lee" }),
  build: engine => engine.paperBuild!({ template: doc, map, manuscript: "Body\n", variant: "final" }),
  anonymize: engine => engine.paperAnonymize!({ document: doc, names: ["Synthetic Author"], copy: true }),
  export: engine => engine.exportDocument!(doc, "pdf"),
};
const paths: Record<string, string> = { "form-bindings": "form", "paper-build": "build", "paper-anonymize": "anonymize", apply_form_bindings: "form", paper_build: "build", paper_anonymize: "anonymize" };

function answer(command: string, name: unknown, anonymized: Uint8Array = hwpx, reply = replies[paths[command] ?? command]): unknown {
  if (command === "capabilities") return capabilities;
  const data = command.endsWith("anonymize") ? anonymized : new TextEncoder().encode("%PDF-1.4");
  return { name, dataBase64: base64.encode(data), ...reply };
}
const transports: [string, (name: unknown, anonymized?: Uint8Array) => HwpEngine][] = [
  ["HTTP", (name, anonymized) => createHttpEngine("/api", { fetch: async input => Response.json(answer(String(input).replace("/api/", ""), name, anonymized)) })],
  ["Tauri", (name, anonymized) => createTauriEngine((async (command: string) => answer(command.replace("hwped_", ""), name, anonymized)) as TauriInvoke)],
];

describe("the name of a returned document (#225)", () => {
  const cases = transports.flatMap(([transport, engine]) => Object.keys(calls).map(method => [transport, method, engine] as const));

  it.each(cases)("%s %s refuses a path and keeps a plain name", async (_transport, method, engine) => {
    for (const name of ["서식 문서.hwpx", "a..b.hwpx", "my report.hwpx"]) {
      await expect(calls[method]!(engine(name)), name).resolves.toBeDefined();
    }
    for (const name of ["../out.hwpx", "/etc/passwd", "a\\b.hwpx", "a\u0000.hwpx", ".", "..", "D:report.hwpx", "/private/hong/out.hwpx"]) {
      const error = await calls[method]!(engine(name)).then(() => undefined, (cause: Error) => cause);
      expect(error?.message, JSON.stringify(name)).toMatch(/is a path and not a file name.*plain file name/);
      expect(error?.message).not.toMatch(/hong|report\.hwpx|passwd/);
    }
  });

  it.each(cases)("%s %s refuses a document without a name", async (_transport, method, engine) => {
    for (const name of ["", undefined, null, 1]) {
      const error = await calls[method]!(engine(name)).then(() => undefined, (cause: unknown) => cause);
      expect(error, String(name)).toBeInstanceOf(HwpEngineError);
      expect(error).toMatchObject({ code: "failed", message: expect.stringMatching(/without a name; upgrade the host adapter/) });
    }
  });

  it("names the same fault on both transports when the report of a fill is wrong too", async () => {
    const broken = (command: string) => answer(command, "", undefined, { report: {} });
    for (const engine of [
      createHttpEngine("/api", { fetch: async input => Response.json(broken(String(input).replace("/api/", ""))) }),
      createTauriEngine((async (command: string) => broken(command.replace("hwped_", ""))) as TauriInvoke),
    ]) await expect(calls.fill!(engine)).rejects.toMatchObject({ code: "failed", message: expect.stringMatching(/without a name/) });
  });

  it.each(transports)("%s names an anonymized copy by its format and never as the host did", async (_transport, engine) => {
    const copy = async (data: Uint8Array) => ((await calls.anonymize!(engine("홍길동 논문.hwpx", data))) as { document: unknown }).document;
    expect(await copy(hwpx)).toEqual({ name: "blind-review.hwpx", data: new Uint8Array(hwpx) });
    expect(await copy(hwp)).toEqual({ name: "blind-review.hwp", data: new Uint8Array(hwp) });
    await expect(copy(new Uint8Array([1, 2, 3]))).rejects.toThrow(/not HWP or HWPX; upgrade the host adapter/);
  });

  it.each(transports)("%s decodes an export larger than a regex group can repeat over", async transport => {
    const dataBase64 = Buffer.from("%PDF-1.4\n".padEnd(8 * 1024 * 1024)).toString("base64");
    const reply = (command: string) => command === "capabilities" ? capabilities : { name: "big.pdf", dataBase64, warnings: [] };
    const engine = transport === "HTTP"
      ? createHttpEngine("/api", { fetch: async input => Response.json(reply(String(input).replace("/api/", ""))) })
      : createTauriEngine((async (command: string) => reply(command.replace("hwped_", ""))) as TauriInvoke);
    expect((await engine.exportDocument!(doc, "pdf")).document.data.length).toBe(8 * 1024 * 1024);
  });
});
