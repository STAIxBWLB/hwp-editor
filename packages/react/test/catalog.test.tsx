import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { base64, type Capabilities, type CatalogManifest, type DocumentHandle, type RenderDiagnostics } from "@hwp-editor/core";
import { HwpEditor, type HwpEditorHandle } from "../src/HwpEditor.js";
import * as catalogAssets from "../src/catalog-assets.js";
import { files } from "../src/catalog/files.js";
import { en, ko } from "../src/messages.js";
import { createMockEngine, makePage } from "./mock-engine.js";

const catalog: CatalogManifest = createRequire(import.meta.url)("@hwp-editor/core/catalog/manifest.json");
const minutes = catalog.entries[0]!;
const blank = minutes.assets!.blank;
const template = new Uint8Array(readFileSync(new URL("../../core/" + blank.path, import.meta.url)));
const button = (name: string) => screen.getByRole("button", { name });
const source = { name: "source.hwpx", data: new Uint8Array([7]) };

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(files, blank.path).mockResolvedValue({ default: base64.encode(template) });
  vi.spyOn(files, "minutes-1").mockResolvedValue({ default: "data:image/png;base64,AAAA" });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function diagnostics(doc: DocumentHandle): RenderDiagnostics {
  const sha256 = createHash("sha256").update(doc.data).digest("hex");
  return { version: 1, pages: [makePage()], report: {
    schema_version: "1.0", contract: "hwp-render-report-v1",
    input: { format: "hwpx", bytes: doc.data.length, sha256 },
    format: "svg", dpi: 96, total_pages: 1, selected_pages: [1],
    font_coverage: { matched: 1, substituted: 0, missing: 0, subset_fallback: 0, substitution_free: true },
    font_resolution_complete: true, fonts: [], issues: [], info: [], issue_count: 0, info_count: 0,
    issue_log_complete: true, issue_sha256: "0".repeat(64), complete: true,
  }};
}

function host() {
  const engine = createMockEngine();
  const caps: Capabilities = { version: "2.7.0", editable: true, formats: ["hwpx"],
    templateMethods: ["slots", "fill", "lint"], renderDiagnostics: "v1" };
  engine.capabilities = async () => caps;
  engine.slots = vi.fn(async () => ({
    items: minutes.fields!.map(f => ({ key: f.slot, label: f.slot, kind: "slot" as const, required: false })),
  }));
  engine.fill = vi.fn(async (doc: DocumentHandle, values: Record<string, string>) => ({
    document: { name: doc.name, data: new Uint8Array([...doc.data, ...new TextEncoder().encode(values["문서제목"])]) },
    report: { replaced: Object.keys(values).length, counts: Object.fromEntries(Object.keys(values).map(k => [k, 1])) },
  }));
  engine.lint = async () => ({ findings: [] });
  engine.renderDiagnostics = vi.fn(async doc => diagnostics(doc));
  return { engine, caps };
}

async function open() {
  const trigger = button(en["toolbar.newDocument"]);
  fireEvent.click(trigger);
  fireEvent.click(button(en["catalog.entry"]));
  await screen.findByRole("button", { name: en["memo.practice"] });
  return trigger;
}
const practice = async () => {
  const trigger = await open();
  fireEvent.click(button(en["memo.practice"]));
  return trigger;
};
const ready = () => screen.findByText(en["memo.ready"], {}, { timeout: 2500 });

