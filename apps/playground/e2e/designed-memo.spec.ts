import { expect, test, type Page } from "@playwright/test";
import { en } from "@hwp-editor/react";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const show = (page: Page, part: string) => field(page, en["memo.part"]).selectOption(part);

async function open(page: Page) {
  // Start with no file so a read after review can only be a hand-over.
  await page.route("**/fixtures/manifest.json", route => route.fulfill({ json: { fixtures: [] } }));
  const fixtures = page.waitForResponse(response => response.url().endsWith("/fixtures/manifest.json"));
  await page.goto("/editor");
  await fixtures;
  const trigger = button(page, en["toolbar.newDocument"]);
  await trigger.click();
  return trigger;
}

async function practice(page: Page) {
  const trigger = await open(page);
  await button(page, en["memo.entry"]).click();
  await expect(button(page, en["memo.blank"])).toBeFocused();
  await button(page, en["memo.practice"]).click();
  return trigger;
}

async function waitForPreview(page: Page) {
  const status = page.locator(".hwped-memo-status");
  await expect(status).toHaveAttribute("data-status", /^(check|ready)$/, { timeout: 20_000 });
  return status;
}

async function reviewed(page: Page) {
  const status = await waitForPreview(page);
  if (await status.getAttribute("data-status") === "check") await field(page, en["memo.ack"]).check();
  await expect(button(page, en["memo.createExample"])).toBeEnabled();
}

async function trackReads(page: Page) {
  // Hash the File on the actual read request. Chromium can omit file bodies
  // from DevTools network events. Do not reconstruct a file from the spec.
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    const reads: string[] = [];
    Object.assign(window, { memoReads: reads });
    window.fetch = async (input, init) => {
      if (String(input).endsWith("/read") && init?.body instanceof FormData) {
        const file = init.body.get("file");
        if (file instanceof File) {
          const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
          reads.push(Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join(""));
        }
      }
      return fetch(input, init);
    };
  });
  return () => page.evaluate((): string[] => Reflect.get(window, "memoReads"));
}

test("only the newer memo reaches the editor when renders finish out of order", async ({ page }) => {
  const reads = await trackReads(page);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const hashes: string[] = [];
  await page.route("**/api/hwp-editor/render", async route => {
    if (hashes.length === 2) return route.continue();
    const response = await route.fetch();
    const report = (await response.json()).diagnostics?.report;
    if (report) {
      hashes.push(report.input.sha256);
      if (hashes.length === 1) await wait;
    }
    await route.fulfill({ response });
  });
  await practice(page);
  try {
    await expect.poll(() => hashes.length, { timeout: 20_000 }).toBe(1);
    await show(page, "budget");
    const quantity = field(page, en["memo.quantity"]);
    await expect(quantity).toHaveValue("60");
    await quantity.fill("55");
    await expect(page.getByText("4,400", { exact: true })).toBeVisible();
    await reviewed(page);
    expect(hashes).toHaveLength(2);
    expect(hashes[0]).not.toBe(hashes[1]);
    const late = page.waitForResponse(response => response.url().endsWith("/render"));
    release();
    await (await late).finished();
  } finally {
    release();
  }
  const read = page.waitForResponse(response => response.url().endsWith("/read"));
  await button(page, en["memo.createExample"]).click();
  const result = await (await read).json();
  expect(result.markdown.match(/5,900/g)).toHaveLength(2);
  expect(result.markdown).toContain("4,400");
  expect(result.markdown).toContain("태블릿 60대");
  expect(result.markdown).not.toContain("6,300");
  await expect(page.locator(".hwped-title")).toHaveText("memo.hwpx");
  expect(await reads()).toEqual([hashes[1]]);
});

test("keyboard cancellation preserves a pending edit and the source undo history", async ({ page }) => {
  const reads = await trackReads(page);
  await page.route("**/fixtures/manifest.json", route => route.fulfill({ json: { fixtures: ["table-demo.hwpx"] } }));
  await page.goto("/editor");
  await expect(page.locator(".hwped-title")).toHaveText("table-demo.hwpx");
  await page.getByRole("tab", { name: en["tabs.document"], exact: true }).click();
  const queue = async (value: string) => {
    await field(page, en["document.metaTitle"]).fill(value);
    await button(page, en["document.setMeta"]).first().click();
  };
  await queue("수업 일정");
  const original = (await reads()).at(-1);
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  await button(page, en["toolbar.applyWithCount"]({ count: 1 })).click();
  const revert = button(page, en["toolbar.revert"]);
  await expect(revert).toBeEnabled();
  await queue("실습 계획");
  const before = await reads();
  expect(before.at(-1)).not.toBe(original);
  const trigger = button(page, en["toolbar.newDocument"]);
  await trigger.press("Enter");
  await expect(button(page, en["memo.entry"])).toBeEnabled();
  await button(page, en["memo.entry"]).press("Enter");
  await button(page, en["memo.practice"]).press("Enter");
  await expect(page.getByText(en["error.pendingReplacement"])).toBeVisible();
  await expect(button(page, en["memo.createExample"])).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(field(page, en["toolbar.pendingEdits"]({ count: 1 }))).toBeVisible();
  expect(await reads()).toEqual(before);
  await button(page, en["toolbar.clearPending"]).click();
  await revert.click();
  await expect(revert).toBeDisabled();
  expect((await reads()).at(-1)).toBe(original);
});

