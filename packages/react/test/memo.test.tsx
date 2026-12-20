import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DOCUMENT_PALETTES, type Capabilities, type DocumentHandle, type RenderDiagnostics } from "@hwp-editor/core";
import { HwpEditor } from "../src/HwpEditor.js";
import { createT, en, ko, type MessageTable } from "../src/messages.js";
import { reviewCandidate } from "../src/memo-preview.js";
import { createMockEngine, makePage } from "./mock-engine.js";

beforeEach(() => { vi.stubGlobal("crypto", webcrypto); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const openFile = { name: "original.hwpx", data: new Uint8Array([1, 2]) };
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const text = (doc: DocumentHandle) => new TextDecoder().decode(doc.data);
function diagnostics(doc: DocumentHandle): RenderDiagnostics {
  return {
    version: 1,
    pages: [makePage(), makePage(2)],
    report: {
      schema_version: "1.0", contract: "hwp-render-report-v1",
      input: { format: "hwpx", bytes: doc.data.length, sha256: digest(doc.data) },
      format: "svg", dpi: 96, total_pages: 2, selected_pages: [1, 2],
      font_coverage: { matched: 2, substituted: 0, missing: 0, subset_fallback: 0, substitution_free: true },
      font_resolution_complete: true, fonts: [], issues: [], info: [], issue_count: 0, info_count: 0,
      issue_log_complete: true, issue_sha256: "0".repeat(64), complete: true,
    },
  };
}

function host() {
  const engine = createMockEngine();
  const caps: Capabilities = { version: "2.7.0", editable: true, formats: ["hwpx"], templateMethods: ["lint"], renderDiagnostics: "v1" };
  engine.capabilities = async () => caps;
  engine.compose = async (spec, name) => {
    engine.calls.compose.push({ spec, name });
    return { document: { name, data: new TextEncoder().encode(JSON.stringify(spec)) } };
  };
  engine.lint = vi.fn(async () => ({ findings: [] }));
  engine.renderDiagnostics = vi.fn(async (doc: DocumentHandle) => diagnostics(doc));
  return { engine, caps };
}

const button = (name: string) => screen.getByRole("button", { name });
// The memo chip is the only status element this flow owns, and the paragraph hint
// shares role="status", so the chip is selected by its class.
const chip = () => document.querySelector<HTMLElement>(".hwped-memo-status")!;
const pick = (part: string, table: MessageTable = en) =>
  fireEvent.change(screen.getByLabelText(table["memo.part"]), { target: { value: part } });
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
async function start(table: MessageTable = en, example = true) {
  const trigger = button(table["toolbar.newDocument"]);
  fireEvent.click(trigger);
  await waitFor(() => expect(button(table["memo.entry"])).toHaveProperty("disabled", false));
  fireEvent.click(button(table["memo.entry"]));
  expect(document.activeElement).toBe(button(table["memo.blank"]));
  fireEvent.click(button(table[example ? "memo.practice" : "memo.blank"]));
  return trigger;
}
const ready = () => screen.findByText(en["memo.ready"], {}, { timeout: 2200 });

describe("isolated new document flow", () => {
  it.each([["2.7.0", 3], ["2.8.0", 1.5]] as const)(
    "sends memo style spacing for %s and preserves the page margins", async (version, spacing) => {
      const { engine, caps } = host();
      caps.version = version;
      render(<HwpEditor file={null} engine={engine} />);
      await start();
      await ready();
      const { document } = engine.calls.compose[0]!.spec;
      expect(document.styles?.Body?.spacing_after_pt).toBe(spacing);
      expect(document.page).toMatchObject({ margin_left_mm: 22, margin_right_mm: 22 });
    },
  );

  it("starts blank, routes keyboard navigation and restores focus on cancel", async () => {
    const { engine } = host();
    const changed = vi.fn();
    render(<HwpEditor file={null} engine={engine} locale="ko" onChange={changed} />);
    const source = await start(ko, false);
    const input = screen.getByRole("textbox", { name: ko["memo.title"] });
    expect(input).toHaveProperty("value", "");
    expect(document.activeElement).toBe(input);
    expect(button(ko["memo.create"])).toHaveProperty("disabled", true);
    fireEvent.keyDown(screen.getByRole("tab", { name: ko["memo.pages"] }), { key: "ArrowRight" });
    const title = button(ko["memo.title"]);
    fireEvent.keyDown(title, { key: "ArrowDown" });
    expect(document.activeElement).toBe(button(ko["memo.metadata"]));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    const metadata = screen.getByRole("textbox", { name: ko["memo.metadata"] });
    expect(document.activeElement).toBe(metadata);
    fireEvent.keyDown(metadata, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByLabelText(ko["memo.part"]));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(source);
    expect(changed).not.toHaveBeenCalled();
    expect(engine.calls.compose).toHaveLength(0);
  });

  it("updates linked values, returns to the same cell and caret, and hands the reviewed bytes over once", async () => {
    const { engine } = host();
    const changed = vi.fn();
    render(<HwpEditor file={null} engine={engine} onChange={changed} />);
    await start();
    pick("budget");
    expect(screen.getByText("4,800")).toBeTruthy();
    const quantity = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    change(quantity, "55");
    quantity.focus();
    quantity.setSelectionRange(1, 1);
    fireEvent.blur(quantity);
    expect(screen.getByText("4,400")).toBeTruthy();
    fireEvent.click(button(en["memo.linked"]));
    expect(screen.getByText("5,900")).toBeTruthy();
    fireEvent.click(button(en["memo.return"]));
    const restored = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(document.activeElement).toBe(restored);
    expect(restored.selectionStart).toBe(1);
    await ready();
    expect(document.activeElement).toBe(restored);
    expect(restored.selectionStart).toBe(1);
    expect(engine.calls.compose).toHaveLength(1);
    const reviewed = vi.mocked(engine.renderDiagnostics!).mock.calls[0]![0];
    expect(text(reviewed).match(/5,900/g)).toHaveLength(2);
    expect(engine.lint).toHaveBeenCalledWith(reviewed);
    expect(changed).not.toHaveBeenCalled();
    const create = button(en["memo.createExample"]);
    fireEvent.click(create);
    fireEvent.click(create);
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(digest(changed.mock.calls[0]![0].data)).toBe(digest(reviewed.data));
    expect(engine.calls.compose).toHaveLength(1);
  });

  it("restores the whole edit in one undo and blocks a cleared field without treating zero as empty", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    pick("budget");
    const field = screen.getByLabelText(en["memo.quantity"]);
    change(field, "5"); change(field, "55");
    fireEvent.click(button(en["memo.undo"]));
    expect(field).toHaveProperty("value", "60");
    expect(screen.getByText("6,300")).toBeTruthy();
    fireEvent.click(button(en["memo.redo"]));
    expect(screen.getByText("5,900")).toBeTruthy();
    change(field, "0");
    expect(screen.getByText("1,500")).toBeTruthy();
    await ready();
    change(field, "");
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    expect(screen.getByText(en["memo.previous"])).toBeTruthy();
    pick("source");
    fireEvent.click(screen.getByRole("button", { name: /Go to the field/ }));
    expect(document.activeElement).toBe(screen.getByLabelText(en["memo.quantity"]));
    expect(document.activeElement?.getAttribute("aria-invalid")).toBe("true");
  });

  it("returns the caret to the matching row after undoing a reorder", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    pick("budget");
    change(screen.getByLabelText(en["memo.quantity"]), "55");
    fireEvent.click(button(en["memo.down"]));
    const moved = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(moved).toHaveProperty("value", "55");
    moved.focus();
    moved.setSelectionRange(1, 1);
    fireEvent.keyDown(moved, { key: "z", ctrlKey: true });
    const restored = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(restored).toHaveProperty("value", "55");
    expect(document.activeElement).toBe(restored);
    expect(restored.selectionStart).toBe(1);
  });

  it("keeps the caret when the toolbar undoes and redoes a row reorder", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    pick("budget");
    change(screen.getByLabelText(en["memo.quantity"]), "55");
    fireEvent.click(button(en["memo.down"]));
    const moved = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(moved).toHaveProperty("value", "55");
    moved.focus();
    moved.setSelectionRange(1, 1);
    // A click moves focus to the button before it dispatches click.
    const undo = button(en["memo.undo"]);
    undo.focus();
    fireEvent.click(undo);
    const restored = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(document.activeElement).toBe(restored);
    expect(restored.selectionStart).toBe(1);
    restored.setSelectionRange(1, 1);
    const redo = button(en["memo.redo"]);
    redo.focus();
    fireEvent.click(redo);
    const again = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(document.activeElement).toBe(again);
    expect(again).toHaveProperty("value", "55");
    expect(again.selectionStart).toBe(1);
  });

  it("keeps the caret when the keyboard activates the toolbar undo", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    pick("budget");
    change(screen.getByLabelText(en["memo.quantity"]), "55");
    fireEvent.click(button(en["memo.down"]));
    const moved = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(moved).toHaveProperty("value", "55");
    moved.focus();
    moved.setSelectionRange(1, 1);
    // Tab moves focus to the button and Enter or Space activates it; no pointer event runs.
    const undo = button(en["memo.undo"]);
    undo.focus();
    fireEvent.keyDown(undo, { key: "Enter" });
    fireEvent.click(undo);
    const restored = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(restored).toHaveProperty("value", "55");
    expect(document.activeElement).toBe(restored);
    expect(restored.selectionStart).toBe(1);
  });

  it("returns to the part picker when the undone change removed the focused row", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    pick("budget");
    fireEvent.click(screen.getByRole("button", { name: /Add row/ }));
    const added = screen.getByLabelText(en["memo.quantity"]) as HTMLInputElement;
    expect(added).toHaveProperty("value", "");
    added.focus();
    fireEvent.keyDown(added, { key: "z", ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByLabelText(en["memo.part"]));
  });

  it("keeps a caret taken in another part out of the part now shown", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    pick("tasks");
    change(screen.getByLabelText(en["memo.label"]), "Write");
    const label = screen.getByLabelText(en["memo.label"]) as HTMLInputElement;
    label.focus();
    label.setSelectionRange(1, 1);
    // Choosing a part takes the caret of the field focus left behind, and the part chosen
    // then gets the first field of its own.
    screen.getByLabelText(en["memo.part"]).focus();
    pick("budget");
    // The row picker carries no field of its own, so the caret taken in tasks is the one
    // an undo restores, and tasks[0].label read as a budget index names a row that exists.
    const row = screen.getByLabelText(en["memo.row"]);
    row.focus();
    fireEvent.keyDown(row, { key: "z", ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByLabelText(en["memo.part"]));
  });

  it("retains row edits across reordering, palette and unsupported format changes", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    pick("tasks");
    change(screen.getByLabelText(en["memo.label"]), "해양 수업");
    fireEvent.click(button(en["memo.down"]));
    expect(screen.getByLabelText(en["memo.label"])).toHaveProperty("value", "해양 수업");
    fireEvent.click(screen.getByRole("tab", { name: en["memo.theme"] }));
    fireEvent.click(button(en["memo.teal"]));
    change(screen.getByLabelText(en["memo.format"]), "hwp");
    expect(screen.getByRole("alert").textContent).toContain(en["memo.hwp"]);
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    change(screen.getByLabelText(en["memo.format"]), "hwpx");
    await ready();
    const spec = engine.calls.compose[0]!.spec;
    expect(spec.document.styles?.Heading?.color).toBe(DOCUMENT_PALETTES.teal.main);
    expect(JSON.stringify(spec).indexOf("교사 연수")).toBeLessThan(JSON.stringify(spec).indexOf("해양 수업"));
    expect(JSON.stringify(spec)).toContain("6,300");
  });

  it("gives IME priority over Escape, Enter and preview debounce", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} locale="ko" />);
    await start(ko);
    const input = screen.getByLabelText(ko["memo.title"]);
    fireEvent.compositionStart(input);
    change(input, "한");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 420)); });
    expect(engine.calls.compose).toHaveLength(0);
    change(input, "한글");
    fireEvent.compositionEnd(input);
    await screen.findByText(ko["memo.ready"]);
    expect(engine.calls.compose).toHaveLength(1);
    expect(JSON.stringify(engine.calls.compose[0]!.spec)).toContain("한글");
  });

  it("discards a slow render after a newer render is reviewed", async () => {
    const { engine } = host();
    const changed = vi.fn();
    const renders: { doc: DocumentHandle; release: () => void }[] = [];
    engine.renderDiagnostics = doc => new Promise(resolve => {
      renders.push({ doc, release: () => resolve(diagnostics(doc)) });
    });
    render(<HwpEditor file={null} engine={engine} onChange={changed} />);
    await start();
    await waitFor(() => expect(renders).toHaveLength(1));
    pick("budget");
    change(screen.getByLabelText(en["memo.quantity"]), "55");
    await waitFor(() => expect(renders).toHaveLength(2));
    await act(async () => renders[1]!.release());
    await ready();
    await act(async () => renders[0]!.release());
    fireEvent.click(button(en["memo.createExample"]));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(text(changed.mock.calls[0]![0])).toContain("5,900");
    expect(changed.mock.calls[0]![0]).toEqual(renders[1]!.doc);
  });

  it("does not accept a candidate for an earlier file, even with the same filename", async () => {
    const { engine } = host();
    const changed = vi.fn();
    const { rerender } = render(<HwpEditor file={openFile} engine={engine} onChange={changed} />);
    await screen.findByLabelText(en["validation.aria"]);
    await start();
    await ready();
    rerender(<HwpEditor file={{ ...openFile, data: new Uint8Array([9]) }} engine={engine} onChange={changed} />);
    expect(await screen.findByText(en["memo.sourceChanged"])).toBeTruthy();
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    expect(changed).not.toHaveBeenCalled();
  });

  it("retires a candidate during a source load before the replacement read resolves", async () => {
    const { engine } = host();
    const changed = vi.fn();
    const view = render(<HwpEditor file={null} engine={engine} onChange={changed} />);
    await start();
    await ready();
    let release!: () => void;
    const read = engine.read;
    engine.read = doc => new Promise(resolve => { release = () => resolve(read(doc)); });
    view.rerender(<HwpEditor file={openFile} engine={engine} onChange={changed} />);
    await screen.findByText(en["error.loadingReplacement"]);
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    await act(async () => release());
    expect(await screen.findByText(en["memo.sourceChanged"])).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();
  });

  it("cancels while the host check is pending without committing or reporting a late error", async () => {
    const { engine, caps } = host();
    const changed = vi.fn();
    const onError = vi.fn();
    render(<HwpEditor file={null} engine={engine} onChange={changed} onError={onError} />);
    const trigger = await start();
    await ready();
    let release!: () => void;
    engine.capabilities = () => new Promise(resolve => { release = () => resolve(caps); });
    fireEvent.click(button(en["memo.createExample"]));
    fireEvent.click(button(en["compose.cancel"]));
    await act(async () => release());
    expect(document.activeElement).toBe(trigger);
    expect(changed).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("rejects a new engine version at handover and reports the problem inside the dialog", async () => {
    const { engine, caps } = host();
    const changed = vi.fn();
    render(<HwpEditor file={null} engine={engine} onChange={changed} />);
    await start();
    await ready();
    engine.capabilities = async () => ({ ...caps, version: "2.6.0" });
    fireEvent.click(button(en["memo.createExample"]));
    expect((await screen.findByRole("alert")).textContent).toContain(en["memo.hostChanged"]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("names a hand-over failure as a creation failure with its own next step", async () => {
    const { engine } = host();
    const changed = vi.fn();
    render(<HwpEditor file={null} engine={engine} onChange={changed} />);
    await start();
    await ready();
    engine.capabilities = async () => { throw new Error("engine closed"); };
    fireEvent.click(button(en["memo.createExample"]));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toBe(en["memo.failed"]({ message: "engine closed" }));
    expect(alert.textContent).toBe(en["memo.createFailed"]({ message: "engine closed" }));
    // The failure retires the candidate and disables Create, so the sentence has to
    // name the preview retry that brings a fresh draft back.
    expect(alert.textContent).toContain("retry the preview");
    expect(ko["memo.createFailed"]({ message: "engine closed" })).toContain("미리보기를 다시 시도");
    expect(chip().textContent).toBe(en["memo.failure"]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("names a preview failure as a preview failure, not a creation failure", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    await ready();
    fireEvent.error(screen.getByRole("img", { name: en["page.label"]({ page: 1 }) }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(en["memo.failed"]({ message: en["memo.invalidPreview"] }));
    expect(chip().textContent).not.toBe(en["memo.failure"]);
    expect(chip().textContent).toBe(en["memo.previewFailed"]);
  });

  it("refuses a broken page image and recovers with a fresh preview", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    await ready();
    fireEvent.error(screen.getByRole("img", { name: en["page.label"]({ page: 1 }) }));
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    fireEvent.click(button(en["memo.retry"]));
    await ready();
    expect(engine.calls.compose).toHaveLength(2);
  });

  it("can add, duplicate and remove rows without reusing an id after reopening the input tool", async () => {
    const { engine } = host();
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    pick("budget");
    fireEvent.click(button(en["memo.duplicate"]));
    pick("tasks"); pick("budget");
    fireEvent.click(button(en["memo.duplicate"]));
    expect(screen.getByText("15,900")).toBeTruthy();
    fireEvent.click(button(en["memo.remove"]));
    expect(screen.getByText("11,100")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add row/ }));
    expect(screen.getByLabelText(en["memo.quantity"])).toHaveProperty("value", "");
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
  });

  it("leaves pending operations and their source untouched", async () => {
    const { engine } = host();
    const changed = vi.fn();
    render(<HwpEditor file={openFile} engine={engine} onChange={changed} />);
    await screen.findByLabelText(en["validation.aria"]);
    fireEvent.click(screen.getByRole("tab", { name: en["tabs.document"] }));
    change(screen.getByLabelText(en["document.metaTitle"]), "Queued");
    fireEvent.click(screen.getAllByRole("button", { name: en["document.setMeta"] })[0]!);
    await start();
    expect(screen.getByRole("alert").textContent).toContain(en["error.pendingReplacement"]);
    expect(button(en["memo.createExample"])).toHaveProperty("disabled", true);
    fireEvent.click(button(en["compose.cancel"]));
    expect(within(screen.getByRole("list", { name: en["toolbar.pendingList"] })).getAllByRole("listitem")).toHaveLength(1);
    expect(engine.calls.compose).toHaveLength(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it("keeps quick compose available on a legacy host", async () => {
    render(<HwpEditor file={null} engine={createMockEngine()} />);
    fireEvent.click(button(en["toolbar.newDocument"]));
    expect(button(en["memo.entry"])).toHaveProperty("disabled", true);
    expect(screen.getByText(en["memo.requirements"])).toBeTruthy();
    expect(button(en["compose.submit"])).toHaveProperty("disabled", false);
  });

  it("requires confirmation of font substitutions and invalidates it on edits", async () => {
    const { engine } = host();
    engine.renderDiagnostics = async doc => {
      const result = diagnostics(doc);
      result.report.font_coverage.substitution_free = false;
      return result;
    };
    render(<HwpEditor file={null} engine={engine} />);
    await start();
    const create = button(en["memo.createExample"]);
    fireEvent.click(await screen.findByLabelText(en["memo.ack"]));
    expect(create).toHaveProperty("disabled", false);
    change(screen.getByLabelText(en["memo.title"]), "New title");
    expect(create).toHaveProperty("disabled", true);
    expect(await screen.findByLabelText(en["memo.ack"])).toHaveProperty("checked", false);
  });
});

describe("candidate checks", () => {
  const t = createT("en");
  const candidate = { ...openFile, data: new Uint8Array([4, 5]) };
  it("rejects another file's report even when page count and byte length match", async () => {
    const { engine } = host();
    engine.renderDiagnostics = async () => diagnostics(openFile);
    await expect(reviewCandidate(engine, candidate, () => true, t)).rejects.toThrow(en["memo.invalidPreview"]);
  });
  it("owns the reviewed bytes even if the host retains and modifies check inputs", async () => {
    const { engine } = host();
    const original = candidate.data.slice();
    const doc = { ...candidate, data: original.slice() };
    const checked = await reviewCandidate(engine, doc, () => true, t);
    doc.data.fill(0);
    engine.calls.validated[0]!.data.fill(1);
    vi.mocked(engine.renderDiagnostics!).mock.calls[0]![0].data.fill(2);
    expect(checked?.document.data).toEqual(original);
    expect(checked?.hash).toBe(digest(original));
  });
  it("stops before rendering when validation or lint fails", async () => {
    const { engine } = host();
    engine.report = { valid: false, errors: [] };
    await expect(reviewCandidate(engine, candidate, () => true, t)).rejects.toThrow(en["memo.invalidOutput"]);
    engine.report.valid = true;
    engine.lint = async () => ({ findings: [{ severity: "error", line: 1, col: 0, rule_id: "x", message: "Empty row" }] });
    await expect(reviewCandidate(engine, candidate, () => true, t)).rejects.toThrow(/Empty row/);
    expect(engine.renderDiagnostics).not.toHaveBeenCalled();
  });
});
