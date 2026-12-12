import { test, expect } from "@playwright/test";

// The Windows app's Analysis Trades tab shows the trades table on the left and the Day journey on the right, like the website. It once showed the journey only:
// the size-contained list was not stretched and was 0 px tall (Phase 28 Sprint 21).
for (const size of [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }, { width: 1280, height: 720 }, { width: 1100, height: 600 }]) {
  test(`desktop Day card ${size.width}x${size.height}: the trades table is visible beside the journey`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.setViewportSize(size);
    await page.goto("/tests/phase22/analysis-desktop-trades.html", { waitUntil: "domcontentloaded" });
    const list = page.locator(".analysis-trades-list");
    await expect(list.locator("tbody tr").first()).toBeVisible();
    const journey = page.getByRole("region", { name: "Day P&L journey", exact: true });
    await expect(journey).toBeVisible();
    const listBox = (await list.boundingBox())!;
    const journeyBox = (await journey.boundingBox())!;
    expect(listBox.height).toBeGreaterThanOrEqual(220);
    expect(Math.abs(listBox.height - journeyBox.height)).toBeLessThan(1);
    expect(listBox.x).toBeLessThan(journeyBox.x); // table on the left, journey on the right
    // The first row is inside the list's own box, not clipped away.
    const row = (await list.locator("tbody tr").first().boundingBox())!;
    expect(row.y + row.height).toBeLessThanOrEqual(listBox.y + listBox.height + 1);
    await expect(page.getByText(/Stored order history \(14\)/)).toBeAttached();
    expect(errors).toEqual([]);
  });
}
