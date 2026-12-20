import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { expect, test, type Download, type Page } from "@playwright/test";
import { paperBuildVersionSupported, sniffDocumentFormat } from "@hwp-editor/core";
import { en } from "@hwp-editor/react";

// The 2.7 builder wrote HWP bytes even when asked for HWPX. Pin the
// expected downloads to the host version, independently of the response.
let finalName: string;
let reviewName: string;
let copyName: string;
let extension: "hwp" | "hwpx";
test.beforeAll(async ({ request }) => {
  const response = await request.get("/api/hwp-editor/capabilities");
  expect(response.ok()).toBe(true);
  const { version } = await response.json();
  expect(paperBuildVersionSupported(version)).toBe(true);
  extension = version.startsWith("2.7.") ? "hwp" : "hwpx";
  finalName = `paper-template-demo-final.${extension}`;
  reviewName = `paper-template-demo-review.${extension}`;
  copyName = `blind-review.${extension}`;
});

async function checkPaperDownloads(page: Page) {
  // Capture the browser's MIME type before the playground revokes each blob URL.
  const types = await page.evaluateHandle(() => {
    const media = new Map<string, string>();
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = object => {
      const url = create(object);
      if (object instanceof Blob) media.set(url, object.type);
      return url;
    };
    return media;
  });
  return async (download: Download, name: string) => {
    expect(download.suggestedFilename()).toBe(name);
    const file = await download.path();
    if (file === null) throw new Error(`No download for ${name}`);
    const bytes = await readFile(file);
    expect(sniffDocumentFormat(bytes), name).toBe(extension);
    if (extension === "hwpx") {
      const type = await types.evaluate((media, url) => media.get(url), download.url());
      // Generic binary downloads are valid. A legacy HWP label would
      // contradict the suggested extension and the package's mimetype.
      expect(type, `Blob for ${name}`).toBeDefined();
      expect(type, `MIME type for ${name}`).not.toMatch(/^[^;]*hwp\s*(?:;|$)/i);
    }
    return bytes;
  };
}

test("paper inspection displays the engine map and downloads it unchanged", async ({ page }) => {
  await page.goto("/editor");
  await page.getByLabel("fixture", { exact: true }).selectOption("paper-template-demo.hwpx");
  await expect(page.locator(".hwped-title")).toHaveText("paper-template-demo.hwpx");
  await expect(page.getByRole("button", { name: en["page.label"]({ page: 1 }), exact: true })).toBeVisible();

  await page.getByRole("tab", { name: en["tabs.paper"], exact: true }).click();
  const panel = page.getByRole("region", { name: en["paper.panelAria"], exact: true });
  const responsePromise = page.waitForResponse(response => response.url().endsWith("/paper-inspect"));
  const downloadPromise = page.waitForEvent("download");
  await panel.getByRole("button", { name: en["paper.inspect"], exact: true }).click();

  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  const engineMap = await response.json();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("paper-template-demo.paper-map.json");
  const path = await download.path();
  if (path === null) throw new Error("paper-map download has no saved file");
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(engineMap);

  const mappedRoles = panel.locator("section").first().getByRole("list");
  await expect(mappedRoles.locator("strong", { hasText: /^title_en$/ })).toBeVisible();
  await expect(panel.getByRole("heading", { name: en["paper.tagSelection"], exact: true })).toBeVisible();
});

