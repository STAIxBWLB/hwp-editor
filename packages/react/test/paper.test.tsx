import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Capabilities, HwpEngine, PaperMapV1 } from "@hwp-editor/core";
import { HwpEditor } from "../src/HwpEditor.js";
import { en } from "../src/messages.js";
import { createMockEngine } from "./mock-engine.js";

afterEach(cleanup);

const document = { name: "paper.hwpx", data: new TextEncoder().encode("paper") };
const paperMap = {
  contract: "paper-map-v1",
  template_sha256: "fb4c42467444850341cf433faa164825af1bd00da274b81d1e0e306d6fa442b3",
  roles: {
    title_en: {
      style: { id: 4, name: "Title EN", english_name: "Title EN", kind: "paragraph", body_paragraphs: 1 },
      confidence: "high",
      evidence: "name",
    },
  },
  missing: ["title"],
  unmapped: [{ id: 8, name: "Custom", english_name: "Custom EN", kind: "paragraph", body_paragraphs: 2 }],
  sections: [],
  sample_body: null,
  header_footer_slots: [],
  summary: {},
} as PaperMapV1;

function paperEngine(version: string, methods: Capabilities["paperMethods"], implement = true, result = paperMap): HwpEngine {
  const engine = createMockEngine();
  const capabilities: Capabilities = {
    version,
    editable: true,
    formats: ["hwpx"],
    ...(methods !== undefined ? { paperMethods: methods } : {}),
  };
  vi.spyOn(engine, "capabilities").mockResolvedValue(capabilities);
  if (implement) engine.paperInspect = vi.fn(async () => result);
  return engine;
}

