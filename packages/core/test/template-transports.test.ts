import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createHttpEngine, base64 } from "../src/http-engine.js";
import { createTauriEngine, type TauriInvoke } from "../src/tauri.js";
import type { DocumentHandle } from "../src/engine.js";
import type { PaperMapV1 } from "../src/paper.js";
import type { VenueLint } from "../src/venue.js";

const doc: DocumentHandle = { name: "서식.hwpx", data: new TextEncoder().encode("doc") };
const bytes = new Uint8Array([1, 2, 3]);
const b64 = base64.encode(bytes);
const fillReport = { replaced: 1, counts: { 이름: 1 } };
const inputs = { items: [{ key: "이름", label: "이름", kind: "slot", required: true }] };
const lint = { findings: [{ rule_id: "R1", severity: "warning", line: 1, col: 0, message: "확인" }] };
const venueLint: VenueLint = {
  profile: "report", variant: "final",
  venue: { contract: "venue-profile-v1", id: "demo", source: { url: "https://example.org/guide", read_date: "2026-12-13" }, keyword_count: { unit: "items", max: 5 } },
};
const paperMap = JSON.parse(readFileSync(new URL("./fixtures/paper-map-v1.json", import.meta.url), "utf8")) as unknown;

function httpEngine(responseFor: (url: string, init: RequestInit) => unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const engine = createHttpEngine("/api", {
    fetch: ((url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return Promise.resolve(new Response(JSON.stringify(responseFor(String(url), init ?? {}))));
    }) as typeof fetch,
  });
  return { engine, calls };
}

describe("HTTP template transport", () => {
  it("forwards all template wires and normalizes reports", async () => {
    const { engine, calls } = httpEngine((url) => {
      if (url.endsWith("/slots")) return inputs;
      if (url.endsWith("/fill")) return { name: "filled.hwpx", dataBase64: b64, report: fillReport };
      if (url.endsWith("/lint")) return lint;
      if (url.endsWith("/templates")) return [{ id: "gongmun-basic", label: "공문" }];
      if (url.endsWith("/create")) return { name: "new.hwpx", dataBase64: b64 };
      if (url.endsWith("/template")) return { name: "made.hwpx", dataBase64: b64, report: { schema_version: "1.0", mode: "compose", deterministic: true } };
      return {};
    });
    expect(await engine.slots?.(doc)).toEqual(inputs);
    expect(await engine.fill?.(doc, { 이름: "영준" })).toEqual({ document: { name: "filled.hwpx", data: bytes }, report: fillReport });
    expect(await engine.lint?.(doc, "report")).toEqual(lint);
    expect(await engine.listTemplates?.()).toEqual([{ id: "gongmun-basic", label: "공문" }]);
    expect(await engine.create?.("gongmun-basic", "new.hwpx")).toEqual({ name: "new.hwpx", data: bytes });
    const spec = { version: "1.0" } as never;
    const data = {} as never;
    await engine.template?.(spec, data, "made.hwpx");
    const fillForm = calls.find((call) => call.url.endsWith("/fill"))?.init.body as FormData;
    expect(fillForm.get("values")).toBe(JSON.stringify({ 이름: "영준" }));
    expect(calls.find((call) => call.url.endsWith("/lint"))?.init.body).toBeInstanceOf(FormData);
    expect(JSON.parse(String(calls.find((call) => call.url.endsWith("/template"))?.init.body))).toEqual({ spec, data, name: "made.hwpx" });
  });

  it("sends a venue profile as form fields and refuses an invalid one before the request", async () => {
    const { engine, calls } = httpEngine(() => lint);
    expect(await engine.lint?.(doc, venueLint)).toEqual(lint);
    const form = calls[0]?.init.body as FormData;
    expect([form.get("profile"), form.get("venue"), form.get("variant")]).toEqual(["report", JSON.stringify(venueLint.venue), "final"]);
    await expect(engine.lint?.(doc, { ...venueLint, venue: { ...venueLint.venue, id: "" } })).rejects.toThrow("profile.id");
    expect(calls).toHaveLength(1);
    expect(form.get("map")).toBeNull();
    await engine.lint?.(doc, { ...venueLint, map: paperMap as PaperMapV1 });
    expect(JSON.parse(String((calls[1]?.init.body as FormData).get("map")))).toEqual(paperMap);
    await expect(engine.lint?.(doc, { ...venueLint, map: {} as never })).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });

  it("refuses malformed fill and lint reports with field causes", async () => {
    const { engine } = httpEngine((url) => url.endsWith("/fill")
      ? { name: "x.hwpx", dataBase64: b64, report: { replaced: "one", counts: {} } }
      : { findings: [{ rule_id: "R", severity: "unknown", line: 1, col: 0, message: "bad" }] });
    await expect(engine.fill?.(doc, {})).rejects.toThrow("fill.replaced");
    await expect(engine.lint?.(doc)).rejects.toThrow("finding.severity");
  });

  it("refuses malformed template reports", async () => {
    const { engine } = httpEngine(() => ({ name: "out.hwpx", dataBase64: b64, report: { warnings: [] } }));
    await expect(engine.template?.({} as never, {} as never, "out.hwpx")).rejects.toThrow("template.schema_version");
  });

  it("defaults missing templateMethods to an empty list for older hosts", async () => {
    const { engine } = httpEngine(() => ({ version: "1.3.0", editable: true, formats: ["hwpx"] }));
    await expect(engine.capabilities()).resolves.toMatchObject({ templateMethods: [] });
  });

  it("posts the document to paper-inspect and parses the map and capability", async () => {
    const { engine, calls } = httpEngine((url) => url.endsWith("/capabilities")
      ? { version: "2.5.0", editable: true, formats: ["hwpx"], paperMethods: ["inspect"] }
      : paperMap);
    expect(await engine.paperInspect?.(doc)).toEqual(paperMap);
    const request = calls.find(call => call.url.endsWith("/paper-inspect"));
    expect(request?.init.method).toBe("POST");
    expect((request?.init.body as FormData).get("file")).toBeInstanceOf(Blob);
    await expect(engine.capabilities()).resolves.toMatchObject({ paperMethods: ["inspect"] });
  });
});