test("builds final and review manuscripts with the real engine", async ({ page }) => {
  await page.goto("/editor");
  const checkDownload = await checkPaperDownloads(page);
  await page.getByLabel("fixture", { exact: true }).selectOption("paper-template-demo.hwpx");
  await expect(page.locator(".hwped-title")).toHaveText("paper-template-demo.hwpx");
  await page.getByRole("tab", { name: en["tabs.paper"], exact: true }).click();

  const panel = page.getByRole("region", { name: en["paper.panelAria"], exact: true });
  const buildSection = panel.getByRole("region", { name: en["paper.buildSection"], exact: true });
  const inspect = panel.getByRole("button", { name: en["paper.inspect"], exact: true });
  let inspectResponse = page.waitForResponse(response => response.url().endsWith("/paper-inspect"));
  await inspect.click();
  expect((await inspectResponse).ok()).toBe(true);
  await page.getByRole("button", { name: "Load seeded manuscript", exact: true }).click();
  await expect(buildSection.getByLabel(en["paper.titleLabel"])).toHaveValue("가상 데이터셋을 이용한 문서 서식 자동화 연구");

  let buildResponse = page.waitForResponse(response => response.url().endsWith("/paper-build"));
  const finalDownload = page.waitForEvent("download");
  await buildSection.getByRole("button", { name: en["paper.build"], exact: true }).click();
  expect((await buildResponse).ok()).toBe(true);
  await checkDownload(await finalDownload, finalName);
  await expect(page.locator(".hwped-title")).toHaveText(finalName);
  await expect(page.getByLabel("fixture", { exact: true })).toHaveValue("");
  await expect(buildSection.getByRole("heading", { name: en["paper.buildReport"], exact: true })).toBeVisible();

  const exportSection = panel.getByRole("region", { name: en["paper.exportSection"], exact: true });
  const exportHwp = exportSection.getByRole("button", { name: en["paper.exportHwp"], exact: true });
  const alreadyHwp = exportSection.getByText(en["paper.exportAlreadyHwp"], { exact: true });
  if (finalName.endsWith(".hwp")) {
    await expect(exportHwp).toBeDisabled();
    await expect(alreadyHwp).toBeVisible();
  } else {
    await expect(exportHwp).toBeEnabled();
    await expect(alreadyHwp).toBeHidden();
  }
  const pdfDownload = page.waitForEvent("download");
  await exportSection.getByRole("button", { name: en["paper.exportPdf"], exact: true }).click();
  const pdf = await pdfDownload;
  expect(pdf.suggestedFilename()).toBe("paper-template-demo-final.pdf");
  const pdfPath = await pdf.path();
  if (pdfPath === null) throw new Error("exported PDF has no saved file");
  expect((await readFile(pdfPath)).subarray(0, 5).toString()).toBe("%PDF-");
  await expect(exportSection.getByText(en["paper.exported"]({ name: "paper-template-demo-final.pdf" }), { exact: true })).toBeVisible();
  await expect(page.locator(".hwped-title")).toHaveText(finalName);

  await page.getByLabel("fixture", { exact: true }).selectOption("paper-template-demo.hwpx");
  await expect(page.locator(".hwped-title")).toHaveText("paper-template-demo.hwpx");
  inspectResponse = page.waitForResponse(response => response.url().endsWith("/paper-inspect"));
  await inspect.click();
  expect((await inspectResponse).ok()).toBe(true);
  await buildSection.getByLabel(en["paper.variantLabel"]).selectOption("review");

  buildResponse = page.waitForResponse(response => response.url().endsWith("/paper-build"));
  const reviewDownload = page.waitForEvent("download");
  await buildSection.getByRole("button", { name: en["paper.build"], exact: true }).click();
  expect((await buildResponse).ok()).toBe(true);
  await checkDownload(await reviewDownload, reviewName);
  await expect(page.locator(".hwped-title")).toHaveText(reviewName);
  await expect(buildSection.getByRole("heading", { name: en["paper.buildReport"], exact: true })).toBeVisible();
  await expect(buildSection.getByRole("list").getByText("authors", { exact: true })).toBeVisible();
});

