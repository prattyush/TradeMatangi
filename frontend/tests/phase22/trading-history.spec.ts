import { test, expect, type Page } from "@playwright/test";

// The trading charts' History view (Phase 28 Sprint 12b): a Day / Week chart laid over the pane, never live, ending the day before the session.
const sent = (page: Page) => page.evaluate(() => (window as any).requests as Array<{ method: string; url: string }>);

for (const renderer of ["lightweight", "kline"] as const) {
  test(`History view over the trading chart (${renderer})`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/tests/phase22/trading-history.html?renderer=${renderer}`);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
    // Setting off: no button, and none of the history code is asked for.
    await expect(page.getByRole("button", { name: "History", exact: true })).toHaveCount(0);
    expect((await sent(page)).some((r) => r.url.includes("browse/history"))).toBe(false);

    await page.evaluate(() => (window as any).setProps({ historyEnabled: true }));
    await page.getByRole("button", { name: "History", exact: true }).click();
    const view = page.getByRole("region", { name: "History view" });
    await expect(view.getByRole("status").first()).toContainText("up to 2026-10-15 · not live");
    // Day and Week only, starting on Day, anchored on the day before the session.
    const interval = view.getByLabel("Candle interval");
    await expect(interval).toBeVisible({ timeout: 15000 }); // KLine loads on demand
    expect(await interval.locator("option").allTextContents()).toEqual(["Day", "Week"]);
    await expect(interval).toHaveValue("1440");
    await expect.poll(async () => (await sent(page)).some((r) => r.url.includes("browse/history") && r.url.includes("interval=1440") && r.url.includes("2026-10-15"))).toBe(true);
    // No request ever reaches the session day or later.
    expect((await sent(page)).filter((r) => r.url.includes("browse/history")).every((r) => !/date=2026-10-16/.test(r.url))).toBe(true);
    await interval.selectOption({ label: "Week" });
    await expect.poll(async () => (await sent(page)).some((r) => r.url.includes("browse/history") && r.url.includes("interval=10080"))).toBe(true);

    // Back to live: the view goes, the live chart is the same element (never remounted) and still there.
    await page.getByRole("button", { name: "Back to live chart" }).click();
    await expect(view).toHaveCount(0);
    await expect(page.getByRole("button", { name: "History", exact: true })).toBeVisible();
    // Turning the setting off with the view open closes it at once.
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(view).toBeVisible();
    await page.evaluate(() => (window as any).setProps({ historyEnabled: false }));
    await expect(view).toHaveCount(0);
    await expect(page.getByRole("button", { name: "History", exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("a CE / PE pane never gets the History button", async ({ page }) => {
  await page.goto("/tests/phase22/trading-history.html");
  await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
  await page.evaluate(() => (window as any).setProps({ historyEnabled: true, paneType: "options", right: "CE", strike: 24000, expiry: "2026-10-20" }));
  await expect(page.getByRole("button", { name: "History", exact: true })).toHaveCount(0);
});