describe("Tauri template transport", () => {
  it("forwards commands with document scope and parses replies", async () => {
    const calls: { cmd: string; args: Record<string, unknown> }[] = [];
    const responses: Record<string, unknown> = {
      hwped_slots: inputs,
      hwped_fill: { name: "filled.hwpx", dataBase64: b64, report: fillReport },
      hwped_lint: lint,
      hwped_list_templates: [{ id: "gongmun-basic", label: "공문" }],
      hwped_create: { name: "new.hwpx", dataBase64: b64 },
      hwped_template: { name: "made.hwpx", dataBase64: b64, report: { schema_version: "1.0", mode: "compose", deterministic: true } },
    };
    const invoke: TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args: args ?? {} });
      return Promise.resolve(responses[cmd] as T);
    };
    const engine = createTauriEngine(invoke, { workspaceRoot: "/work", pathOf: () => "docs/source.hwpx" });
    expect(await engine.slots?.(doc)).toEqual(inputs);
    expect(await engine.fill?.(doc, { 이름: "영준" })).toMatchObject({ document: { name: "filled.hwpx" }, report: fillReport });
    expect(await engine.lint?.(doc, "gongmun")).toEqual(lint);
    expect(calls.at(-1)?.args).toEqual({ document: { name: "서식.hwpx", path: "docs/source.hwpx" }, profile: "gongmun", workspaceRoot: "/work" });
    await engine.lint?.(doc, venueLint);
    expect(calls.pop()?.args).toMatchObject({ profile: "report", venue: venueLint.venue, variant: "final", workspaceRoot: "/work" });
    expect(await engine.listTemplates?.()).toEqual([{ id: "gongmun-basic", label: "공문" }]);
    expect(await engine.create?.("gongmun-basic", "new.hwpx")).toMatchObject({ name: "new.hwpx" });
    await engine.template?.({} as never, {} as never, "made.hwpx");
    expect(calls[1]).toEqual({ cmd: "hwped_fill", args: { document: { name: "서식.hwpx", path: "docs/source.hwpx" }, values: { 이름: "영준" }, workspaceRoot: "/work" } });
  });

  it("refuses malformed reports and defaults old host advertisement", async () => {
    const invoke: TauriInvoke = <T>(cmd: string) => Promise.resolve((cmd === "hwped_fill"
      ? { name: "x.hwpx", dataBase64: b64, report: { replaced: -1, counts: {} } }
      : { version: "1.3.0", editable: true, formats: [] }) as T);
    const engine = createTauriEngine(invoke);
    await expect(engine.fill?.(doc, {})).rejects.toThrow("fill.replaced");
    await expect(engine.capabilities()).resolves.toMatchObject({ templateMethods: [] });
  });

  it("uses normalized template and edit capabilities together on every edit", async () => {
    const edits: Record<string, unknown>[] = [];
    let editOps = "v1";
    const invoke: TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "hwped_capabilities") return Promise.resolve({
        version: "1.4.0", editable: true, formats: ["hwpx"], editOps, templateMethods: ["slots"],
      } as T);
      edits.push(args ?? {});
      return Promise.resolve({ name: "out.hwpx", dataBase64: b64 } as T);
    };
    const engine = createTauriEngine(invoke);
    await expect(engine.capabilities()).resolves.toMatchObject({ editOps: "v1", templateMethods: ["slots"] });
    await engine.edit(doc, [{ kind: "set-field", name: "title", value: "text" }]);
    expect(edits[0]).toHaveProperty("ops");
    expect(edits[0]).not.toHaveProperty("opsArgv");
    editOps = "v2";
    await expect(engine.capabilities()).resolves.not.toHaveProperty("editOps");
    await engine.edit(doc, [{ kind: "set-field", name: "title", value: "text" }]);
    expect(edits[1]).toHaveProperty("opsArgv");
    expect(edits[1]).not.toHaveProperty("ops");
  });

  it("refuses malformed template reports", async () => {
    const invoke: TauriInvoke = <T>(cmd: string) => Promise.resolve((cmd === "hwped_template"
      ? { name: "x.hwpx", dataBase64: b64, report: { warnings: [] } }
      : {}) as T);
    const engine = createTauriEngine(invoke);
    await expect(engine.template?.({} as never, {} as never, "x.hwpx")).rejects.toThrow("template.schema_version");
  });

  it("names an unimplemented template command as unsupported by the host", async () => {
    const invoke: TauriInvoke = () => Promise.reject(new Error("unknown command hwped_slots"));
    const engine = createTauriEngine(invoke);
    await expect(engine.slots?.(doc)).rejects.toThrow("unsupported by this host");
    await expect(engine.slots?.(doc)).rejects.toThrow("upgrade the host");
  });

  it("calls hwped_paper_inspect, parses the map, and leaves absent support unadvertised", async () => {
    const calls: { cmd: string; args: Record<string, unknown> }[] = [];
    const invoke: TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args: args ?? {} });
      if (cmd === "hwped_capabilities") return Promise.resolve({
        version: "2.5.0", editable: true, formats: ["hwpx"], paperMethods: ["inspect"],
      } as T);
      return Promise.resolve(paperMap as T);
    };
    const engine = createTauriEngine(invoke, { workspaceRoot: "/work", pathOf: () => "docs/source.hwpx" });
    expect(await engine.paperInspect?.(doc)).toEqual(paperMap);
    expect(calls[0]).toEqual({ cmd: "hwped_paper_inspect", args: { document: { name: "서식.hwpx", path: "docs/source.hwpx" }, workspaceRoot: "/work" } });
    await expect(engine.capabilities()).resolves.toMatchObject({ paperMethods: ["inspect"] });

    const oldHost = createTauriEngine(<T>() => Promise.resolve({ version: "2.5.0", editable: true, formats: [] } as T));
    await expect(oldHost.capabilities()).resolves.toMatchObject({ paperMethods: [] });
  });

  it("names a missing paper command as unsupported by the host", async () => {
    const engine = createTauriEngine(() => Promise.reject(new Error("unknown command hwped_paper_inspect")));
    await expect(engine.paperInspect?.(doc)).rejects.toThrow(/unsupported by this host.*2\.5\.0 paper-map-v1/);
  });
});

describe("template transport diagnostics", () => {
  it("names malformed JSON and the host upgrade step", async () => {
    const engine=createHttpEngine("/api",{fetch:(async()=>new Response("not JSON")) as typeof fetch});
    await expect(engine.slots!(doc)).rejects.toThrow(/invalid JSON.*upgrade/);
  });
  it("rejects empty document bytes before rendering", async () => {
    const {engine}=httpEngine(()=>({name:"empty.hwpx",dataBase64:""}));
    await expect(engine.create!("report","empty.hwpx")).rejects.toThrow(/dataBase64.*upgrade/);
  });
});
