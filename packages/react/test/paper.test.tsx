import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

function paperEngine(version: string, methods: Capabilities["paperMethods"], implement = true): HwpEngine {
  const engine = createMockEngine();
  const capabilities: Capabilities = {
    version,
    editable: true,
    formats: ["hwpx"],
    ...(methods !== undefined ? { paperMethods: methods } : {}),
  };
  vi.spyOn(engine, "capabilities").mockResolvedValue(capabilities);
  if (implement) engine.paperInspect = vi.fn(async () => paperMap);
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
  });

  it("confirms, sets, and clears roles with reviewed evidence", async () => {
    const engine = paperEngine("2.6.0", ["inspect"]);
    const onPaperMap = vi.fn();
    render(<HwpEditor engine={engine} file={document} onPaperMap={onPaperMap} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await screen.findByLabelText(en["paper.styleForRole"]({ role: "title_en" }));

    fireEvent.click(screen.getByRole("button", { name: `${en["paper.confirmRole"]} title_en` }));
    let output = onPaperMap.mock.calls.at(-1)?.[0] as PaperMapV1;
    expect(output).not.toBe(paperMap);
    expect(output.roles.title_en).toMatchObject({ confidence: "high", evidence: "reviewed" });

    fireEvent.change(screen.getByLabelText(en["paper.styleForRole"]({ role: "title" })), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: `${en["paper.setRole"]} title` }));
    output = onPaperMap.mock.calls.at(-1)?.[0] as PaperMapV1;
    expect(output.roles.title).toMatchObject({
      style: { id: 8, name: "Custom" },
      confidence: "high",
      evidence: "reviewed",
    });
    expect(output.missing).not.toContain("title");
    expect(paperMap.roles.title_en?.evidence).toBe("name");

    fireEvent.click(screen.getByRole("button", { name: `${en["paper.clearRole"]} title` }));
    output = onPaperMap.mock.calls.at(-1)?.[0] as PaperMapV1;
    expect(output.roles.title).toBeUndefined();
    expect(output.missing).toContain("title");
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
