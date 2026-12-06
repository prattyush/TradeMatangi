import { test, expect } from "@playwright/test";
import assert from "node:assert/strict";

test("Day and Swing chart rendering, release-only Real edits, drawings and renderer switching", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const patches = () =>
    page.evaluate(
      () =>
        (window as any).requests.filter(
          (r) => r.method === "PATCH" && r.url.includes("/api/orders/"),
        ).length,
    );
  await page.goto("/tests/phase22/harness.html", {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(
    () => (window as any).chart().getDataList().at(-1)?.high === 109,
  );
  assert.equal(await patches(), 0);
  const initial = await page.evaluate(() =>
    (window as any).chart().getDataList().at(-1),
  );
  assert.equal(initial.open, 103);
  assert.equal(initial.high, 109);
  assert.equal(initial.close, 107);
  console.log(
    "PASS real chart initially uses the existing data APIs without order writes",
  );
  const position = await page.evaluate(() => {
    const chart = (window as any).chart(),
      rect = document.querySelector(".kline").getBoundingClientRect();
    const p = chart.convertToPixel(
      [{ timestamp: chart.getDataList().at(-1).timestamp, value: 105 }],
      { paneId: "candle_pane" },
    )[0];
    return { x: rect.x + 350, y: rect.y + p.y };
  });
  await page.mouse.move(position.x, position.y);
  await page.mouse.down();
  await page.mouse.move(position.x, position.y - 35, { steps: 8 });
  assert.equal(await patches(), 0);
  await page.mouse.up();
  await page.waitForFunction(() =>
    (window as any).requests.some((r) => r.method === "PATCH"),
  );
  assert.equal(await patches(), 1);
  // No "awaiting broker confirmation" proposal line: only the order's own label remains.
  assert.equal(await page.locator(".order-line-label").count(), 1);
  console.log("PASS physical drag sends one write only on release");
  await page
    .getByRole("button", { name: "Toggle drawing and indicator tools" })
    .click();
  await page
    .locator(".website-kline-tools button")
    .filter({ hasText: /^MA$/ })
    .click();
  await page
    .getByRole("button", { name: "Horizontal line", exact: true })
    .click();
  const rect = await page.locator(".kline").boundingBox();
  await page.mouse.click(rect.x + 400, rect.y + 250);
  await page.waitForFunction(() =>
    (window as any).requests.some(
      (r) => r.method === "POST" && r.url.endsWith("/drawings"),
    ),
  );
  assert.equal(await page.evaluate(() => (window as any).drawings.length), 1);
  console.log(
    "PASS a completed drawing persists to the existing drawing endpoint",
  );
  await page.getByTitle("delete selected drawing").click();
  await page.waitForFunction(() => (window as any).drawings.length === 0);
  console.log("PASS selected drawing deletion persists");
  const writesBefore = await patches();
  await page.evaluate(() => (window as any).switchRenderer("lightweight"));
  await page.waitForFunction(() => !document.querySelector(".website-kline"));
  await page.evaluate(() => (window as any).switchRenderer("kline"));
  await page.waitForSelector(".website-kline canvas");
  await page.waitForTimeout(100);
  assert.equal(await patches(), writesBefore);
  await page
    .getByRole("button", { name: "Toggle drawing and indicator tools" })
    .click();
  assert.equal(
    await page
      .locator(".website-kline-tools button")
      .filter({ hasText: /^MA$/ })
      .getAttribute("aria-pressed"),
    "true",
  );
  console.log(
    "PASS switching both ways preserves KLine indicator selection and sends no order writes",
  );
  await page.evaluate(() =>
    (window as any).setProps({
      onPriceSelect: (price) => ((window as any).picked = price),
    }),
  );
  const nextRect = await page.locator(".kline").boundingBox();
  await page.mouse.click(nextRect.x + nextRect.width - 100, nextRect.y + 100);
  await page.waitForFunction(
    () => Number.isFinite((window as any).picked) && (window as any).picked > 0,
  );
  console.log("PASS price picking works in chart space");
  await page.evaluate(() =>
    (window as any).setProps({
      onPriceSelect: null,
      historyMode: "replay",
      paneType: "options",
      right: "CE",
      strike: 24000,
      expiry: "2026-10-20",
      markerSessionKey: "replay-case",
      openOrders: [],
    }),
  );
  await page.waitForSelector(".website-kline canvas");
  await page.waitForTimeout(150);
  await page.waitForFunction(
    () => (window as any).chart().getDataList().at(-1)?.open === 103,
  );
  const replay = await page.evaluate(() =>
    (window as any)
      .chart()
      .getDataList()
      .map((c) => c.timestamp / 1000),
  );
  const cutoff = Date.parse("2026-10-16T09:24:00Z") / 1000;
  assert(replay.every((time) => time <= cutoff));
  assert(replay.includes(cutoff));
  console.log(
    "PASS replay full-day options history does not reveal future candles",
  );
  await page.evaluate(() =>
    (window as any).setProps({
      completedBar: {
        time: Date.parse("2026-10-16T09:24:00Z") / 1000,
        open: 103,
        high: 120,
        low: 99,
        close: 110,
      },
    }),
  );
  await page.waitForFunction(
    () => (window as any).chart().getDataList().at(-1).high === 120,
  );
  console.log("PASS Stepwise completed-bar correction survives batched ticks");
  await page.evaluate(() =>
    (window as any).setProps({
      externalCandles: [
        {
          time: Date.parse("2026-10-15T09:15:00Z") / 1000,
          open: 100,
          high: 110,
          low: 90,
          close: 108,
        },
        {
          time: Date.parse("2026-10-16T09:15:00Z") / 1000,
          open: 108,
          high: 112,
          low: 100,
          close: 110,
        },
      ],
      swingChart: true,
      intervalMinutes: 1440,
      markerSessionKey: "swing-case",
      paneType: "equity",
      right: undefined,
      strike: undefined,
      expiry: undefined,
    }),
  );
  await page.waitForSelector(".website-kline canvas");
  await page.waitForTimeout(100);
  assert.equal(
    await page.evaluate(() => (window as any).chart().getDataList().length),
    2,
  );
  console.log("PASS Swing external-candle rendering works");
  await page.setViewportSize({ width: 800, height: 650 });
  await page.waitForTimeout(100);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= (window as any).innerWidth,
    ),
  );
  console.log("PASS resizing does not introduce horizontal overflow");
  assert.deepEqual(errors, []);
  console.log("PASS no browser runtime errors");
});

