import { test, expect } from "@playwright/test";

// A desktop chart tile that starts with no candles (an expired contract, an ended session) and then gets data and loses it again must never throw.
test("a tile with no candles, the trades of an ended session and a flat position draws, fills, clears and refills without an error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  page.on("console", (m: any) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto("/tests/phase22/desktop-empty-tile.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("canvas").first()).toBeAttached();
  const step = async (next: Record<string, unknown>) => { await page.evaluate((value) => (window as any).tile.set(value), next as any); await page.waitForTimeout(250); };
  await step({});
  await step({ candles: await page.evaluate(() => (window as any).bars(60)) });
  await step({ candles: [] });
  await step({ candles: await page.evaluate(() => (window as any).bars(10)), interval: "5m" });
  await step({ position: { side: "LONG", quantity: 20, avg_entry_price: 7, entry_commission: 1, symbol: "BSESEN" }, candles: [] });
  await step({ candles: await page.evaluate(() => (window as any).bars(30)), position: null });
  await step({ candles: [{ timestamp: 1, open: 1, high: 1, low: 1, close: 1 }, null, undefined, {}] });
  await step({ candles: [] });
  expect(errors).toEqual([]);
});
