/** #244 P0-d. Use the released CLI for every file operation, including the
 * in-process command bridge. The bridge exercises the Tauri client contract
 * without claiming a native desktop application ran. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  base64, createHttpEngine, createTauriEngine, DOCUMENT_PALETTES, MEMO_RECIPE,
  renderDiagnosticsVersionSupported, resolveRecipe,
  type DocumentHandle, type DocumentPalette, type DocumentSpecV2, type HwpEngine,
  type MemoData, type RenderOptions, type TauriDocumentRef,
} from "@hwp-editor/core";
import { createCliEngine, readVersionToken, type CliEngine } from "../src/cli-engine.js";
import { createHwpEditorHandler } from "../src/routes.js";
import { BIN, HAS_BIN, REQUIRE_BIN, requiredSuiteFailure } from "./helpers.js";

function http(cli: CliEngine): HwpEngine {
  const handler = createHwpEditorHandler({ engine: cli, sessions: false });
  return createHttpEngine("http://localhost/api/hwp-editor", {
    async fetch(url, init) {
      const request = new Request(url, init);
      // In production the HTTP stack supplies this header, even for multipart.
      if (request.body) request.headers.set("content-length", String((await request.clone().arrayBuffer()).byteLength));
      return handler(request);
    },
  });
}

function tauri(cli: CliEngine): HwpEngine {
  async function invoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (cmd === "hwped_capabilities") return cli.capabilities();
    if (cmd === "hwped_compose") {
      const { document, report } = await cli.compose(args.spec as DocumentSpecV2, String(args.name));
      return { name: document.name, dataBase64: base64.encode(document.data), report };
    }
    const ref = args.document as TauriDocumentRef;
    if (!ref?.dataBase64) throw new Error("Expected an isolated document payload");
    const doc = { name: ref.name, data: base64.decode(ref.dataBase64) };
    switch (cmd) {
      case "hwped_validate": return cli.validate(doc);
      case "hwped_lint": return cli.lint(doc);
      case "hwped_read": return cli.read(doc);
      case "hwped_render": {
        const { diagnostics, ...options } = args.options as RenderOptions & { diagnostics?: boolean };
        expect(diagnostics).toBe(true);
        const { pages, report, version } = await cli.renderDiagnostics(doc, options);
        return {
          pages: pages.map(({ data, ...page }) => ({ ...page, dataBase64: base64.encode(data) })),
          diagnostics: { report, version },
        };
      }
      default: throw new Error("Unexpected memo command " + cmd);
    }
  }
  return createTauriEngine(async <T>(cmd: string, args?: Record<string, unknown>) => await invoke(cmd, args) as T);
}

function example(quantity: number): MemoData {
  return {
    title: "제주 해양 AI 교실 운영안", metadata: "연습용 가상 자료", summary: "해변 관찰 수업",
    indicators: "태블릿 60대", targets: "학교별 관찰 지도", risks: "우천 시 실내 실습",
    request: "수업 일정 확인", source: "교육팀 예시",
    comparison: { before: 90, after: 120, beforePercent: 65, afterPercent: 80 },
    tasks: [
      { id: "plan", category: "plan", label: "수업 설계", startMonth: 1, endMonth: 3 },
      { id: "visit", category: "field", label: "해변 관찰", startMonth: 5, endMonth: 10 },
    ],
    budget: [
      { id: "kit", category: "devices", label: "태블릿", quantity, unitPrice: 80, unit: "대" },
      { id: "lab", category: "lab", label: "실습", quantity: 1, unitPrice: 1200, unit: "식" },
      { id: "print", category: "print", label: "인쇄", quantity: 1, unitPrice: 300, unit: "식" },
    ],
  };
}

async function review(engine: HwpEngine, doc: DocumentHandle, expected: number[]) {
  const sha256 = createHash("sha256").update(doc.data).digest("hex");
  expect(await engine.validate(doc)).toMatchObject({ valid: true, errors: [] });
  expect((await engine.lint!(doc)).findings).toEqual([]);
  const { report, pages } = await engine.renderDiagnostics!(doc, { pages: "all", format: "png", dpi: 96 });
  expect(report.input).toMatchObject({ sha256, format: "hwpx", bytes: doc.data.length });
  expect(report.complete).toBe(true);
  expect(report.issues.filter(issue => issue.severity === "error")).toEqual([]);
  expect(report.selected_pages).toEqual(expected);
  expect(report.total_pages).toBe(expected.length);
  expect(pages.map(page => page.page)).toEqual(expected);
  for (const page of pages) {
    expect(page.data.length).toBeGreaterThan(0);
    expect(page.layout?.truncated).toBe(false);
    expect(page.layout?.rows.length).toBeGreaterThan(0);
  }
  return pages;
}

async function verifyMemo(engine: HwpEngine, quantity: number, palette: DocumentPalette) {
  const data = example(quantity);
  const { spec } = resolveRecipe(MEMO_RECIPE, data, palette);
  expect(spec.document.styles?.Heading?.color).toBe(palette.main);
  const { document } = await engine.compose(spec, "memo.hwpx");
  const { markdown, segments } = await engine.read(document);
  const chars = Array.from(markdown);
  const paragraphs = segments.filter(segment => segment.kind === "para");
  const title = paragraphs.find(p => chars.slice(p.start, p.end).join("").includes(data.title));
  expect(title?.style?.char?.color).toBe(palette.main);
  const total = quantity === 60 ? "6,300" : "5,900";
  expect(markdown.split(total)).toHaveLength(3);
  expect(markdown).toContain(quantity === 60 ? "4,800" : "4,400");
  expect(markdown).toContain("태블릿 60대");
  const pages = await review(engine, document, [1, 2]);
  const totals = paragraphs.filter(p => chars.slice(p.start, p.end).join("").includes(total));
  for (const page of pages) {
    const rows = page.layout!.rows;
    expect(rows.some(row => row.kind === "cell" && row.box)).toBe(true);
    expect(rows.some(row => row.box && totals.some(p => p.id === row.id))).toBe(true);
  }
}

const chart: DocumentSpecV2 = {
  version: "2.0", document: { version: "1.0", sections: [{ blocks: [{
    type: "chart", width_mm: 120, height_mm: 65,
    data: { kind: "bar", categories: ["기기", "실습", "인쇄"], series: [{ name: "만원", values: [4400, 1200, 300] }] },
  }] }] },
};

const version = HAS_BIN
  ? readVersionToken(execFileSync(BIN, ["--version"], { encoding: "utf8", timeout: 10_000 }))?.token
  : undefined;
const supported = !!version && renderDiagnosticsVersionSupported(version);
if (!supported && REQUIRE_BIN) requiredSuiteFailure("designed memo", "the memo needs stable agent-hwp 2.7.0 or later");

for (const [host, connect] of Object.entries({ http, tauri })) {
  describe.skipIf(!supported)("designed HWPX via " + host, () => {
    const engine = connect(createCliEngine({ bin: BIN, timeoutMs: 60_000 }));
    it("reviews both palettes and updates both totals on a quantity change", async () => {
      expect((await engine.capabilities()).renderDiagnostics).toBe("v1");
      await verifyMemo(engine, 60, DOCUMENT_PALETTES.navy);
      await verifyMemo(engine, 55, DOCUMENT_PALETTES.teal);
    }, 60_000);

    it("writes a separate native chart part and binds its preview to the same bytes", async () => {
      const { document } = await engine.compose(chart, "chart.hwpx");
      const dir = mkdtempSync(join(tmpdir(), "designed-chart-"));
      try {
        const file = join(dir, "chart.hwpx");
        writeFileSync(file, document.data, { mode: 0o600 });
        const native = execFileSync(BIN, ["cat", file, "--format", "json"], { encoding: "utf8", timeout: 30_000 });
        const paragraphs: { controls?: { Generic?: { chart?: unknown } }[] }[] = JSON.parse(native).sections[0].paragraphs;
        const charts = paragraphs.flatMap(p => p.controls ?? []).flatMap(c => c.Generic?.chart ?? []);
        expect(charts).toMatchObject([{
          part_id: "Chart/chart1.xml",
          data: { kind: "bar", categories: ["기기", "실습", "인쇄"], series: [{ values: [4400, 1200, 300] }] },
        }]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      await review(engine, document, [1]);
    }, 60_000);
  });

  it.skipIf(!version || supported)("keeps memo diagnostics unavailable on a legacy " + host + " host", async () => {
    const engine = connect(createCliEngine({ bin: BIN }));
    expect((await engine.capabilities()).renderDiagnostics).toBeUndefined();
  });
}