test("renderer switching waits for an outstanding modification and keeps its reconciliation state", async ({
  page,
}) => {
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(
    () => (window as any).chart().getDataList().length > 0,
  );
  await page.evaluate(() => ((window as any).waitForEdit = true));
  const position = await page.evaluate(() => {
    const chart = (window as any).chart(),
      rect = document.querySelector(".kline")!.getBoundingClientRect();
    const p = chart.convertToPixel(
      [{ timestamp: chart.getDataList().at(-1).timestamp, value: 105 }],
      { paneId: "candle_pane" },
    )[0];
    return { x: rect.x + 350, y: rect.y + p.y };
  });
  await page.mouse.move(position.x, position.y);
  await page.mouse.down();
  await page.mouse.move(position.x, position.y - 30, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(
    () => typeof (window as any).releaseEdit === "function",
  );
  await page.evaluate(() => (window as any).switchRenderer("lightweight"));
  await expect(page.locator(".website-kline")).toHaveCount(1);
  await page.evaluate(() => (window as any).releaseEdit());
  await expect(page.locator(".website-kline")).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as any).requests.filter((r: any) => r.method === "PATCH")
          .length,
    ),
  ).toBe(1);
});

test("a definite broker rejection restores the confirmed line", async ({
  page,
}) => {
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(
    () => (window as any).chart().getDataList().length > 0,
  );
  await page.evaluate(() => ((window as any).rejectEdit = true));
  const position = await page.evaluate(() => {
    const chart = (window as any).chart(),
      rect = document.querySelector(".kline")!.getBoundingClientRect();
    const p = chart.convertToPixel(
      [{ timestamp: chart.getDataList().at(-1).timestamp, value: 105 }],
      { paneId: "candle_pane" },
    )[0];
    return { x: rect.x + 350, y: rect.y + p.y };
  });
  await page.mouse.move(position.x, position.y);
  await page.mouse.down();
  await page.mouse.move(position.x, position.y - 30, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as any).notifications().join("\n"))).toContain("Rejected for test");
  // Errors use the app notification flow (like preprod), never an in-chart banner.
  await expect(page.locator(".website-kline-error")).toHaveCount(0);
  await expect(page.locator(".order-line-label")).toHaveCount(1);
});

test("failed drawing creation stays visible and explicit refresh can reload saved state", async ({
  page,
}) => {
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(
    () => (window as any).chart().getDataList().length > 0,
  );
  await page.evaluate(() => ((window as any).failDrawingSave = true));
  await page
    .getByRole("button", { name: "Toggle drawing and indicator tools" })
    .click();
  await page
    .getByRole("button", { name: "Horizontal line", exact: true })
    .click();
  const rect = await page.locator(".kline").boundingBox();
  await page.mouse.click(rect!.x + 400, rect!.y + 250);
  await expect.poll(() => page.evaluate(() => (window as any).notifications().join("\n"))).toContain("Drawing revision conflict");
  // Errors use the app notification flow (like preprod), never an in-chart banner.
  await expect(page.locator(".website-kline-error")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).drawings.length)).toBe(0);
  const localDrawingCount = () =>
    page.evaluate(
      () =>
        (window as any)
          .chart()
          .getOverlays()
          .filter(
            (o: any) =>
              !o.extendData?.orderId &&
              !o.extendData?.strategyId &&
              o.name !== "desktopTradeMarker",
          ).length,
    );
  expect(await localDrawingCount()).toBe(1);
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Refresh chart and drawings" })
    .click();
  await expect.poll(localDrawingCount).toBe(0);
});

test("failed drawing deletion retains both the saved drawing and its visible shape", async ({
  page,
}) => {
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(
    () => (window as any).chart().getDataList().length > 0,
  );
  await page
    .getByRole("button", { name: "Toggle drawing and indicator tools" })
    .click();
  await page
    .getByRole("button", { name: "Horizontal line", exact: true })
    .click();
  const rect = await page.locator(".kline").boundingBox();
  await page.mouse.click(rect!.x + 400, rect!.y + 250);
  await page.waitForFunction(() => (window as any).drawings.length === 1);
  await page.evaluate(() => ((window as any).failDrawingDelete = true));
  await page.getByTitle("delete selected drawing").click();
  await expect.poll(() => page.evaluate(() => (window as any).notifications().join("\n"))).toContain("Drawing revision conflict");
  // Errors use the app notification flow (like preprod), never an in-chart banner.
  await expect(page.locator(".website-kline-error")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).drawings.length)).toBe(1);
  expect(
    await page.evaluate(
      () =>
        (window as any)
          .chart()
          .getOverlays()
          .filter(
            (o: any) =>
              !o.extendData?.orderId &&
              !o.extendData?.strategyId &&
              o.name !== "desktopTradeMarker",
          ).length,
    ),
  ).toBe(1);
});

test("website Day markers show the open cycle and can reveal closed cycles", async ({
  page,
}) => {
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(
    () => (window as any).chart().getDataList().length > 0,
  );
  await page.evaluate(() => {
    const base = Date.parse("2026-10-16T09:15:00Z") / 1000;
    const fill = {
      session_id: "session",
      user_id: "owner",
      symbol: "NIFTY",
      side: "BUY",
      quantity: 50,
      price: 102,
      timestamp: base,
      commission: 1,
    };
    (window as any).setProps({
      trades: [
        { ...fill, trade_id: "closed-buy" },
        {
          ...fill,
          trade_id: "closed-sell",
          side: "SELL",
          timestamp: base + 180,
        },
        { ...fill, trade_id: "open-buy", timestamp: base + 540 },
      ],
    });
  });
  const markerCount = () =>
    page.evaluate(
      () =>
        (window as any)
          .chart()
          .getOverlays()
          .filter((o: any) => o.name === "desktopTradeMarker").length,
    );
  await expect.poll(markerCount).toBe(1);
  await page
    .getByRole("button", { name: "All markers", exact: true })
    .click();
  await expect.poll(markerCount).toBe(3);
  expect(
    await page.evaluate(() =>
      (window as any).requests.some((r: any) => r.method === "PATCH"),
    ),
  ).toBe(false);
});

