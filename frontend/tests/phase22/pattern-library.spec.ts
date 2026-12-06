import { test, expect, type Page } from "@playwright/test";

const open = (page: Page, query = "") => page.goto(`/tests/phase22/pattern-library.html${query}`, { waitUntil: "domcontentloaded" });
const requests = (page: Page, path: string) =>
  page.evaluate((p) => (window as any).requests.filter((r: any) => r.path === p), path);
const loadOptionsChart = async (page: Page) => {
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Load Chart" }).click();
};

test("OTM mode: ATM from the 09:15 minute price, OTM input shown, no second-level or Max Price calls", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await expect(page.getByRole("button", { name: "Load Chart" })).toBeVisible();
  await loadOptionsChart(page);
  await expect(page.getByText("ATM: 24500")).toBeVisible();
  await expect(page.getByLabel("Max Price CE max price")).toHaveCount(0);
  const price = await requests(page, "/api/data/price-at");
  expect(price).toHaveLength(1);
  expect(price[0].query).toMatchObject({ symbol: "NIFTY", time: "09:15", granularity: "minute" });
  expect(await requests(page, "/api/data/options/find-strike-by-price")).toHaveLength(0);
  const options = await requests(page, "/api/pattern/ohlc/options");
  expect(options.map((r: any) => [r.query.right, r.query.strike]).sort()).toEqual([["CE", "24500"], ["PE", "24500"]]);
  expect(errors).toEqual([]);
});

test("Max Price mode on an index: a strike per side from the caps at 09:30 on minute data, OTM input hidden", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page, "?mode=threshold&ce=60&pe=45");
  await page.getByRole("button", { name: "Options", exact: true }).click();
  // The same Max Price dropdowns as the trading screen, starting from the Settings values (60 and 45 are not presets: "saved").
  await expect(page.getByLabel("Max Price CE max price")).toHaveValue("60");
  await expect(page.getByLabel("PE max price")).toHaveValue("45");
  await expect(page.getByLabel("Max Price CE max price").locator("option")).toHaveText(["₹30", "₹50", "₹75", "₹100", "₹125", "₹150", "₹60 (saved)"]);
  await expect(page.getByRole("spinbutton")).toHaveCount(0); // the OTM offset input is gone
  await page.getByRole("button", { name: "Load Chart" }).click();
  await expect(page.getByText("ATM: 24500")).toBeVisible();
  const picks = await requests(page, "/api/data/options/find-strike-by-price");
  expect(picks.map((r: any) => r.query)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ right: "CE", max_price: "60", reference_time: "09:30:00", granularity: "minute", symbol: "NIFTY" }),
      expect.objectContaining({ right: "PE", max_price: "45", reference_time: "09:30:00", granularity: "minute", symbol: "NIFTY" }),
    ]),
  );
  const options = await requests(page, "/api/pattern/ohlc/options");
  expect(options.map((r: any) => [r.query.right, r.query.strike]).sort()).toEqual([["CE", "24650"], ["PE", "24350"]]);
  expect(errors).toEqual([]);
});

test("Choosing another Max Price value loads with it and is saved to Settings like the trading screen", async ({ page }) => {
  await open(page, "?mode=threshold&ce=60&pe=45");
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByLabel("Max Price CE max price").selectOption("100");
  await page.getByLabel("PE max price").selectOption("75");
  const saved = (await requests(page, "/api/users/settings")).filter((r: any) => r.method === "PUT");
  expect(saved.map((r: any) => r.body)).toEqual([{ max_price_threshold_ce: 100 }, { max_price_threshold_pe: 75 }]);
  expect(await page.evaluate(() => [localStorage.getItem("maxPriceThresholdCE"), localStorage.getItem("maxPriceThresholdPE")])).toEqual(["100", "75"]);
  await page.getByRole("button", { name: "Load Chart" }).click();
  await expect(page.getByText("ATM: 24500")).toBeVisible();
  const picks = await requests(page, "/api/data/options/find-strike-by-price");
  expect(picks.map((r: any) => [r.query.right, r.query.max_price]).sort()).toEqual([["CE", "100"], ["PE", "75"]]);
});

