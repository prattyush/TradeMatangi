import { test, expect, type Page } from "@playwright/test";

// Phase 28 Sprint 27: several setups of one strategy on one day, marked on the calendar and tagged one after the other.
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const lastWeekday = () => { for (let back = 1; ; back += 1) { const d = new Date(); d.setDate(d.getDate() - back); if (![0, 6].includes(d.getDay())) return iso(d); } };
const store = (page: Page) => page.evaluate(() => (window as any).store);

for (const renderer of ["lightweight", "kline"] as const) {
  test(`Deep Dive on the website (${renderer}): a day with two setups, tags marked per setup, percentages count each`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const day = lastWeekday();
    await page.goto(`/tests/phase22/deep-dive.html?renderer=${renderer}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Deep dive/ }).click();
    await page.getByText("Start a deep dive").waitFor();
    const selects = page.locator(".dd-start select");
    await selects.nth(0).selectOption("Breakout");
    await selects.nth(1).selectOption("Opening range");
    await page.getByRole("button", { name: "Start deep dive" }).click();
    await page.getByRole("tab", { name: /1 · Mark days/ }).waitFor();

    // Mark the day Buy, then flag that it happened again: the button shows the count and the list names the setups.
    const cell = page.locator(".dd-cal-cell", { has: page.locator(`[aria-label^="${day}"]`) });
    for (let i = 0; i < 3 && !(await cell.isVisible()); i += 1) await page.getByRole("button", { name: "Previous month" }).click();
    await cell.getByRole("button", { name: "B", exact: true }).click();
    await expect(page.locator(".dd-days li")).toHaveCount(1);
    await cell.getByRole("button", { name: /Add another Buy setup/ }).click();
    await expect(page.locator(".dd-days li")).toHaveCount(2);
    await expect(cell.getByRole("button", { name: "B×2" })).toBeVisible();
    await expect(page.locator(".dd-days li").nth(1)).toContainText("Buy 2");
    // With two setups the B button no longer removes one by itself.
    await cell.getByRole("button", { name: "B×2" }).click();
    await expect(page.getByRole("alert")).toContainText("2 Buy setups");
    await expect(page.locator(".dd-days li")).toHaveCount(2);
    expect((await store(page)).setups.map((s: any) => s.setup_no ?? 1)).toEqual([1, 2]);

    // In-depth: two chips B1 and B2; each setup has its own tag marks.
    await page.getByRole("tab", { name: /2 · In-depth/ }).click();
    await page.getByText(/1 \/ 2 ·/).waitFor();
    await expect(page.locator(".dd-chip b")).toHaveText(["B1", "B2"]);
    await page.getByLabel("New tag").fill("Second leg");
    await page.getByRole("button", { name: "Add tag" }).click();
    await page.locator(".dd-taglist li", { hasText: "Second leg" }).getByRole("button", { name: "Valid", exact: true }).click();
    await page.locator("button[aria-label='Next day']").click();
    await page.getByText(/2 \/ 2 · .* · BUY #2/).waitFor();
    await page.locator(".dd-taglist li", { hasText: "Second leg" }).getByRole("button", { name: "Not valid", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".dd-save")?.textContent?.includes("Saved"));
    expect((await store(page)).setups.map((s: any) => s.tag_values)).toEqual([{ t1: true }, { t1: false }]);

    // "+ Add setup" in the in-depth step adds a third, opened at once, with its tags still to mark.
    await page.getByRole("button", { name: "+ Add setup" }).click();
    await page.getByText(/3 \/ 3 · .* · BUY #3/).waitFor();
    await expect(page.locator(".dd-chip b")).toHaveText(["B1", "B2", "B3"]);
    await expect(page.locator(".dd-chip.incomplete")).toHaveCount(1);
    await page.locator(".dd-taglist li", { hasText: "Second leg" }).getByRole("button", { name: "Valid", exact: true }).click();

    // Results: one day, three setups, and the percentage counts every setup (2 valid of 3).
    await page.getByRole("tab", { name: /3 · Results/ }).click();
    await expect(page.locator(".dd-summary")).toContainText("1 day");
    await expect(page.locator(".dd-summary")).toContainText("3 setups");
    await expect(page.locator(".dd-freq li", { hasText: "Second leg" })).toContainText("66.7%");
    await expect(page.locator(".dd-freq li", { hasText: "Second leg" })).toContainText("n=3");
    await expect(page.locator(".dd-days-table tbody tr")).toHaveCount(3);
    await expect(page.locator(".dd-days-table tbody tr").nth(2)).toContainText("Buy 3");
    expect(errors).toEqual([]);
  });
}
