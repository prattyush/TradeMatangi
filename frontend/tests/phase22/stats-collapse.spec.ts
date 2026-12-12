import { test, expect } from "@playwright/test";

// Every Stats card can be minimized to its title row and expanded again; they start open and a tab switch keeps a card minimized.
test("Stats cards: minimize and expand, open by default, remembered across a tab switch", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.goto("/tests/phase22/stats-collapse.html", { waitUntil: "domcontentloaded" });
  const text = page.getByText("A target and a stoploss occur in different conditions.");
  const table = page.getByRole("table");
  await expect(text).toBeVisible();
  await expect(table).toBeVisible();
  await expect(page.getByRole("button", { name: "Minimize Beyond the final P&L" })).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Minimize Beyond the final P&L" }).click();
  await expect(text).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Beyond the final P&L" })).toBeVisible();
  await expect(table).toBeVisible(); // the other card is untouched

  await page.getByRole("button", { name: "Minimize Guess accuracy" }).click();
  await expect(table).toHaveCount(0);
  await expect(page.getByLabel("Group guess accuracy by")).toHaveCount(0);

  // Another tab and back: the minimized cards stay minimized.
  await page.getByRole("button", { name: "switch tab" }).click();
  await page.getByRole("button", { name: "switch tab" }).click();
  await expect(text).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Expand Beyond the final P&L" })).toHaveAttribute("aria-expanded", "false");

  await page.getByRole("button", { name: "Expand Beyond the final P&L" }).click();
  await page.getByRole("button", { name: "Expand Guess accuracy" }).click();
  await expect(text).toBeVisible();
  await expect(table).toBeVisible();
  expect(errors).toEqual([]);
});
