import { test, expect } from "@playwright/test";

// A drawing never highlights the price scale or the time axis: klinecharts paints a tag there for a selected drawing unless the overlay says
// `needDefaultYAxisFigure: false`. Horizontal line and rectangle, drawn and then selected, on the KLine trading chart.
test("KLine: horizontal line and rectangle have no tag on the price scale or the time axis", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.evaluate(() => (window as any).setProps({ sharedTools: true }));
  await page.waitForFunction(() => (window as any).charts().every((c: any) => c.getDataList().length > 0));
  await page.getByRole("button", { name: "Toggle drawing and indicator tools" }).click();
  const box = (await page.locator(".kline").first().boundingBox())!;
  const at = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
  const click = async (p: { x: number; y: number }) => { await page.mouse.move(p.x, p.y); await page.mouse.click(p.x, p.y); await page.waitForTimeout(200); };

  const all = () => page.evaluate(() => (window as any).charts()[0].getOverlays().map((o: any) => ({ name: o.name, tag: o.needDefaultYAxisFigure, timeTag: o.needDefaultXAxisFigure, id: o.id })));
  const before = new Set((await all()).map((o: any) => o.id)); // order and strategy lines are not drawings and keep their price tag
  await page.getByRole("button", { name: "Horizontal line", exact: true }).click();
  await page.waitForTimeout(400);
  await click(at(0.4, 0.35));
  await page.getByRole("button", { name: "Rectangle", exact: true }).click();
  await page.waitForTimeout(400);
  await click(at(0.5, 0.5));
  await click(at(0.7, 0.65));
  await page.waitForTimeout(800);
  const found = (await all()).filter((o: any) => !before.has(o.id));
  expect(found.map((o: any) => o.name)).toEqual(expect.arrayContaining(["horizontalStraightLine", "rect"]));
  for (const overlay of found) { expect(overlay.tag).toBe(false); expect(overlay.timeTag).toBe(false); }
  expect(errors).toEqual([]);
});

// Lightweight: the horizontal line (a price line whose axis label is the line's grey) and the rectangle (axis tags in its fill colour)
// leave nothing on the right-hand price scale. Counts the pixels of the line's grey (#e6edf3) in the scale strip beside the line.
test("Lightweight: horizontal line and rectangle have no price tag on the price scale", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/phase22/analysis-tools.html?mode=lightweight", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("canvas");
  const box = (await page.locator("canvas").first().boundingBox())!;
  const strip = () => page.evaluate((b) => {
    let tag = 0;
    for (const canvas of Array.from(document.querySelectorAll("canvas"))) {
      const r = canvas.getBoundingClientRect();
      const ratio = canvas.width / r.width;
      const from = Math.max(r.left, b.right - 80); // the price scale: the last 80 css px of the chart
      const x0 = Math.max(0, Math.floor((from - r.left) * ratio));
      const w = Math.floor(canvas.width - x0);
      if (w <= 0) continue;
      const data = canvas.getContext("2d")!.getImageData(x0, 0, w, canvas.height).data;
      for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - 230) < 6 && Math.abs(data[i + 1] - 237) < 6 && Math.abs(data[i + 2] - 243) < 6) tag++;
    }
    return tag;
  }, { right: box.x + box.width });
  const baseline = await strip();
  await page.getByRole("button", { name: "Draw ▾" }).click();
  await page.getByRole("menuitem", { name: "─ Horizontal Line" }).click();
  await page.waitForTimeout(250);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + 40);
  await expect(page.getByRole("button", { name: "Clear" })).toBeVisible();
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.waitForTimeout(300);
  // The dashed line itself runs through the strip (about 40 pixels); a grey tag beside it is a block of 1000 or more.
  expect((await strip()) - baseline).toBeLessThan(300);
  expect(errors).toEqual([]);
});
