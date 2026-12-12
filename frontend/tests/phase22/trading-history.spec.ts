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

// Scroll-back on the trading chart (12c): older minute candles join in front of the live series, only when the setting allows it.
const minutePages = (page: Page) => sent(page).then((rows) => rows.filter((r) => r.url.includes("browse/history") && /interval=3(&|$)/.test(r.url)));

for (const trading of ["lightweight", "kline"] as const) {
  test(`scroll-back is off unless the setting allows it (${trading})`, async ({ page }) => {
    await page.goto(`/tests/phase22/trading-history.html?trading=${trading}`);
    await expect(page.locator(trading === "kline" ? ".kline canvas" : "canvas").first()).toBeVisible({ timeout: 15000 });
    const box = (await page.locator("canvas").first().boundingBox())!;
    for (let i = 0; i < 3; i++) {
      await page.mouse.move(box.x + 200, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 700, box.y + box.height / 2, { steps: 10 });
      await page.mouse.up();
    }
    await page.waitForTimeout(800);
    expect(await minutePages(page)).toEqual([]);
  });

  test(`scroll-back adds older minute candles in pages, one at a time, and the page is not fed (${trading})`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // On from the start: KLine reads its scroll-back at creation (a chart already open picks it up when it next loads).
    await page.goto(`/tests/phase22/trading-history.html?trading=${trading}&history=1`);
    await expect(page.locator(trading === "kline" ? ".kline canvas" : "canvas").first()).toBeVisible({ timeout: 15000 });
    // Drag the chart to the right, towards older candles, until the mock has given its two pages (then it says there are no more).
    const box = (await page.locator("canvas").first().boundingBox())!;
    for (let i = 0; i < 30 && (await minutePages(page)).length < 2; i++) {
      await page.mouse.move(box.x + 200, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 700, box.y + box.height / 2, { steps: 10 });
      await page.mouse.up();
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(800);
    const pages = await minutePages(page);
    expect(pages.length).toBe(2);
    const first = Date.parse("2026-10-15T09:15:00Z") / 1000; // the oldest candle the chart loaded
    expect(pages[0].url).toContain(`before=${first}`);
    expect(pages[1].url).toContain(`before=${first - 80 * 180}`);
    // Nothing older is asked for beyond the session: the cursor only goes back.
    expect(pages.every((r) => Number(/before=(\d+)/.exec(r.url)![1]) <= first)).toBe(true);
    // The page (indicator and order-ticket candles) still has only the 400 bars it loaded.
    expect(await page.evaluate(() => (window as any).published)).toBe(400);
    if (trading === "kline") {
      await expect.poll(() => page.evaluate(() => (window as any).chart().getDataList().length)).toBe(400 + 160);
      // A live tick after scroll-back: the forming bar updates and nothing older is dropped.
      await page.evaluate(() => (window as any).setProps({ latestTick: { type: "tick", time: Date.parse("2026-10-16T09:16:00Z") / 1000, open: 100, high: 130, low: 99, close: 125 } }));
      await expect.poll(() => page.evaluate(() => (window as any).chart().getDataList().at(-1)?.close)).toBe(125);
      expect(await page.evaluate(() => (window as any).chart().getDataList().length)).toBe(400 + 160 + 1);
    }
    expect(errors).toEqual([]);
  });
}
