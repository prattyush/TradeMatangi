import { test, expect } from '@playwright/test'

// Settings > Scripts (admin only): the read-only list of scripts/. Nothing on it runs a script.
const catalogue = {
  version: 1, updated: '2026-12-03',
  scripts: [
    { file: 'reset-sessions.py', category: 'Database and backups', title: 'Restart: delete sessions', summary: 'Deletes sessions between two dates.', details: 'Lists first.', safety: 'destructive', needs: ['backend stopped'], examples: ['python scripts/reset-sessions.py --email you@example.com'], docs: [], status: 'current' },
    { file: 'start-backend.sh', category: 'Run the stack', title: 'Start the backend', summary: 'Starts the backend on 8700.', details: 'Starts the backend on 8700.', safety: 'writes', needs: [], examples: ['bash scripts/start-backend.sh'], docs: [], status: 'current' },
  ],
}
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/admin/scripts') return route.fulfill({ json: catalogue })
    return route.fulfill({ json: { settings: {}, emails: [], shared_from: [], categories: [], strategies: [], real_trading_enabled: false } })
  })
})

test('a normal user has no Scripts tab', async ({ page }) => {
  await page.goto('/tests/phase22/admin-scripts.html')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(modal.getByRole('button', { name: 'general', exact: true })).toBeVisible()
  await expect(modal.getByRole('button', { name: 'scripts', exact: true })).toHaveCount(0)
})

test('an admin sees the list, searches it and opens an example', async ({ page }) => {
  let requests = 0
  page.on('request', request => { if (request.url().includes('/api/admin/scripts')) requests++ })
  await page.goto('/tests/phase22/admin-scripts.html?admin=1')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
  await modal.getByRole('button', { name: 'scripts', exact: true }).click()
  await expect(modal.getByText('never runs one')).toBeVisible()
  await expect(modal.getByText('reset-sessions.py')).toBeVisible()
  await expect(modal.getByText('start-backend.sh')).toBeVisible()
  await modal.getByLabel('Search scripts').fill('reset')
  await expect(modal.getByText('start-backend.sh')).toHaveCount(0)
  await modal.getByRole('button', { name: /reset-sessions\.py/ }).click()
  await expect(modal.getByText('python scripts/reset-sessions.py --email you@example.com')).toBeVisible()
  await expect(modal.getByText('backend stopped')).toBeVisible()
  expect(requests).toBeLessThanOrEqual(2) // StrictMode runs the load effect twice in development
})

test('History tools on trading charts: Off by default, a choice is saved to the user settings', async ({ page }) => {
  const saved: unknown[] = []
  await page.route('**/api/users/settings', async route => {
    if (route.request().method() === 'PUT') { saved.push(route.request().postDataJSON()); return route.fulfill({ json: { ...route.request().postDataJSON() } }) }
    return route.fulfill({ json: { historical_days: 2 } })
  })
  await page.goto('/tests/phase22/admin-scripts.html')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true })
  await modal.getByRole('button', { name: 'general', exact: true }).click()
  const group = modal.getByRole('group', { name: 'History tools on trading charts' })
  await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await group.getByRole('button', { name: 'Replay, Stepwise and Paper only' }).click()
  await expect(group.getByRole('button', { name: 'Replay, Stepwise and Paper only' })).toHaveAttribute('aria-pressed', 'true')
  expect(saved).toContainEqual({ history_tools_on_trading_charts: 'sim' })
  await group.getByRole('button', { name: 'Off', exact: true }).click()
  await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(saved).toContainEqual({ history_tools_on_trading_charts: 'off' })
})