test("Max Price dropdowns use the presets of the symbol (Sensex differs from Nifty)", async ({ page }) => {
  await open(page, "?mode=threshold&ce=100&pe=100");
  await page.getByRole("combobox").first().selectOption("BSESEN");
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByLabel("Max Price CE max price").locator("option")).toHaveText(["₹50", "₹100", "₹150", "₹200", "₹250"]);
});

test("the OTM setting shows the OTM box, not the Max Price dropdowns", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByLabel("Max Price CE max price")).toHaveCount(0);
  await expect(page.getByRole("spinbutton")).toHaveCount(1);
});

test("Max Price mode: a failed pick shows the server's reason and loads no wrong strike", async ({ page }) => {
  await open(page, "?mode=threshold&fail=1");
  await loadOptionsChart(page);
  await expect(page.getByText("No observed premium at or below the cap within 50 strikes")).toBeVisible();
  expect(await requests(page, "/api/pattern/ohlc/options")).toHaveLength(0);
});

test("Saving a Max Price chart stores both strikes", async ({ page }) => {
  await open(page, "?mode=threshold");
  await loadOptionsChart(page);
  await expect(page.getByText("ATM: 24500")).toBeVisible();
  await page.getByPlaceholder("New category name…").fill("Trend");
  await page.getByPlaceholder("New strategy name…").fill("Pullback");
  await page.getByRole("button", { name: "Save Annotations" }).click();
  await expect(page.getByText("Saved!")).toBeVisible();
  const posts = (await requests(page, "/api/pattern/chart")).filter((r: any) => r.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toMatchObject({ symbol: "NIFTY", instrument_type: "options", right: "CE", strike: 24650, strike_pe: 24350 });
});

test("a stock stays OTM whatever the setting says", async ({ page }) => {
  await open(page, "?mode=threshold");
  await page.getByRole("combobox").first().selectOption("RELIND");
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByRole("spinbutton")).toHaveCount(1);
  await expect(page.getByLabel("Max Price CE max price")).toHaveCount(0);
});

test("Reopening a saved chart uses its own PE strike", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page, "?saved=both");
  await page.getByRole("button", { name: /View/ }).click();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByText("CE 24650").first()).toBeVisible();
  await expect(page.getByText("PE 24350").first()).toBeVisible();
  const options = await requests(page, "/api/pattern/ohlc/options");
  expect(options.map((r: any) => [r.query.right, r.query.strike]).sort()).toEqual([["CE", "24650"], ["PE", "24350"]]);
  expect(errors).toEqual([]);
});

test("A chart saved before strike_pe still opens, with its one strike on both sides", async ({ page }) => {
  await open(page, "?saved=old");
  await page.getByRole("button", { name: /View/ }).click();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByText("PE 24500").first()).toBeVisible();
  const options = await requests(page, "/api/pattern/ohlc/options");
  expect(options.map((r: any) => [r.query.right, r.query.strike]).sort()).toEqual([["CE", "24500"], ["PE", "24500"]]);
});