test("selects a native budget cell, corrects an error, switches themes and cancels", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const trigger = await practice(page);
  await reviewed(page);
  const rail = page.getByRole("navigation", { name: en["memo.nav"] });
  await expect(rail).toBeVisible();
  await button(page, en["memo.nextPage"]).click();
  const paper = page.locator(".hwped-memo-paper");
  await expect(paper.locator("img")).toHaveAttribute("alt", en["page.label"]({ page: 2 }));
  // Only editable cells are buttons. The first cost row starts with label and quantity.
  await paper.getByRole("button", { name: en["memo.budget"], exact: true }).nth(1).click();
  const quantity = field(page, en["memo.quantity"]);
  await expect(quantity).toBeFocused();
  await quantity.fill("55");
  await waitForPreview(page);
  await expect(page.getByText("5,900", { exact: true })).toBeVisible();
  await expect(quantity).toBeFocused();
  await quantity.press("Control+z");
  await expect(quantity).toHaveValue("60");
  await expect(page.getByText("6,300", { exact: true })).toBeVisible();
  await quantity.press("ControlOrMeta+a");
  await quantity.press("Backspace");
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  await expect(button(page, en["memo.createExample"])).toBeDisabled();
  await quantity.press("0");
  await expect(page.getByText("1,500", { exact: true })).toBeVisible();
  await quantity.press("ControlOrMeta+a");
  await quantity.pressSequentially("55");
  await quantity.press("ArrowLeft");
  await page.setViewportSize({ width: 1040, height: 1024 });
  await waitForPreview(page);
  await expect(rail).toBeHidden();
  await expect(paper).toBeVisible();
  await expect(quantity).toBeFocused();
  expect(await quantity.evaluate(el => (el as HTMLInputElement).selectionStart)).toBe(1);
  await button(page, en["memo.linked"]).click();
  await expect(page.getByText("5,900", { exact: true })).toBeVisible();
  await button(page, en["memo.return"]).click();
  await expect(quantity).toBeFocused();
  expect(await quantity.evaluate(el => (el as HTMLInputElement).selectionStart)).toBe(1);
  await show(page, "tasks");
  await button(page, en["memo.down"]).click();
  await expect(field(page, en["memo.row"]).locator("option").first()).toContainText("교사 연수");
  await field(page, en["memo.format"]).selectOption("hwp");
  await expect(page.getByText(en["memo.hwp"])).toBeVisible();
  await expect(button(page, en["memo.createExample"])).toBeDisabled();
  await field(page, en["memo.format"]).selectOption("hwpx");
  await page.getByRole("tab", { name: en["memo.theme"], exact: true }).click();
  const compose = page.waitForRequest(request => request.url().endsWith("/compose") &&
    request.postDataJSON().spec.document.styles.Heading.color === "#005B57");
  await button(page, en["memo.teal"]).click();
  const blocks = (await compose).postDataJSON().spec.document.sections[0].blocks;
  const content = JSON.stringify(blocks);
  expect(content.match(/5,900/g)).toHaveLength(2);
  expect(content).toMatch(/교사 연수.*수업 설계/);
  await reviewed(page);
  await button(page, en["compose.cancel"]).click();
  await expect(trigger).toBeFocused();
});

test("retains composing text and keyboard focus on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = await practice(page);
  await reviewed(page);
  const title = page.getByRole("textbox", { name: en["memo.title"], exact: true });
  await title.focus();
  await title.dispatchEvent("compositionstart", { data: "한" });
  await title.fill("한글 연습");
  await title.press("Escape");
  await expect(title).toBeFocused();
  await expect(button(page, en["memo.createExample"])).toBeDisabled();
  await title.dispatchEvent("compositionend", { data: "한글" });
  await reviewed(page);
  await button(page, en["memo.preview"]).click();
  await expect(page.locator(".hwped-memo-paper img")).toBeVisible();
  await button(page, en["memo.input"]).click();
  await expect(title).toHaveValue("한글 연습");
  await title.press("Escape");
  await expect(field(page, en["memo.part"])).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("a host without diagnostics retains quick compose and explains the disabled memo", async ({ page }) => {
  await page.route("**/api/hwp-editor/capabilities", route => route.fulfill({
    json: { version: "2.6.0", editable: true, formats: ["hwpx"], templateMethods: ["lint", "listTemplates", "create"] },
  }));
  await open(page);
  // Wait for the panel to consume the capabilities. The memo is also disabled during loading.
  await expect(page.getByRole("combobox", { name: en["templates.embeddedPicker"], exact: true })).toBeEnabled();
  await expect(button(page, en["memo.entry"])).toBeDisabled();
  await expect(page.getByText(en["memo.requirements"])).toBeVisible();
  await expect(button(page, en["compose.submit"])).toBeEnabled();
});
