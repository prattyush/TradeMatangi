import { test, expect, type Page } from "@playwright/test";

// Chart Structures (Broad and Fine) on the website: every chart has the Indicators and Draw tools, and a drawing is saved against its instrument.
const requests = (page: Page, path: string) => page.evaluate((p) => (window as any).requests.filter((r: any) => r.path === p), path);
const savedDrawings = async (page: Page) => (await requests(page, "/api/desktop/v1/drawings")).filter((r: any) => r.method === "POST");

test("Broad: a structure's chart has the drawing tools and saves a drawing against the underlying", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/phase22/chart-structures.html", { waitUntil: "domcontentloaded" });
  await page.getByText("NIFTY").first().click(); // the structure's card opens its chart
  await expect(page.getByTitle("Drawing tools")).toHaveCount(1);
  await expect(page.getByTitle("Indicators")).toHaveCount(1);
  await page.getByTitle("Drawing tools").click();
  await page.getByRole("menuitem").filter({ hasText: "Horizontal Line" }).click();
  await page.waitForTimeout(300); // a click within 150 ms of choosing the tool is ignored
  const tool = (await page.getByTitle("Drawing tools").boundingBox())!;
  await page.mouse.click(tool.x + 200, tool.y + 200);
  await expect.poll(async () => (await savedDrawings(page)).length).toBe(1);
  expect((await savedDrawings(page))[0].body.instrument).toMatchObject({ symbol: "NIFTY" });
  expect(errors).toEqual([]);
});

test("Fine > Builder: the equity chart and the CE and PE charts have the drawing tools; drawings follow the contract", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/phase22/chart-structures.html", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Fine", exact: true }).click();
  await page.locator('input[type="date"]').fill("2026-10-16");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByTitle("Drawing tools")).toHaveCount(1);
  await page.getByTitle("Drawing tools").click();
  await page.getByRole("menuitem").filter({ hasText: "Horizontal Line" }).click();
  await page.waitForTimeout(300);
  const tool = (await page.getByTitle("Drawing tools").boundingBox())!;
  await page.mouse.click(tool.x + 200, tool.y + 200);
  await expect.poll(async () => (await savedDrawings(page)).length).toBe(1);
  expect((await savedDrawings(page))[0].body.instrument).toMatchObject({ symbol: "NIFTY" });

  // Options: the underlying, CE and PE charts each have the tools; a CE drawing is saved against the CE contract (with its expiry).
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.locator('input[type="date"]').fill("2026-10-16");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByTitle("Drawing tools")).toHaveCount(3);
  await page.getByTitle("Drawing tools").nth(1).click();
  await page.getByRole("menuitem").filter({ hasText: "Horizontal Line" }).click();
  await page.waitForTimeout(300);
  const ce = (await page.getByTitle("Drawing tools").nth(1).boundingBox())!;
  await page.mouse.click(ce.x + 60, ce.y + 120);
  await expect.poll(async () => (await savedDrawings(page)).length).toBe(2);
  expect((await savedDrawings(page))[1].body.instrument).toMatchObject({ kind: "option", underlying: "NIFTY", right: "CE", expiry: "2026-10-20" });
  expect(errors).toEqual([]);
});