test("Options charts: the Charts switch puts the underlying above the option panes or beside them, and remembers it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await loadOptionsChart(page);
  await expect(page.getByText("ATM: 24500")).toBeVisible();
  const group = page.getByRole("group", { name: "Chart layout" });
  await expect(group.getByRole("button", { name: "Stacked" })).toHaveAttribute("aria-pressed", "true"); // the page's look until it is chosen
  const geometry = () => page.evaluate(() => {
    const labels = [...document.querySelectorAll("span, div")].filter((el) => el.children.length === 0 && /Underlying|CE 24500|PE 24500/.test(el.textContent ?? ""));
    const rect = (re: RegExp) => labels.find((el) => re.test(el.textContent ?? ""))!.getBoundingClientRect();
    return { u: rect(/Underlying/), ce: rect(/CE 24500/) };
  });
  const stacked = await geometry();
  expect(stacked.ce.top).toBeGreaterThan(stacked.u.top + 50); // below the underlying
  await group.getByRole("button", { name: "Side by side" }).click();
  const side = await geometry();
  expect(Math.abs(side.ce.top - side.u.top)).toBeLessThan(40); // same row
  expect(side.ce.left).toBeGreaterThan(side.u.left + 50);
  expect(await page.evaluate(() => localStorage.getItem("tm.patterns.chartLayout"))).toBe("side");
  await page.reload({ waitUntil: "domcontentloaded" });
  await loadOptionsChart(page);
  await expect(page.getByRole("group", { name: "Chart layout" }).getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
});

test("Annotate: every chart has the drawing tools and a drawing is saved against its own contract, not placed as a mark", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await loadOptionsChart(page);
  await expect(page.getByText("ATM: 24500")).toBeVisible();
  // The underlying and the CE and PE charts each have Indicators and Draw.
  await expect(page.getByTitle("Drawing tools")).toHaveCount(3);
  await expect(page.getByTitle("Indicators")).toHaveCount(3);
  // Draw a horizontal line on the CE chart (the second canvas pane): one request saves it against the CE contract.
  await page.getByTitle("Drawing tools").nth(1).click();
  await page.getByRole("menuitem").filter({ hasText: "Horizontal Line" }).click();
  await page.waitForTimeout(300); // a click within 150 ms of choosing the tool is ignored
  const label = (await page.getByText("NIFTY CE 24500", { exact: true }).boundingBox())!; // the CE pane's title; its chart is below it
  await page.mouse.click(label.x + 160, label.y + 90);
  await expect.poll(async () => (await requests(page, "/api/desktop/v1/drawings")).filter((r: any) => r.method === "POST").length).toBe(1);
  const saved = (await requests(page, "/api/desktop/v1/drawings")).find((r: any) => r.method === "POST");
  expect(saved.body.instrument).toMatchObject({ kind: "option", underlying: "NIFTY", right: "CE", strike: 24500, expiry: "2026-10-20" });
  // It is a drawing, not an Entry / Exit mark.
  await expect(page.getByRole("button", { name: /Clear All/ })).toBeDisabled(); // no annotation was added
  expect(errors).toEqual([]);
});

test("the Underlying pane offers Day and Week (a view only, marks off); the option panes do not", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await page.getByRole("button", { name: "Load Chart" }).click();
  await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
  const history = async () => (await requests(page, "/api/desktop/v1/browse/history")).map((r: any) => r.query.interval);
  expect(await history()).not.toContain("1440"); // no Day or Week candles are read until one is chosen (a short chart may already page back a minute interval)
  expect(await history()).not.toContain("10080");
  await page.getByRole("button", { name: /^3m/ }).first().click();
  await expect(page.getByText("Week", { exact: true })).toBeVisible();
  await page.getByText("Day", { exact: true }).click();
  await expect.poll(history).toContain("1440");
  await page.getByRole("button", { name: /^Day/ }).first().click();
  await page.getByText("Week", { exact: true }).click();
  await expect.poll(history).toContain("10080");
  // Back to a minute interval: the page's own candles again, no new history request.
  const before = (await history()).filter((v: string) => v === "1440" || v === "10080").length;
  await page.getByRole("button", { name: /^Week/ }).first().click();
  await page.getByText("3 min", { exact: true }).click();
  await page.waitForTimeout(300);
  expect((await history()).filter((v: string) => v === "1440" || v === "10080").length).toBe(before);
  // The option panes keep minute intervals only.
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Load Chart" }).click();
  await expect(page.getByText("ATM: 24500")).toBeVisible();
  await page.getByRole("button", { name: /^3m/ }).nth(1).click();
  await expect(page.getByText("Week", { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});
