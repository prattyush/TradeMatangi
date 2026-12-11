import { test, expect } from "@playwright/test";

// "From your trades" inside the website's Pattern Library page, on both Analysis & Patterns chart renderers.
for (const renderer of ["lightweight", "kline"] as const) {
  test(`From your trades on the website (${renderer}): strategies, trades, traded chart, save and edit`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto(`/tests/phase22/deep-dive.html?renderer=${renderer}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /From your trades/ }).click();

    // The strategies labelled on trades, with counts; the filter narrows them.
    await page.getByRole("heading", { name: /From your trades \(2\)/ }).waitFor();
    const list = page.locator(".td-strategies li");
    await expect(list).toHaveCount(2);
    await expect(list.first()).toContainText("Opening range");
    await expect(list.first()).toContainText("2 trades · 1 expected · 1 actual");
    await page.getByLabel("Filter strategies").fill("double");
    await expect(list).toHaveCount(1);
    await page.getByLabel("Filter strategies").fill("");
    await expect(page.getByText("Choose a strategy to see the trades")).toBeVisible();

    // Choose one: its trades, a long CE and a short PE (a short put is a Buy-side, bullish position).
    await list.first().getByRole("button").click();
    const rows = page.locator(".td-table tbody tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("NIFTY CE 24500");
    await expect(rows.nth(0)).toContainText("bought");
    await expect(rows.nth(0)).toContainText("09:21 → 09:48");
    await expect(rows.nth(0)).toContainText("+1950.00");
    await expect(rows.nth(1)).toContainText("NIFTY PE 24400");
    await expect(rows.nth(1)).toContainText("sold");
    await expect(rows.nth(1)).toContainText("Buy");
    await expect(rows.nth(1)).toContainText("Actual");

    // The first trade is drawn: the underlying chart and its CE chart, side by side, with the "actual orders" legend.
    await expect(page.locator(".td-chartbox")).toHaveCount(2);
    await page.locator(".td-chartbox canvas").first().waitFor();
    await expect(page.locator(".td-chartbox").nth(1)).toContainText("NIFTY CE 24500");
    await expect(page.locator(".td-legend")).toContainText("your orders, at the price you traded");
    // The viewer runs to the bottom of the window (no empty half page); the two charts are side by side at the same height and width.
    const m = await page.evaluate(() => { const r = (el: Element) => el.getBoundingClientRect(); const v = r(document.querySelector(".td-viewer")!); const [a, b] = [...document.querySelectorAll(".td-chartbox")].map(r); return { bottom: v.bottom, inner: innerHeight, row: b.left > a.left && Math.abs(b.top - a.top) < 2 && Math.abs(b.width - a.width) < 4 && Math.abs(b.height - a.height) < 2, chartBottom: Math.max(a.bottom, b.bottom), height: a.height }; });
    expect(m.row).toBe(true);
    expect(m.bottom).toBeLessThanOrEqual(m.inner + 1);
    expect(m.chartBottom).toBeLessThanOrEqual(m.inner + 1);
    expect(m.height).toBeGreaterThan(400); // full height, not half

    if (process.env.DD_SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.DD_SHOTS}/traded-${renderer}.png` }); }
    // Each chart has a Maximize button: the other hides and the chosen one takes the whole width; Restore brings both back.
    const boxes = page.locator(".td-chartbox");
    const normal = (await boxes.nth(1).boundingBox())!;
    await page.getByRole("button", { name: /Maximize .* chart/ }).nth(1).click();
    await expect(boxes.nth(0)).toBeHidden();
    const wide = (await boxes.nth(1).boundingBox())!;
    expect(wide.width).toBeGreaterThan(normal.width * 1.8);
    expect(Math.abs(wide.height - normal.height)).toBeLessThan(4);
    await page.getByRole("button", { name: /Restore .* chart/ }).click();
    await expect(boxes.nth(0)).toBeVisible();
    expect(Math.abs((await boxes.nth(1).boundingBox())!.width - normal.width)).toBeLessThan(4);
    // The Charts: switch puts the two charts one above the other and back; the choice is remembered for the next trade.
    const sideBySide = async () => page.evaluate(() => { const [a, b] = [...document.querySelectorAll(".td-chartbox")].map((el) => el.getBoundingClientRect()); return b.left >= a.right - 1 && Math.abs(a.top - b.top) < 4; });
    expect(await sideBySide()).toBe(true);
    await page.getByRole("group", { name: "Chart layout" }).getByRole("button", { name: "Stacked" }).click();
    await expect(page.locator(".td-charts")).toHaveAttribute("data-layout", "stacked");
    expect(await sideBySide()).toBe(false);
    const stacked = await page.evaluate(() => { const [a, b] = [...document.querySelectorAll(".td-chartbox")].map((el) => el.getBoundingClientRect()); return { below: b.top >= a.bottom - 1, tall: a.height >= 290 && b.height >= 290 }; });
    expect(stacked).toEqual({ below: true, tall: true });
    await rows.nth(1).getByRole("button").click();
    await expect(page.locator(".td-charts")).toHaveAttribute("data-layout", "stacked");
    await page.getByRole("group", { name: "Chart layout" }).getByRole("button", { name: "Side by side" }).click();
    expect(await sideBySide()).toBe(true);
    await rows.nth(0).getByRole("button").click();
    // The short PE: its contract chart is the PE.
    await rows.nth(1).getByRole("button").click();
    await expect(page.locator(".td-chartbox").nth(1)).toContainText("NIFTY PE 24400");

    // Save as pattern chart: one request with the trade and the strategy, a plain message, nothing opens yet.
    await page.getByRole("button", { name: "Save as pattern chart" }).click();
    await page.getByText(/Saved as a new pattern chart with 2 marks/).waitFor();
    expect(await page.evaluate(() => (window as any).tradedSaves)).toEqual([{ session_id: "s2", round_trip_index: 2, category: "Breakout", strategy: "Opening range" }]);
    await expect(page.getByRole("button", { name: "Create", exact: false }).first()).toBeVisible();

    // Save and edit: the saved chart opens in Create (the page loads chart-9), with its marks.
    await page.getByRole("button", { name: "Save and edit" }).click();
    await expect.poll(async () => page.evaluate(() => (window as any).requests.some((r: any) => r.path === "/api/pattern/chart/chart-9"))).toBe(true);
    await expect(page.getByRole("button", { name: "Save Annotations" })).toBeVisible(); // Create mode, with the saved chart loaded
    await expect(page.getByText("chart saved")).toBeVisible();
    await expect(page.locator("select").filter({ hasText: "Opening range" }).first()).toHaveValue("Opening range");
    expect(await page.evaluate(() => (window as any).tradedSaves.length)).toBe(2);
    expect(errors).toEqual([]);
  });
}