test("Swing Futures drawings retain their exact expiry and derivatives venue", async ({
  page,
}) => {
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.evaluate(() => {
    const time = Date.parse("2026-10-16T09:15:00Z") / 1000;
    (window as any).setProps({
      swingChart: true,
      liveChart: false,
      externalCandles: [{ time, open: 100, high: 110, low: 95, close: 105 }],
      paneType: "futures",
      expiry: "2026-10-27",
      intervalMinutes: 1440,
      openOrders: [],
      markerSessionKey: "future",
    });
  });
  await page.waitForFunction(
    () => document.querySelector(".kline") && (window as any).chart()?.getDataList().length === 1,
  );
  await page
    .getByRole("button", { name: "Toggle drawing and indicator tools" })
    .click();
  await page
    .getByRole("button", { name: "Horizontal line", exact: true })
    .click();
  const rect = await page.locator(".kline").boundingBox();
  await page.mouse.click(rect!.x + 400, rect!.y + 150);
  await page.waitForFunction(() => (window as any).drawings.length === 1);
  expect(
    await page.evaluate(() => (window as any).drawings[0].instrument),
  ).toEqual({
    kind: "future",
    underlying: "NIFTY",
    exchange: "NFO",
    expiry: "2026-10-27",
  });
  expect(await page.locator(".candle-close").count()).toBe(0);
});

test("a drawing cannot be deleted before its pending creation is acknowledged", async ({
  page,
}) => {
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(
    () => (window as any).chart().getDataList().length > 0,
  );
  await page.evaluate(() => ((window as any).waitForDrawingSave = true));
  await page
    .getByRole("button", { name: "Toggle drawing and indicator tools" })
    .click();
  await page
    .getByRole("button", { name: "Horizontal line", exact: true })
    .click();
  const rect = await page.locator(".kline").boundingBox();
  await page.mouse.click(rect!.x + 400, rect!.y + 250);
  await page.waitForFunction(
    () => typeof (window as any).releaseDrawingSave === "function",
  );
  await page.getByTitle("delete selected drawing").click();
  await expect(
    page.getByText("This drawing is saving; try again when it finishes."),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as any).requests.filter((r: any) => r.method === "DELETE")
          .length,
    ),
  ).toBe(0);
  await page.evaluate(() => (window as any).releaseDrawingSave());
  await page.waitForFunction(() => (window as any).drawings.length === 1);
  await page.getByTitle("delete selected drawing").click();
  await page.waitForFunction(() => (window as any).drawings.length === 0);
});