test("checks the final paper and downloads a blind-review copy without replacing it", async ({ page }) => {
  await page.goto("/editor");
  const checkDownload = await checkPaperDownloads(page);
  await page.getByLabel("fixture", { exact: true }).selectOption("paper-template-demo.hwpx");
  await expect(page.locator(".hwped-title")).toHaveText("paper-template-demo.hwpx");
  await page.getByRole("tab", { name: en["tabs.paper"], exact: true }).click();

  const panel = page.getByRole("region", { name: en["paper.panelAria"], exact: true });
  const inspect = panel.getByRole("button", { name: en["paper.inspect"], exact: true });
  let inspectResponse = page.waitForResponse(response => response.url().endsWith("/paper-inspect"));
  await inspect.click();
  expect((await inspectResponse).ok()).toBe(true);
  await page.getByRole("button", { name: "Load seeded manuscript", exact: true }).click();

  const buildSection = panel.getByRole("region", { name: en["paper.buildSection"], exact: true });
  const buildResponse = page.waitForResponse(response => response.url().endsWith("/paper-build"));
  const finalDownloadPromise = page.waitForEvent("download");
  await buildSection.getByRole("button", { name: en["paper.build"], exact: true }).click();
  expect((await buildResponse).ok()).toBe(true);
  const finalBytes = await checkDownload(await finalDownloadPromise, finalName);
  await expect(page.locator(".hwped-title")).toHaveText(finalName);

  inspectResponse = page.waitForResponse(response => response.url().endsWith("/paper-inspect"));
  await inspect.click();
  const finalMapResponse = await inspectResponse;
  expect(finalMapResponse.ok()).toBe(true);
  const finalDocumentMap = await finalMapResponse.json();
  expect(finalDocumentMap.template_sha256).toBeTruthy();
  const anonymizeSection = panel.getByRole("region", { name: en["paper.anonymizeSection"], exact: true });
  await anonymizeSection.getByRole("button", { name: en["paper.anonymizeFillNames"], exact: true }).click();
  await expect(anonymizeSection.getByLabel(en["paper.anonymizeNamesLabel"])).toHaveValue(/홍길동/);

  const scanResponsePromise = page.waitForResponse(response => response.url().endsWith("/paper-anonymize"));
  await anonymizeSection.getByRole("button", { name: en["paper.anonymizeCheck"], exact: true }).click();
  const scanResponse = await scanResponsePromise;
  expect(scanResponse.ok()).toBe(true);
  const scanBody = await scanResponse.json();
  expect(scanBody.name).toBeNull();
  expect(scanBody.dataBase64).toBeNull();
  expect(scanBody.report).not.toHaveProperty("input");
  expect(scanBody.report).not.toHaveProperty("output");
  expect(scanBody.report.findings.some((finding: { kind: string }) => finding.kind === "role_paragraph")).toBe(true);
  expect(scanBody.report.findings.some((finding: { kind: string }) => finding.kind === "literal")).toBe(true);
  await expect(anonymizeSection.getByRole("heading", { name: en["paper.anonymizeFindings"]({ count: scanBody.report.findings.length }), exact: true })).toBeVisible();

  const copyResponsePromise = page.waitForResponse(response => response.url().endsWith("/paper-anonymize"));
  const copyDownloadPromise = page.waitForEvent("download");
  await anonymizeSection.getByRole("button", { name: en["paper.anonymizeSave"], exact: true }).click();
  const copyResponse = await copyResponsePromise;
  expect(copyResponse.ok()).toBe(true);
  const copyBody = await copyResponse.json();
  expect(copyBody.report.clean).toBe(true);
  expect(copyBody.report.scrubbed.deleted_paragraphs).toBe(7);
  expect(copyBody.name).toBe(copyName);
  const copyBytes = await checkDownload(await copyDownloadPromise, copyName);
  expect(copyBytes).not.toEqual(finalBytes);
  await expect(page.locator(".hwped-title")).toHaveText(finalName);

  inspectResponse = page.waitForResponse(response => response.url().endsWith("/paper-inspect"));
  await inspect.click();
  const afterCopyMapResponse = await inspectResponse;
  expect(afterCopyMapResponse.ok()).toBe(true);
  const afterCopyMap = await afterCopyMapResponse.json();
  expect(afterCopyMap.template_sha256).toBe(finalDocumentMap.template_sha256);
  await expect(page.locator(".hwped-title")).toHaveText(finalName);
});

async function openSeededManuscript(page: Page) {
  await page.goto("/editor");
  await page.getByLabel("fixture", { exact: true }).selectOption("paper-template-demo.hwpx");
  await expect(page.locator(".hwped-title")).toHaveText("paper-template-demo.hwpx");
  await page.getByRole("tab", { name: en["tabs.paper"], exact: true }).click();
  const panel = page.getByRole("region", { name: en["paper.panelAria"], exact: true });
  const buildSection = panel.getByRole("region", { name: en["paper.buildSection"], exact: true });
  const inspectResponse = page.waitForResponse(response => response.url().endsWith("/paper-inspect"));
  await panel.getByRole("button", { name: en["paper.inspect"], exact: true }).click();
  expect((await inspectResponse).ok()).toBe(true);
  await page.getByRole("button", { name: "Load seeded manuscript", exact: true }).click();
  const bodySection = buildSection.getByRole("region", { name: en["paper.bodySection"], exact: true });
  const body = bodySection.getByLabel(en["paper.bodyLabel"], { exact: true });
  const placeCursor = (marker: string) => body.evaluate((element: HTMLTextAreaElement, text: string) => {
    const at = element.value.indexOf(text);
    if (at < 0) throw new Error(`body has no ${text}`);
    element.focus();
    element.setSelectionRange(at, at);
  }, marker);
  return { buildSection, bodySection, body, placeCursor };
}