describe("opening the catalogue", () => {
  it("loads and validates once on first browse, independently of package import and direct memo", async () => {
    vi.resetModules();
    const core = await import("@hwp-editor/core");
    const validate = vi.fn(core.validateCatalog);
    let delay: Promise<void> | undefined;
    const load = vi.fn(async () => { await delay; return { default: catalog }; });
    vi.doMock("@hwp-editor/core", () => ({ ...core, validateCatalog: validate }));
    vi.doMock("@hwp-editor/core/catalog/manifest.json", load);
    try {
      const { HwpEditor: Editor } = await import("../src/index.js");
      expect(load).not.toHaveBeenCalled();
      expect(validate).not.toHaveBeenCalled();
      render(<Editor engine={host().engine} file={null} />);
      fireEvent.click(button(en["toolbar.newDocument"]));
      await waitFor(() => expect(button(en["memo.entry"])).toHaveProperty("disabled", false));
      fireEvent.click(button(en["memo.entry"]));
      fireEvent.click(button(en["memo.blank"]));
      const title = screen.getByRole("textbox", { name: en["memo.title"] });
      fireEvent.change(title, { target: { value: "첫 보고서" } });
      expect(load).not.toHaveBeenCalled();
      let release!: () => void;
      delay = new Promise(resolve => { release = resolve; });
      fireEvent.click(button(en["catalog.choose"]));
      await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      fireEvent.keyDown(button(en["catalog.close"]), { key: "Escape" });
      await act(async () => { release(); await delay; });
      expect(screen.queryByRole("searchbox")).toBeNull();
      expect(screen.getByRole("textbox", { name: en["memo.title"] })).toBe(title);
      fireEvent.click(button(en["catalog.choose"]));
      await screen.findByRole("searchbox");
      fireEvent.click(button(en["catalog.continue"]));
      expect(screen.getByRole("textbox", { name: en["memo.title"] })).toHaveProperty("value", "첫 보고서");
      fireEvent.click(button(en["catalog.choose"]));
      await screen.findByRole("searchbox");
      expect(load).toHaveBeenCalledTimes(1);
      expect(validate).toHaveBeenCalledExactlyOnceWith(catalog);
    } finally {
      vi.doUnmock("@hwp-editor/core/catalog/manifest.json");
      vi.doUnmock("@hwp-editor/core");
      vi.resetModules();
    }
  });

  it.each(["missing", "invalid"])("shows a dismissible picker error when the manifest is %s", async failure => {
    vi.resetModules();
    vi.doMock("@hwp-editor/core/catalog/manifest.json", () => {
      if (failure === "missing") throw new Error("Missing manifest chunk");
      return { default: { ...catalog, entries: [] } };
    });
    try {
      const entry = import("../src/index.js");
      await expect(entry).resolves.toHaveProperty("HwpEditor");
      const { HwpEditor: Editor } = await entry;
      render(<Editor engine={host().engine} file={null} />);
      fireEvent.click(button(en["toolbar.newDocument"]));
      fireEvent.click(button(en["catalog.entry"]));
      expect(await screen.findByRole("alert")).toHaveProperty("textContent", en["catalog.assetError"]);
      expect(screen.queryByRole("searchbox")).toBeNull();
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(document.activeElement).toBe(button(en["catalog.entry"]));
      expect(button(en["compose.submit"])).toHaveProperty("disabled", false);
    } finally {
      vi.doUnmock("@hwp-editor/core/catalog/manifest.json");
      vi.resetModules();
    }
  });

  it.each(["entry", "minutes", "memo", "shortcut"])("blocks %s starts through a host load and recovers", async stage => {
    const { engine } = host();
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const read = engine.read;
    engine.read = async file => { await wait; return read(file); };
    const view = render(<HwpEditor engine={engine} file={null} />);
    fireEvent.click(button(en["toolbar.newDocument"]));
    await waitFor(() => expect(button(en["memo.entry"])).toHaveProperty("disabled", false));
    if (stage === "shortcut") fireEvent.click(button(en["memo.entry"]));
    if (stage === "minutes" || stage === "memo") {
      fireEvent.click(button(en["catalog.entry"]));
      await screen.findByRole("searchbox");
      if (stage === "memo") fireEvent.click(screen.getByText("기관 보고서"));
    }
    view.rerender(<HwpEditor engine={engine} file={source} />);
    try {
      if (stage === "entry") {
        expect(button(en["catalog.entry"])).toHaveProperty("disabled", true);
      } else {
        if (stage === "shortcut") expect(screen.queryByRole("button", { name: en["memo.blank"] })).toBeNull();
        else expect(button(en["memo.blank"])).toHaveProperty("disabled", true);
        expect(screen.queryByRole("button", { name: en["memo.practice"] })).toBeNull();
        expect(screen.getByText(en["compose.loadingInFlight"])).toBeTruthy();
      }
    } finally {
      await act(async () => { release(); await wait; });
    }
    await screen.findByText(source.name);
    if (stage === "entry") fireEvent.click(button(en["catalog.entry"]));
    fireEvent.click(await screen.findByRole("button", { name: en["memo.practice"] }));
    expect(screen.queryByText(en["memo.sourceChanged"])).toBeNull();
    if (stage === "minutes" || stage === "entry") await ready();
    else expect(screen.getByRole("textbox", { name: en["memo.title"] })).toBeTruthy();
  });

  it("prioritizes permanent design limits over read-only and digest conditions", async () => {
    const { engine } = host();
    render(<HwpEditor engine={engine} file={null} readOnly />);
    fireEvent.click(button(en["catalog.browse"]));
    await screen.findByRole("searchbox");
    for (const entry of catalog.entries.filter(e => e.variant === "designed" && e.id !== "memo")) {
      fireEvent.click(screen.getByText(entry.name, { selector: ".hwped-picker-list strong" }));
      expect(screen.getByText(en["catalog.unavailable"])).toBeTruthy();
      expect(screen.queryByText(en["catalog.readOnly"])).toBeNull();
      vi.stubGlobal("crypto", {});
    }
    expect(screen.queryByText(en["memo.noDigest"])).toBeNull();
  });
});

