import { test, expect } from "@playwright/test";

// The Playbook's Quiver on the website (Phase 28 Sprint 44): a card per strategy with readiness, sparkline, drift and practice recency.
function watch(page: any) {
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  page.on("console", (m: any) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  return errors;
}

test("the Quiver shows a card per strategy, Ready first, with what each still needs", async ({ page }) => {
  const errors = watch(page);
  await page.goto("/tests/phase22/playbook.html", { waitUntil: "domcontentloaded" });
  const cards = page.getByTestId("pb-card");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText("Opening range");
  await expect(cards.nth(0)).toContainText("Ready");
  await expect(cards.nth(0)).toContainText("Practised yesterday");
  await expect(cards.nth(0).getByRole("img", { name: /24 of 20 examples, 3 of 3 failed examples/ })).toBeVisible();
  await expect(cards.nth(0).getByLabel(/better than the 10 before/)).toBeVisible();
  await expect(cards.nth(1)).toContainText("Developing");
  await expect(cards.nth(1)).toContainText("6 more examples, 1 more failed");
  await expect(cards.nth(1)).toContainText("Practised 15 days ago");
  await expect(cards.nth(2)).toContainText("Never practised");
  await expect(cards.nth(2)).toContainText("No measured trades yet");
  const strip = page.getByTestId("pb-strip");
  await expect(strip).toContainText("Ready");
  await expect(strip).toContainText("Weakest: -0.62R average over 7 measured trades");
  expect(errors).toEqual([]);
});

test("sorting by last practised reorders the cards and is remembered", async ({ page }) => {
  await page.goto("/tests/phase22/playbook.html", { waitUntil: "domcontentloaded" });
  await page.getByLabel("Sort").selectOption("practiced");
  await expect(page.getByTestId("pb-card").nth(0)).toContainText("Opening range");
  await expect(page.getByTestId("pb-card").nth(2)).toContainText("Pullback to VWAP");
  await page.reload();
  await expect(page.getByLabel("Sort")).toHaveValue("practiced");
});

test("add a strategy from the list, then remove it again", async ({ page }) => {
  await page.goto("/tests/phase22/playbook.html", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Add strategy" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a strategy to the Playbook" });
  // The strategy closest to Ready is listed first.
  await expect(dialog.getByRole("listitem").nth(0)).toContainText("Gap fill");
  await dialog.getByRole("button", { name: "Add Gap Gap fill" }).click();
  await expect(page.getByTestId("pb-card")).toHaveCount(4);
  expect(await page.evaluate(() => (window as any).writes)).toEqual([["add", { category: "Gap", strategy: "Gap fill" }]]);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove Gap · Gap fill from the Playbook" }).click();
  await expect(page.getByTestId("pb-card")).toHaveCount(3);
  expect((await page.evaluate(() => (window as any).writes)).pop()).toEqual(["remove", "Gap fill"]);
});

test("an empty Playbook explains how a strategy becomes Ready", async ({ page }) => {
  await page.goto("/tests/phase22/playbook.html?empty=1", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("pb-welcome")).toContainText("20 examples, at least 10% of them failed");
  await page.getByRole("button", { name: "Add your first strategy" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("a card opens the strategy page and Back returns to the Quiver", async ({ page }) => {
  await page.goto("/tests/phase22/playbook.html", { waitUntil: "domcontentloaded" });
  await page.getByTestId("pb-card").nth(1).getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("pb-strategy")).toContainText("Double bottom");
  await page.getByRole("button", { name: /Back to the Playbook/ }).click();
  await expect(page.getByTestId("pb-card")).toHaveCount(3);
});

test("a failing server shows the error and nothing else breaks", async ({ page }) => {
  await page.goto("/tests/phase22/playbook.html?fail=1", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert")).toContainText("could not be read");
});

test.describe("icon", () => {
  test.use({ deviceScaleFactor: 5 })
  test("the Playbook icon is distinct and visible beside the other header icons", async ({ page }) => {
  await page.goto("/tests/phase22/playbook.html?icon=1", { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: "playbook", exact: true });
  await expect(button).toBeVisible();
  await page.screenshot({ path: "test-results/playbook-icons.png", clip: { x: 0, y: 0, width: 190, height: 48 } });
  const paths = await page.locator(".nav-icon-btn svg").evaluateAll((svgs) => svgs.map((s) => s.innerHTML));
  expect(new Set(paths).size).toBe(paths.length);
});
})
