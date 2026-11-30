import { expect, test } from '@playwright/test'
import { enter, input, value } from './helpers'

/**
 * Sync through a real Y-Sweet server. Skipped unless SERVER_APP_URL points at
 * the app started with YSWEET_URL set, e.g.
 *
 *   npx y-sweet@latest serve --port 8787
 *   YSWEET_URL=http://127.0.0.1:8787 PORT=5198 npm run dev
 *   SERVER_APP_URL=http://localhost:5198 npm run e2e -- server
 */
const app = process.env.SERVER_APP_URL
test.skip(!app, 'SERVER_APP_URL is not set')

test('two separate browsers sync through Y-Sweet and reconnect after going offline', async ({ browser }) => {
  const doc = `srv${Date.now().toString(36)}`
  // Separate contexts share no storage and no BroadcastChannel: only the server connects them.
  const a = await (await browser.newContext()).newPage()
  const b = await (await browser.newContext()).newPage()
  for (const p of [a, b]) {
    await p.goto(`${app}/?doc=${doc}`)
    await p.locator('[data-xyne-sheets="grid"]').waitFor()
    await expect(p.locator('[data-xyne-sheets="status"]')).toHaveText('Synced')
  }
  await expect(a.getByRole('tab')).toHaveCount(1)

  await enter(a, 'A1', '5')
  await expect.poll(() => value(b, 'A1')).toBe(5)
  await enter(b, 'B1', '=A1*3')
  await expect.poll(() => value(a, 'B1')).toBe(15)
  await expect(a.locator('.ys-peer')).toHaveCount(1)

  // Offline edits on both sides merge when the connection returns.
  await a.context().setOffline(true)
  await a.evaluate(() => {
    const { wb } = (window as any).__xyneSheets
    wb.insertRows(wb.sheetIds[0], 0, 1)
    wb.setCellInput(wb.sheetIds[0], 0, 0, 'offline title')
  })
  await enter(b, 'C1', '=B1+A1')
  expect(await value(b, 'A1')).toBe(5) // b has not seen a's row yet
  await a.context().setOffline(false)
  await expect.poll(() => value(b, 'A1'), { timeout: 20_000 }).toBe('offline title')
  await expect.poll(() => input(a, 'C2'), { timeout: 20_000 }).toBe('=B2+A2')
  expect(await value(a, 'C2')).toBe(20)
  expect(await value(b, 'C2')).toBe(20)

  // A third browser arriving later gets the full state from the server.
  const c = await (await browser.newContext()).newPage()
  await c.goto(`${app}/?doc=${doc}`)
  await c.locator('[data-xyne-sheets="grid"]').waitFor()
  await expect.poll(() => value(c, 'C2')).toBe(20)
  await expect(c.getByRole('tab')).toHaveCount(1)
})