describe("designed previews", () => {
  it("keeps 11 source pages and omits the eight with uncleared illustrations", async () => {
    const designs = catalog.entries.filter(entry => entry.variant === "designed");
    const pages = Object.fromEntries(designs.map(entry => [entry.id, catalogAssets.previewPages(entry)]));
    expect(pages).toEqual({
      plan: [2, 3, 4, 5, 6], guide: [2], news: [], report: [],
      letter: [1], memo: [1, 2], research: [1, 2],
    });
    expect(Object.values(pages).flat()).toHaveLength(11);
    for (const entry of designs) {
      for (let n = 1; n <= entry.pageCount!; n++) {
        if (!pages[entry.id]!.includes(n)) await expect(catalogAssets.previewPage(entry, n)).resolves.toBeNull();
      }
    }
  });

  it("steps through the retained plan pages and shows only page 2 of the guide", async () => {
    for (const key of ["plan-2", "plan-3", "plan-4", "plan-5", "plan-6", "guide-2"]) {
      vi.spyOn(files, key).mockResolvedValue({ default: "data:image/jpeg;base64,AAAA" });
    }
    render(<HwpEditor engine={host().engine} file={null} />);
    await open();
    fireEvent.click(screen.getByText("사업 계획서"));
    const title = catalog.entries.find(entry => entry.id === "plan")!.exampleTitle;
    const next = button(en["memo.nextPage"]);
    const previous = button(en["memo.previousPage"]);
    expect(previous.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(previous);
    for (const n of [2, 3, 4, 5, 6]) {
      expect(await screen.findByAltText(title + " · " + n)).toBeTruthy();
      expect(screen.getByText("A4 · " + n + "/7")).toBeTruthy();
      fireEvent.click(next);
    }
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(previous);
    expect(await screen.findByAltText(title + " · 5")).toBeTruthy();
    fireEvent.click(screen.getByText("행사 안내서"));
    expect(await screen.findByText("A4 · 2/3")).toBeTruthy();
    expect(screen.queryByRole("button", { name: en["memo.nextPage"] })).toBeNull();
    expect(screen.queryByRole("button", { name: en["memo.previousPage"] })).toBeNull();
  });

  it.each(["news", "report"])("shows an empty state for %s without stale images or controls", async id => {
    const { engine } = host();
    render(<HwpEditor engine={engine} file={null} />);
    await open();
    await screen.findByAltText(minutes.exampleTitle + " · 1");
    const entry = catalog.entries.find(item => item.id === id)!;
    fireEvent.click(screen.getByText(entry.name, { selector: "strong" }));
    const detail = within(screen.getByRole("region", { name: entry.name }));
    expect(detail.getByText(en["catalog.noPreview"])).toBeTruthy();
    expect(detail.queryByRole("img")).toBeNull();
    expect(detail.queryByText(en["catalog.pageError"])).toBeNull();
    expect(detail.queryByText(en["catalog.zoom"])).toBeNull();
    expect(detail.queryByRole("button", { name: en["memo.nextPage"] })).toBeNull();
    expect(button(en["memo.blank"])).toHaveProperty("disabled", true);
    expect(engine.calls.read).toHaveLength(0);
  });
});

describe("catalogue isolation", () => {
  it("returns to the picker on memo Escape and preserves the other draft and undo", async () => {
    const { engine } = host();
    render(<HwpEditor engine={engine} file={null} />);
    await practice();
    const title = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "제목" });
    const original = title.value;
    fireEvent.change(title, { target: { value: "다음 회의" } });
    fireEvent.click(button(en["catalog.choose"]));
    fireEvent.click(screen.getByText("기관 보고서"));
    fireEvent.click(button(en["memo.blank"]));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByLabelText(en["memo.part"]));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
    fireEvent.click(screen.getByText("회의록", { selector: ".hwped-picker-list strong" }));
    fireEvent.click(button(en["catalog.continue"]));
    expect(title).toHaveProperty("value", "다음 회의");
    fireEvent.click(within(screen.getByRole("dialog", { name: minutes.name }))
      .getByRole("button", { name: en["catalog.undo"] }));
    expect(title).toHaveProperty("value", original);
  });

  it("explains a switch to read-only while editing on a capable host", async () => {
    const { engine } = host();
    const view = render(<HwpEditor engine={engine} file={null} />);
    await practice();
    view.rerender(<HwpEditor engine={engine} file={null} readOnly />);
    expect(screen.getByRole("alert").textContent).toBe(en["catalog.readOnly"]);
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
  });

  it("keeps original downloads accessible when quick compose becomes read-only", async () => {
    const { engine } = host();
    const download = vi.spyOn(catalogAssets, "downloadOriginal").mockImplementation(() => {});
    const view = render(<HwpEditor engine={engine} file={source} />);
    await screen.findByLabelText(en["validation.aria"]);
    fireEvent.click(button(en["toolbar.newDocument"]));
    view.rerender(<HwpEditor engine={engine} file={source} readOnly />);
    expect(button(en["compose.submit"])).toHaveProperty("disabled", true);
    expect(button(en["memo.entry"])).toHaveProperty("disabled", true);
    const entry = button(en["catalog.entry"]);
    expect(entry).toHaveProperty("disabled", false);
    fireEvent.click(entry);
    expect(await screen.findByText(en["catalog.readOnly"])).toBeTruthy();
    expect(button(en["memo.blank"])).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: en["memo.practice"] })).toBeNull();
    expect(button(en["catalog.sample"])).toHaveProperty("disabled", false);
    fireEvent.click(button(en["catalog.blank"]));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(download).toHaveBeenCalledWith({ name: "minutes-blank.hwpx", data: template });
    expect(engine.fill).not.toHaveBeenCalled();
  });

  it.each(["quick compose", "picker"])("blocks starts during an apply in %s", async stage => {
    const { engine } = host();
    const ref = createRef<HwpEditorHandle>();
    let release!: (doc: DocumentHandle) => void;
    engine.edit = () => new Promise(resolve => { release = resolve; });
    render(<HwpEditor engine={engine} ref={ref} file={source} />);
    await screen.findByLabelText(en["validation.aria"]);
    fireEvent.click(screen.getByRole("tab", { name: en["tabs.document"] }));
    fireEvent.change(screen.getByLabelText(en["document.metaTitle"]), { target: { value: "Edited" } });
    fireEvent.click(screen.getAllByRole("button", { name: en["document.setMeta"] })[0]!);
    if (stage === "quick compose") fireEvent.click(button(en["toolbar.newDocument"]));
    else await open();
    let applying!: Promise<void>;
    act(() => { applying = ref.current!.apply(); });
    try {
      if (stage === "quick compose") {
        expect(button(en["catalog.entry"])).toHaveProperty("disabled", true);
        return;
      }
      expect(screen.getByText(en["catalog.applying"])).toBeTruthy();
      expect(screen.queryByText(en["catalog.readOnly"])).toBeNull();
      expect(button(en["memo.blank"])).toHaveProperty("disabled", true);
      fireEvent.click(screen.getByText("사업 계획서"));
      expect(screen.getByText(en["catalog.unavailable"])).toBeTruthy();
      expect(screen.queryByText(en["catalog.applying"])).toBeNull();
    } finally {
      await act(async () => { release({ ...source, data: new Uint8Array([8]) }); await applying; });
    }
  });

  it("offers only browsing and originals when the editor is read-only", async () => {
    const { engine } = host();
    render(<HwpEditor engine={engine} file={source} readOnly />);
    await screen.findByLabelText(en["validation.aria"]);
    const browse = button(en["catalog.browse"]);
    fireEvent.click(browse);
    expect(await screen.findByText(en["catalog.readOnly"])).toBeTruthy();
    expect(button(en["catalog.sample"])).toHaveProperty("disabled", false);
    expect(button(en["catalog.blank"])).toHaveProperty("disabled", false);
    expect(button(en["memo.blank"])).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: en["memo.practice"] })).toBeNull();
    fireEvent.click(button(en["catalog.close"]));
    expect(document.activeElement).toBe(browse);
    expect(engine.fill).not.toHaveBeenCalled();
  });

  it("explains when the browser cannot verify original files", async () => {
    vi.stubGlobal("crypto", {});
    const { engine } = host();
    render(<HwpEditor engine={engine} file={null} />);
    fireEvent.click(button(en["toolbar.newDocument"]));
    fireEvent.click(button(en["catalog.entry"]));
    expect(await screen.findByText(en["memo.noDigest"])).toBeTruthy();
    expect(button(en["catalog.blank"])).toHaveProperty("disabled", true);
    expect(button(en["catalog.sample"])).toHaveProperty("disabled", true);
    expect(button(en["memo.blank"])).toHaveProperty("disabled", true);
    expect(engine.slots).not.toHaveBeenCalled();
  });

  it("keeps downloads and quick compose available when a legacy host lacks fill", async () => {
    const engine = createMockEngine();
    render(<HwpEditor engine={engine} file={null} locale="ko" />);
    fireEvent.click(button(ko["toolbar.newDocument"]));
    const trigger = button(ko["catalog.entry"]);
    fireEvent.click(trigger);
    const search = await screen.findByRole("searchbox");
    expect(document.activeElement).toBe(search);
    expect(button(ko["catalog.blank"])).toHaveProperty("disabled", false);
    expect(button(ko["memo.blank"])).toHaveProperty("disabled", true);
    fireEvent.compositionStart(search);
    fireEvent.change(search, { target: { value: "회의록" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.activeElement).toBe(search);
    fireEvent.compositionEnd(search);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.activeElement).toBe(button(ko["catalog.entry"]));
    expect(button(ko["compose.submit"])).toHaveProperty("disabled", false);
    expect(engine.calls.read).toHaveLength(0);
  });

  it("dispatches the one supported design to its blank memo and restores the draft on return", async () => {
    const { engine } = host();
    render(<HwpEditor engine={engine} file={null} />);
    await open();
    fireEvent.click(screen.getByText("기관 보고서"));
    fireEvent.click(button(en["memo.blank"]));
    const title = screen.getByRole("textbox", { name: en["memo.title"] });
    expect(title).toHaveProperty("value", "");
    fireEvent.change(title, { target: { value: "해양 수업" } });
    fireEvent.click(button(en["catalog.choose"]));
    fireEvent.click(button(en["catalog.continue"]));
    expect(title).toHaveProperty("value", "해양 수업");
    fireEvent.click(button(en["memo.undo"]));
    expect(title).toHaveProperty("value", "");
    expect(engine.fill).not.toHaveBeenCalled();
  });

  it("returns to the selected memo field and caret after switching kinds", async () => {
    const { engine } = host();
    render(<HwpEditor engine={engine} file={null} />);
    await open();
    fireEvent.click(screen.getByText("기관 보고서"));
    fireEvent.click(button(en["memo.practice"]));
    fireEvent.change(screen.getByLabelText(en["memo.part"]), { target: { value: "budget" } });
    const quantity = screen.getByRole<HTMLInputElement>("textbox", { name: en["memo.quantity"] });
    act(() => quantity.focus());
    quantity.setSelectionRange(1, 2);
    const choose = button(en["catalog.choose"]);
    act(() => choose.focus());
    fireEvent.click(choose);
    fireEvent.click(screen.getByText("회의록"));
    fireEvent.click(button(en["memo.blank"]));
    fireEvent.click(button(en["catalog.choose"]));
    fireEvent.click(screen.getByText("기관 보고서", { selector: "strong" }));
    fireEvent.click(button(en["catalog.continue"]));
    expect(document.activeElement).toBe(quantity);
    expect([quantity.selectionStart, quantity.selectionEnd]).toEqual([1, 2]);
  });

  it("pauses during Korean composition and retires a slow render when a new draft wins", async () => {
    const { engine } = host();
    const changed = vi.fn();
    const pending: { doc: DocumentHandle; release: () => void }[] = [];
    engine.renderDiagnostics = doc => new Promise(resolve => {
      pending.push({ doc, release: () => resolve(diagnostics(doc)) });
    });
    render(<HwpEditor engine={engine} file={null} onChange={changed} />);
    await practice();
    await waitFor(() => expect(pending).toHaveLength(1));
    const title = screen.getByRole("textbox", { name: "제목" });
    fireEvent.compositionStart(title);
    fireEvent.change(title, { target: { value: "수업 준비 회의" } });
    fireEvent.keyDown(title, { key: "Escape" });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
    expect(pending).toHaveLength(1);
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    fireEvent.compositionEnd(title);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1]!.release());
    await ready();
    await act(async () => pending[0]!.release());
    const create = button(en["memo.createExample"]);
    fireEvent.click(create);
    fireEvent.click(create);
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(changed.mock.calls[0]![0]).toEqual(pending[1]!.doc);
    expect(changed.mock.calls[0]![0]).not.toEqual(pending[0]!.doc);
  });

  it("keeps queued edits after cancellation and restores the opener", async () => {
    const { engine } = host();
    const changed = vi.fn();
    render(<HwpEditor engine={engine} file={source} onChange={changed} />);
    await screen.findByLabelText(en["validation.aria"]);
    fireEvent.click(screen.getByRole("tab", { name: en["tabs.document"] }));
    fireEvent.change(screen.getByLabelText(en["document.metaTitle"]), { target: { value: "Queued" } });
    fireEvent.click(screen.getAllByRole("button", { name: en["document.setMeta"] })[0]!);
    const trigger = await practice();
    expect(screen.getByRole("alert").textContent).toContain(en["error.pendingReplacement"]);
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    fireEvent.click(button(en["compose.cancel"]));
    expect(document.activeElement).toBe(trigger);
    expect(within(screen.getByRole("list", { name: en["toolbar.pendingList"] })).getAllByRole("listitem")).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
    expect(engine.fill).not.toHaveBeenCalled();
  });

  it("shows a preview failure in the fixed-form chip and empty preview", async () => {
    const { engine } = host();
    engine.renderDiagnostics = async () => { throw new Error("render failed"); };
    render(<HwpEditor engine={engine} file={null} />);
    await practice();
    const editor = within(screen.getByRole("dialog", { name: minutes.name }));
    const alert = await editor.findByRole("alert", {}, { timeout: 2500 });
    expect(alert.textContent).toBe(en["memo.failed"]({ message: "render failed" }));
    const chip = editor.getByRole("status");
    expect(chip.textContent).toBe(en["memo.previewFailed"]);
    expect(chip.dataset.status).toBe("previewFailed");
    expect(editor.getByRole("region", { name: en["memo.preview"] }).textContent).toBe(en["memo.previewFailed"]);
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
  });

  it("shows a creation failure in the fixed-form chip and retains the reviewed page on handover failure", async () => {
    const { engine, caps } = host();
    const changed = vi.fn();
    render(<HwpEditor engine={engine} file={null} onChange={changed} />);
    await practice();
    await ready();
    const editor = within(screen.getByRole("dialog", { name: minutes.name }));
    const preview = within(editor.getByRole("region", { name: en["memo.preview"] }));
    const page = preview.getByRole("img");
    engine.capabilities = async () => ({ ...caps, version: "2.6.0" });
    fireEvent.click(button(en["memo.createExample"]));
    const alert = await editor.findByRole("alert");
    expect(alert.textContent).toBe(en["memo.createFailed"]({ message: en["memo.hostChanged"] }));
    const chip = editor.getByRole("status");
    expect(chip.textContent).toBe(en["memo.failure"]);
    expect(chip.dataset.status).toBe("failure");
    expect(preview.getByRole("img")).toBe(page);
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    expect(changed).not.toHaveBeenCalled();
  });

  it("drops a pending handover if the source is replaced under the same filename", async () => {
    const { engine, caps } = host();
    const changed = vi.fn();
    const view = render(<HwpEditor engine={engine} file={source} onChange={changed} />);
    await screen.findByLabelText(en["validation.aria"]);
    await practice();
    await ready();
    let release!: () => void;
    engine.capabilities = () => new Promise(resolve => { release = () => resolve(caps); });
    fireEvent.click(button(en["memo.createExample"]));
    engine.capabilities = async () => caps;
    view.rerender(<HwpEditor engine={engine} file={{ ...source, data: new Uint8Array([8]) }} onChange={changed} />);
    await act(async () => release());
    expect(await screen.findByText(en["memo.sourceChanged"])).toBeTruthy();
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    expect(changed).not.toHaveBeenCalled();
  });

  it("invalidates a pending handover when the picker reopens", async () => {
    const { engine, caps } = host();
    const changed = vi.fn();
    render(<HwpEditor engine={engine} file={null} onChange={changed} />);
    await practice();
    await ready();
    let release!: () => void;
    engine.capabilities = () => new Promise(resolve => { release = () => resolve(caps); });
    fireEvent.click(button(en["memo.createExample"]));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("searchbox")).toBe(document.activeElement);
    await act(async () => release());
    expect(changed).not.toHaveBeenCalled();
    expect(engine.calls.read).toHaveLength(0);
  });
});
