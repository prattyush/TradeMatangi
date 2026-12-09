import { test, expect } from "@playwright/test";

// Trade Review themes on an Analysis day card (Phase 28 Sprint 31): the Trades tab (day themes, ticked trades) and the Label Trades form.
for (const renderer of ["lightweight", "kline"] as const) {
  test(`Analysis themes (${renderer}): the day, ticked trades and the label form share one set of themes`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (m: any) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto(`/tests/phase22/analysis-review.html?renderer=${renderer}&auto=1`, { waitUntil: "domcontentloaded" });
    // The collapsed card already shows the day's themes (the system one the rules found).
    await expect(page.getByTestId("card-themes")).toContainText("Crossed the BAN limit");
    await page.getByText("2026-10-16").first().click();
    const panel = page.getByTestId("day-themes");
    await expect(panel).toBeVisible();
    // The automatic theme says so and why; add a new theme to the whole day by typing its name.
    const auto = panel.locator('[data-theme-id="sys:crossed_ban"]');
    await expect(auto).toContainText("auto");
    await expect(auto).toHaveAttribute("title", /reached -12.4%/);
    await panel.getByLabel("Day themes: add a theme").fill("Overconfident after wins");
    await panel.getByLabel("Day themes: add a theme").press("Enter");
    await expect(panel.getByRole("group", { name: "Day themes" })).toContainText("Overconfident after wins");
    // Remove the automatic one: the server keeps it suppressed.
    await auto.getByRole("button", { name: /Remove Crossed the BAN limit/ }).click();
    await expect(panel.locator('[data-theme-id="sys:crossed_ban"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).review.suppressed)).toEqual(["sys:crossed_ban"]);
    // Trades: tick both and add one theme to both, then a theme to the second only.
    await panel.getByRole("button", { name: /Trades \(/ }).click();
    await expect(panel.getByTestId("trip-row")).toHaveCount(2);
    await panel.getByLabel("Tick every trade").check();
    const bulk = panel.getByTestId("trip-bulk");
    await expect(bulk).toContainText("2 ticked");
    await bulk.getByLabel("Themes for the ticked trades: add a theme").fill("Chased");
    await bulk.getByLabel("Themes for the ticked trades: add a theme").press("Enter");
    await expect(panel.getByRole("group", { name: "Themes of trade 1" })).toContainText("Chased");
    await expect(panel.getByRole("group", { name: "Themes of trade 2" })).toContainText("Chased");
    await panel.getByLabel("Themes of trade 2: add a theme").fill("Chased");  // an existing theme is reused, not created twice
    await panel.getByLabel("Themes of trade 2: add a theme").fill("Surprise bar");
    await panel.getByLabel("Themes of trade 2: add a theme").press("Enter");
    expect(await page.evaluate(() => (window as any).review.themes.map((t: any) => t.name))).toEqual(["Overconfident after wins", "Chased", "Surprise bar"]);
    await panel.getByRole("group", { name: "Themes of trade 1" }).getByRole("button", { name: "Remove Chased" }).click();
    await expect(panel.getByRole("group", { name: "Themes of trade 1" })).not.toContainText("Chased");
    // Label Trades: the form shows the same themes of the trade and edits them at once.
    await page.getByRole("button", { name: "Label Trades", exact: true }).click();
    const form = page.getByTestId("label-themes");
    await expect(form.getByRole("group", { name: "Themes of this trade" })).not.toContainText("Chased");
    await page.getByRole("button", { name: /Next/ }).first().click();
    await expect(form.getByRole("group", { name: "Themes of this trade" })).toContainText("Chased");
    await expect(form.getByRole("group", { name: "Themes of this trade" })).toContainText("Surprise bar");
    await form.getByLabel("Themes of this trade: add a theme").fill("Revenge");
    await form.getByLabel("Themes of this trade: add a theme").press("Enter");
    await expect(form.getByRole("group", { name: "Themes of this trade" })).toContainText("Revenge");
    expect(await page.evaluate(() => (window as any).review.trades["s1#1"])).toEqual(["th2", "th3", "th4"]);
    expect(errors).toEqual([]);
  });

  test(`Analysis themes (${renderer}): a server without the Review routes shows no theme controls and the card still works`, async ({ page }) => {
    await page.goto(`/tests/phase22/analysis-review.html?renderer=${renderer}&review=off`, { waitUntil: "domcontentloaded" });
    await page.getByText("2026-10-16").first().click();
    await expect(page.getByRole("button", { name: "Trades", exact: true })).toBeVisible();
    await expect(page.getByTestId("day-themes")).toHaveCount(0);
    await expect(page.getByTestId("card-themes")).toHaveCount(0);
  });
}

for (const renderer of ["lightweight", "kline"] as const) {
  test(`Review screen (${renderer}): pick themes, Any and All, matching trades, remembered choice`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (m: any) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto(`/tests/phase22/analysis-review.html?renderer=${renderer}&seed=1&auto=1`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Review/ }).click();
    const screen = page.getByTestId("review");
    await expect(screen.getByRole("status")).toContainText("Pick one or more themes");
    // A trade theme finds only that trade; the day card is shown with the matching trade listed.
    await screen.getByRole("button", { name: /^Chased/ }).click();
    await expect(screen.getByTestId("review-headline")).toContainText("1 day card");
    await expect(screen.getByTestId("review-trip")).toHaveCount(1);
    await expect(screen.getByTestId("review-trip")).toContainText("Chased");
    // A day theme brings the whole day.
    await screen.getByRole("button", { name: /^Chased/ }).click();
    await screen.getByRole("button", { name: /^Calm/ }).click();
    await expect(screen.getByTestId("review-extra")).toContainText("Whole day");
    await expect(screen.getByTestId("review-extra")).toContainText("every trade of the day matches");
    // Any shows the day for either theme, All needs both: the trade has Chased and its day has Calm.
    await screen.getByRole("button", { name: /^Chased/ }).click();
    await expect(screen.getByTestId("review-headline")).toContainText("1 day card");
    await screen.getByRole("group", { name: "Match" }).getByRole("button", { name: "All" }).click();
    await expect(screen.getByTestId("review-headline")).toContainText("1 day card");
    await expect(screen.getByTestId("review-extra")).not.toContainText("Whole day");
    await expect(screen.getByTestId("review-trip")).toHaveCount(1);
    // A theme nothing carries together with the day theme: All finds nothing.
    await screen.getByRole("button", { name: /Crossed Max Win/ }).click();
    await expect(screen.getByText("Nothing carries all of these themes in this range.")).toBeVisible();
    expect((await page.evaluate(() => (window as any).reviewDaysAsked)).pop()).toContain("match=all");
    // The Any / All choice is remembered.
    expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("analysis-review-match")).map(([, value]) => value))).toEqual(["all"]);
    await page.getByRole("button", { name: "Close review" }).click();
    await page.getByRole("button", { name: /Review/ }).click();
    await expect(page.getByTestId("review").getByRole("group", { name: "Match" }).getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
  });
}
