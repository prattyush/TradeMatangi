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

// ── Define (Phase 28 Sprint 45) ──────────────────────────────────────────────────────────────────────────────────────────
const openOpeningRange = async (page: any, query = "") => {
  await page.goto(`/tests/phase22/playbook.html${query}`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("pb-card").filter({ hasText: "Opening range" }).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByTestId("pb-define")).toBeVisible();
};

test("Define shows the researched strategy, four notes with the examples each is about, and the marked examples", async ({ page }) => {
  const errors = watch(page);
  await openOpeningRange(page);
  const summary = page.getByTestId("pb-dive-summary");
  await expect(summary).toContainText("75%");
  await expect(summary).toContainText("3 of 4 examples · 1 failed");
  await expect(summary).toContainText("Ideal 1 · Average 1 · Poor 1");
  await expect(summary).toContainText("1 : 1.5");
  await expect(summary).toContainText("Second leg");
  // Each note is paired with its examples; the saved text comes back.
  await expect(page.getByLabel("When to enter")).toHaveValue("Opening range break with volume");
  await expect(page.getByTestId("pb-note-notes_enter")).toContainText("3 examples that worked");
  await expect(page.getByTestId("pb-note-notes_thesis_failed")).toContainText("1 failed example");
  await expect(page.getByTestId("pb-note-notes_add")).toContainText("1 ideal example");
  await expect(page.getByTestId("pb-note-notes_trim")).toContainText("2 average and poor examples");
  // The Deep Dive's read-only view with its charts and marks is below.
  await expect(page.getByTestId("pb-examples")).toContainText("Your marked examples");
  await expect(page.getByText(/1 \/ 4 ·/)).toBeVisible();
  await expect(page.locator(".pb-examples-body canvas").first()).toBeVisible();
  await page.screenshot({ path: "test-results/playbook-define.png" });
  expect(errors).toEqual([]);
});

test("a note saves by itself after a pause and again on leaving it, and says so", async ({ page }) => {
  await openOpeningRange(page);
  const box = page.getByLabel("Where to add");
  await box.fill("Gap and go, the first pullback holds");
  await expect(page.getByTestId("pb-note-notes_add")).toContainText("Saved");
  expect(await page.evaluate(() => (window as any).noteSaves)).toEqual([{ category: "Breakout", strategy: "Opening range", notes_add: "Gap and go, the first pullback holds" }]);
  // Leaving the box saves at once, without waiting for the pause.
  await page.getByLabel("Where to trim").fill("Takes profit at VWAP");
  await page.getByLabel("Where to trim").blur();
  await expect(page.getByTestId("pb-note-notes_trim")).toContainText("Saved");
  expect((await page.evaluate(() => (window as any).noteSaves)).pop()).toEqual({ category: "Breakout", strategy: "Opening range", notes_trim: "Takes profit at VWAP" });
});

test("a note that cannot be saved keeps its text and offers Retry", async ({ page }) => {
  await openOpeningRange(page, "?notefail=1");
  await page.getByLabel("When to enter").fill("Changed");
  await page.getByLabel("When to enter").blur();
  await expect(page.getByTestId("pb-note-notes_enter")).toContainText("Not saved: try again");
  await expect(page.getByLabel("When to enter")).toHaveValue("Changed");
  await expect(page.getByRole("button", { name: "Retry saving" })).toBeVisible();
});

test("Show examples opens the marked examples on that kind of example", async ({ page }) => {
  await openOpeningRange(page);
  await page.getByTestId("pb-note-notes_thesis_failed").getByRole("button", { name: "Show examples" }).click();
  await expect(page.getByLabel("Outcome")).toHaveValue("failed");
  await expect(page.getByText(/1 \/ 1 ·/)).toBeVisible();
  await page.getByTestId("pb-note-notes_trim").getByRole("button", { name: "Show examples" }).click();
  await expect(page.getByLabel("Outcome")).toHaveValue("average_poor");
  await expect(page.getByText(/1 \/ 2 ·/)).toBeVisible();
  await page.getByTestId("pb-note-notes_add").getByRole("button", { name: "Show examples" }).click();
  await expect(page.getByLabel("Outcome")).toHaveValue("ideal");
});

test("Measure and Improve say what is coming and Define comes back", async ({ page }) => {
  await openOpeningRange(page);
  await page.getByRole("tab", { name: "Measure" }).click();
  await expect(page.getByTestId("pb-coming")).toContainText("Measure");
  await page.getByRole("tab", { name: "Define" }).click();
  await expect(page.getByTestId("pb-define")).toBeVisible();
});

test("a strategy with no Deep Dive still opens, with its notes to write", async ({ page }) => {
  await page.goto("/tests/phase22/playbook.html", { waitUntil: "domcontentloaded" });
  await page.getByTestId("pb-card").filter({ hasText: "Double bottom" }).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByTestId("pb-define")).toBeVisible();
  await expect(page.getByLabel("When to enter")).toHaveValue("");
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
