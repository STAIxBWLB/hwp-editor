import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import { validateCatalog } from "@hwp-editor/core";
import { en } from "@hwp-editor/react";

const catalog = validateCatalog(createRequire(import.meta.url)("@hwp-editor/core/catalog/manifest.json"));
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, name: string) => page.locator(".hwped-picker-list button").filter({
  has: page.getByText(name, { exact: true }),
});
const search = (page: Page) => page.getByRole("searchbox", { name: en["catalog.search"] });

async function open(page: Page) {
  await page.route("**/fixtures/manifest.json", route => route.fulfill({ json: { fixtures: [] } }));
  await page.goto("/editor");
  await button(page, en["toolbar.newDocument"]).click();
  await button(page, en["catalog.entry"]).click();
  await expect(search(page)).toBeFocused();
}

// Eight source pages have uncleared illustrations. Keep the source numbers
// for the remaining 11 pages. News and report have no preview.
const designPages: Record<string, number[]> = {
  plan: [2, 3, 4, 5, 6], research: [1, 2], memo: [1, 2], report: [],
  guide: [2], letter: [1], news: [],
};

test("browses 11 preview pages and two empty states while leaving the document untouched", async ({ page }) => {
  const unexpected: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/read") || (url.protocol.startsWith("http") && url.hostname !== "localhost")) {
      unexpected.push(url.pathname);
    }
  });
  await page.setViewportSize({ width: 1440, height: 1024 });
  await open(page);
  const list = page.locator(".hwped-picker-list button");
  await expect(list.locator("strong")).toHaveText(catalog.entries.map(e => e.name));
  await expect(row(page, "회의록")).toHaveAttribute("aria-pressed", "true");
  const preview = page.locator(".hwped-picker-paper img");
  await expect(preview).toBeVisible();
  const groups = page.locator(".hwped-picker-groups button");
  for (const [index, group] of catalog.groups.entries()) {
    await groups.nth(index + 1).click();
    await expect(list.locator("strong")).toHaveText(catalog.entries.filter(e => e.groupId === group.id).map(e => e.name));
    await expect(list.first()).toHaveAttribute("aria-pressed", "true");
  }
  await search(page).fill("m.o.u");
  await expect(row(page, "업무협약서 초안")).toBeVisible();
  await search(page).fill("아무결과도없음");
  await expect(list).toHaveCount(0);
  await expect(button(page, en["catalog.sample"])).toHaveCount(0);
  await expect(button(page, en["memo.blank"])).toHaveCount(0);
  await button(page, en["catalog.reset"]).click();
  let loaded = 0;
  for (const entry of catalog.entries.filter(e => e.variant === "designed")) {
    await row(page, entry.name).click();
    await expect(button(page, en["catalog.blank"])).toHaveCount(0);
    if (entry.id !== "memo") await expect(button(page, en["memo.blank"])).toBeDisabled();
    const pages = designPages[entry.id]!;
    if (!pages.length) {
      await expect(page.getByText(en["catalog.noPreview"])).toBeVisible();
      await expect(page.locator(".hwped-picker-detail img, .hwped-picker-pager, .hwped-picker-zoom")).toHaveCount(0);
      continue;
    }
    for (const [index, number] of pages.entries()) {
      if (index > 0) await button(page, en["memo.nextPage"]).click();
      await expect(page.locator(".hwped-picker-pager span")).toHaveText("A4 · " + number + "/" + entry.pageCount);
      await expect(preview).toHaveAttribute("alt", entry.exampleTitle + " · " + number);
      await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(500);
      loaded++;
    }
    if (pages.length > 1) {
      const next = button(page, en["memo.nextPage"]);
      await expect(next).toBeFocused();
      await expect(next).toBeDisabled();
    } else {
      await expect(button(page, en["memo.nextPage"])).toHaveCount(0);
    }
  }
  expect(loaded).toBe(11);
  await search(page).press("Escape");
  await expect(button(page, en["catalog.entry"])).toBeFocused();
  expect(unexpected).toEqual([]);
});

async function expectNoOverflow(page: Page) {
  const overflow = await page.locator(".hwped-root").evaluate(root => {
    const doc = document.scrollingElement!;
    return { document: doc.scrollWidth - doc.clientWidth, editor: root.scrollWidth - root.clientWidth };
  });
  expect(overflow.document).toBeLessThanOrEqual(1);
  expect(overflow.editor).toBeLessThanOrEqual(1);
}