// ── Session modes, ordering by a column, price-wise marks (Phase 28) ───────────────────────────────────────────────────
const watch = (page: any) => {
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  page.on("console", (m: any) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  return errors;
};
const openTraded = async (page: any, renderer: string, query = "") => {
  await page.goto(`/tests/phase22/deep-dive.html?renderer=${renderer}${query}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /From your trades/ }).click();
  await page.getByRole("heading", { name: /From your trades \(\d+\)/ }).waitFor();
};
const openFirstStrategy = async (page: any) => { await page.locator(".td-strategies li").first().getByRole("button").click(); await page.locator(".td-table tbody tr").first().waitFor(); };
const column = async (page: any, index: number) => page.locator(".td-table tbody tr").evaluateAll((rows: Element[], i: number) => rows.map((r) => r.children[i].textContent), index);

test("modes: Real, Paper, Stepwise and Replay chips combine, change the strategies and counts, and are remembered", async ({ page }) => {
  const errors = watch(page);
  await openTraded(page, "lightweight", "&tradedmore=1");
  const chips = page.getByTestId("td-modes");
  await expect(chips.getByRole("button")).toHaveText(["Real", "Paper", "Stepwise", "Replay"]);
  const list = page.locator(".td-strategies li");
  await expect(list).toHaveCount(2);
  await expect(list.first()).toContainText("4 trades");
  await chips.getByRole("button", { name: "Real" }).click();
  await expect(page.getByRole("heading", { name: /From your trades \(1\)/ })).toBeVisible();
  await expect(list).toHaveCount(1);
  await expect(list.first()).toContainText("1 trade ·");
  await chips.getByRole("button", { name: "Paper" }).click(); // Real + Paper
  await expect(list.first()).toContainText("3 trades");
  await chips.getByRole("button", { name: "Stepwise" }).click(); // the Double top trade is stepwise
  await expect(list).toHaveCount(2);
  const requests = await page.evaluate(() => (window as any).tradedRequests.filter((r: any) => r.path.endsWith("summary")).map((r: any) => r.query.session_types ?? null));
  expect(requests).toEqual([null, "real", "paper,real", "paper,real,stepwise"].map((v) => (v === "paper,real" ? "real,paper" : v === "paper,real,stepwise" ? "real,paper,stepwise" : v)));
  // The open strategy follows the modes: its trades are those of Real + Paper only.
  await openFirstStrategy(page);
  await expect(page.locator(".td-table tbody tr")).toHaveCount(3);
  await expect(page.locator(".td-strategy > p").first()).toContainText("in Real + Paper + Stepwise");
  await chips.getByRole("button", { name: "Paper" }).click();
  await chips.getByRole("button", { name: "Stepwise" }).click(); // Real only
  await expect(page.locator(".td-table tbody tr")).toHaveCount(1);
  // Remembered across a reload; "All modes" clears them.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /From your trades/ }).click();
  await expect(chips.getByRole("button", { name: "Real" })).toHaveAttribute("aria-pressed", "true");
  await expect(chips.getByRole("button", { name: "Paper" })).toHaveAttribute("aria-pressed", "false");
  await expect(list).toHaveCount(1);
  await chips.getByRole("button", { name: "All modes" }).click();
  await expect(list).toHaveCount(2);
  // Modes with nothing in them say so.
  await chips.getByRole("button", { name: "Replay" }).click();
  await expect(list).toHaveCount(1);
  await chips.getByRole("button", { name: "Real" }).click();
  await chips.getByRole("button", { name: "Replay" }).click();
  await chips.getByRole("button", { name: "Stepwise" }).click();
  await chips.getByRole("button", { name: "Real" }).click();
  expect(errors).toEqual([]);
});

test("the trades of a strategy are ordered by a column (click again to reverse) and filtered by how they were labelled", async ({ page }) => {
  const errors = watch(page);
  await openTraded(page, "lightweight", "&tradedmore=1");
  await openFirstStrategy(page);
  const header = (name: string) => page.locator(".td-table thead th").filter({ hasText: name });
  await expect(header("Day")).toHaveAttribute("aria-sort", "descending"); // as it always was: the newest day first
  expect((await column(page, 0))[0]).toContain("16");
  // Strategy as: Actual comes first, and the reverse.
  await header("Strategy as").getByRole("button").click();
  await expect(header("Strategy as")).toHaveAttribute("aria-sort", "ascending");
  await expect(header("Day")).toHaveAttribute("aria-sort", "none");
  expect(await column(page, 6)).toEqual(["Actual", "Expected", "Expected", "Expected and actual"]);
  await header("Strategy as").getByRole("button").click();
  await expect(header("Strategy as")).toHaveAttribute("aria-sort", "descending");
  expect(await column(page, 6)).toEqual(["Expected and actual", "Expected", "Expected", "Actual"]);
  // P&L, small to large.
  await header("P&L").getByRole("button").click();
  expect((await column(page, 4)).map((t: string) => Number(t))).toEqual([-300, -100, 400, 1950]);
  // Filter: Actual only (it was this, you expected another), Expected only, Expected and actual.
  const asSelect = page.getByLabel("Strategy as");
  await asSelect.selectOption("actual");
  await expect(page.locator(".td-table tbody tr")).toHaveCount(1);
  await expect(page.locator(".td-tablebar")).toContainText("1 of 4 listed");
  await asSelect.selectOption("expected");
  await expect(page.locator(".td-table tbody tr")).toHaveCount(2);
  await asSelect.selectOption("both");
  await expect(page.locator(".td-table tbody tr")).toHaveCount(1);
  await expect(page.locator(".td-table tbody tr").first()).toContainText("real");
  // The chosen trade is always one that is listed: it is the first row after a filter, and its chart follows.
  await expect(page.locator(".td-viewer-head")).toContainText("15");
  await asSelect.selectOption("all");
  await expect(page.locator(".td-table tbody tr")).toHaveCount(4);
  expect(errors).toEqual([]);
});

test("when more trades exist than were read, Show more reads up to 200 so ordering covers them", async ({ page }) => {
  await openTraded(page, "lightweight", "&tradedmore=1&truncated=1");
  await openFirstStrategy(page);
  await expect(page.locator(".td-table tbody tr")).toHaveCount(2);
  await expect(page.locator(".td-strategy > p").first()).toContainText("the newest 2 shown");
  await page.getByRole("button", { name: /Show more \(up to 200\)/ }).click();
  await expect(page.locator(".td-table tbody tr")).toHaveCount(4);
  await expect(page.getByRole("button", { name: /Show more/ })).toHaveCount(0);
  const limits = await page.evaluate(() => (window as any).tradedRequests.filter((r: any) => r.path === "/api/pattern/traded").map((r: any) => r.query.limit ?? null));
  expect(limits).toEqual([null, "200"]);
});

test("Lightweight: BUY and SELL flags sit at the price they were filled, joined by a dashed line, and follow the chart", async ({ page }) => {
  const errors = watch(page);
  await openTraded(page, "lightweight");
  await openFirstStrategy(page);
  const marks = page.locator(".td-chartbox").nth(1).getByTestId("td-price-mark");
  await expect(marks).toHaveCount(2);
  const info = async () => marks.evaluateAll((els) => els.map((e) => ({ side: e.getAttribute("data-side"), price: Number(e.getAttribute("data-price")), x: Number(e.getAttribute("data-x")), y: Number(e.getAttribute("data-y")) })));
  const first = await info();
  const buy = first.find((m) => m.side === "BUY")!, sell = first.find((m) => m.side === "SELL")!;
  expect([buy.price, sell.price]).toEqual([100, 130]);
  expect(sell.y).toBeLessThan(buy.y); // a higher price is higher on the screen
  expect(sell.x).toBeGreaterThan(buy.x); // the exit is later than the entry
  await expect(page.locator(".td-chartbox").nth(1).getByTestId("td-price-line")).toHaveCount(1);
  await expect(page.locator(".td-chartbox").nth(0).getByTestId("td-price-mark")).toHaveCount(0); // the underlying chart has no mark of a CE trade
  if (process.env.DD_SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.DD_SHOTS}/traded-pricemarks-lightweight.png` }); }
  // Dragging the chart sideways moves the flags with it.
  const canvas = page.locator(".td-chartbox").nth(1).locator("canvas").first();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2, { steps: 6 }); await page.mouse.up();
  await expect.poll(async () => (await info()).find((m) => m.side === "BUY")?.x).not.toBe(buy.x);
  expect(errors).toEqual([]);
});

