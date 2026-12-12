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

// ── Measure and Improve (Phase 28 Sprint 46) ─────────────────────────────────────────────────────────────────────────────
const openMeasure = async (page: any) => {
  await openOpeningRange(page);
  await page.getByRole("tab", { name: "Measure" }).click();
  await expect(page.getByTestId("pb-measure")).toBeVisible();
};

test("Measure shows the scoreboard, expected against actual, the stop panel, run dates and the missed examples", async ({ page }) => {
  const errors = watch(page);
  await openMeasure(page);
  const score = page.getByTestId("pb-score");
  await expect(score).toContainText("75%");
  await expect(score).toContainText("-10");
  await expect(score).toContainText("3 with a stop");
  const buckets = page.getByTestId("pb-buckets");
  await expect(buckets.getByTestId("pb-bucket-misjudged")).toContainText("-800");
  await expect(buckets.getByTestId("pb-bucket-misjudged")).toContainText("Where the thesis failed");
  await expect(buckets.getByTestId("pb-bucket-unexpected")).toContainText("When to enter");
  await expect(page.getByTestId("pb-risk")).toContainText("3 of 4 closed trades have a recorded stop");
  await expect(page.getByTestId("pb-risk")).toContainText("Widened stops: 1 trade,");
  await expect(page.getByTestId("pb-by-run-date").locator("tbody tr")).toHaveCount(3);
  await expect(page.getByTestId("pb-curve")).toContainText("3 trades with a recorded stop");
  await expect(page.getByTestId("pb-missed")).toContainText("NIFTY");
  expect(errors).toEqual([]);
});

test("the stepper walks the strategy's trades across days, newest first, leaving out the unlabelled", async ({ page }) => {
  const errors = watch(page);
  await openMeasure(page);
  const title = page.getByTestId("pb-step-title");
  await expect(title).toContainText("Trade 1 of 3");
  await expect(page.getByTestId("pb-step-banner")).toHaveCount(0); // matched
  await page.getByRole("button", { name: "Next trade of this strategy" }).click();
  await expect(title).toContainText("Trade 2 of 3");
  await expect(page.getByTestId("pb-step-banner")).toContainText("you expected Trend · Pullback to VWAP");
  await page.getByRole("button", { name: "Next trade of this strategy" }).click();
  await expect(title).toContainText("Trade 3 of 3");
  await expect(page.getByTestId("pb-step-banner")).toContainText("it was Reversal · Double bottom");
  await expect(page.getByRole("button", { name: "Next trade of this strategy" })).toBeDisabled();
  // Page Up goes back; the two trades of one session read that session once.
  await page.keyboard.press("PageUp");
  await expect(title).toContainText("Trade 2 of 3");
  const reads = await page.evaluate(() => (window as any).sessionReads);
  expect(reads.filter((id: string) => id === "s2").length).toBe(1);
  expect(new Set(reads)).toEqual(new Set(["s1", "s2"]));
  expect(errors).toEqual([]);
});

test("choosing a kind of trade in the matrix, or a chip, changes what the stepper walks through", async ({ page }) => {
  await openMeasure(page);
  await page.getByTestId("pb-bucket-misjudged").getByRole("button", { name: "Misjudged" }).click();
  await expect(page.getByTestId("pb-step-title")).toContainText("Trade 1 of 1");
  await expect(page.getByTestId("pb-step-banner")).toContainText("it was Reversal · Double bottom");
  await page.getByTestId("pb-step-filters").getByRole("button", { name: /Not fully labelled/ }).click();
  await expect(page.getByTestId("pb-step-title")).toContainText("Trade 1 of 2");
  await page.getByTestId("pb-step-filters").getByRole("button", { name: /Matched/ }).click();
  await page.getByTestId("pb-step-filters").getByRole("button", { name: /Misjudged/ }).click(); // off
  await page.getByTestId("pb-step-filters").getByRole("button", { name: /Not fully labelled/ }).click(); // off
  await expect(page.getByTestId("pb-step-title")).toContainText("Trade 1 of 1");
  // The newest market day first puts a different trade first.
  await page.getByTestId("pb-step-filters").getByRole("button", { name: /Misjudged/ }).click();
  await page.getByLabel("Order").selectOption("market_date");
  await expect(page.getByTestId("pb-step-title")).toContainText("Trade 1 of 2");
});

