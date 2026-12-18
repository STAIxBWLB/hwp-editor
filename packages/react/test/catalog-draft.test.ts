import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base64, type CatalogEntry, type TemplateInput } from "@hwp-editor/core";
import { catalogAsset, loadCatalog } from "../src/catalog-assets.js";
import { files } from "../src/catalog/files.js";
import { fieldInfo, fillDraft, formSupport, missingField, startDraft } from "../src/catalog-draft.js";
import { createT, en } from "../src/messages.js";
import { createMockEngine } from "./mock-engine.js";

const t = createT("en");
const catalog = await loadCatalog();
const minutes = catalog.entries[0]!;
const bytes = (entry: CatalogEntry, role: "sample" | "blank") =>
  new Uint8Array(readFileSync(new URL("../../core/" + entry.assets![role].path, import.meta.url)));
const always = () => true;
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  for (const entry of catalog.entries) {
    if (!entry.assets) continue;
    for (const role of ["sample", "blank"] as const) {
      vi.spyOn(files, entry.assets[role].path).mockImplementation(async () => ({ default: base64.encode(bytes(entry, role)) }));
    }
  }
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function host(entry = minutes) {
  const engine = createMockEngine();
  const items: TemplateInput[] = entry.fields!.map(f => ({ key: f.slot, kind: "slot", label: f.slot, required: false }));
  const counts: Record<string, number> = Object.fromEntries(items.map(i => [i.key, 1]));
  const report = { replaced: items.length, counts };
  const document = { name: "host.hwpx", data: new Uint8Array([...bytes(entry, "blank"), 1]) };
  engine.slots = vi.fn(async input => {
    input.data.fill(0);
    return { items };
  });
  engine.fill = vi.fn(async () => ({ report, document }));
  return { engine, items, counts, report, document };
}

describe("catalogue draft mapping", () => {
  it("holds all practice fields and sends all 485 native keys on fresh blanks", async () => {
    let count = 0;
    for (const entry of catalog.entries.filter(e => e.assets)) {
      const { engine, items } = host(entry);
      items.push({ key: "자동 감지", label: "추정", kind: "form", required: false });
      const draft = startDraft(entry, true);
      expect(missingField(entry, draft)).toBeUndefined();
      const expected = Object.fromEntries(entry.fields!.map(f => {
        const { label, value } = fieldInfo(entry, f.id);
        expect(label.trim().length).toBeGreaterThan(0);
        return [f.slot, value];
      }));
      const result = await fillDraft(engine, entry, draft, t, always);
      expect(result.name).toBe(entry.id + "-edited.hwpx");
      const [input, values] = vi.mocked(engine.fill!).mock.calls[0]!;
      expect(input.data).toEqual(bytes(entry, "blank"));
      expect(values).toEqual(expected);
      count += Object.keys(values).length;
    }
    expect(count).toBe(485);
  });

  it("preserves a deliberate clear, multiline text and zero, and refuses missing required input", async () => {
    const { engine } = host();
    const blank = startDraft(minutes, false);
    expect(Object.hasOwn(blank.values, "body-1")).toBe(false);
    await expect(fillDraft(engine, minutes, blank, t, always)).rejects.toThrow(en["catalog.incomplete"]);
    expect(engine.slots).not.toHaveBeenCalled();
    const draft = startDraft(minutes, true);
    draft.values["body-1"] = "";
    draft.values["body-2"] = "한 줄\n다음 줄";
    draft.values.title = "0";
    await fillDraft(engine, minutes, draft, t, always);
    expect(vi.mocked(engine.fill!).mock.calls[0]![1]).toMatchObject({ 문서제목: "0", 본문1: "", 본문2: "한 줄\n다음 줄" });
    draft.values.title = " ";
    expect(missingField(minutes, draft)?.id).toBe("title");
    await expect(fillDraft(engine, { ...minutes, revision: 2 }, startDraft(minutes, true), t, always))
      .rejects.toThrow(en["catalog.incomplete"]);
  });

  it("rejects missing or mismatched files before discovery", async () => {
    const { engine } = host();
    const loader = vi.mocked(files[minutes.assets!.blank.path]!);
    loader.mockRejectedValueOnce(new Error("missing"));
    loader.mockResolvedValueOnce({ default: base64.encode(bytes(minutes, "sample")) });
    for (let i = 0; i < 2; i++) {
      await expect(fillDraft(engine, minutes, startDraft(minutes, true), t, always)).rejects.toThrow(en["catalog.assetError"]);
    }
    await expect(catalogAsset({ ...minutes, id: "wrong" }, "sample")).rejects.toThrow("Missing catalogue file");
    expect(engine.slots).not.toHaveBeenCalled();
  });

  it.each(["missing", "extra", "duplicate", "ambiguous"])("refuses %s discovery before filling", async problem => {
    const { engine, items } = host();
    if (problem === "missing") items.pop();
    else if (problem === "extra") items.push({ ...items[0]!, key: "surprise" });
    else items.push({ ...items[0]!, kind: problem === "ambiguous" ? "field" : "slot" });
    await expect(fillDraft(engine, minutes, startDraft(minutes, true), t, always)).rejects.toThrow(en["catalog.mapping"]);
    expect(engine.fill).not.toHaveBeenCalled();
  });

  it.each(["total", "extra", "duplicate", "missing", "invalid"])("refuses %s fill results", async problem => {
    const { engine, counts, report, document } = host();
    if (problem === "total") report.replaced--;
    if (problem === "extra") counts.extra = 1;
    if (problem === "duplicate") counts["문서제목"] = 2;
    if (problem === "missing") delete counts["문서제목"];
    if (problem === "invalid") document.data.fill(0);
    await expect(fillDraft(engine, minutes, startDraft(minutes, true), t, always)).rejects.toThrow(en["catalog.mapping"]);
  });

  it.each(["blank", "sample"] as const)("rejects the unchanged %s despite a successful report", async role => {
    const { engine, document } = host();
    document.data = bytes(minutes, role);
    await expect(fillDraft(engine, minutes, startDraft(minutes, true), t, always)).rejects.toThrow(en["catalog.unmodified"]);
  });

  it("requires advertised fill support and current render diagnostics", () => {
    const { engine } = host();
    engine.lint = async () => ({ findings: [] });
    engine.renderDiagnostics = vi.fn();
    const caps = { version: "2.7.0", editable: true, formats: ["hwpx" as const], renderDiagnostics: "v1" as const };
    expect(formSupport(engine, caps, t)).toBe("");
    expect(formSupport(engine, { ...caps, version: "2.6.0" }, t)).toBe(en["catalog.requirements"]);
    expect(formSupport(engine, { ...caps, templateMethods: ["slots", "lint"] }, t)).toContain(en["templates.methodFill"]);
  });
});
