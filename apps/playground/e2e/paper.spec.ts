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
  await expect(panel.getByRole("heading")).toHaveCount(3);
});