test("a day's walkthrough and What If step only through this strategy's trades, not the other trades of the day", async ({ page }) => {
  const errors = watch(page);
  await openMeasure(page);
  const body = page.getByTestId("pb-stepper").locator(".pb-step-body");
  // The newest trade is on a day with two more trades of other strategies in the session: one is this strategy's, one is not.
  await expect(page.getByTestId("pb-step-title")).toContainText("Trade 1 of 3");
  await expect(body).toContainText("Trade 1 of 1");
  await expect(body.getByRole("button", { name: "Next trade" })).toBeDisabled();
  await page.getByRole("button", { name: "Next trade of this strategy" }).click();
  await expect(page.getByTestId("pb-step-title")).toContainText("Trade 2 of 3");
  await expect(body).toContainText(/Trade \d of 2/); // s2 has two of this strategy's trades (and a third of another strategy)
  await expect(body).not.toContainText(/of 3/);
  await page.getByRole("tab", { name: "Improve" }).click();
  await expect(page.getByTestId("pb-improve")).toBeVisible();
  const improve = page.getByTestId("pb-stepper").locator(".pb-step-body");
  await expect(improve).toContainText(/Trade 1 of 1/);
  await expect(improve.getByRole("button", { name: "Next trade" })).toBeDisabled();
  expect(errors).toEqual([]);
});

const strategyReads = (page: any) => page.evaluate(() => ((window as any).requests as string[]).filter((r) => r.startsWith("GET /api/playbook/strategy")));

test("the filters are staged: nothing is read until Apply, then one read with every choice (run date, session types, practice, side)", async ({ page }) => {
  const errors = watch(page);
  await openMeasure(page);
  const before = (await strategyReads(page)).length;
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await expect(apply).toBeDisabled(); // nothing to apply yet
  await expect(page.getByTestId("pb-filter-status")).toContainText("Showing 4 trades · all session types");
  await page.getByRole("button", { name: "Paper", exact: true }).click();
  await page.getByRole("button", { name: "Real", exact: true }).click();
  await page.getByLabel("Run from").fill("2026-01-01");
  await page.getByLabel("Side").selectOption("buy");
  await page.getByLabel("Include practice runs").uncheck();
  await expect(page.getByTestId("pb-filter-status")).toContainText("Changes not applied yet");
  await expect(apply).toBeEnabled();
  expect((await strategyReads(page)).length).toBe(before); // no read for any of those clicks
  await apply.click();
  await expect.poll(async () => (await strategyReads(page)).length).toBe(before + 1);
  const last = (await strategyReads(page)).pop()!;
  expect(last).toContain("session_types=real,paper");
  expect(last).toContain("created_from=2026-01-01");
  expect(last).toContain("side=buy");
  expect(last).toContain("include_practice=false");
  await expect(page.getByTestId("pb-filter-status")).toContainText("Showing 4 trades · Real + Paper · sessions run from 2026-01-01 · Buy side · without practice runs");
  await expect(apply).toBeDisabled(); // what is shown uses these choices
  // Changing a choice back to what is applied needs no Apply either.
  await page.getByRole("button", { name: "Paper", exact: true }).click();
  await expect(apply).toBeEnabled();
  await page.getByRole("button", { name: "Paper", exact: true }).click();
  await expect(apply).toBeDisabled();
  // Enter in a date field applies; Clear applies at once and takes the choices away.
  await page.getByLabel("Run to").fill("2026-12-31");
  await page.getByLabel("Run to").press("Enter");
  await expect.poll(async () => (await strategyReads(page)).pop()).toContain("created_to=2026-12-31");
  await page.getByRole("button", { name: "Clear" }).click();
  await expect.poll(async () => (await strategyReads(page)).pop()).not.toContain("created_from");
  await expect(page.getByTestId("pb-filters").getByRole("button", { name: "Clear" })).toHaveCount(0);
  await expect(page.getByTestId("pb-filter-status")).toContainText("all session types");
  expect(errors).toEqual([]);
});

test("a start date after the end date cannot be applied and says so, with no read", async ({ page }) => {
  await openMeasure(page);
  const before = (await strategyReads(page)).length;
  await page.getByLabel("Run from").fill("2026-12-10");
  await page.getByLabel("Run to").fill("2026-12-01");
  await expect(page.getByTestId("pb-filter-status")).toContainText("The start date is after the end date.");
  await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await page.getByLabel("Run to").press("Enter");
  expect((await strategyReads(page)).length).toBe(before);
  await page.getByLabel("Run to").fill("2026-12-20");
  await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
});

