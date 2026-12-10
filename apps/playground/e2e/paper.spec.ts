import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { en } from "@hwp-editor/react";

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
  expect((await finalDownload).suggestedFilename()).toBe("paper-template-demo-final.hwp");
  await expect(page.locator(".hwped-title")).toHaveText("paper-template-demo-final.hwp");
  await expect(page.getByLabel("fixture", { exact: true })).toHaveValue("");
  await expect(buildSection.getByRole("heading", { name: en["paper.buildReport"], exact: true })).toBeVisible();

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
  expect((await reviewDownload).suggestedFilename()).toBe("paper-template-demo-review.hwp");
  await expect(page.locator(".hwped-title")).toHaveText("paper-template-demo-review.hwp");
  await expect(buildSection.getByRole("heading", { name: en["paper.buildReport"], exact: true })).toBeVisible();
  await expect(buildSection.getByRole("list").getByText("authors", { exact: true })).toBeVisible();
});
