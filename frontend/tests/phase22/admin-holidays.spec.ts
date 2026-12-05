import { test, expect } from '@playwright/test'

// Settings > Holidays (admin only): see the year's market holidays, add a closure, change its note, remove it.
// Reuses the Settings harness of admin-scripts; the holidays API is an in-memory fake.
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  const nse = ['2026-01-26', '2026-11-24', '2026-12-25']
  let added = [{ date: '2026-11-11', note: 'Special closure' }]
  const listing = () => ({
    added, built_in: nse,
    all: [...nse.map(date => ({ date, note: '', source: 'nse' })), ...added.map(entry => ({ ...entry, source: 'added' }))].sort((a, b) => a.date.localeCompare(b.date)),
  })
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.pathname === '/api/admin/holidays' && request.method() === 'GET') return route.fulfill({ json: listing() })
    if (url.pathname === '/api/admin/holidays' && request.method() === 'POST') {
      const { date, note } = request.postDataJSON()
      const day = new Date(`${date}T00:00:00Z`).getUTCDay()
      if (day === 0 || day === 6) return route.fulfill({ status: 422, json: { detail: 'That date is a weekend: the market is closed anyway' } })
      added = [...added.filter(entry => entry.date !== date), { date, note }]
      return route.fulfill({ json: listing() })
    }
    if (url.pathname.startsWith('/api/admin/holidays/') && request.method() === 'DELETE') {
      added = added.filter(entry => entry.date !== url.pathname.split('/').pop())
      return route.fulfill({ json: listing() })
    }
    return route.fulfill({ json: { settings: {}, emails: [], shared_from: [], categories: [], strategies: [], real_trading_enabled: false } })
  })
  page.on('dialog', dialog => void dialog.accept())
})

test('a normal user has no Holidays tab', async ({ page }) => {
  await page.goto('/tests/phase22/admin-scripts.html')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(modal.getByRole('button', { name: 'general', exact: true })).toBeVisible()
  await expect(modal.getByRole('button', { name: 'holidays', exact: true })).toHaveCount(0)
})

test('an admin lists the year, adds, edits the note of and removes a holiday', async ({ page }) => {
  await page.goto('/tests/phase22/admin-scripts.html?admin=1')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
  await modal.getByRole('button', { name: 'holidays', exact: true }).click()
  await expect(modal.getByText(/^Holidays in \d{4}$/)).toBeVisible()
  // The fixture's days are in 2026: go to it from whatever year the test runs in.
  const year = Number((await modal.getByText(/^Holidays in \d{4}$/).textContent())!.slice(-4))
  for (let step = year; step !== 2026; step += year < 2026 ? 1 : -1) await modal.getByRole('button', { name: year < 2026 ? 'Next year' : 'Previous year' }).click()
  await expect(modal.getByText('11 Nov 2026')).toBeVisible()
  await expect(modal.locator('tbody').getByText('NSE list', { exact: true })).toHaveCount(3)

  // A weekend is refused in the form and cannot be sent.
  await modal.getByLabel('Holiday date').fill('2026-11-14')
  await expect(modal.getByText(/weekend/)).toBeVisible()
  await expect(modal.getByRole('button', { name: 'Add holiday' })).toBeDisabled()

  await modal.getByLabel('Holiday date').fill('2026-12-09')
  await modal.getByLabel('Reason').fill('Test closure')
  await modal.getByRole('button', { name: 'Add holiday' }).click()
  await expect(modal.getByText('Holiday added.')).toBeVisible()
  await expect(modal.getByText('9 Dec 2026')).toBeVisible()

  const row = modal.locator('tbody tr', { hasText: '11 Nov 2026' })
  await row.getByLabel('Holiday note').fill('Corrected reason')
  await row.getByRole('button', { name: 'Save note' }).click()
  await expect(modal.getByText('Note updated.')).toBeVisible()
  await expect(row.getByLabel('Holiday note')).toHaveValue('Corrected reason')

  // The built-in list is shown but cannot be removed.
  await expect(modal.locator('tbody tr', { hasText: '24 Nov 2026' }).getByRole('button')).toHaveCount(0)
  await modal.getByRole('button', { name: 'Remove holiday 2026-12-09' }).click()
  await expect(modal.getByText('Holiday removed.')).toBeVisible()
  await expect(modal.getByText('9 Dec 2026')).toHaveCount(0)
})