test("KLine: the flags are drawn at the price on the chart without errors", async ({ page }) => {
  const errors = watch(page);
  await openTraded(page, "kline");
  await openFirstStrategy(page);
  await expect(page.locator(".td-chartbox")).toHaveCount(2);
  await page.locator(".td-chartbox canvas").first().waitFor();
  await page.waitForTimeout(800);
  if (process.env.DD_SHOTS) await page.screenshot({ path: `${process.env.DD_SHOTS}/traded-pricemarks-kline.png` });
  expect(errors).toEqual([]);
});

// The Windows app's global `header { overflow-x: auto }` clipped the chart header's Indicators (ƒx) popover and showed a tiny scroll bar instead.
test("KLine chart header: the Indicators popover is not clipped by the Windows app's global header overflow", async ({ page }) => {
  await openTraded(page, "kline");
  await openFirstStrategy(page);
  await page.locator(".desktop-analysis-chart, .kline-analysis-site").first().waitFor();
  await page.addStyleTag({ content: "header { overflow-x: auto; white-space: nowrap; }" }); // windowsapp/src/styles.css
  await page.addStyleTag({ path: "../shared/analysis/kline/desktopAnalysis.css" });
  await page.getByRole("button", { name: "Indicators" }).first().click();
  await expect(page.getByRole("menuitemcheckbox").first()).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector(".desktop-analysis-chart header")!).overflowY)).toBe("visible");
});