test("keeps the editor and picker geometry at 800 and 1280px", async ({ page }) => {
  await open(page);
  const boxes = () => page.locator(".hwped-toolbar, .hwped-canvas, .hwped-side, .hwped-picker")
    .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  await page.locator(".hwped-picker").evaluate(async el => {
    await document.fonts.ready;
    await Promise.all(el.getAnimations().map(animation => animation.finished));
  });
  for (const width of [800, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const current = await boxes();
    expect(current).toHaveLength(4);
    // Replay b9972fd in the same browser so native input and font metrics match.
    // [class] gives the original header rules precedence over the CSS module.
    const base = await page.addStyleTag({ content: `
      body > main[class] { height: 100vh; margin: 0; }
      body > main[class] > header { flex-wrap: nowrap; gap: 12px; }
      body > main[class] > header > * { flex: 0 1 auto; min-width: auto; }
      body > main[class] > header :is(input, select) { max-width: none; }
      .hwped-toolbar { flex-wrap: nowrap; }
      .hwped-main { flex-direction: row; }
      .hwped-canvas { flex: 1 1 auto; }
      .hwped-side { flex: 0 0 300px; }
    ` });
    expect(current).toEqual(await boxes());
    await base.evaluate(el => { el.parentNode!.removeChild(el); });
  }
});

test("keeps the file inputs and toolbar actions visible and keyboard accessible at 320px", async ({ page }) => {
  await page.goto("/editor");
  await page.getByLabel("fixture").selectOption("table-demo.hwpx");
  const sheet = button(page, en["page.label"]({ page: 1 }));
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  const box = await sheet.boundingBox();
  if (!box) throw new Error("The first page has no bounding box");
  await sheet.click({ position: { x: box.width / 2, y: 20 } });
  await page.getByLabel(en["segment.replaceLabel"], { exact: true }).fill("새 제목");
  await button(page, en["segment.replaceSubmit"]).click();

  await page.setViewportSize({ width: 320, height: 640 });
  const manuscript = page.getByLabel("Manuscript (.md):", { exact: true });
  const undo = button(page, en["toolbar.revert"]);
  const apply = button(page, en["toolbar.applyWithCount"]({ count: 1 }));
  const create = button(page, en["toolbar.newDocument"]);
  for (const control of [page.getByLabel("Document (.hwp, .hwpx):", { exact: true }), manuscript, undo, apply, create]) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await manuscript.press("Tab");
  await expect(apply).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(create).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(apply).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(undo).toBeEnabled({ timeout: 30_000 });
  await manuscript.press("Tab");
  await expect(undo).toBeFocused();
  await expect(undo).toBeInViewport({ ratio: 1 });
  await expectNoOverflow(page);
});

test("keeps the primary action and page accessible at desktop, tablet and phone widths", async ({ page }) => {
  await open(page);
  for (const width of [1280, 800, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    const dialog = page.getByRole("dialog", { name: en["catalog.picker"] });
    await expectNoOverflow(page);
    await expect(button(page, en["memo.blank"])).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    // The preview is always open on wider screens, so there is no toggle to focus.
    if (width < 650) await button(page, en["catalog.zoom"]).focus();
    else await search(page).focus();
    await expectNoOverflow(page);
    await expect(button(page, en["memo.blank"])).toBeInViewport({ ratio: 1 });
    if (width < 650) await button(page, en["catalog.zoom"]).click();
    await expect(page.locator(".hwped-picker-paper img")).toBeInViewport();
    if (width < 650) await button(page, en["catalog.back"]).click();
    await expectNoOverflow(page);
    await expect(button(page, en["memo.blank"])).toBeInViewport({ ratio: 1 });
  }
  await search(page).fill("소식지");
  await expect(page.getByText(en["catalog.noPreview"])).toBeVisible();
  await expect(button(page, en["catalog.zoom"])).toHaveCount(0);
  await search(page).fill("품의");
  await search(page).press("ArrowDown");
  await expect(page.locator(".hwped-picker-list [aria-pressed=true]")).toBeFocused();
  await button(page, en["memo.blank"]).press("Enter");
  await expect(page.getByRole("textbox", { name: "제목", exact: true })).toHaveValue("");
  await expect(button(page, en["memo.create"])).toBeDisabled();
});

test("resumes Korean input from a phone preview and cancels by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await search(page).press("ArrowDown");
  await expect(row(page, "회의록")).toBeFocused();
  await button(page, en["memo.practice"]).press("Enter");
  const due = page.getByRole("textbox", { name: "Row 1 · 기한" });
  await due.focus();
  await due.dispatchEvent("compositionstart");
  await due.fill("8월 19일");
  await due.press("Escape");
  await expect(due).toBeFocused();
  await expect(button(page, en["memo.createExample"])).toBeDisabled();
  await due.dispatchEvent("compositionend");
  await button(page, en["memo.preview"]).press("Enter");
  await expect(page.locator(".hwped-memo-paper img")).toBeInViewport({ timeout: 20_000 });
  await button(page, en["memo.input"]).press("Enter");
  await expect(due).toBeFocused();
  await due.press("Escape");
  await expect(search(page)).toBeFocused();
  await search(page).press("Escape");
  await expect(due).toBeFocused();
  await expect(due).toHaveValue("8월 19일");
  await button(page, en["compose.cancel"]).press("Enter");
  await expect(button(page, en["toolbar.newDocument"])).toBeFocused();
});

test("keeps the deadline and amount independent, then opens only the reviewed purchase", async ({ page }) => {
  await open(page);
  await button(page, en["memo.practice"]).click();
  const due = page.getByRole("textbox", { name: "Row 1 · 기한" });
  await due.fill("8월 19일");
  await due.press("ArrowLeft");
  await button(page, en["catalog.choose"]).click();
  await row(page, "물품 구매품의서").click();
  await button(page, en["memo.practice"]).click();
  const amount = page.getByRole("textbox", { name: "Row 1 · 금액(원)" });
  await amount.fill("215,900");
  await button(page, en["catalog.choose"]).click();
  await row(page, "회의록").click();
  await button(page, en["catalog.continue"]).click();
  await expect(due).toBeFocused();
  await expect(due).toHaveValue("8월 19일");
  expect(await due.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(5);
  await due.press("Control+z");
  await expect(due).toHaveValue("3. 12.");
  await button(page, en["catalog.choose"]).click();
  await row(page, "물품 구매품의서").click();
  await button(page, en["catalog.continue"]).click();
  await expect(amount).toHaveValue("215,900");
  const status = page.locator(".hwped-catalog-session:not([hidden]) .hwped-memo-status");
  await expect(status).toHaveAttribute("data-status", /^(ready|check)$/, { timeout: 20_000 });
  if (await status.getAttribute("data-status") === "check") await page.getByRole("checkbox", { name: en["memo.ack"] }).check();
  const read = page.waitForResponse(response => response.url().endsWith("/read"));
  await button(page, en["memo.createExample"]).click();
  const { markdown } = await (await read).json();
  expect(markdown).toContain("215,900");
  expect(markdown).not.toContain("8월 19일");
  expect(markdown).not.toContain("{{");
  await expect(page.locator(".hwped-title")).toHaveText("purchase-edited.hwpx");
});

// Chromium can suppress a burst of downloads on a single page. Give each
// group of four pairs a fresh page and repeat the edit before downloading.
const pairs = catalog.entries.filter(item => item.assets);
for (let offset = 0; offset < pairs.length; offset += 4) {
  const group = pairs.slice(offset, offset + 4);
  test("downloads unchanged pairs after editing from " + group[0].id, async ({ page }) => {
    await verifyDownloads(page, group);
  });
}

async function verifyDownloads(page: Page, entries: typeof pairs) {
  await open(page);
  await button(page, en["memo.practice"]).click();
  await page.getByRole("textbox", { name: "제목", exact: true }).fill("변경한 제목");
  await button(page, en["catalog.choose"]).click();
  const names = new Set<string>();
  for (const entry of entries) {
    await row(page, entry.name).click();
    for (const role of ["blank", "sample"] as const) {
      const event = page.waitForEvent("download", { timeout: 10_000 });
      await button(page, en[role === "sample" ? "catalog.sample" : "catalog.blank"]).click();
      const download = await event;
      const name = download.suggestedFilename();
      expect(name).toBe(entry.id + "-" + role + ".hwpx");
      names.add(name);
      const data = await readFile((await download.path())!);
      expect(createHash("sha256").update(data).digest("hex")).toBe(entry.assets![role].sha256);
    }
  }
  expect(names.size).toBe(entries.length * 2);
}