test("Lightweight and KLine share one set of saved drawings, and the indicator choices return", async ({
  page,
}) => {
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  // A horizontal line drawn in KLine ...
  await page
    .getByRole("button", { name: "Toggle drawing and indicator tools" })
    .click();
  await page
    .getByRole("button", { name: "Horizontal line", exact: true })
    .click();
  const kline = await page.locator(".kline").boundingBox();
  await page.mouse.click(kline!.x + 400, kline!.y + 250);
  await page.waitForFunction(() => (window as any).drawings.length === 1);
  // ... is on the Lightweight chart (the old behaviour kept Lightweight drawings in the browser only).
  await page.evaluate(() => (window as any).switchRenderer("lightweight"));
  await page.waitForSelector(".tv-lightweight-charts");
  await expect(
    page.getByRole("button", { name: "Clear", exact: true }),
  ).toBeVisible();
  await page.getByTitle("Indicators", { exact: true }).click();
  await page.getByLabel("EMA 9/21", { exact: true }).uncheck();
  await page.getByTitle("Indicators", { exact: true }).click();
  // A trend line drawn in Lightweight is saved as the same kind of record ...
  await page.getByTitle("Drawing tools", { exact: true }).click();
  await page.getByText("↗ Trend Line", { exact: true }).click();
  await page.waitForTimeout(250); // the click that chose the tool is ignored for a moment
  const rect = await page.locator(".tv-lightweight-charts").boundingBox();
  await page.mouse.click(rect!.x + rect!.width * 0.4, rect!.y + rect!.height * 0.4);
  await page.waitForTimeout(550);
  await page.mouse.click(rect!.x + rect!.width * 0.55, rect!.y + rect!.height * 0.5);
  await page.waitForFunction(() => (window as any).drawings.length === 2);
  expect(
    await page.evaluate(() => (window as any).drawings.map((d: any) => d.drawing.tool).sort()),
  ).toEqual(["Horizontal", "Trend"]);
  // ... and shows on the KLine chart.
  await page.evaluate(() => (window as any).switchRenderer("kline"));
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(() =>
    (window as any).chart().getOverlays().some((o: any) => o.name === "segment"),
  );
  // Deleting it in Lightweight deletes it for KLine too.
  await page.evaluate(() => (window as any).switchRenderer("lightweight"));
  await page.waitForSelector(".tv-lightweight-charts");
  await expect(
    page.getByRole("button", { name: "Clear", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForFunction(() => (window as any).drawings.length === 1);
  await page.evaluate(() => (window as any).switchRenderer("kline"));
  await page.waitForSelector(".website-kline canvas");
  await page.waitForFunction(() =>
    (window as any).chart().getOverlays().some((o: any) => o.name === "horizontalStraightLine"),
  );
  expect(
    await page.evaluate(() =>
      (window as any).chart().getOverlays().some((o: any) => o.name === "segment"),
    ),
  ).toBe(false);
  // The indicator choice still comes back, and nothing was written through a PATCH.
  await page.evaluate(() => (window as any).switchRenderer("lightweight"));
  await page.waitForSelector(".tv-lightweight-charts");
  await page.getByTitle("Indicators", { exact: true }).click();
  await expect(page.getByLabel("EMA 9/21", { exact: true })).not.toBeChecked();
  expect(
    await page.evaluate(() =>
      (window as any).requests.some((r: any) => r.method === "PATCH"),
    ),
  ).toBe(false);
});

test('KLine respects authoritative and unavailable website P&L', async ({page}) => {
  await page.goto('/tests/phase22/harness.html');
  await page.waitForSelector('.website-kline canvas');
  await page.waitForFunction(() => (window as any).chart().getDataList().length > 0);
  await page.evaluate(() => (window as any).setProps({pnl:123.45,pnlAvailable:true}));
  await expect(page.locator('.position-pnl-label')).toHaveText('+123.45');
  await page.evaluate(() => (window as any).setProps({pnlAvailable:false,latestTick:null}));
  await expect(page.locator('.position-pnl-label')).toHaveText('—');
  await page.evaluate(() => (window as any).setProps({pnlAvailable:true,pnl:-50,pnlPctMode:true,sessionCapital:1000}));
  await expect(page.locator('.position-pnl-label')).toHaveText('-5.00%');
});

test('KLine bar P&L shows the day milestone and can be hidden', async ({page}) => {
  await page.goto('/tests/phase22/harness.html');
  await page.waitForSelector('.website-kline canvas');
  await page.waitForFunction(() => (window as any).chart().getDataList().length > 0);
  const milestones = (aggregatePnl:number) => (window as any).setProps({pnl:999,pnlAvailable:true,sessionCapital:100000,aggregatePnl,pnlDisplay:{mode:'milestones',maxWinPct:9,maxLossPct:6,showBarLabel:true}});
  await page.evaluate(milestones, 2000);
  await expect(page.locator('.position-pnl-label')).toHaveText('—');
  await page.evaluate(milestones, 3000);
  await expect(page.locator('.position-pnl-label')).toHaveText('Win 1/3');
  await page.evaluate(milestones, 6500);
  await expect(page.locator('.position-pnl-label')).toHaveText('Win 2/3');
  await page.evaluate(milestones, -4000);
  await expect(page.locator('.position-pnl-label')).toHaveText('Loss 2/3');
  await page.evaluate(milestones, -9000);
  await expect(page.locator('.position-pnl-label')).toHaveText('Max loss');
  await page.evaluate(() => (window as any).setProps({pnlDisplay:{mode:'milestones',maxWinPct:9,maxLossPct:6,showBarLabel:false}}));
  await expect(page.locator('.position-pnl-label')).toHaveCount(0);
  await page.evaluate(() => (window as any).setProps({pnlDisplay:{mode:'currency',maxWinPct:9,maxLossPct:6,showBarLabel:false}}));
  await expect(page.locator('.position-pnl-label')).toHaveCount(0);
  await page.evaluate(() => (window as any).setProps({pnl:123.45,pnlDisplay:{mode:'currency',maxWinPct:9,maxLossPct:6,showBarLabel:true}}));
  await expect(page.locator('.position-pnl-label')).toHaveText('+123.45');
});

test('inactive-pane tools activate their own chart before drawing', async ({page}) => {
  await page.goto('/tests/phase22/harness.html');
  await page.waitForSelector('.website-kline canvas');
  await page.waitForFunction(() => (window as any).chart().getDataList().length > 0);
  await page.evaluate(() => (window as any).setProps({isActive:false,onActivate:()=>{
    (window as any).activations=((window as any).activations??0)+1;
    (window as any).setProps({isActive:true});
  }}));
  await page.getByRole('button',{name:'Toggle drawing and indicator tools'}).click();
  await page.getByRole('button',{name:'Horizontal line',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).activations??0)).toBeGreaterThan(0);
  const rect=await page.locator('.kline').boundingBox();
  await page.mouse.click(rect!.x+400,rect!.y+250);
  await page.waitForFunction(()=>(window as any).drawings.length===1);
});

test('strategy edits block overlapping releases and recover after rejection', async ({page})=>{
  await page.goto('/tests/phase22/harness.html');
  await page.waitForSelector('.website-kline canvas');
  await page.waitForFunction(()=>(window as any).chart().getDataList().length>0);
  await page.evaluate(()=>(window as any).setProps({openOrders:[],strategyPaneActive:true,
    targetProfitStrategies:[{strategy_id:'s1',strategy_type:'UnderlyingStoploss',status:'RUNNING',symbol:'NIFTY',right:null,price:104}],
    onStrategyDrag:()=>{(window as any).strategyCalls=((window as any).strategyCalls??0)+1;return new Promise((_resolve,reject)=>{(window as any).rejectStrategy=()=>reject(new Error('Rejected strategy update'))})},
  }));
  await page.waitForFunction(()=>(window as any).chart().getOverlays().some((o:any)=>o.extendData?.strategyId));
  const release=()=>page.evaluate(()=>{const o=(window as any).chart().getOverlays().find((o:any)=>o.extendData?.strategyId);o.onPressedMoveEnd({overlay:{id:o.id,points:[{value:103}]}})});
  await release();await release();
  await expect.poll(()=>page.evaluate(()=>(window as any).strategyCalls)).toBe(1);
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));
  await expect(page.locator('.website-kline')).toHaveCount(1);
  await page.evaluate(()=>(window as any).rejectStrategy());
  await expect(page.locator('.website-kline')).toHaveCount(0);
  await page.evaluate(()=>(window as any).switchRenderer('kline'));
  await page.waitForSelector('.website-kline canvas');
  await page.waitForFunction(()=>(window as any).chart().getOverlays().some((o:any)=>o.extendData?.strategyId));
  await release();
  await expect.poll(()=>page.evaluate(()=>(window as any).strategyCalls)).toBe(2);
  await page.evaluate(()=>(window as any).rejectStrategy());
});

