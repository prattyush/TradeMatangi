import { test, expect, type Page } from "@playwright/test";

// Phase 28 Sprint 28: the read-only View, opened with the View button next to Open on the list of deep dives.
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const weekdaysBefore = (count: number) => {
  const out: string[] = [];
  for (let back = 1; out.length < count; back += 1) {
    const d = new Date(); d.setDate(d.getDate() - back);
    if (![0, 6].includes(d.getDay())) out.push(iso(d));
  }
  return out.reverse(); // oldest first
};
const seed = (page: Page, days: string[]) => page.evaluate((d) => {
  const store = (window as any).store;
  const s = (date: string, side: string, extra: any) => ({ category: "Breakout", strategy: "Opening range", symbol: "NIFTY", date, side, strike_ce: null, strike_pe: null, strike_mode: null, interval_minutes: 3, annotations: [], outcome: null, tag_values: {}, notes: "", created_at: "", updated_at: "", ...extra });
  store.tags.push({ tag_id: "t1", name: "Second leg", status: "active", sort_order: 0, created_at: "", archived_at: null });
  store.tags.push({ tag_id: "t2", name: "Volume spike", status: "active", sort_order: 1, created_at: "", archived_at: null });
  store.setups.push(
    s(d[0], "buy", { outcome: "success", strength: "ideal", tag_values: { t1: true, t2: false }, notes: "clean break" }),
    s(d[1], "buy", { outcome: "failed", tag_values: { t1: false, t2: false } }),
    s(d[1], "buy", { setup_no: 2, outcome: "success", strength: "poor", tag_values: { t1: true, t2: true } }),
    s(d[2], "sell", { tag_values: { t1: true } }),
  );
}, days);

for (const renderer of ["lightweight", "kline"] as const) {
  test(`Deep Dive View on the website (${renderer}): View beside Open, Previous / Next, filters, read only`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const days = weekdaysBefore(3);
    await page.goto(`/tests/phase22/deep-dive.html?renderer=${renderer}`, { waitUntil: "domcontentloaded" });
    await seed(page, days);
    await page.getByRole("button", { name: /Deep dive/ }).click();

    // The View button sits in the same cell as Open.
    const row = page.locator(".dd-table tbody tr").first();
    await expect(row.getByRole("button", { name: "Open" })).toBeVisible();
    await row.getByRole("button", { name: "View", exact: true }).click();
    await page.getByText(/1 \/ 4 ·/).waitFor();
    // Read only: no marking tools, no outcome buttons, no tag buttons, no notes box; the steps are not there.
    await expect(page.getByRole("tab", { name: /Mark days/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Entry UL/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Ideal", exact: true })).toHaveCount(0);
    await expect(page.locator("textarea")).toHaveCount(0);
    await page.locator(".dd-chartbox canvas").first().waitFor();
    // Setup 1: its own choice per tag beside the strategy-wide percentage (Second leg valid on 3 of 4 marked: 75%).
    const tagRow = (name: string) => page.locator(".dd-view-freq li", { hasText: name });
    await expect(tagRow("Second leg")).toContainText("Valid");
    await expect(tagRow("Second leg")).toContainText("75%");
    await expect(tagRow("Second leg")).toContainText("n=4");
    await expect(tagRow("Volume spike")).toContainText("Not valid");
    await expect(tagRow("Volume spike")).toContainText("33.3%");
    await expect(page.getByText("clean break")).toBeVisible();

    // Next and Previous, and the arrow keys.
    await page.locator("button[aria-label='Next day']").click();
    await page.getByText(/2 \/ 4 ·/).waitFor();
    await expect(tagRow("Second leg")).toContainText("Not valid");
    await page.keyboard.press("ArrowRight");
    await page.getByText(/3 \/ 4 · .* · BUY #2/).waitFor();
    await expect(tagRow("Volume spike")).toContainText("Valid");
    await page.keyboard.press("ArrowRight");
    await page.getByText(/4 \/ 4 ·/).waitFor();
    await expect(tagRow("Volume spike")).toContainText("Not marked");
    await expect(page.locator("button[aria-label='Next day']")).toBeDisabled();
    await page.keyboard.press("ArrowLeft");
    await page.getByText(/3 \/ 4 ·/).waitFor();

    // Filters narrow the walk; the percentages stay those of the whole strategy.
    await page.getByLabel("Outcome", { exact: true }).selectOption("success");
    await page.getByText(/2 \/ 2 ·/).waitFor(); // the same setup (the second success) stays on screen
    await expect(page.getByText("2 of 4")).toBeVisible();
    await expect(tagRow("Second leg")).toContainText("75%");
    await page.getByLabel("Tag", { exact: true }).selectOption("t2");
    await page.getByLabel("Tag value").selectOption("not_valid");
    await page.getByText(/1 \/ 1 ·/).waitFor(); // only the ideal setup of the first day
    await expect(page.locator("button[aria-label='Previous day']")).toBeDisabled();
    await expect(page.locator("button[aria-label='Next day']")).toBeDisabled();
    await page.getByLabel("Side", { exact: true }).selectOption("sell");
    await page.getByText("No marked setup matches these filters.").waitFor();
    await page.getByRole("button", { name: "Clear filters" }).first().click();
    await page.getByText(/\d \/ 4 ·/).waitFor();

    // Nothing was saved, and back goes to the list.
    expect((await page.evaluate(() => (window as any).requests as any[])).filter((r) => ["PUT", "POST", "DELETE"].includes(r.method) && r.path.includes("deep-dive"))).toEqual([]);
    await page.getByRole("button", { name: "All deep dives" }).click();
    await page.getByText("Your deep dives").waitFor();
    expect(errors).toEqual([]);
  });
}
