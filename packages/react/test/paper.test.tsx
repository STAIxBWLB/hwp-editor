import { Suspense, useLayoutEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { parsePaperFrontMatter } from "@hwp-editor/core";
import type { AnonymizeReportV1, Capabilities, DocumentHandle, ExportResult, HwpEngine, PaperAnonymizeFinding, PaperAnonymizeRequest, PaperAnonymizeResult, PaperBuildRequest, PaperBuildResult, PaperMapV1, PaperAnonymizeRole } from "@hwp-editor/core";
import { HwpEditor } from "../src/HwpEditor.js";
import { en, ko } from "../src/messages.js";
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
const anonymizeScan: AnonymizeReportV1 = {
  contract: "anonymize-report-v1", needles: 1, unresolved_roles: [], scrubbed: null,
  findings: [{ kind: "literal", needle: 0, address: "0.1", occurrences: 1 }], clean: false,
};
const anonymizeHistory: AnonymizeReportV1 = {
  contract: "anonymize-report-v1", needles: 1, unresolved_roles: [], scrubbed: null,
  findings: [{ kind: "document_history", count: 1 }], clean: false,
};
const anonymizePreviewImage: AnonymizeReportV1 = {
  contract: "anonymize-report-v1", needles: 1, unresolved_roles: [], scrubbed: null,
  findings: [{ kind: "preview_image" }], clean: false,
};
const anonymizeAllFindings: AnonymizeReportV1 = {
  contract: "anonymize-report-v1",
  needles: 1,
  unresolved_roles: ["author_en", "bio"],
  scrubbed: null,
  findings: [
    { kind: "summary", field: "author" },
    { kind: "summary", field: "last_saved_by" },
    { kind: "summary", field: "title" },
    { kind: "summary", field: "subject" },
    { kind: "summary", field: "keywords" },
    { kind: "summary", field: "description" },
    { kind: "document_history", count: 1 },
    { kind: "memos", count: 1 },
    { kind: "track_change_authors", count: 1 },
    { kind: "role_paragraph", role: "author_en", address: "0.1" },
    { kind: "literal", needle: 0, address: "0.1", occurrences: 1 },
    { kind: "file_name", needle: 0 },
    { kind: "unsupported_location", location: "caption", address: "0.1", needle: 0 },
    { kind: "unsupported_location", location: "raw_list", address: "0.1", role: "bio_heading" },
    { kind: "preview_text", needle: 0 },
    { kind: "stored_bytes", needle: 0 },
    { kind: "preview_image" },
  ],
  clean: false,
};
const anonymizeClean: AnonymizeReportV1 = {
  contract: "anonymize-report-v1", needles: 1, unresolved_roles: [],
  scrubbed: { deleted_paragraphs: 7, removed_strings: 1, metadata: {} }, findings: [], clean: true,
};
const syntheticManuscript = "---\ntitle: Synthetic study\nauthors:\n  - name: Synthetic Author\n    name_en: Synthetic Author EN\n---\n\n# Introduction\n";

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

  it("localizes every anonymize kind, summary field, location and role without engine tokens", () => {
    const kinds: PaperAnonymizeFinding["kind"][] = [
      "summary", "document_history", "memos", "track_change_authors", "role_paragraph",
      "literal", "file_name", "unsupported_location", "preview_text", "stored_bytes", "preview_image",
    ];
    const fields: Extract<PaperAnonymizeFinding, { kind: "summary" }>["field"][] = [
      "author", "last_saved_by", "title", "subject", "keywords", "description",
    ];
    const locations: Extract<PaperAnonymizeFinding, { kind: "unsupported_location" }>["location"][] = ["caption", "raw_list"];
    const roles: PaperAnonymizeRole[] = [
      "author", "author_en", "affiliation", "affiliation_en", "acknowledgement", "bio_heading", "bio",
    ];

    for (const kind of kinds) {
      expect(en["paper.anonymizeFindingKindLabel"]({ kind })).not.toContain("_");
      expect(ko["paper.anonymizeFindingKindLabel"]({ kind })).not.toMatch(/[A-Za-z_]/u);
    }
    for (const field of fields) {
      expect(en["paper.anonymizeSummaryFieldLabel"]({ field })).not.toContain("_");
      expect(ko["paper.anonymizeSummaryFieldLabel"]({ field })).not.toMatch(/[A-Za-z_]/u);
    }
    for (const location of locations) {
      expect(en["paper.anonymizeLocationLabel"]({ location })).not.toContain("_");
      expect(ko["paper.anonymizeLocationLabel"]({ location })).not.toMatch(/[A-Za-z_]/u);
    }
    for (const role of roles) {
      expect(en["paper.anonymizeRoleLabel"]({ role })).not.toContain("_");
      expect(ko["paper.anonymizeRoleLabel"]({ role })).not.toMatch(/[A-Za-z_]/u);
    }
  });

  it.each([["en", en], ["ko", ko]] as const)("renders every anonymize finding in plain %s text", async (locale, messages) => {
    const engine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    engine.paperAnonymize = vi.fn(async (): Promise<PaperAnonymizeResult> => ({ report: anonymizeAllFindings, document: null }));
    render(<HwpEditor engine={engine} file={document} locale={locale} />);
    fireEvent.click(await screen.findByRole("tab", { name: messages["tabs.paper"] }));
    fireEvent.change(screen.getByLabelText(messages["paper.anonymizeNamesLabel"]), { target: { value: "Synthetic Name" } });
    fireEvent.click(screen.getByRole("button", { name: messages["paper.anonymizeCheck"] }));

    const report = await screen.findByRole("region", { name: messages["paper.anonymizeReport"] });
    const visible = report.textContent ?? "";
    for (const token of ["last_saved_by", "track_change_authors", "role_paragraph", "file_name", "unsupported_location", "raw_list", "preview_text", "stored_bytes", "preview_image", "author_en", "bio_heading"]) {
      expect(visible).not.toContain(token);
    }
    expect(visible).toContain(messages["paper.anonymizeSummaryFieldLabel"]({ field: "last_saved_by" }));
    expect(visible).toContain(messages["paper.anonymizeLocationLabel"]({ location: "raw_list" }));
    expect(visible).toContain(messages["paper.anonymizeRoleLabel"]({ role: "author_en" }));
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

  it("disables building below ahwp 2.7.0 and when the host omits paperBuild", async () => {
    const manuscript = "---\ntitle: Demo\n---\n\n# Body\n";
    const oldEngine = paperEngine("2.6.0", ["inspect", "build"]);
    const oldView = render(<HwpEditor engine={oldEngine} file={document} paperManuscript={manuscript} onPaperBuild={vi.fn()} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.buildVersionRequired"]({ version: "2.7.0" }))).toBeTruthy();
    expect((screen.getByRole("button", { name: en["paper.build"] }) as HTMLButtonElement).disabled).toBe(true);
    oldView.unmount();

    const missingEngine = paperEngine("2.7.0", ["inspect", "build"]);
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
    const engine = paperEngine("2.7.0", ["inspect", "build"]);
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

  it("lints a built paper with the roles assigned by hand, and only that document", async () => {
    const engine = paperEngine("2.7.0", ["inspect", "build"]);
    vi.spyOn(engine, "capabilities").mockResolvedValue({ version: "2.7.0", editable: true, formats: ["hwpx"], paperMethods: ["inspect", "build"], templateMethods: ["lint"], paperFeatures: ["venue-lint"] });
    const built = new Uint8Array([1, 2, 3]);
    const paperBuild = vi.fn(async (_request: PaperBuildRequest): Promise<PaperBuildResult> => ({
      document: built, report: { contract: "paper-build-report-v1", variant: "final", roles_used: {}, roles_missing: [], omitted_blocks: [], page_count: 1 },
    }));
    engine.paperBuild = paperBuild;
    const lint = vi.fn(async (_document: DocumentHandle, _options?: unknown) => ({ findings: [] }));
    engine.lint = lint;
    const venue = { contract: "venue-profile-v1" as const, id: "society", source: { url: "https://example.org/guide", read_date: "2026-12-13" } };
    const onPaperBuild = vi.fn();
    const props = { engine, paperManuscript: "---\ntitle: Synthetic study\n---\nBody.\n", onPaperBuild, venueProfiles: [venue] };
    const view = render(<HwpEditor {...props} file={document} />);
    const tab = (name: "tabs.paper" | "tabs.lint") => fireEvent.click(screen.getByRole("tab", { name: en[name] }));
    const sentMap = async (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: en["lint.run"] }));
      await waitFor(() => expect(lint.mock.lastCall?.[0].name).toBe(name));
      await screen.findByText(en["lint.clean"]);
      return (lint.mock.lastCall?.[1] as { map?: PaperMapV1 }).map;
    };

    await screen.findByRole("tab", { name: en["tabs.paper"] });
    tab("tabs.paper");
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    fireEvent.change(await screen.findByLabelText(en["paper.styleForRole"]({ role: "title" })), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: `${en["paper.setRole"]} title` }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.build"] }));
    await waitFor(() => expect(onPaperBuild).toHaveBeenCalledTimes(1));
    const used = paperBuild.mock.calls[0]![0].map;
    expect(used.roles.title?.evidence).toBe("reviewed");

    tab("tabs.lint");
    fireEvent.change(screen.getByLabelText(en["lint.venue"]), { target: { value: "host:society:0" } });
    expect(await sentMap("paper.hwpx")).toBe(used);

    // The host names the build, and can save it and read it again; its content says which document it is.
    view.rerender(<HwpEditor {...props} file={{ name: "paper-final.hwpx", data: built.slice() }} />);
    // A report leaves with the document it describes.
    await waitFor(() => expect(screen.queryByText(en["lint.clean"])).toBeNull());
    expect(screen.getByText(en["lint.rolesFromPaper"])).toBeTruthy();
    expect(await sentMap("paper-final.hwpx")).toBe(used);

    // Inspecting the built copy does not replace the map it was built with.
    tab("tabs.paper");
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await waitFor(() => expect(engine.paperInspect).toHaveBeenCalledTimes(2));
    await screen.findByLabelText(en["paper.styleForRole"]({ role: "title" }));
    tab("tabs.lint");
    lint.mockClear();
    expect(await sentMap("paper-final.hwpx")).toBe(used);

    view.rerender(<HwpEditor {...props} file={{ name: "other.hwpx", data: new Uint8Array([4]) }} />);
    await screen.findByText(en["lint.rolesInferred"]);
    expect(await sentMap("other.hwpx")).toBeUndefined();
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

  it("disables anonymize for old, missing or unadvertised hosts, no document and a missing save callback", async () => {
    const old = paperEngine("2.5.0", ["inspect", "anonymize"]);
    old.paperAnonymize = vi.fn(async () => ({ report: anonymizeScan, document: null }));
    const oldView = render(<HwpEditor engine={old} file={document} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.anonymizeVersionRequired"]({ version: "2.6.0" }))).toBeTruthy();
    expect((screen.getByRole("button", { name: en["paper.anonymizeCheck"] }) as HTMLButtonElement).disabled).toBe(true);
    oldView.unmount();

    const noMethod = paperEngine("2.6.0", ["inspect", "anonymize"]);
    const noMethodView = render(<HwpEditor engine={noMethod} file={document} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.anonymizeCommandMissing"])).toBeTruthy();
    noMethodView.unmount();

    const unadvertised = paperEngine("2.6.0", ["inspect"]);
    unadvertised.paperAnonymize = vi.fn(async () => ({ report: anonymizeScan, document: null }));
    const unadvertisedView = render(<HwpEditor engine={unadvertised} file={document} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.anonymizeCommandUnadvertised"])).toBeTruthy();
    unadvertisedView.unmount();

    const noDocument = paperEngine("2.6.0", ["inspect", "anonymize"]);
    noDocument.paperAnonymize = vi.fn(async () => ({ report: anonymizeScan, document: null }));
    const noDocumentView = render(<HwpEditor engine={noDocument} file={null} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.anonymizeOpenDocument"])).toBeTruthy();
    expect((screen.getByRole("button", { name: en["paper.anonymizeCheck"] }) as HTMLButtonElement).disabled).toBe(true);
    noDocumentView.unmount();

    const saveWithoutHost = paperEngine("2.6.0", ["inspect", "anonymize"]);
    saveWithoutHost.paperAnonymize = vi.fn(async () => ({ report: anonymizeClean, document: { name: "blind-review.hwp", data: new Uint8Array([1]) } }));
    render(<HwpEditor engine={saveWithoutHost} file={document} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.anonymizeHostMissing"])).toBeTruthy();
    expect((screen.getByRole("button", { name: en["paper.anonymizeSave"] }) as HTMLButtonElement).disabled).toBe(true);
    expect(saveWithoutHost.paperAnonymize).not.toHaveBeenCalled();
  });

  it("fills synthetic names from the manuscript, checks identifiers and selects a finding paragraph", async () => {
    const engine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    const paperAnonymize = vi.fn(async (_request: PaperAnonymizeRequest): Promise<PaperAnonymizeResult> => ({ report: anonymizeScan, document: null }));
    engine.paperAnonymize = paperAnonymize;
    render(<HwpEditor engine={engine} file={document} paperManuscript={syntheticManuscript} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await screen.findByText("title_en", { selector: "strong" });
    fireEvent.change(screen.getByLabelText(en["paper.authorNameLabel"]), { target: { value: "Updated Synthetic Author" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeFillNames"] }));
    const names = screen.getByLabelText(en["paper.anonymizeNamesLabel"]) as HTMLTextAreaElement;
    expect(names.value).toBe("Updated Synthetic Author\nSynthetic Author EN");
    fireEvent.change(names, { target: { value: "Updated Synthetic Author" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeCheck"] }));
    await screen.findByRole("region", { name: en["paper.anonymizeReport"] });
    expect(paperAnonymize).toHaveBeenCalledWith({ document, map: paperMap, names: ["Updated Synthetic Author"], copy: false });
    const finding = screen.getByRole("button", { name: en["paper.anonymizeFindingLiteral"]({
      kind: en["paper.anonymizeFindingKindLabel"]({ kind: "literal" }),
      name: "Updated Synthetic Author",
      count: 1,
    }) });
    fireEvent.click(finding);
    fireEvent.click(screen.getByRole("tab", { name: en["tabs.para"] }));
    const selected = screen.getAllByRole("option").filter(option => option.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]?.textContent).toContain("2026년 8월 정기 회의");
  });

  it("saves a clean copy through the callback and gives manual steps for refused copies", async () => {
    const copy = { name: "blind-review.hwp", data: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) };
    const engine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    const cleanForTwoNames = { ...anonymizeClean, needles: 2 };
    const paperAnonymize = vi.fn(async (_request: PaperAnonymizeRequest): Promise<PaperAnonymizeResult> => ({ report: cleanForTwoNames, document: { ...copy, name: "Synthetic Author.hwp" } }));
    engine.paperAnonymize = paperAnonymize;
    const onPaperAnonymize = vi.fn();
    const copyView = render(<HwpEditor engine={engine} file={document} paperManuscript={syntheticManuscript} onPaperAnonymize={onPaperAnonymize} />);

    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeFillNames"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeSave"] }));
    await waitFor(() => expect(onPaperAnonymize).toHaveBeenCalledWith(copy, cleanForTwoNames));
    expect(screen.getByText(en["paper.anonymizeFileNameNotChecked"])).toBeTruthy();
    expect(paperAnonymize).toHaveBeenCalledWith({ document, names: ["Synthetic Author", "Synthetic Author EN"], copy: true });
    copyView.unmount();

    const refusedEngine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    refusedEngine.paperAnonymize = vi.fn(async (_request: PaperAnonymizeRequest): Promise<PaperAnonymizeResult> => ({ report: anonymizeHistory, document: null }));
    const refusedCallback = vi.fn();
    const refusedView = render(<HwpEditor engine={refusedEngine} file={document} onPaperAnonymize={refusedCallback} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.change(screen.getByLabelText(en["paper.anonymizeNamesLabel"]), { target: { value: "Synthetic Author" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeSave"] }));
    expect(await screen.findByText(en["paper.anonymizeNextHistory"])).toBeTruthy();
    expect(screen.getByText(en["paper.anonymizeCopyNotWritten"])).toBeTruthy();
    expect(refusedCallback).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: en["paper.anonymizeFindingLiteral"]({
      kind: en["paper.anonymizeFindingKindLabel"]({ kind: "literal" }),
      name: "Synthetic Author",
      count: 1,
    }) })).toBeNull();
    refusedView.unmount();
  });

  it("reports an error instead of a saved copy when a clean result carries no copy", async () => {
    const engine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    engine.paperAnonymize = vi.fn(async (): Promise<PaperAnonymizeResult> => ({ report: { ...anonymizeClean, scrubbed: null }, document: null }));
    const onPaperAnonymize = vi.fn();
    render(<HwpEditor engine={engine} file={document} onPaperAnonymize={onPaperAnonymize} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.change(screen.getByLabelText(en["paper.anonymizeNamesLabel"]), { target: { value: "Synthetic Author" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeSave"] }));
    expect(await screen.findByText(/copy result disagrees with the request/)).toBeTruthy();
    expect(screen.queryByText(en["paper.anonymizeSaved"]({ paragraphs: 0 }))).toBeNull();
    expect(onPaperAnonymize).not.toHaveBeenCalled();
  });

  it("keeps missing-map and missing-name scans marked as not checked", async () => {
    const cleanWithoutCoverage: AnonymizeReportV1 = { ...anonymizeClean, needles: 0, scrubbed: null };
    const engine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    engine.paperAnonymize = vi.fn(async (): Promise<PaperAnonymizeResult> => ({ report: cleanWithoutCoverage, document: null }));
    render(<HwpEditor engine={engine} file={document} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.anonymizeMapNotChecked"])).toBeTruthy();
    expect(screen.getByText(en["paper.anonymizeNamesNotChecked"])).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeCheck"] }));
    await screen.findByRole("region", { name: en["paper.anonymizeReport"] });
    expect(screen.getByText(en["paper.anonymizeMapNotChecked"])).toBeTruthy();
    expect(screen.getByText(en["paper.anonymizeNamesNotChecked"])).toBeTruthy();
    expect(screen.getByText(en["paper.anonymizeFileNameNotChecked"])).toBeTruthy();
    expect(screen.queryByText(en["paper.anonymizeClean"])).toBeNull();
  });

  it("blocks checks and copies while paper edits are queued", async () => {
    const engine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    engine.paperAnonymize = vi.fn(async (): Promise<PaperAnonymizeResult> => ({ report: anonymizeScan, document: null }));
    const envelope = makeEnvelope();
    render(<HwpEditor engine={engine} file={document} onPaperAnonymize={vi.fn()} />);
    const page = await screen.findByRole("button", { name: en["page.label"]({ page: 1 }) });
    vi.spyOn(page, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 595, bottom: 842, width: 595, height: 842, toJSON: () => ({}),
    } as DOMRect);
    fireEvent.click(page, { clientX: 100, clientY: clientYForPara(envelope, 1) });
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await screen.findByLabelText(en["paper.styleForRole"]({ role: "title_en" }));
    const roleSelect = screen.getByLabelText(en["paper.tagSelectionRole"]);
    fireEvent.change(roleSelect, { target: { value: "title_en" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.tagSelectionApply"] }));

    expect(await screen.findByText(en["paper.anonymizePendingEdits"])).toBeTruthy();
    expect(screen.getByText(en["paper.exportPendingEdits"])).toBeTruthy();
    expect((screen.getByRole("button", { name: en["paper.anonymizeCheck"] }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: en["paper.anonymizeSave"] }) as HTMLButtonElement).disabled).toBe(true);
    expect(engine.paperAnonymize).not.toHaveBeenCalled();
  });

  it("drops a scan response after the author list changes", async () => {
    let resolveScan!: (result: PaperAnonymizeResult) => void;
    const engine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    const paperAnonymize = vi.fn(() => new Promise<PaperAnonymizeResult>(resolve => { resolveScan = resolve; }));
    engine.paperAnonymize = paperAnonymize;
    render(<HwpEditor engine={engine} file={document} onPaperAnonymize={vi.fn()} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    const names = screen.getByLabelText(en["paper.anonymizeNamesLabel"]);
    fireEvent.change(names, { target: { value: "Synthetic Author" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeCheck"] }));
    expect(paperAnonymize).toHaveBeenCalledTimes(1);
    fireEvent.change(names, { target: { value: "Updated Synthetic Author" } });
    await act(async () => resolveScan({ report: anonymizeScan, document: null }));
    await waitFor(() => expect(screen.queryByRole("region", { name: en["paper.anonymizeReport"] })).toBeNull());
  });

  it("explains an unchecked preview image without describing it as author content", async () => {
    const engine = paperEngine("2.6.0", ["inspect", "anonymize"]);
    engine.paperAnonymize = vi.fn(async (): Promise<PaperAnonymizeResult> => ({ report: anonymizePreviewImage, document: null }));
    render(<HwpEditor engine={engine} file={document} onPaperAnonymize={vi.fn()} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.change(screen.getByLabelText(en["paper.anonymizeNamesLabel"]), { target: { value: "Synthetic Author" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.anonymizeCheck"] }));

    expect(await screen.findByText(en["paper.anonymizeFindingPreviewImage"])).toBeTruthy();
    expect(screen.getByText(en["paper.anonymizePreviewImageNote"])).toBeTruthy();
    expect(screen.queryByText(en["paper.anonymizeNextManual"])).toBeNull();
  });
});

describe("paper export", () => {
  const pdf = { name: "paper.pdf", data: new TextEncoder().encode("%PDF-1.4") };
  const button = (key: "paper.exportPdf" | "paper.exportHwp" | "paper.exportDocx") => screen.getByRole<HTMLButtonElement>("button", { name: en[key] });
  function exportEngine(formats: Capabilities["exportFormats"], version = "2.7.0"): HwpEngine {
    const engine = createMockEngine();
    vi.spyOn(engine, "capabilities").mockResolvedValue({ version, editable: true, formats: ["hwpx"], ...(formats === undefined ? {} : { exportFormats: formats }) });
    engine.exportDocument = vi.fn(async (): Promise<ExportResult> => ({ document: pdf, warnings: [] }));
    return engine;
  }
  async function open(engine: HwpEngine, file: typeof document | null = document, onPaperExport: (file: DocumentHandle) => void = vi.fn()) {
    const props = { engine, onPaperExport };
    const view = render(<HwpEditor {...props} file={file} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    return { ...view, reopen: (next: typeof document) => view.rerender(<HwpEditor {...props} file={next} />) };
  }

  it("says why an export is disabled", async () => {
    const missing = exportEngine(["pdf", "hwp"]);
    delete missing.exportDocument;
    const hwp = { name: "paper.hwp", data: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) };
    for (const [engine, file, reason, pdfEnabled] of [
      [exportEngine(["pdf", "hwp"], "2.6.0"), document, en["paper.exportVersionRequired"]({ version: "2.7.0" }), false],
      [missing, document, en["paper.exportCommandMissing"], false],
      [exportEngine(undefined), document, en["paper.exportFormatUnadvertised"]({ format: "PDF" }), false],
      [exportEngine(["pdf"]), document, en["paper.exportFormatUnadvertised"]({ format: "HWP" }), true],
      [exportEngine(["pdf", "hwp"]), null, en["paper.exportOpenDocument"], false],
      [exportEngine(["pdf", "hwp"]), hwp, en["paper.exportAlreadyHwp"], true],
    ] as const) {
      const view = await open(engine, file);
      expect(await screen.findByText(reason)).toBeTruthy();
      expect(button("paper.exportPdf").disabled).toBe(!pdfEnabled);
      expect(button("paper.exportHwp").disabled).toBe(true);
      expect(button("paper.exportDocx").disabled).toBe(true);
      expect(screen.getByText(en["paper.exportDocxUnavailable"])).toBeTruthy();
      view.unmount();
    }
    render(<HwpEditor engine={exportEngine(["pdf", "hwp"])} file={document} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    expect(await screen.findByText(en["paper.exportHostMissing"])).toBeTruthy();
    expect(button("paper.exportPdf").disabled).toBe(true);
  });

  it("hands the file to the host and shows the warnings, a replaced font in words", async () => {
    const engine = exportEngine(["pdf", "hwp"]);
    engine.exportDocument = vi.fn(async (): Promise<ExportResult> => ({ document: pdf, warnings: ["font_resolution/warning/font_substituted count=2", "other"] }));
    const onPaperExport = vi.fn();
    await open(engine, document, onPaperExport);
    await waitFor(() => expect(button("paper.exportPdf").disabled).toBe(false));
    fireEvent.click(button("paper.exportPdf"));
    await waitFor(() => expect(onPaperExport).toHaveBeenCalledWith(pdf));
    expect(engine.exportDocument).toHaveBeenCalledWith(document, "pdf");
    expect(screen.getByText(en["paper.exportFontSubstituted"])).toBeTruthy();
    expect(within(screen.getByRole("list", { name: en["paper.exportWarnings"] })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("reports wrong bytes as an error and drops a result after the document changes", async () => {
    const engine = exportEngine(["pdf", "hwp"]);
    const onPaperExport = vi.fn();
    const { reopen } = await open(engine, document, onPaperExport);
    await waitFor(() => expect(button("paper.exportHwp").disabled).toBe(false));
    fireEvent.click(button("paper.exportHwp"));
    expect(await screen.findByText(/did not return a HWP file/)).toBeTruthy();

    let resolve!: (result: ExportResult) => void;
    engine.exportDocument = vi.fn(() => new Promise<ExportResult>(done => { resolve = done; }));
    fireEvent.click(button("paper.exportPdf"));
    expect(button("paper.exportHwp").disabled).toBe(true);
    reopen({ ...document, name: "other.hwpx" });
    await waitFor(() => expect(button("paper.exportPdf").disabled).toBe(false));
    await act(async () => resolve({ document: pdf, warnings: [] }));
    expect(onPaperExport).not.toHaveBeenCalled();
    expect(screen.queryByText(en["paper.exported"]({ name: pdf.name }))).toBeNull();
  });
});

describe("paper manuscript body", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const source = "---\ntitle: Synthetic study\n---\n# Introduction\n\nFirst.\n\nLast.\n";

  type Inputs = { file?: DocumentHandle; paperManuscript?: string | null; onPaperBuild?: (result: PaperBuildResult) => void };
  async function open(manuscript: string, extra: Partial<Capabilities> = { paperImages: "v1" }, keyed = false) {
    const engine = paperEngine("2.7.0", ["inspect", "build"]);
    vi.spyOn(engine, "capabilities").mockResolvedValue({ version: "2.7.0", editable: true, formats: ["hwpx"], paperMethods: ["inspect", "build"], ...extra });
    const paperBuild = vi.fn(async (_request: PaperBuildRequest): Promise<PaperBuildResult> => ({
      document: new Uint8Array([1]),
      report: { contract: "paper-build-report-v1", variant: "final", roles_used: {}, roles_missing: [], omitted_blocks: [], page_count: 1 },
    }));
    engine.paperBuild = paperBuild;
    const onPaperManuscript = vi.fn();
    const props = { engine, file: document, onPaperBuild: vi.fn(), onError: vi.fn(), onPaperManuscript };
    const host = { committed: () => {}, update: (_next: Inputs): void => {} };
    const Host = () => {
      const [inputs, setInputs] = useState<Inputs>({ paperManuscript: manuscript });
      host.update = next => setInputs(current => ({ ...current, ...next }));
      useLayoutEffect(() => host.committed(), [inputs]);
      return <HwpEditor key={keyed ? inputs.file?.name : undefined} {...props} {...inputs} />;
    };
    render(<Host />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.click(screen.getByRole("button", { name: en["paper.inspect"] }));
    await screen.findByText("title_en", { selector: "strong" });
    return { engine, paperBuild, onPaperBuild: props.onPaperBuild, onError: props.onError, onPaperManuscript, host, reload: (paperManuscript: string) => act(() => host.update({ paperManuscript })), reopen: (file: DocumentHandle) => act(() => host.update({ file })) };
  }
  // jsdom's File has no arrayBuffer().
  const image = (name: string, data = png) => {
    const file = new File([data], name);
    Object.defineProperty(file, "arrayBuffer", { value: async () => data.buffer, configurable: true });
    return file;
  };
  const body = () => screen.getByLabelText<HTMLTextAreaElement>(en["paper.bodyLabel"]);
  const buildButton = () => screen.getByRole<HTMLButtonElement>("button", { name: en["paper.build"] });
  const group = (kind: "Figure" | "Table") => within(screen.getByRole("group", { name: en[`paper.insert${kind}`] }));
  const attach = (...files: File[]) => fireEvent.change(screen.getByLabelText(en["paper.imagesLabel"]), { target: { files } });
  const fill = (kind: "Figure" | "Table", caption: string, id: string, captionEn = "") => {
    fireEvent.change(group(kind).getByLabelText(en["paper.captionLabel"]), { target: { value: caption } });
    fireEvent.change(group(kind).getByLabelText(en["paper.captionEnLabel"]), { target: { value: captionEn } });
    fireEvent.change(group(kind).getByLabelText(en["paper.labelIdLabel"]), { target: { value: id } });
    fireEvent.click(group(kind).getByRole("button", { name: en[`paper.insert${kind}`] }));
  };

  it("attaches images, inserts labelled blocks at the cursor, builds with the used images and saves", async () => {
    const { paperBuild, onPaperManuscript, reload } = await open(source);
    attach(image("flow.png"), image("사진.png"));
    const attached = await screen.findByRole("list", { name: en["paper.imagesAttached"] });
    expect(within(attached).getByText("flow.png")).toBeTruthy();
    expect(within(attached).getByText("image-1.png")).toBeTruthy();

    const at = body().value.indexOf("\n\nLast.");
    fireEvent.focus(body());
    body().setSelectionRange(at, at);
    fill("Figure", "Flow [1]", "flow", "Process");
    expect(body().value).toBe('# Introduction\n\nFirst.\n\n![Flow \\[1\\]](flow.png){#fig:flow caption_en="Process"}\n\nLast.\n');
    fill("Table", "Result", "result");
    expect(body().value).toContain('"Process"}\n\n|  |  |\n| --- | --- |\n|  |  |\n\nTable: Result {#tbl:result}\n\nLast.');

    const first = body().value.indexOf("First.");
    body().setSelectionRange(first, first);
    fireEvent.change(screen.getByLabelText(en["paper.referenceLabel"]), { target: { value: "tbl:result" } });
    fireEvent.click(screen.getByRole("button", { name: en["paper.insertReference"] }));
    expect(body().value).toContain("@tbl:result First.");

    fireEvent.click(buildButton());
    await waitFor(() => expect(paperBuild).toHaveBeenCalledTimes(1));
    const request = paperBuild.mock.calls[0]![0];
    expect(request.manuscript).toBe(`---\ntitle: Synthetic study\n---\n${body().value}`);
    expect(request.assets).toEqual([{ name: "flow.png", data: png }]);

    fireEvent.click(screen.getByRole("button", { name: en["paper.saveManuscript"] }));
    expect(onPaperManuscript).toHaveBeenCalledWith(request.manuscript, [{ name: "flow.png", data: png }, { name: "image-1.png", data: png }]);

    reload("---\ntitle: Another\n---\nOther.\n");
    await waitFor(() => expect(body().value).toBe("Other.\n"));
    expect(screen.queryByRole("list", { name: en["paper.imagesAttached"] })).toBeNull();
  });

  it("refuses captions and labels the engine would misread, and keeps the body", async () => {
    await open(`${source}\n$$x$$ {#fig:used}\n`);
    attach(image("flow.png"));
    await screen.findByRole("list", { name: en["paper.imagesAttached"] });
    const before = body().value;
    for (const [caption, id, captionEn, message] of [
      ["a`b", "a", "", en["paper.captionBacktick"]],
      ["a", "a", 'b"c', en["paper.captionEnQuote"]],
      ["a", "그림", "", en["paper.labelInvalid"]],
      ["a", "used", "", en["paper.labelInUse"]({ label: "fig:used" })],
    ] as const) {
      fill("Figure", caption, id, captionEn);
      expect(group("Figure").getByRole("alert").textContent).toBe(message);
      expect(body().value).toBe(before);
    }
  });

  it("blocks the build while an image is missing or a reference cannot be used", async () => {
    const { paperBuild } = await open(`${source}\n![A](flow.png)\n`);
    expect(screen.getByText(en["paper.imagesMissing"]({ names: "flow.png" }))).toBeTruthy();
    expect(buildButton().disabled).toBe(true);
    attach(image("flow.png"));
    await waitFor(() => expect(buildButton().disabled).toBe(false));
    fireEvent.change(body(), { target: { value: "![A](../flow.png)\n" } });
    expect(screen.getByText(en["paper.imageReferenceUnsupported"])).toBeTruthy();
    expect(buildButton().disabled).toBe(true);
    expect(paperBuild).not.toHaveBeenCalled();
  });

  it("attaches a bibliography, finds an entry, cites it and builds with the file", async () => {
    const { paperBuild, reload } = await open(`${source}\nSee [@old].\n`, { paperFeatures: ["bibliography"] });
    paperBuild.mockRejectedValueOnce(new Error("citation key `old` is undefined at source line 9"));
    const picker = () => screen.getByLabelText<HTMLSelectElement>(en["paper.citationLabel"]);
    const pick = (name: string, text: string) => fireEvent.change(screen.getByLabelText(en["paper.bibliographyLabel"]), {
      target: { files: [image(name, new TextEncoder().encode(text))] },
    });
    expect(screen.getByText(en["paper.bibliographyMissing"])).toBeTruthy();
    // U+FEFF is part of a key for the engine, and U+0085 is white space.
    const typed = body().value;
    fireEvent.change(body(), { target: { value: "See [@\u0085a].\n" } });
    expect(screen.queryByText(en["paper.bibliographyMissing"])).toBeNull();
    fireEvent.change(body(), { target: { value: "See [@\ufeffa].\n" } });
    expect(screen.getByText(en["paper.bibliographyMissing"])).toBeTruthy();
    fireEvent.change(body(), { target: { value: typed } });
    pick("refs.json", JSON.stringify([{ id: "kim2026", title: "Formatting" }, { id: "hong2025", title: "서식 자동화" }]));
    await waitFor(() => expect(picker().value).toBe("kim2026"));
    expect(screen.queryByText(en["paper.bibliographyMissing"])).toBeNull();

    fireEvent.change(screen.getByLabelText(en["paper.citationSearch"]), { target: { value: "자동화" } });
    expect(picker().value).toBe("hong2025");
    const at = body().value.indexOf("irst.");
    fireEvent.focus(body());
    body().setSelectionRange(at, at);
    fireEvent.click(screen.getByRole("button", { name: en["paper.insertCitation"] }));
    expect(body().value).toContain("F[@hong2025]irst.");

    // The engine refuses a whole file for one id it cannot cite, so the id is named now.
    expect(screen.queryByText(/The engine may refuse this file/)).toBeNull();
    pick("ids.json", JSON.stringify([{ id: "a b" }, { id: "hong2025" }, { id: "a." }]));
    expect(await screen.findByText(en["paper.citationKeysRefused"]({ count: 2, keys: '"a b", "a."' }))).toBeTruthy();
    // Ids that differ only in white space do not read the same.
    pick("space.json", JSON.stringify(["a b", "a\tb", "a\\tb", "a\u00a0b", "a  b"].map(id => ({ id }))));
    await waitFor(() => expect(screen.getByText(/The engine may refuse this file/).textContent).toContain('("a b", "a\\tb", "a\\\\tb", "a\\u00a0b", "a  b")'));
    expect(screen.getByText(/The engine may refuse this file/).classList.contains("hwped-keys")).toBe(true);
    // Every id can be read, however many there are.
    pick("many.json", JSON.stringify(Array.from({ length: 11 }, (_, at) => ({ id: `x ${at}` }))));
    const all = await screen.findByText(en["paper.citationKeysRefusedAll"]({ count: 11 }));
    expect(all.parentElement!.textContent).toContain('"x 10"');
    expect(screen.getByText(/The engine may refuse this file/).textContent).not.toContain('"x 10"');
    // Also when the picker has nothing to offer from it.
    pick("label.json", JSON.stringify({ id: "fig:a b", title: "T" }));
    expect(await screen.findByText(en["paper.citationKeysRefused"]({ count: 1, keys: '"fig:a b"' }))).toBeTruthy();
    // Such an id stays a label of the paper once its characters are right.
    expect(screen.getByText(en["paper.bibliographyReserved"])).toBeTruthy();
    pick("mixed.json", JSON.stringify([{ id: "fig:a" }, { id: "b." }]));
    expect(await screen.findByText(en["paper.citationKeysRefused"]({ count: 1, keys: '"b."' }))).toBeTruthy();
    expect(screen.queryByText(en["paper.bibliographyReserved"])).toBeNull();
    pick("refs.json", JSON.stringify([{ id: "kim2026" }, { id: "hong2025", title: "서식 자동화" }]));
    await waitFor(() => expect(screen.queryByText(/The engine may refuse this file/)).toBeNull());
    fireEvent.change(screen.getByLabelText(en["paper.citationSearch"]), { target: { value: "자동화" } });

    // Ids that all belong to labels of the paper get their own reason.
    pick("labels.bib", "@misc{fig:a, title={A}}\n@misc{sec:b, title={B}}");
    expect(await screen.findByText(`labels.bib: ${en["paper.bibliographyReserved"]}`, { exact: false })).toBeTruthy();
    expect(picker().value).toBe("hong2025");
    // A file the engine cannot read keeps the one that works.
    pick("refs.txt", "x");
    expect(await screen.findByText(/refs\.txt: /)).toBeTruthy();
    expect(picker().value).toBe("hong2025");

    fireEvent.click(buildButton());
    expect(await screen.findByText(/citation key `old` is undefined/)).toBeTruthy();
    expect(paperBuild.mock.calls[0]![0].bibliography?.name).toBe("refs.json");
    fireEvent.click(screen.getByRole("button", { name: en["paper.removeBibliography"]({ name: "refs.json" }) }));
    expect(screen.queryByLabelText(en["paper.citationLabel"])).toBeNull();
    fireEvent.click(buildButton());
    await waitFor(() => expect(paperBuild).toHaveBeenCalledTimes(2));
    expect(paperBuild.mock.calls[1]![0]).not.toHaveProperty("bibliography");

    pick("refs.bib", "@misc{a, title = {A}}");
    await waitFor(() => expect(picker().value).toBe("a"));
    reload("---\ntitle: Another\n---\nOther.\n");
    await waitFor(() => expect(screen.queryByLabelText(en["paper.citationLabel"])).toBeNull());
  });

  it("drops a running build when one of its inputs changes, and says so", async () => {
    const { paperBuild, onPaperBuild } = await open(source, { paperImages: "v1", paperFeatures: ["bibliography", "math"] });
    const changes: [string, () => void][] = [
      ["body", () => fireEvent.change(body(), { target: { value: "Other.\n" } })],
      ["front matter", () => fireEvent.change(screen.getByLabelText(en["paper.titleLabel"]), { target: { value: "Other title" } })],
      ["images", () => attach(image("flow.png"))],
      ["bibliography", () => fireEvent.change(screen.getByLabelText(en["paper.bibliographyLabel"]), {
        target: { files: [image("refs.bib", new TextEncoder().encode("@misc{a, title = {A}}"))] },
      })],
      ["variant", () => fireEvent.change(screen.getByLabelText(en["paper.variantLabel"]), { target: { value: "review" } })],
      ["math", () => fireEvent.click(screen.getByRole("checkbox", { name: en["paper.mathLabel"] }))],
      ["role map", () => fireEvent.click(screen.getAllByRole("button", { name: /title_en/ })[0]!)],
    ];
    for (const [input, change] of changes) {
      let resolve!: (result: PaperBuildResult) => void;
      paperBuild.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
      fireEvent.click(buildButton());
      expect(screen.queryByText(en["paper.buildOutdated"]), input).toBeNull();
      change();
      expect(await screen.findByText(en["paper.buildOutdated"]), input).toBeTruthy();
      await waitFor(() => expect(buildButton().disabled, input).toBe(false));
      await act(async () => resolve({ document: new Uint8Array([1]), report: {} as never }));
      expect(onPaperBuild, input).not.toHaveBeenCalled();
      expect(screen.queryByRole("heading", { name: en["paper.buildReport"] }), input).toBeNull();
    }
    fireEvent.click(buildButton());
    await waitFor(() => expect(onPaperBuild).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(en["paper.buildOutdated"])).toBeNull();
  });

  it("drops a running build as soon as a file is picked, before the file is read", async () => {
    const { paperBuild, onPaperBuild } = await open(source, { paperImages: "v1", paperFeatures: ["bibliography"] });
    const bib = image("refs.bib", new TextEncoder().encode("@misc{a, title = {A}}"));
    for (const [label, file] of [[en["paper.bibliographyLabel"], bib], [en["paper.imagesLabel"], image("flow.png")]] as const) {
      const bytes = await file.arrayBuffer();
      let read!: (data: ArrayBuffer) => void, resolve!: (result: PaperBuildResult) => void;
      Object.defineProperty(file, "arrayBuffer", { value: () => new Promise(done => { read = done; }) });
      paperBuild.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
      fireEvent.click(buildButton());
      fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
      await act(async () => resolve({ document: new Uint8Array([1]), report: {} as never }));
      expect(onPaperBuild, label).not.toHaveBeenCalled();
      expect(screen.getByText(en["paper.buildOutdated"]), label).toBeTruthy();
      await act(async () => read(bytes));
      expect(onPaperBuild, label).not.toHaveBeenCalled();
      expect(buildButton().disabled, label).toBe(false);
    }
  });

  it("drops a running build, or its failure, once the host chooses another file", async () => {
    for (const fails of [false, true]) {
      const { engine, paperBuild, onPaperBuild, reopen } = await open(source);
      let settle!: () => void;
      paperBuild.mockImplementationOnce(() => new Promise((resolve, reject) => {
        settle = () => { if (fails) reject(new Error("old failure")); else resolve({ document: new Uint8Array([1]), report: {} as never }); };
      }));
      fireEvent.click(buildButton());
      const read = engine.read.bind(engine);
      let finishLoad!: () => void;
      vi.spyOn(engine, "read").mockImplementationOnce(file => new Promise((resolve, reject) => { finishLoad = () => { read(file).then(resolve, reject); }; }));
      reopen({ ...document, name: "other.hwpx" });
      await act(async () => settle());
      expect(onPaperBuild).not.toHaveBeenCalled();
      expect(screen.queryByText(/old failure/)).toBeNull();
      expect(screen.getByText(en["paper.buildOutdated"])).toBeTruthy();
      expect(screen.getByText(en["error.loadingReplacement"])).toBeTruthy();
      expect(buildButton().disabled).toBe(true);
      await act(async () => finishLoad());
      await waitFor(() => expect(screen.queryByText(en["error.loadingReplacement"])).toBeNull());
      expect(onPaperBuild).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("drops a build that ends right after the commit of another document or manuscript", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    for (const next of [{ file: { ...document, name: "other.hwpx" } }, { paperManuscript: "---\ntitle: Another\n---\nOther.\n" }]) {
      const { paperBuild, onPaperBuild, host } = await open(source);
      let settle!: () => void;
      paperBuild.mockImplementationOnce(() => new Promise(resolve => { settle = () => resolve({ document: new Uint8Array([1]), report: {} as never }); }));
      fireEvent.click(buildButton());
      const committed = vi.fn(() => settle());
      host.committed = committed;
      // act() would run the passive effects before the promise, which a browser does not.
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        host.update(next);
        await vi.waitFor(() => expect(screen.getByText(en["paper.buildOutdated"])).toBeTruthy(), { timeout: 5000 });
      } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
      expect(committed).toHaveBeenCalledTimes(1);
      expect(onPaperBuild).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("attaches nothing to the next manuscript from a file read that ends right after its commit", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    for (const label of ["paper.imagesLabel", "paper.bibliographyLabel"] as const) for (const fails of [false, true]) {
      const { paperBuild, onError, host } = await open(source, { paperImages: "v1", paperFeatures: ["bibliography"] });
      const bibliography = label === "paper.bibliographyLabel";
      const next = `---\ntitle: Another\n---\n${bibliography ? "Other." : "![A](flow.png)"}\n`;
      const file = bibliography ? new File(["x"], "refs.bib") : new File([png], "flow.png");
      const data = bibliography ? new TextEncoder().encode("@misc{kim2026, title = {T}}") : png;
      let settle!: () => void;
      Object.defineProperty(file, "arrayBuffer", { value: () => new Promise((resolve, reject) => { settle = () => { if (fails) reject(new Error("unreadable")); else resolve(data.buffer); }; }) });
      fireEvent.change(screen.getByLabelText(en[label]), { target: { files: [file] } });
      const committed = vi.fn(() => settle());
      host.committed = committed;
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        // The next manuscript uses the same image name.
        host.update({ paperManuscript: next });
        await vi.waitFor(() => expect(committed).toHaveBeenCalledTimes(1), { timeout: 5000 });
        await new Promise(done => setTimeout(done, 50));
      } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
      expect(onError).not.toHaveBeenCalled();
      if (bibliography) {
        fireEvent.click(buildButton());
        await waitFor(() => expect(paperBuild).toHaveBeenCalledTimes(1));
        expect(paperBuild.mock.calls[0]![0]).toMatchObject({ manuscript: next });
        expect(paperBuild.mock.calls[0]![0].bibliography).toBeUndefined();
      } else {
        expect(screen.getByText(en["paper.imagesMissing"]({ names: "flow.png" }))).toBeTruthy();
        expect(buildButton().disabled).toBe(true);
      }
      cleanup();
    }
  });

  it("hands a build to the handler of the commit right before it ends", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    for (const next of [vi.fn(), undefined]) {
      const { paperBuild, onPaperBuild, host } = await open(source);
      const result: PaperBuildResult = { document: new Uint8Array([1]), report: { contract: "paper-build-report-v1", variant: "final", roles_used: {}, roles_missing: [], omitted_blocks: [], page_count: 1 } };
      let settle!: () => void;
      paperBuild.mockImplementationOnce(() => new Promise(resolve => { settle = () => resolve(result); }));
      fireEvent.click(buildButton());
      const committed = vi.fn(() => settle());
      host.committed = committed;
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        host.update({ onPaperBuild: next } as Inputs);
        await vi.waitFor(() => expect(committed).toHaveBeenCalledTimes(1), { timeout: 5000 });
        await new Promise(done => setTimeout(done, 50));
      } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
      expect(onPaperBuild).not.toHaveBeenCalled();
      if (next !== undefined) expect(next.mock.calls).toEqual([[result]]);
      cleanup();
    }
  });

  it("delivers nothing from a build whose editor the host has replaced by key", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    for (const fails of [false, true]) {
      const { paperBuild, onPaperBuild, onError, host } = await open(source, undefined, true);
      let settle!: () => void;
      paperBuild.mockImplementationOnce(() => new Promise((resolve, reject) => {
        settle = () => { if (fails) reject(new Error("old failure")); else resolve({ document: new Uint8Array([1]), report: {} as never }); };
      }));
      fireEvent.click(buildButton());
      const committed = vi.fn(() => settle());
      host.committed = committed;
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        host.update({ file: { ...document, name: "other.hwpx" } });
        await vi.waitFor(() => expect(committed).toHaveBeenCalledTimes(1), { timeout: 5000 });
        await new Promise(done => setTimeout(done, 50));
      } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
      expect(onPaperBuild).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("builds what the host passes when Build is pressed as soon as it is enabled", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const replacement = "---\ntitle: Another\n---\nOther.\n";
    for (const next of [source, replacement, null]) {
      const engine = paperEngine("2.7.0", ["inspect", "build"]);
      const inspectPaper = engine.paperInspect!.bind(engine);
      let update!: (manuscript: string | null) => void;
      // The host passes the next manuscript in the commit that enables Build.
      engine.paperInspect = async request => { const result = await inspectPaper(request); update(next); return result; };
      const paperBuild = vi.fn(async (_request: PaperBuildRequest): Promise<PaperBuildResult> => ({ document: new Uint8Array([1]), report: { contract: "paper-build-report-v1", variant: "final", roles_used: {}, roles_missing: [], omitted_blocks: [], page_count: 1 } }));
      engine.paperBuild = paperBuild;
      const onPaperBuild = vi.fn();
      const Host = () => {
        const [manuscript, setManuscript] = useState<string | null>(source);
        update = setManuscript;
        return <HwpEditor engine={engine} file={document} paperManuscript={manuscript} onPaperBuild={onPaperBuild} />;
      };
      const { container } = render(<Host />);
      fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
      const inspect = await screen.findByRole<HTMLButtonElement>("button", { name: en["paper.inspect"] });
      await waitFor(() => expect(inspect.disabled).toBe(false));
      let pressed = 0;
      // Called right after the commit, before its passive effects.
      const observer = new MutationObserver(() => {
        const build = screen.queryByRole<HTMLButtonElement>("button", { name: en["paper.build"] });
        if (pressed === 0 && build !== null && !build.disabled) { pressed += 1; build.click(); }
      });
      observer.observe(container, { subtree: true, childList: true, attributes: true });
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        inspect.click();
        if (next === null) await new Promise(done => setTimeout(done, 100));
        else await vi.waitFor(() => expect(onPaperBuild).toHaveBeenCalledTimes(1));
      } finally { env.IS_REACT_ACT_ENVIRONMENT = true; observer.disconnect(); }
      expect(pressed).toBe(next === null ? 0 : 1);
      expect(paperBuild.mock.calls.map(([request]) => request.manuscript)).toEqual(next === null ? [] : [next]);
      cleanup();
    }
  });

  it("drops a running build when the next document fails to load at once", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const { engine, paperBuild, host } = await open(source);
    paperBuild.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(buildButton());
    vi.spyOn(engine, "capabilities").mockRejectedValue(new Error("no engine"));
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      host.update({ file: { ...document, name: "broken.hwpx" } });
      await vi.waitFor(() => expect(screen.getByText(en["paper.buildOutdated"])).toBeTruthy(), { timeout: 5000 });
    } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
    expect(buildButton().disabled).toBe(false);
  });

  it("says a build was dropped when its manuscript is closed, and only for that build", async () => {
    const { paperBuild, host } = await open(source);
    let resolve!: (result: PaperBuildResult) => void;
    paperBuild.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    fireEvent.click(buildButton());
    act(() => host.update({ paperManuscript: null }));
    expect(screen.getByText(en["paper.buildOutdated"])).toBeTruthy();
    await act(async () => resolve({ document: new Uint8Array([1]), report: {} as never }));
    act(() => host.update({ paperManuscript: "---\ntitle: Another\n---\nOther.\n" }));
    expect(buildButton().disabled).toBe(false);
    expect(screen.queryByText(en["paper.buildOutdated"])).toBeNull();
  });

  it("keeps the draft, its files and a build that ends meanwhile when a Suspense boundary hides and shows the editor", async () => {
    const engine = paperEngine("2.7.0", ["inspect", "build"]);
    const onPaperBuild = vi.fn(), replaced = vi.fn();
    let build!: (result: PaperBuildResult) => void;
    engine.paperBuild = () => new Promise(done => { build = done; });
    vi.spyOn(engine, "capabilities").mockResolvedValue({ version: "2.7.0", editable: true, formats: ["hwpx"], paperMethods: ["inspect", "build"], paperImages: "v1" });
    const never = new Promise<void>(() => {});
    const Waiting = ({ on }: { on: boolean }) => { if (on) throw never; return null; };
    let update!: (next: { hidden: boolean; handler: typeof replaced }) => void;
    const Host = () => {
      const [{ hidden, handler }, setState] = useState({ hidden: false, handler: replaced });
      update = setState;
      return <Suspense fallback={<p>hidden</p>}><HwpEditor engine={engine} file={document} paperManuscript={source} onPaperBuild={handler} /><Waiting on={hidden} /></Suspense>;
    };
    render(<Host />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.paper"] }));
    fireEvent.change(body(), { target: { value: "My draft.\n" } });
    attach(image("flow.png"));
    expect(await screen.findByRole("button", { name: en["paper.removeImage"]({ name: "flow.png" }) })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: en["paper.inspect"] }));
    await waitFor(() => expect(buildButton().disabled).toBe(false));
    fireEvent.click(buildButton());
    act(() => update({ hidden: true, handler: replaced }));
    expect(await screen.findByText("hidden")).toBeTruthy();
    await act(async () => build({ document: new Uint8Array([1]), report: { contract: "paper-build-report-v1", variant: "final", roles_used: {}, roles_missing: [], omitted_blocks: [], page_count: 1 } }));
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      // Outside act, so that the passive effects of the commit that shows the editor do not run at once.
      update({ hidden: false, handler: onPaperBuild });
      await vi.waitFor(() => expect(onPaperBuild.mock.calls.length + replaced.mock.calls.length).toBe(1));
    } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
    expect(replaced).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("hidden")).toBeNull());
    expect(body().value).toBe("My draft.\n");
    expect(screen.getByRole("button", { name: en["paper.removeImage"]({ name: "flow.png" }) })).toBeTruthy();
    await waitFor(() => expect(buildButton().disabled).toBe(false));
  });

  it("stops waiting for a file that another pick or manuscript replaced", async () => {
    const { reload } = await open(source, { paperFeatures: ["bibliography"], paperImages: "v1" });
    const pick = (file: File) => fireEvent.change(screen.getByLabelText(en["paper.bibliographyLabel"]), { target: { files: [file] } });
    const slow = () => {
      const file = image("slow.bib");
      Object.defineProperty(file, "arrayBuffer", { value: () => new Promise(() => {}) });
      return file;
    };
    pick(slow());
    expect(buildButton().disabled).toBe(true);
    pick(image("refs.bib", new TextEncoder().encode("@misc{a, title = {A}}")));
    expect(await screen.findByText("refs.bib")).toBeTruthy();
    expect(buildButton().disabled).toBe(false);
    pick(slow());
    expect(buildButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: en["paper.removeBibliography"]({ name: "refs.bib" }) }));
    expect(buildButton().disabled).toBe(false);
    pick(slow());
    reload("---\ntitle: Another\n---\nOther.\n");
    await waitFor(() => expect(buildButton().disabled).toBe(false));
    const flow = image("flow.png"), bytes = await flow.arrayBuffer();
    let read!: (data: ArrayBuffer) => void;
    Object.defineProperty(flow, "arrayBuffer", { value: () => new Promise(done => { read = done; }) });
    attach(flow);
    expect(buildButton().disabled).toBe(true);
    reload("---\ntitle: Third\n---\nThird.\n");
    await waitFor(() => expect(buildButton().disabled).toBe(false));
    // The old read ends without taking the count of a new one.
    pick(slow());
    await act(async () => read(bytes));
    expect(buildButton().disabled).toBe(true);
  });

  it("holds the build while a picked file is being read", async () => {
    await open(source, { paperFeatures: ["bibliography"], paperImages: "v1" });
    for (const [label, file] of [[en["paper.bibliographyLabel"], image("refs.bib", new TextEncoder().encode("@misc{a, title = {A}}"))], [en["paper.imagesLabel"], image("flow.png")]] as const) {
      const bytes = await file.arrayBuffer();
      let resolve!: (data: ArrayBuffer) => void;
      Object.defineProperty(file, "arrayBuffer", { value: () => new Promise(done => { resolve = done; }) });
      expect(buildButton().disabled).toBe(false);
      fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
      expect(buildButton().disabled).toBe(true);
      await act(async () => resolve(bytes));
      expect(buildButton().disabled).toBe(false);
    }
  });

  it("inserts a checked equation, previews it with the engine and builds with math on", async () => {
    const { paperBuild, reload, engine } = await open(`${source}\n$$y$$ {#eq:used}\n`, { paperFeatures: ["math"] });
    const group = within(screen.getByRole("group", { name: en["paper.insertEquation"] }));
    const latex = group.getByLabelText(en["paper.equationLabel"]);
    const insertEquation = group.getByRole("button", { name: en["paper.insertEquation"] });
    const preview = () => group.getByRole("button", { name: en["paper.equationPreview"] });
    const math = screen.getByRole<HTMLInputElement>("checkbox", { name: en["paper.mathLabel"] });
    // Math in the text is a hint only: the engine would also take a price range for math.
    expect(screen.getByText(en["paper.mathOff"])).toBeTruthy();
    fireEvent.click(buildButton());
    await waitFor(() => expect(paperBuild).toHaveBeenCalled());
    expect(paperBuild.mock.calls[0]![0]).not.toHaveProperty("math");
    fireEvent.click(math);
    expect(screen.getByText(en["paper.mathOn"])).toBeTruthy();
    fireEvent.click(math);
    paperBuild.mockClear();
    for (const [text, id, message] of [
      ["$x$", "a", en["paper.equationInvalid"]],
      ["x", "a b", en["paper.labelInvalid"]],
      ["x", "used", en["paper.labelInUse"]({ label: "eq:used" })],
    ] as const) {
      fireEvent.change(latex, { target: { value: text } });
      fireEvent.change(group.getByLabelText(en["paper.labelIdLabel"]), { target: { value: id } });
      fireEvent.click(insertEquation);
      expect(group.getByRole("alert").textContent).toBe(message);
    }

    const render = vi.spyOn(engine, "render").mockResolvedValue([1, 2].map(page => ({ page, width: 1, height: 1, dpi: 96, format: "svg" as const, data: new TextEncoder().encode("<svg/>") })));
    fireEvent.click(preview());
    expect(await group.findByRole("img", { name: en["paper.equationPreviewAlt"]({ page: 2 }) })).toBeTruthy();
    expect(paperBuild.mock.calls[0]![0]).toMatchObject({ math: "latex", variant: "final", manuscript: expect.stringContaining("$$x$$ {#eq:preview}") });
    expect(render.mock.calls[0]![1]).toEqual({ format: "svg" });

    // A preview of text that has changed since is dropped.
    let resolve!: (result: PaperBuildResult) => void;
    paperBuild.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    fireEvent.click(preview());
    fireEvent.change(latex, { target: { value: "\\frac{a}{b}" } });
    expect(group.queryByRole("img")).toBeNull();
    await act(async () => resolve({ document: new Uint8Array([1]), report: {} as never }));
    expect(group.queryByRole("img")).toBeNull();
    paperBuild.mockRejectedValueOnce(new Error("unsupported command `\\foo`"));
    fireEvent.click(preview());
    expect(await group.findByText(/unsupported command/)).toBeTruthy();

    fireEvent.change(group.getByLabelText(en["paper.labelIdLabel"]), { target: { value: "ratio" } });
    fireEvent.click(insertEquation);
    expect(body().value).toContain("$$\\frac{a}{b}$$ {#eq:ratio}");
    expect(math.checked).toBe(true);
    paperBuild.mockClear();
    fireEvent.click(buildButton());
    await waitFor(() => expect(paperBuild).toHaveBeenCalledWith(expect.objectContaining({ math: "latex" })));

    reload("---\ntitle: Another\n---\nPrice \\$5.\n");
    await waitFor(() => expect(screen.queryByText(en["paper.mathOn"])).toBeNull());
    expect(screen.queryByText(en["paper.mathOff"])).toBeNull();
    paperBuild.mockClear();
    fireEvent.click(buildButton());
    await waitFor(() => expect(paperBuild).toHaveBeenCalled());
    expect(paperBuild.mock.calls[0]![0]).not.toHaveProperty("math");
  });

  it("says that math is printed as typed when the host does not convert it", async () => {
    const { paperBuild } = await open(`${source}\n$x$\n`);
    expect(screen.getByRole<HTMLFieldSetElement>("group", { name: en["paper.insertEquation"] }).disabled).toBe(true);
    expect(screen.getByText(en["paper.mathUnsupported"])).toBeTruthy();
    fireEvent.click(buildButton());
    await waitFor(() => expect(paperBuild).toHaveBeenCalled());
    expect(paperBuild.mock.calls[0]![0]).not.toHaveProperty("math");
  });

  it("disables the bibliography field when the host does not offer it", async () => {
    await open(source);
    expect(screen.getByLabelText<HTMLInputElement>(en["paper.bibliographyLabel"]).disabled).toBe(true);
    expect(screen.getByText(en["paper.bibliographyUnsupported"])).toBeTruthy();
  });

  it("reports a file that is not an image and attaches nothing", async () => {
    await open(source);
    attach(image("flow.png"), image("notes.png", new Uint8Array([1, 2, 3])));
    expect(await screen.findByText(new RegExp(`notes\\.png: `))).toBeTruthy();
    expect(screen.queryByRole("list", { name: en["paper.imagesAttached"] })).toBeNull();
  });

  it("keeps tables and references available when the host has no paper images", async () => {
    await open(source, {});
    expect(screen.getByLabelText<HTMLInputElement>(en["paper.imagesLabel"]).disabled).toBe(true);
    expect(screen.getByText(en["paper.imagesUnsupported"])).toBeTruthy();
    expect(screen.getByRole<HTMLFieldSetElement>("group", { name: en["paper.insertFigure"] }).disabled).toBe(true);
    fill("Table", "Result", "result");
    expect(body().value.endsWith("Table: Result {#tbl:result}\n")).toBe(true);
    expect(buildButton().disabled).toBe(false);
  });
});