for(const drawing of [
  {label:'▲ Buy Marker',clicks:1,marker:'arrowUp'},
  {label:'▼ Sell Marker',clicks:1,marker:'arrowDown'},
  {label:'─ Horizontal Line',clicks:1},
  {label:'↗ Trend Line',clicks:2},
  {label:'◫ Fib Retracement',clicks:2},
  {label:'▭ Rectangle',clicks:2},
  {label:'⚡ Risk:Reward',clicks:2},
])test(`Lightweight ${drawing.label} survives switching and Clear`,async({page})=>{
  await page.goto('/tests/phase22/harness.html');
  await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));
  await page.waitForSelector('.tv-lightweight-charts');
  await page.waitForFunction(()=>((window as any).lastCandles?.length??0)>0);
  // Inspect real series without adding a production test interface.
  await page.evaluate(async()=>{
    const url=performance.getEntriesByType('resource').find(r=>/deps\/lightweight-charts/.test(r.name))!.name;
    const {createChart}=await import(/* @vite-ignore */ url);
    const element=document.createElement('div');document.body.append(element);
    const chart=createChart(element,{width:10,height:10});
    const proto=Object.getPrototypeOf(chart),add=proto.addLineSeries,remove=proto.removeSeries;
    (window as any).capturedSeries=[];(window as any).invalidRemovals=0;
    proto.addLineSeries=function(...args:any[]){const s=add.apply(this,args);(window as any).capturedSeries.push(s);return s};
    proto.removeSeries=function(s:any){if(!s)(window as any).invalidRemovals++;return remove.call(this,s)};
    chart.remove();element.remove();
  });
  await page.getByTitle('Drawing tools',{exact:true}).click();
  await page.getByText(drawing.label,{exact:true}).click();
  await page.waitForTimeout(250); // the click that chose the tool is ignored for a moment
  const rect=await page.locator('.tv-lightweight-charts').boundingBox();
  for(let i=0;i<drawing.clicks;i++){
    await page.mouse.click(rect!.x+rect!.width*(.4+i*.12),rect!.y+rect!.height*(.4+i*.1));
    // Separate clicks so the chart does not interpret the second point as a double-click.
    await page.waitForTimeout(550);
  }
  await expect(page.getByRole('button',{name:'Clear',exact:true})).toBeVisible();
  const capture=()=>page.evaluate(()=>(window as any).capturedSeries.map((s:any)=>({data:s.data(),markers:s.markers(),color:s.options().color,lineVisible:s.options().lineVisible})));
  const before=await capture();
  await page.evaluate(()=>(window as any).switchRenderer('kline'));
  await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>{(window as any).capturedSeries=[];return (window as any).switchRenderer('lightweight')});
  await page.waitForSelector('.tv-lightweight-charts');
  await expect(page.getByRole('button',{name:'Clear',exact:true})).toBeVisible();
  const after=await capture();
  for(const series of before)expect(after).toContainEqual(series);
  if(drawing.marker)expect(after.some((s:any)=>s.markers.some((m:any)=>m.shape===drawing.marker))).toBe(true);
  await page.getByRole('button',{name:'Clear',exact:true}).click();
  await expect(page.getByRole('button',{name:'Clear',exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).invalidRemovals)).toBe(0);
});