describe("paper setup panel", () => {
  it("shows the engine map and passes the original object to the host", async () => {
    const engine = paperEngine("2.5.0", ["inspect"]);
    const onPaperMap = vi.fn();
    render(<HwpEditor engine={engine} file={document} onPaperMap={onPaperMap} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));

    await waitFor(() => expect(onPaperMap).toHaveBeenCalledWith(paperMap));
    expect(onPaperMap.mock.calls[0]?.[0]).toBe(paperMap);
    expect(await screen.findByText("title_en")).toBeTruthy();
    expect(screen.getByText(en["paper.missingRoles"]({ count: 1 }))).toBeTruthy();
    expect(screen.getByText("Custom")).toBeTruthy();
    expect(screen.getByText(en["paper.reviewVersionRequired"]({ version: "2.6.0" }))).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: `${en["paper.confirmRole"]} title_en` })).toBeNull();
    expect(screen.queryByRole("button", { name: en["paper.exportMap"] })).toBeNull();
  });

  it("confirms, sets, and clears roles with reviewed evidence", async () => {
    const engine = paperEngine("2.6.0", ["inspect"]);
    const onPaperMap = vi.fn();
    render(<HwpEditor engine={engine} file={document} onPaperMap={onPaperMap} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await screen.findByLabelText(en["paper.styleForRole"]({ role: "title_en" }));
    await waitFor(() => expect(onPaperMap).toHaveBeenCalledTimes(1));
    expect(onPaperMap.mock.calls[0]?.[0]).toBe(paperMap);

    fireEvent.click(screen.getByRole("button", { name: `${en["paper.confirmRole"]} title_en` }));
    expect(onPaperMap).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText(en["paper.styleForRole"]({ role: "title" })), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: `${en["paper.setRole"]} title` }));
    expect(onPaperMap).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: en["paper.exportMap"] }));
    expect(onPaperMap).toHaveBeenCalledTimes(2);
    let output = onPaperMap.mock.calls[1]?.[0] as PaperMapV1;
    expect(output.roles.title_en).toMatchObject({ confidence: "high", evidence: "reviewed" });
    expect(output.roles.title).toMatchObject({
      style: { id: 8, name: "Custom" },
      confidence: "high",
      evidence: "reviewed",
    });
    expect(output.missing).not.toContain("title");
    expect(paperMap.roles.title_en?.evidence).toBe("name");

    fireEvent.click(screen.getByRole("button", { name: `${en["paper.clearRole"]} title` }));
    expect(onPaperMap).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: en["paper.exportMap"] }));
    expect(onPaperMap).toHaveBeenCalledTimes(3);
    output = onPaperMap.mock.calls[2]?.[0] as PaperMapV1;
    expect(output.roles.title).toBeUndefined();
    expect(output.missing).toContain("title");
  });

  it("passes the inspected map through unchanged despite a conflict and exports corrections explicitly", async () => {
    const titleEn = paperMap.roles.title_en!;
    const conflictingMap: PaperMapV1 = {
      ...paperMap,
      roles: {
        ...paperMap.roles,
        title: { style: titleEn.style, confidence: "high", evidence: "name" },
      },
      missing: [],
    };
    const engine = paperEngine("2.6.0", ["inspect"], true, conflictingMap);
    const onPaperMap = vi.fn();
    render(<HwpEditor engine={engine} file={document} onPaperMap={onPaperMap} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await waitFor(() => expect(onPaperMap).toHaveBeenCalledTimes(1));
    expect(onPaperMap.mock.calls[0]?.[0]).toBe(conflictingMap);
    expect(screen.getByRole("button", { name: en["paper.exportMap"] }).hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: `${en["paper.clearRole"]} title` }));
    expect(onPaperMap).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: en["paper.exportMap"] }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: en["paper.exportMap"] }));

    expect(onPaperMap).toHaveBeenCalledTimes(2);
    const corrected = onPaperMap.mock.calls[1]?.[0] as PaperMapV1;
    expect(corrected.roles.title).toBeUndefined();
    expect(corrected.roles.title_en).toEqual(titleEn);
  });

  it("blocks a role assignment that shares a front-matter style", async () => {
    const engine = paperEngine("2.6.0", ["inspect"]);
    const onPaperMap = vi.fn();
    render(<HwpEditor engine={engine} file={document} onPaperMap={onPaperMap} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    const select = await screen.findByLabelText(en["paper.styleForRole"]({ role: "title" }));
    fireEvent.change(select, { target: { value: "4" } });

    expect(await screen.findByText(en["paper.duplicateStyleWarning"]({
      first: "title", second: "title_en", style: "Title EN",
    }))).toBeTruthy();
    expect(screen.getByRole("button", { name: `${en["paper.setRole"]} title` }).hasAttribute("disabled")).toBe(true);
    expect(onPaperMap.mock.calls.at(-1)?.[0]).toBe(paperMap);
  });

  it("does not offer character or unknown unmapped styles for a role", async () => {
    const mapWithUnsupportedStyles: PaperMapV1 = {
      ...paperMap,
      unmapped: [
        ...paperMap.unmapped,
        { id: 9, name: "Character style", english_name: "Character style", kind: "character", body_paragraphs: 1 },
        { id: 10, name: "Unknown style", english_name: "Unknown style", kind: "unknown", body_paragraphs: 1 },
      ],
    };
    const engine = paperEngine("2.6.0", ["inspect"], true, mapWithUnsupportedStyles);
    render(<HwpEditor engine={engine} file={document} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    const select = await screen.findByLabelText(en["paper.styleForRole"]({ role: "title" }));
    const options = within(select).getAllByRole("option").map(option => option.textContent);

    expect(options.some(option => option?.includes("Character style"))).toBe(false);
    expect(options.some(option => option?.includes("Unknown style"))).toBe(false);
    expect(options.some(option => option?.includes("Custom / Custom EN"))).toBe(true);
  });

  it("requires a paragraph style before confirming a non-paragraph proposal", async () => {
    const characterStyle = { id: 11, name: "Character proposal", english_name: "Character proposal", kind: "character" as const, body_paragraphs: 1 };
    const mapWithNonParagraphProposal: PaperMapV1 = {
      ...paperMap,
      roles: { ...paperMap.roles, title_en: { ...paperMap.roles.title_en!, style: characterStyle } },
    };
    const engine = paperEngine("2.6.0", ["inspect"], true, mapWithNonParagraphProposal);
    render(<HwpEditor engine={engine} file={document} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    const select = await screen.findByLabelText(en["paper.styleForRole"]({ role: "title_en" }));

    expect(await screen.findByText(en["paper.nonParagraphStyleWarning"])).toBeTruthy();
    expect(within(select).queryByRole("option", { name: /Character proposal/ })).toBeNull();
    expect(screen.getByRole("button", { name: `${en["paper.confirmRole"]} title_en` }).hasAttribute("disabled")).toBe(true);

    fireEvent.change(select, { target: { value: "8" } });
    expect(screen.getByRole("button", { name: `${en["paper.confirmRole"]} title_en` }).hasAttribute("disabled")).toBe(false);
  });

  it("does not offer inspection before ahwp 2.5.0", async () => {
    const engine = paperEngine("2.4.0", ["inspect"]);
    render(<HwpEditor engine={engine} file={document} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.versionRequired"]({ version: "2.5.0" }))).toBeTruthy();
    expect(screen.queryByRole("button", { name: en["paper.inspect"] })).toBeNull();
    expect(engine.paperInspect).not.toHaveBeenCalled();
  });

  it("keeps inspection disabled when the host omits the command or its advertisement", async () => {
    const missingCommand = paperEngine("2.5.0", ["inspect"], false);
    const missingAdvertisement = paperEngine("2.5.0", undefined);

    const { rerender } = render(<HwpEditor engine={missingCommand} file={document} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.commandMissing"])).toBeTruthy();
    expect(screen.queryByRole("button", { name: en["paper.inspect"] })).toBeNull();

    rerender(<HwpEditor engine={missingAdvertisement} file={document} />);
    expect(await screen.findByText(en["paper.commandUnadvertised"])).toBeTruthy();
    expect(screen.queryByRole("button", { name: en["paper.inspect"] })).toBeNull();
  });
});