/** Captions and references are in neither the read envelope nor the outlined SVG, so read the downloaded file as text. */
async function downloadedText(download: Download): Promise<string> {
  const path = test.info().outputPath(finalName), output = test.info().outputPath("built.txt");
  await download.saveAs(path);
  execFileSync(process.env.HWP_EDITOR_BIN || process.env.HWP_CLI || "ahwp", ["convert", path, "-o", output], { stdio: "ignore" });
  return readFile(output, "utf8");
}

test("attaches an image, inserts a captioned figure and its reference, and builds them", async ({ page }) => {
  const { buildSection, bodySection, body, placeCursor } = await openSeededManuscript(page);
  await bodySection.getByLabel(en["paper.imagesLabel"]).setInputFiles({
    name: "flow.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64"),
  });
  await expect(bodySection.getByRole("list", { name: en["paper.imagesAttached"], exact: true })).toContainText("flow.png");

  await placeCursor("정확도는 다음과 같이");
  const figure = bodySection.getByRole("group", { name: en["paper.insertFigure"], exact: true });
  await figure.getByLabel(en["paper.captionLabel"], { exact: true }).fill("제안 방법의 처리 흐름");
  await figure.getByLabel(en["paper.labelIdLabel"], { exact: true }).fill("flow");
  await figure.getByRole("button", { name: en["paper.insertFigure"], exact: true }).click();
  await expect(body).toHaveValue(/!\[제안 방법의 처리 흐름\]\(flow\.png\)\{#fig:flow\}/);
  await placeCursor("정확도는 다음과 같이");
  await bodySection.getByLabel(en["paper.referenceLabel"], { exact: true }).selectOption("fig:flow");
  await bodySection.getByRole("button", { name: en["paper.insertReference"], exact: true }).click();
  await expect(body).toHaveValue(/@fig:flow정확도는/);

  const buildResponse = page.waitForResponse(response => response.url().endsWith("/paper-build"));
  const readResponse = page.waitForResponse(response => response.url().endsWith("/read"));
  // The inspection above already downloaded the paper map.
  const builtDownload = page.waitForEvent("download", download => download.suggestedFilename() === finalName);
  await buildSection.getByRole("button", { name: en["paper.build"], exact: true }).click();
  expect((await buildResponse).ok()).toBe(true);
  await expect(page.locator(".hwped-title")).toHaveText(finalName);
  const envelope = await (await readResponse).json();
  expect(envelope.segments.some((segment: { kind: string }) => segment.kind === "image")).toBe(true);
  const text = await downloadedText(await builtDownload);
  expect(text).toContain("<그림 1>정확도는");
  expect(text).toContain("<그림 1> 제안 방법의 처리 흐름");
  expect(text).toContain("<표 1>은 두 방법의");
  expect(text).toContain("<표 1> 실험 결과");
  expect(text).not.toMatch(/@fig:|@tbl:/);
});

test("loads a bibliography, cites an entry and lists it in the built document", async ({ page }) => {
  const { buildSection, bodySection, body, placeCursor } = await openSeededManuscript(page);
  await bodySection.getByLabel(en["paper.bibliographyLabel"], { exact: true }).setInputFiles({
    name: "references.bib", mimeType: "application/x-bibtex",
    buffer: Buffer.from(`@article{hong2025, author = {홍길동}, title = {문서 서식 자동화의 과제}, journal = {가상정보학회지}, year = {2025}}
@article{kim2026, author = {Kim, Cheol-su}, title = {Template-Driven Formatting}, journal = {Journal of Synthetic Studies}, year = {2026}}
`),
  });
  await bodySection.getByLabel(en["paper.citationSearch"], { exact: true }).fill("kim");
  await expect(bodySection.getByLabel(en["paper.citationLabel"], { exact: true })).toHaveValue("kim2026");
  await placeCursor("정확도는 다음과 같이");
  await bodySection.getByRole("button", { name: en["paper.insertCitation"], exact: true }).click();
  await expect(body).toHaveValue(/\[@kim2026\]정확도는/);

  const buildResponse = page.waitForResponse(response => response.url().endsWith("/paper-build"));
  const builtDownload = page.waitForEvent("download", download => download.suggestedFilename() === finalName);
  await buildSection.getByRole("button", { name: en["paper.build"], exact: true }).click();
  expect((await buildResponse).ok()).toBe(true);
  const text = await downloadedText(await builtDownload);
  expect(text).toContain("[1]정확도는");
  expect(text).toMatch(/^\[1\] Kim.*Template-Driven Formatting/m);
  expect(text).not.toContain("@kim2026");
});

test("inserts an equation, previews it and builds it with its number", async ({ page }) => {
  const { buildSection, bodySection, body, placeCursor } = await openSeededManuscript(page);
  const equation = bodySection.getByRole("group", { name: en["paper.insertEquation"], exact: true });
  await equation.getByLabel(en["paper.equationLabel"], { exact: true }).fill("A = \\frac{c}{n}");
  await equation.getByRole("button", { name: en["paper.equationPreview"], exact: true }).click();
  const preview = equation.getByRole("img", { name: en["paper.equationPreviewAlt"]({ page: 1 }), exact: true });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

  await placeCursor("정확도는 다음과 같이");
  await equation.getByLabel(en["paper.labelIdLabel"], { exact: true }).fill("accuracy");
  await equation.getByRole("button", { name: en["paper.insertEquation"], exact: true }).click();
  await expect(body).toHaveValue(/\$\$A = \\frac\{c\}\{n\}\$\$ \{#eq:accuracy\}/);
  await placeCursor("정확도는 다음과 같이");
  await bodySection.getByLabel(en["paper.referenceLabel"], { exact: true }).selectOption("eq:accuracy");
  await bodySection.getByRole("button", { name: en["paper.insertReference"], exact: true }).click();
  await expect(buildSection.getByText(en["paper.mathOn"], { exact: true })).toBeVisible();

  const buildResponse = page.waitForResponse(response => response.url().endsWith("/paper-build"));
  const readResponse = page.waitForResponse(response => response.url().endsWith("/read"));
  const builtDownload = page.waitForEvent("download", download => download.suggestedFilename() === finalName);
  await buildSection.getByRole("button", { name: en["paper.build"], exact: true }).click();
  expect((await buildResponse).ok()).toBe(true);
  // An equation object reads as its HWP script.
  expect((await (await readResponse).json()).markdown).toContain("$A = {c} over {n}$ (1)");
  expect(await downloadedText(await builtDownload)).not.toMatch(/@eq:|\$\$/);
});

test("lints the camera-ready paper and its blind-review copy clean against a venue profile", async ({ page }) => {
  const { buildSection } = await openSeededManuscript(page);
  const panel = page.getByRole("region", { name: en["paper.panelAria"], exact: true });
  const lintPanel = page.getByRole("region", { name: en["lint.panelAria"], exact: true });
  const lint = async (variant: "review" | "final") => {
    await page.getByRole("tab", { name: en["tabs.lint"], exact: true }).click();
    await lintPanel.getByLabel(en["lint.venue"], { exact: true }).selectOption({ label: "playground-demo" });
    await lintPanel.getByLabel(en["lint.variant"], { exact: true }).selectOption(variant);
    const response = page.waitForResponse(candidate => candidate.url().endsWith("/lint"));
    await lintPanel.getByRole("button", { name: en["lint.run"], exact: true }).click();
    expect((await response).ok()).toBe(true);
  };

  const finalDownload = page.waitForEvent("download", download => download.suggestedFilename() === finalName);
  await buildSection.getByRole("button", { name: en["paper.build"], exact: true }).click();
  expect((await finalDownload).suggestedFilename()).toBe(finalName);
  await expect(page.locator(".hwped-title")).toHaveText(finalName);
  await lint("final");
  await expect(lintPanel.getByText(en["lint.clean"], { exact: true })).toBeVisible();

  await page.getByRole("tab", { name: en["tabs.paper"], exact: true }).click();
  const inspectResponse = page.waitForResponse(response => response.url().endsWith("/paper-inspect"));
  await panel.getByRole("button", { name: en["paper.inspect"], exact: true }).click();
  expect((await inspectResponse).ok()).toBe(true);
  const anonymizeSection = panel.getByRole("region", { name: en["paper.anonymizeSection"], exact: true });
  await anonymizeSection.getByRole("button", { name: en["paper.anonymizeFillNames"], exact: true }).click();
  const copyDownload = page.waitForEvent("download", download => download.suggestedFilename() === copyName);
  await anonymizeSection.getByRole("button", { name: en["paper.anonymizeSave"], exact: true }).click();
  const copyPath = test.info().outputPath(copyName);
  await (await copyDownload).saveAs(copyPath);

  await page.getByLabel("Document (.hwp, .hwpx):").setInputFiles(copyPath);
  await expect(page.locator(".hwped-title")).toHaveText(copyName);
  // The same copy is not camera-ready: the authors are gone.
  await lint("final");
  await expect(lintPanel.getByText("paper/required-block").first()).toBeVisible();
  await lint("review");
  await expect(lintPanel.getByText(en["lint.clean"], { exact: true })).toBeVisible();
});

test("keeps the open document, its edits and the paper options until the next fixture is read", async ({ page }) => {
  // Routed from the start, so the browser cache never answers a later read.
  await page.route("**/fixtures/**", route => route.continue());
  await page.goto("/editor");
  const fixture = page.getByLabel("fixture", { exact: true });
  const title = page.locator(".hwped-title");
  await fixture.selectOption("paper-template-demo.hwpx");
  await expect(title).toHaveText("paper-template-demo.hwpx");
  const pageView = page.getByRole("button", { name: en["page.label"]({ page: 1 }), exact: true });
  await expect(pageView).toBeVisible({ timeout: 30_000 });
  const box = await pageView.boundingBox();
  if (box === null) throw new Error("page has no box");
  await pageView.click({ position: { x: box.width / 2, y: 20 } });
  await page.getByLabel(en["segment.replaceLabel"], { exact: true }).fill("Edited");
  await page.getByRole("button", { name: en["segment.replaceSubmit"], exact: true }).click();
  const pending = page.getByLabel(en["toolbar.pendingEdits"]({ count: 1 }), { exact: true });
  await expect(pending).toBeVisible();
  await page.getByRole("tab", { name: en["tabs.paper"], exact: true }).click();
  const panel = page.getByRole("region", { name: en["paper.panelAria"], exact: true });
  await panel.getByRole("button", { name: en["paper.inspect"], exact: true }).click();
  await page.getByRole("button", { name: "Load seeded manuscript", exact: true }).click();
  const build = panel.getByRole("button", { name: en["paper.build"], exact: true });
  await expect(build).toBeEnabled();
  const variant = panel.getByLabel(en["paper.variantLabel"], { exact: true });
  await variant.selectOption("review");

  const hold = async (status?: number): Promise<() => void> => {
    let release!: () => void;
    const held = new Promise<void>(done => { release = done; });
    await page.route("**/fixtures/template-demo.hwpx", async route => {
      await held;
      await (status === undefined ? route.continue() : route.fulfill({ status }));
    }, { times: 1 });
    return release;
  };
  const fail = await hold(404);
  await fixture.selectOption("template-demo.hwpx");
  await expect(pending).toBeVisible();
  // A paper built while the fixture is read is reported, but neither opened nor downloaded.
  let downloads = 0;
  page.on("download", () => { downloads += 1; });
  await build.click();
  await expect(panel.getByRole("heading", { name: en["paper.buildReport"], exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(fixture).toHaveValue("template-demo.hwpx");
  expect(downloads).toBe(0);
  fail();
  await expect(page.getByText(/fixture fetch failed: 404/)).toBeVisible();
  await expect(pending).toBeVisible();
  await expect(title).toHaveText("paper-template-demo.hwpx");
  await expect(variant).toHaveValue("review");
  await expect(build).toBeEnabled();

  // A slow fixture never opens once another choice was made, a refused file included.
  for (const [choose, opened] of [
    [() => fixture.selectOption("styles-demo.hwpx"), "styles-demo.hwpx"],
    [() => page.getByLabel("Document (.hwp, .hwpx):").setInputFiles({ name: "big.hwpx", mimeType: "", buffer: Buffer.alloc(49 * 1024 * 1024 + 1) }), "official-demo.hwpx"],
  ] as const) {
    await fixture.selectOption("official-demo.hwpx");
    await expect(title).toHaveText("official-demo.hwpx");
    const release = await hold();
    await fixture.selectOption("template-demo.hwpx");
    await choose();
    await expect(title).toHaveText(opened);
    const arrived = page.waitForResponse("**/fixtures/template-demo.hwpx");
    let reads = 0;
    const count = (request: { url(): string }): void => { if (request.url().endsWith("/read")) reads += 1; };
    page.on("request", count);
    release();
    await (await arrived).finished();
    await page.evaluate(() => new Promise(done => setTimeout(done, 500)));
    page.off("request", count);
    expect(reads).toBe(0);
    await expect(title).toHaveText(opened);
  }
  await expect(page.getByText(/larger than 49 MiB/)).toBeVisible();
});