test('Lightweight trading chart: click a pending order line or a strategy line, Shift, click the new price', async ({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/tests/phase22/harness.html');
  await page.waitForSelector('.website-kline canvas');
  // Reach the real series (no test interface in production code) to turn a price into a pixel row.
  await page.evaluate(async()=>{
    const url=performance.getEntriesByType('resource').find(r=>/deps\/lightweight-charts/.test(r.name))!.name;
    const {createChart}=await import(/* @vite-ignore */ url);
    const element=document.createElement('div');document.body.append(element);
    const chart=createChart(element,{width:10,height:10});
    const proto=Object.getPrototypeOf(chart),add=proto.addCandlestickSeries;
    proto.addCandlestickSeries=function(...args:any[]){const s=add.apply(this,args);(window as any).candleSeries=s;return s};
    chart.remove();element.remove();
  });
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));
  await page.waitForSelector('.tv-lightweight-charts');
  await page.waitForFunction(()=>((window as any).lastCandles?.length??0)>0);
  await page.evaluate(()=>(window as any).setProps({
    strategyPaneActive:true,strategyPosition:{symbol:'NIFTY',side:'LONG',quantity:50,avg_entry_price:100,entry_commission:1},
    targetProfitStrategies:[{strategy_id:'s1',strategy_type:'TargetProfit',status:'RUNNING',symbol:'NIFTY',right:null,target_profit_value:107.5,target_profit_is_pct:false,target_profit_size:'full'}],
    onStrategyDrag:async(id:string,price:number)=>{(window as any).strategyShifts=[...((window as any).strategyShifts??[]),{id,price}]},
  }));
  const rect=await page.locator('.tv-lightweight-charts').boundingBox();
  const row=(price:number)=>page.evaluate((p)=>(window as any).candleSeries.priceToCoordinate(p) as number,price);
  const click=async(price:number)=>{
    const y=await row(price);
    await page.mouse.move(rect!.x+160,rect!.y+y,{steps:4});
    await page.waitForTimeout(150);
    await page.mouse.down();await page.waitForTimeout(40);await page.mouse.up();
    await page.waitForTimeout(250);
  };
  const patches=()=>page.evaluate(()=>(window as any).requests.filter((r:any)=>r.method==='PATCH'));

  // The pending SELL limit at 105: click picks it, Escape drops it.
  await click(105);
  const bar=page.getByRole('toolbar',{name:/Sell L 105.00 selected/});
  await expect(bar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('toolbar')).toHaveCount(0);
  expect(await patches()).toHaveLength(0);

  // Pick, Shift, click 109: one PATCH with the new limit price (a multiple of the 0.05 tick), and the broker book is read back.
  await click(105);
  await bar.getByRole('button',{name:'Shift'}).click();
  await expect(page.getByText('click the new price')).toBeVisible();
  await click(109);
  await expect.poll(async()=>(await patches()).length).toBe(1);
  const sent=(await patches())[0].body;
  expect(Math.abs(sent.limit_price-109)).toBeLessThan(0.6);
  expect(Math.round(sent.limit_price*100)%5).toBe(0);
  await expect(page.getByRole('toolbar')).toHaveCount(0);

  // The strategy target line at 107.5: pick, Shift, click: the strategy price is updated through the host, snapped to 0.05.
  await click(107.5);
  const strategyBar=page.getByRole('toolbar',{name:/Target 107.50 selected/});
  await expect(strategyBar).toBeVisible();
  await strategyBar.getByRole('button',{name:'Shift'}).click();
  await click(103);
  await expect.poll(()=>page.evaluate(()=>(window as any).strategyShifts?.length??0)).toBe(1);
  const shifted=await page.evaluate(()=>(window as any).strategyShifts[0]);
  expect(shifted.id).toBe('s1');
  expect(Math.abs(shifted.price-103)).toBeLessThan(0.6);
  expect(Math.round(shifted.price*100)%5).toBe(0);

  // Empty chart picks nothing.
  await click(101);
  await expect(page.getByRole('toolbar')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('one collapsible tools panel controls only the active KLine chart', async ({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).setProps({sharedTools:true}));
  await expect(page.locator('.website-kline')).toHaveCount(2);
  await page.waitForFunction(()=>(window as any).charts().every((c:any)=>c.getDataList().length>0));
  await expect(page.getByRole('button',{name:'Toggle drawing and indicator tools'})).toHaveCount(1);
  await page.getByRole('button',{name:'Toggle drawing and indicator tools'}).click();
  await expect(page.locator('.website-chart-tools-name')).toHaveText('NIFTY');
  await page.locator('.website-chart-tools button').filter({hasText:/^MA$/}).click();
  const second=await page.locator('.kline').nth(1).boundingBox();await page.mouse.click(second!.x+100,second!.y+100);
  await expect(page.locator('.website-chart-tools-name')).toContainText('24000 PE');
  await expect(page.locator('.website-chart-tools button').filter({hasText:/^MA$/})).toHaveAttribute('aria-pressed','false');
  await page.getByRole('button',{name:'Horizontal line',exact:true}).click();
  await page.waitForFunction(()=>(window as any).charts()[1].getOverlays().length>0);
  await page.waitForTimeout(550); // Keep activation and placement distinct from a chart double-click.
  await page.mouse.click(second!.x+150,second!.y+180);
  await page.waitForFunction(()=>(window as any).drawings.length===1);
  expect(await page.evaluate(()=>(window as any).drawings[0].instrument.right)).toBe('PE');
  const first=await page.locator('.kline').nth(0).boundingBox();await page.mouse.click(first!.x+100,first!.y+100);
  await expect(page.locator('.website-chart-tools button').filter({hasText:/^MA$/})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Toggle drawing and indicator tools'}).click();
  await expect(page.locator('.website-kline-tools')).toBeHidden();
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));
  await expect(page.getByRole('complementary',{name:'Active chart drawings and indicators'})).toBeHidden();
  expect(errors).toEqual([]);
});

test('Swing chart resizes and toggles the shared tools without ResizeObserver errors', async ({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).setProps({swingHarness:true}));
  await page.waitForSelector('.swing-renderer .website-kline canvas');
  for(const width of [760,1101,800,1200]){
    await page.setViewportSize({width,height:700});
    await page.getByRole('button',{name:'Toggle drawing and indicator tools'}).click();
    await page.waitForTimeout(100);
  }
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));
  await page.waitForSelector('.tv-lightweight-charts');
  for(const width of [800,1200]){await page.setViewportSize({width,height:750});await page.waitForTimeout(100)}
  await page.evaluate(()=>(window as any).switchRenderer('kline'));
  await page.waitForSelector('.website-kline canvas');
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('Swing Lightweight chart reads the Day-shared and the old private-scope drawings, and saves unscoped like KLine',async({page})=>{
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).setProps({swingHarness:true}));
  await page.waitForSelector('.swing-renderer .website-kline canvas');
  const instrument={exchange:'NSE',kind:'index',symbol:'NIFTY'};
  const base=Date.parse('2026-10-16T09:15:00Z')/1000;
  await page.evaluate(([instrument,base])=>{
    const w=window as any;
    w.drawings.push(
      {drawing_id:'shared',revision:1,instrument,drawing:{tool:'Horizontal',points:[{timestamp:base,price:103}],visible:true,locked:false}},
      {drawing_id:'scoped',revision:1,instrument:{...instrument,drawing_scope:'test'},drawing:{tool:'Trend',points:[{timestamp:base,price:100},{timestamp:base+900,price:104}],visible:true,locked:false}},
    );
  },[instrument,base]);
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));
  await page.waitForSelector('.tv-lightweight-charts');
  await expect(page.getByRole('button',{name:'Clear',exact:true})).toBeVisible();
  // Both records were read: two Clears empty the chart.
  await page.getByRole('button',{name:'Clear',exact:true}).click();
  await expect(page.getByRole('button',{name:'Clear',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Clear',exact:true}).click();
  await expect(page.getByRole('button',{name:'Clear',exact:true})).toHaveCount(0);
  await page.waitForFunction(()=>(window as any).drawings.length===0);
  // A new drawing is saved under the shared (unscoped) identity, the one the KLine swing chart writes.
  await page.getByTitle('Drawing tools',{exact:true}).click();
  await page.getByText('─ Horizontal Line',{exact:true}).click();
  await page.waitForTimeout(250);
  const rect=await page.locator('.tv-lightweight-charts').boundingBox();
  await page.mouse.click(rect!.x+rect!.width/2,rect!.y+rect!.height/2);
  await page.waitForFunction(()=>(window as any).drawings.length===1);
  expect(await page.evaluate(()=>(window as any).drawings[0].instrument)).toEqual(instrument);
});

test('drawings a Lightweight swing chart kept only in this browser are copied to the database once',async({page})=>{
  const key='swing-drawings:test:NIFTY:undefined:undefined:undefined:3m';
  await page.addInitScript(([key])=>{
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify([{type:'hline',price:103}]));
  },[key]);
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).setProps({swingHarness:true}));
  await page.waitForSelector('.swing-renderer .website-kline canvas');
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));
  await page.waitForSelector('.tv-lightweight-charts');
  await page.waitForFunction(()=>(window as any).drawings.length===1);
  expect(await page.evaluate(()=>(window as any).drawings[0].drawing.tool)).toBe('Horizontal');
  await expect(page.getByRole('button',{name:'Clear',exact:true})).toBeVisible();
  expect(await page.evaluate(k=>localStorage.getItem(`analysis-lw-migrated:${k}`),key)).toBe('1');
  // The local copy stays, and a second opening copies nothing again.
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).not.toBeNull();
  await page.evaluate(()=>(window as any).switchRenderer('kline'));
  await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));
  await page.waitForSelector('.tv-lightweight-charts');
  await page.waitForTimeout(500);
  expect(await page.evaluate(()=>(window as any).drawings.length)).toBe(1);
});

