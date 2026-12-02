import { test, expect } from "@playwright/test";

// Errors and guardrail blocks are toasts under the header: the whole message, no button, gone by themselves after about 5 seconds.
const open = async (page: any, query = "") => {
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto(`/tests/phase22/toast.html${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof (window as any).flashError === "function");
  return errors;
};

test("an error is a readable toast with no button that vanishes by itself", async ({ page }) => {
  const errors = await open(page);
  const long = "Order rejected by the broker: the quantity 1,350 is above the freeze limit of 900 for this contract, split the order and try again";
  await page.evaluate((message) => (window as any).flashError(message, "Order"), long);
  const toast = page.getByTestId("toast");
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("Order");
  await expect(toast).toContainText(long); // the whole message, not a truncated line
  await expect(toast.getByRole("button")).toHaveCount(0);
  await expect(toast).toHaveAttribute("role", "alert");
  const box = (await toast.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.y).toBeGreaterThan(40); // under the header
  expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThan(4); // top centre
  await expect(toast).toHaveCount(0, { timeout: 8000 }); // gone by itself
  await expect(page.getByLabel(/Message history/)).toBeVisible(); // the history stays
  expect(errors).toEqual([]);
});

test("several errors stack (three at most), the pointer holds a toast and a click opens the history", async ({ page }) => {
  await open(page);
  await page.evaluate(() => { for (const n of ["one", "two", "three", "four"]) (window as any).flashError(`Failure ${n}`, "Order"); });
  const toasts = page.getByTestId("toast");
  await expect(toasts).toHaveCount(3);
  await expect(toasts.first()).toContainText("Failure two");
  await toasts.first().hover();
  await page.waitForTimeout(6000);
  await expect(toasts).toHaveCount(1); // the other two vanished, the held one stayed
  await expect(toasts.first()).toContainText("Failure two");
  await toasts.first().click();
  await expect(page.getByRole("dialog", { name: "Message history" })).toBeVisible();
  await expect(toasts).toHaveCount(0);
});

test("a guardrail block is a toast; a BAN keeps its corner notice", async ({ page }) => {
  await open(page, "?ban=1");
  await page.evaluate(() => (window as any).flashGuardrail("BLOCK", "Trading blocked for the next 3 bars"));
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("GuardRails");
  await expect(toast).toContainText("Trading Paused · Trading blocked for the next 3 bars");
  await expect(page.getByRole("button", { name: "Got it" })).toHaveCount(0);
  await expect(page.getByRole("alertdialog", { name: "Guardrail active" })).toContainText("Daily loss limit reached"); // the BAN notice stays
  await expect(toast).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByRole("alertdialog", { name: "Guardrail active" })).toBeVisible();
});