test("while the trades are read again the bar says Updating and the numbers below are dimmed, then the line says what they are made of", async ({ page }) => {
  await openOpeningRange(page, "?slowfilter=1200");
  await page.getByRole("tab", { name: "Measure" }).click();
  await expect(page.getByTestId("pb-measure")).toBeVisible();
  await page.getByRole("button", { name: "Real", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByTestId("pb-filter-status")).toHaveText("Updating…");
  await expect(page.getByTestId("pb-measure")).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await expect.poll(async () => Number(await page.getByTestId("pb-score").evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(0.6);
  await expect(page.getByTestId("pb-filter-status")).toContainText("Showing 4 trades · Real", { timeout: 5000 });
  await expect(page.getByTestId("pb-measure")).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => Number(await page.getByTestId("pb-score").evaluate((el) => getComputedStyle(el).opacity))).toBe(1);
});

test("a read the server refuses is said next to the filters and clears on the next good Apply (Measure and Improve)", async ({ page }) => {
  await openOpeningRange(page, "?filterfail=1");
  await page.getByRole("tab", { name: "Improve" }).click();
  await expect(page.getByTestId("pb-improve")).toBeVisible();
  await page.getByRole("button", { name: "Paper", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByTestId("pb-filter-status")).toContainText("Could not apply: Run-on start date must not follow its end date. The numbers below are from before.");
  await expect(page.getByTestId("pb-improve")).toBeVisible(); // the earlier numbers stay
  await page.getByRole("button", { name: "Clear" }).click(); // no filter left: the read works again
  await expect(page.getByTestId("pb-filter-status")).toContainText("Showing 4 trades · all session types");
  await page.getByRole("tab", { name: "Measure" }).click();
  await expect(page.getByTestId("pb-filter-status")).toContainText("Showing 4 trades");
});

test("a missed example opens that day in the Deep Dive's own view", async ({ page }) => {
  await openMeasure(page);
  await page.getByTestId("pb-missed").getByRole("button", { name: /NIFTY · Buy/ }).click();
  const view = page.getByTestId("pb-missed-view");
  await expect(view).toContainText("The example you did not trade");
  await expect(view.getByText(/3 \/ 4 ·/)).toBeVisible(); // the third marked day, opened directly
  await view.getByRole("button", { name: "Close" }).click();
  await expect(view).toHaveCount(0);
});

test("Improve lists what costs the most, opens those trades in What If, and Drill this asks the host", async ({ page }) => {
  const errors = watch(page);
  await openOpeningRange(page);
  await page.getByRole("tab", { name: "Improve" }).click();
  const leaks = page.getByTestId("pb-leaks");
  await expect(leaks.locator("tbody tr").first()).toContainText("-800");
  await expect(leaks.getByTestId("pb-leak-widened")).toContainText("-800");
  await expect(leaks.getByTestId("pb-leak-small_win_big_risk")).toContainText("+200");
  await leaks.getByTestId("pb-leak-small_win_big_risk").getByRole("button").click();
  await expect(page.getByTestId("pb-step-title")).toContainText("Trade 1 of 1");
  await expect(page.getByTestId("pb-step-filters")).toContainText("Small win, big risk");
  await page.getByTestId("pb-step-filters").getByRole("button", { name: /Small win, big risk/ }).click();
  await expect(page.getByTestId("pb-step-title")).toContainText("Trade 1 of 4");
  await page.getByRole("button", { name: "Drill this" }).click();
  expect(await page.evaluate(() => (window as any).drilled)).toEqual({ category: "Breakout", strategy: "Opening range" });
  expect(errors).toEqual([]);
});

test("Measure and Improve with no trades say so, and Define comes back", async ({ page }) => {
  await page.goto("/tests/phase22/playbook.html", { waitUntil: "domcontentloaded" });
  await page.getByTestId("pb-card").filter({ hasText: "Double bottom" }).getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("tab", { name: "Measure" }).click();
  await expect(page.getByTestId("pb-stepper-empty")).toContainText("No trades match");
  await expect(page.getByTestId("pb-missed-none")).toBeVisible();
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
