import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { parsePaperFrontMatter } from "@hwp-editor/core";
import type { Capabilities, HwpEngine, PaperBuildRequest, PaperBuildResult, PaperMapV1 } from "@hwp-editor/core";
import { HwpEditor } from "../src/HwpEditor.js";
import { en } from "../src/messages.js";
import { clientYForPara, createMockEngine, makeEnvelope } from "./mock-engine.js";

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
    expect(await screen.findByText("title_en", { selector: "strong" })).toBeTruthy();
    expect(screen.getByText(en["paper.missingRoles"]({ count: 1 }))).toBeTruthy();
    expect(screen.getByText("Custom")).toBeTruthy();
    expect(screen.getByText(en["paper.reviewVersionRequired"]({ version: "2.6.0" }))).toBeTruthy();
    expect(screen.queryByLabelText(en["paper.styleForRole"]({ role: "title_en" }))).toBeNull();
    expect(screen.getByLabelText(en["paper.tagSelectionRole"])).toBeTruthy();
    expect(screen.queryByRole("button", { name: `${en["paper.confirmRole"]} title_en` })).toBeNull();
    expect(screen.queryByRole("button", { name: en["paper.exportMap"] })).toBeNull();
  });

  it("keeps role tagging disabled without a map and for an unmapped role", async () => {
    const engine = paperEngine("2.6.0", ["inspect"]);
    render(<HwpEditor engine={engine} file={document} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    const roleSelect = await screen.findByLabelText(en["paper.tagSelectionRole"]);
    const tagButton = screen.getByRole("button", { name: en["paper.tagSelectionApply"] });
    expect(roleSelect.hasAttribute("disabled")).toBe(true);
    expect(tagButton.hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await screen.findByText("title_en", { selector: "strong" });
    expect(roleSelect.hasAttribute("disabled")).toBe(false);
    expect(within(roleSelect).getByRole("option", { name: "title" }).hasAttribute("disabled")).toBe(true);
    expect(tagButton.hasAttribute("disabled")).toBe(true);
  });

  it("queues the mapped paragraph style for selected paragraphs", async () => {
    const engine = paperEngine("2.6.0", ["inspect"]);
    const envelope = makeEnvelope();
    render(<HwpEditor engine={engine} file={document} />);

    const page = await screen.findByRole("button", { name: en["page.label"]({ page: 1 }) });
    vi.spyOn(page, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 595, bottom: 842, width: 595, height: 842, toJSON: () => ({}),
    } as DOMRect);
    fireEvent.click(page, { clientX: 100, clientY: clientYForPara(envelope, 1) });

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await screen.findByText("title_en", { selector: "strong" });

    const roleSelect = screen.getByLabelText(en["paper.tagSelectionRole"]);
    fireEvent.change(roleSelect, { target: { value: "title_en" } });
    const tagButton = screen.getByRole("button", { name: en["paper.tagSelectionApply"] });
    expect(tagButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(tagButton);

    const pending = screen.getByRole("list", { name: en["toolbar.pendingList"] });
    expect(pending.textContent).toContain(`${en["pending.kind.apply-style"]}:`);
    expect(pending.textContent).toContain(en["pending.target.at"]({ section: 0, paragraph: 1 }));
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

  it("requires a paragraph style before confirming or exporting a non-paragraph proposal", async () => {
    const characterStyle = { id: 11, name: "Character proposal", english_name: "Character proposal", kind: "character" as const, body_paragraphs: 1 };
    const mapWithNonParagraphProposal: PaperMapV1 = {
      ...paperMap,
      roles: { ...paperMap.roles, title_en: { ...paperMap.roles.title_en!, style: characterStyle } },
    };
    const engine = paperEngine("2.6.0", ["inspect"], true, mapWithNonParagraphProposal);
    const onPaperMap = vi.fn();
    render(<HwpEditor engine={engine} file={document} onPaperMap={onPaperMap} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    const select = await screen.findByLabelText(en["paper.styleForRole"]({ role: "title_en" }));

    expect(await screen.findByText(en["paper.nonParagraphStyleWarning"])).toBeTruthy();
    await waitFor(() => expect(onPaperMap).toHaveBeenCalledTimes(1));
    expect(within(select).queryByRole("option", { name: /Character proposal/ })).toBeNull();
    expect(screen.getByRole("button", { name: `${en["paper.confirmRole"]} title_en` }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: en["paper.exportMap"] }).hasAttribute("disabled")).toBe(true);

    fireEvent.change(select, { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: `${en["paper.confirmRole"]} title_en` }));
    expect(screen.getByRole("button", { name: en["paper.exportMap"] }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: en["paper.exportMap"] }));
    expect(onPaperMap).toHaveBeenCalledTimes(2);
    expect((onPaperMap.mock.calls[1]?.[0] as PaperMapV1).roles.title_en).toMatchObject({
      style: { kind: "paragraph", id: 8 }, evidence: "reviewed",
    });
  });

  it("does not offer inspection before ahwp 2.5.0", async () => {
    const engine = paperEngine("2.4.0", ["inspect"]);
    render(<HwpEditor engine={engine} file={document} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.versionRequired"]({ version: "2.5.0" }))).toBeTruthy();
    expect(screen.queryByRole("button", { name: en["paper.inspect"] })).toBeNull();
    expect(engine.paperInspect).not.toHaveBeenCalled();
  });

  it("disables building below ahwp 2.6.0 and when the host omits paperBuild", async () => {
    const manuscript = "---\ntitle: Demo\n---\n\n# Body\n";
    const oldEngine = paperEngine("2.5.0", ["inspect", "build"]);
    const oldView = render(<HwpEditor engine={oldEngine} file={document} paperManuscript={manuscript} onPaperBuild={vi.fn()} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.buildVersionRequired"]({ version: "2.6.0" }))).toBeTruthy();
    expect((screen.getByRole("button", { name: en["paper.build"] }) as HTMLButtonElement).disabled).toBe(true);
    oldView.unmount();

    const missingEngine = paperEngine("2.6.0", ["inspect", "build"]);
    const missingView = render(<HwpEditor engine={missingEngine} file={document} paperManuscript={manuscript} onPaperBuild={vi.fn()} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.buildCommandMissing"])).toBeTruthy();
    expect((screen.getByRole("button", { name: en["paper.build"] }) as HTMLButtonElement).disabled).toBe(true);
    missingView.unmount();
  });

  it("edits front matter, keeps the Markdown body, and displays the engine build report", async () => {
    const manuscript = [
      "---",
      "title: Original title",
      "abstract: 가 나",
      "abstract_en: one two",
      "---",
      "",
      "# Introduction",
      "",
      "Body bytes stay here.",
      "",
    ].join("\n");
    const report: PaperBuildResult["report"] = {
      contract: "paper-build-report-v1",
      variant: "review",
      roles_used: { title_en: 1 },
      roles_missing: ["title"],
      omitted_blocks: ["authors"],
      page_count: 3,
    };
    const result: PaperBuildResult = { document: new Uint8Array([1, 2, 3]), report };
    const engine = paperEngine("2.6.0", ["inspect", "build"]);
    const paperBuild = vi.fn(async (_request: PaperBuildRequest) => result);
    engine.paperBuild = paperBuild;
    const onPaperBuild = vi.fn();
    render(<HwpEditor engine={engine} file={document} paperManuscript={manuscript} onPaperBuild={onPaperBuild} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await screen.findByText("title_en", { selector: "strong" });
    const title = screen.getByLabelText(en["paper.titleLabel"]);
    fireEvent.change(title, { target: { value: "Edited title" } });
    const keywords = screen.getByLabelText(en["paper.keywordsEnLabel"]) as HTMLTextAreaElement;
    fireEvent.change(keywords, { target: { value: "document automation \neditorial systems\n" } });
    expect(keywords.value).toBe("document automation \neditorial systems\n");
    fireEvent.click(screen.getByRole("tab", { name: en["tabs.para"] }));
    fireEvent.click(screen.getByRole("tab", { name: en["tabs.paper"] }));
    expect((screen.getByLabelText(en["paper.titleLabel"]) as HTMLInputElement).value).toBe("Edited title");
    expect(screen.getByText(en["paper.abstractStats"]({ characters: 3, words: 2 }))).toBeTruthy();
    expect(screen.getByText(en["paper.abstractStats"]({ characters: 7, words: 2 }))).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en["paper.variantLabel"]), { target: { value: "review" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.build"] }));

    await waitFor(() => expect(onPaperBuild).toHaveBeenCalledWith(result));
    expect(paperBuild).toHaveBeenCalledTimes(1);
    const request = paperBuild.mock.calls[0]![0];
    expect(request.map).toBe(paperMap);
    expect(request.variant).toBe("review");
    const parsed = parsePaperFrontMatter(request.manuscript);
    expect(parsed.frontMatter.title).toBe("Edited title");
    expect(parsed.frontMatter.keywords_en).toEqual(["document automation", "editorial systems"]);
    expect(parsed.body).toBe("\n# Introduction\n\nBody bytes stay here.\n");
    expect(screen.getByRole("heading", { name: en["paper.buildReport"] })).toBeTruthy();
    expect(screen.getByText("authors")).toBeTruthy();
    expect(screen.getByText(en["paper.pageCount"]({ count: 3 }))).toBeTruthy();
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