test('KLine recovery reports the real error and retries only the chart',async({page})=>{
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  const writes=()=>page.evaluate(()=>(window as any).requests.filter((r:any)=>r.method!=='GET').length);
  const before=await writes();
  await page.evaluate(()=>(window as any).setProps({trades:{invalid:'reconnect fixture'}}));
  await expect(page.getByRole('alert')).toContainText('KLine could not load or render');
  await page.getByText('Chart error details',{exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('iterable');
  await expect(page.getByRole('button',{name:/Use Lightweight|Retry KLine/})).toHaveCount(0);
  await page.evaluate(()=>(window as any).setProps({trades:[]}));
  await page.getByRole('button',{name:'Retry chart',exact:true}).click();
  await page.waitForSelector('.website-kline canvas');
  expect(await writes()).toBe(before);
  await page.evaluate(()=>(window as any).setProps({trades:{invalid:true}}));
  await expect(page.getByRole('alert')).toContainText('KLine could not load or render');
  await page.evaluate(()=>(window as any).setProps({trades:[],markerSessionKey:'different-session'}));
  await page.waitForSelector('.website-kline canvas');
  expect(await writes()).toBe(before);
});

test('chart renderer switches only through settings and Escape cancels picking without a numeric write',async({page})=>{
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await expect(page.getByRole('button',{name:/Lightweight/})).toHaveCount(0);
  await page.evaluate(()=>(window as any).setProps({onPriceSelect:(p:number)=>(window as any).picked=p,onCancelPricePick:()=>{(window as any).cancelled=true;(window as any).setProps({onPriceSelect:null})}}));
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>(window as any).cancelled===true);
  expect(await page.evaluate(()=>(window as any).picked)).toBeUndefined();
  await page.evaluate(()=>(window as any).switchRenderer('lightweight'));await page.waitForSelector('.tv-lightweight-charts');
  expect(await page.evaluate(()=>(window as any).requests.filter((r:any)=>r.url.includes('/api/orders/')&&r.method!=='GET').length)).toBe(0);
});

test('three KLine replay charts use the available height without the old toolbar gap',async({page})=>{
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).setProps({threeCharts:true}));
  await expect(page.locator('.website-kline')).toHaveCount(3);
  await page.waitForFunction(()=>(window as any).charts().length===3&&(window as any).charts().every((c:any)=>c.getDataList().length>0));
  const gap=await page.evaluate(()=>{
    const area=document.querySelector('[data-testid="three-chart-area"]')!.getBoundingClientRect();
    const bottoms=[...document.querySelectorAll('.website-kline')].map(e=>e.getBoundingClientRect().bottom);
    return area.bottom-Math.max(...bottoms);
  });
  expect(gap).toBeGreaterThanOrEqual(0);expect(gap).toBeLessThanOrEqual(1);
});

test('production underlying context menu prevents option-premium orders',async({page})=>{
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).setProps({menuHarness:true,openOrders:[]}));
  const rect=await page.locator('.kline').boundingBox();await page.mouse.click(rect!.x+250,rect!.y+150,{button:'right'});
  await expect(page.getByText('Place option orders on a CE/PE chart',{exact:true})).toBeVisible();
  await expect(page.getByText(/^Use as SL @/)).toHaveCount(0);
  await expect(page.getByText('Shift SL to here',{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).requests.filter((r:any)=>r.url.includes('/api/orders')&&r.method!=='GET').length)).toBe(0);
});
for(const right of ['CE','PE'])test(`production ${right} right-click menu and ticket preserve the selected contract`,async({page})=>{
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await page.evaluate(right=>(window as any).setProps({menuHarness:true,paneType:'options',right,strike:24000,expiry:'2026-10-20',openOrders:[]}),right);
  await page.waitForSelector('.website-kline canvas');
  const rect=await page.locator('.kline').boundingBox();await page.mouse.click(rect!.x+250,rect!.y+150,{button:'right'});
  await page.getByText(/^Use as SL @/).click();
  await expect(page.getByRole('dialog',{name:'Chart entry ticket'})).toContainText(`24000 ${right}`);
  await page.getByRole('button',{name:'Limit',exact:true}).click();
  await page.getByRole('button',{name:'Qty 1',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).submittedTicket)).toMatchObject({ticket:{sessionId:'session',paneId:1,right,strike:24000,expiry:'2026-10-20',orderType:'LIMIT'},quantity:1});
});

test('production ticket switches between Qty, Capital % and Risk % for one order',async({page})=>{
  await page.goto('/tests/phase22/harness.html');await page.waitForSelector('.website-kline canvas');
  await page.evaluate(()=>(window as any).setProps({menuHarness:true,paneType:'options',right:'CE',strike:24000,expiry:'2026-10-20',openOrders:[]}));
  await page.waitForSelector('.website-kline canvas');
  const open=async()=>{const rect=await page.locator('.kline').boundingBox();await page.mouse.click(rect!.x+250,rect!.y+150,{button:'right'});await page.getByText(/^Use as SL @/).click()};
  await open();
  const ticket=page.getByRole('dialog',{name:'Chart entry ticket'});
  await expect(ticket.getByRole('button',{name:'Use fixed quantity for this order'})).toHaveAttribute('aria-pressed','true');
  await ticket.getByRole('button',{name:'Use Risk % for this order'}).click();
  await expect(ticket.getByRole('button',{name:'Risk 2%',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Limit',exact:true}).click();
  await ticket.getByRole('button',{name:'Risk 2%',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).submittedTicket)).toMatchObject({quantity:null,riskRatioPct:2});
  await open();
  await ticket.getByRole('button',{name:'Use Capital % for this order'}).click();
  await expect(ticket.getByRole('button',{name:'Capital 12%',exact:true})).toBeVisible();
  await ticket.getByRole('button',{name:'Use fixed quantity for this order'}).click();
  await page.getByRole('button',{name:'Limit',exact:true}).click();
  await ticket.getByRole('button',{name:'Qty 5',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).submittedTicket)).toMatchObject({quantity:5});
});

test('website appearance settings apply two moving averages and hide symbol/OHLC without trading writes', async ({ page }) => {
  await page.goto('/tests/phase22/harness.html');
  await page.waitForSelector('.website-kline canvas');
  await page.evaluate(() => (window as any).setProps({appearanceUI:true}));
  await expect(page.getByRole('button',{name:'Save chart appearance'})).toBeEnabled();
  await page.getByRole('button',{name:'Toggle drawing and indicator tools'}).click();
  await page.getByRole('button',{name:'MA',exact:true}).click();
  await page.getByLabel('KLine moving average type',{exact:true}).selectOption('EMA');
  await page.getByLabel('KLine moving average periods',{exact:true}).fill('9,21');
  await page.getByLabel('Show symbol and OHLC values').uncheck();
  await page.getByRole('button',{name:'Save chart appearance'}).click();
  await expect(page.getByRole('status')).toContainText('Chart appearance saved');
  await page.waitForFunction(() => (window as any).chart().getIndicators().some((indicator:any) => indicator.name === 'EMA' && indicator.calcParams.join(',') === '9,21'));
  await expect(page.locator('.chart-head > span').first()).not.toContainText('NIFTY');
  expect(await page.evaluate(() => (window as any).chart().getStyles().candle.tooltip.showRule)).toBe('none');
  expect(await page.evaluate(() => (window as any).appearance.trendLineColor)).toBe('#123456');
  await page.getByLabel('KLine moving average periods',{exact:true}).fill('9,,21');
  await page.getByRole('button',{name:'Save chart appearance'}).click();
  await expect(page.getByRole('status')).toContainText('Enter 1–6 periods');
  expect(await page.evaluate(() => (window as any).requests.filter((r:any) => r.method !== 'GET' && !r.url.endsWith('/chart-settings')).length)).toBe(0);
});

test('website replay countdown follows market time and live countdown ticks', async ({ page }) => {
  await page.goto('/tests/phase22/harness.html');
  await page.waitForSelector('.website-kline canvas');
  await page.evaluate(() => (window as any).setProps({historyMode:'replay',liveChart:false,currentSimTime:Date.parse('2026-10-16T09:16:10Z')/1000}));
  await expect(page.getByLabel('Candle closes in 01:50')).toBeVisible();
  await page.waitForTimeout(1100);
  await expect(page.getByLabel('Candle closes in 01:50')).toBeVisible();
  await page.evaluate(() => (window as any).setProps({currentSimTime:Date.parse('2026-10-16T09:17:59Z')/1000}));
  await expect(page.getByLabel('Candle closes in 00:01')).toBeVisible();
  await page.evaluate(() => (window as any).setProps({historyMode:'live',liveChart:true}));
  const timer = page.locator('[aria-label^="Candle closes in"]');
  const before = await timer.textContent();
  await expect(timer).not.toHaveText(before!);
  await page.evaluate(() => (window as any).setProps({intervalMinutes:1440}));
  await expect(timer).toHaveCount(0);
});

test("Lightweight trading chart: VWAP and Volume are offered only with volume, and survive a renderer switch", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  // An index has no volume: the menu has no VWAP or Volume.
  await page.goto("/tests/phase22/harness.html");
  await page.waitForSelector(".website-kline canvas");
  await page.evaluate(() => (window as any).switchRenderer("lightweight"));
  await page.waitForSelector(".tv-lightweight-charts");
  await page.getByTitle("Indicators", { exact: true }).click();
  await expect(page.getByLabel("EMA 9/21", { exact: true })).toBeVisible();
  await expect(page.getByLabel("VWAP", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Volume", { exact: true })).toHaveCount(0);

  // With volume both are offered, off by default; the choice returns after switching renderers.
  await page.goto("/tests/phase22/harness.html?volume=1");
  await page.waitForSelector(".website-kline canvas");
  await page.evaluate(() => (window as any).switchRenderer("lightweight"));
  await page.waitForSelector(".tv-lightweight-charts");
  await page.getByTitle("Indicators", { exact: true }).click();
  await expect(page.getByLabel("VWAP", { exact: true })).not.toBeChecked();
  await expect(page.getByLabel("Volume", { exact: true })).not.toBeChecked();
  await page.getByLabel("VWAP", { exact: true }).check();
  await page.getByLabel("Volume", { exact: true }).check();
  await page.getByTitle("Indicators", { exact: true }).click();
  await page.evaluate(() => (window as any).switchRenderer("kline"));
  await page.waitForSelector(".website-kline canvas");
  await page.evaluate(() => (window as any).switchRenderer("lightweight"));
  await page.waitForSelector(".tv-lightweight-charts");
  await page.getByTitle("Indicators", { exact: true }).click();
  await expect(page.getByLabel("VWAP", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Volume", { exact: true })).toBeChecked();
  expect(errors).toEqual([]);
});

