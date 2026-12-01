import { expect, test } from '@playwright/test'
import { enter, goto, open, style, value } from './helpers'

const menu = (page: import('@playwright/test').Page, name: string) => page.getByRole('button', { name, exact: true })

test('the menu bar runs the same commands as the toolbar and the right-click menu', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', 'Month')
  await enter(page, 'B1', 'Sales')
  await enter(page, 'A2', 'Jan')
  await enter(page, 'B2', '10')

  // Format → Bold, and the entry then shows as on.
  await goto(page, 'A1')
  await menu(page, 'Format').click()
  await page.getByRole('menuitem', { name: 'Bold' }).click()
  expect((await style(page, 'A1')).bold).toBe(true)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.locator('[data-xyne-sheets="grid"]')).toBeFocused()
  await menu(page, 'Format').click()
  await expect(page.getByRole('menuitem', { name: 'Bold' })).toContainText('✓')

  // Moving along the bar switches menus; Escape closes.
  await menu(page, 'Insert').hover()
  await expect(page.getByRole('menu', { name: 'Insert' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)

  // Insert → Chart draws one; Insert → row above moves the data down.
  await goto(page, 'A1:B2')
  await menu(page, 'Insert').click()
  await page.getByRole('menuitem', { name: 'Chart' }).click()
  await expect(page.locator('.ys-chart')).toHaveCount(1)
  await goto(page, 'A1')
  await menu(page, 'Insert').click()
  await page.getByRole('menuitem', { name: 'Insert row above' }).click()
  expect(await value(page, 'A2')).toBe('Month')

  // Edit → Undo takes that back.
  await menu(page, 'Edit').click()
  await page.getByRole('menuitem', { name: 'Undo' }).click()
  expect(await value(page, 'A1')).toBe('Month')

  // Data and View open their panels; a click elsewhere closes an open menu.
  await menu(page, 'Data').click()
  await page.getByRole('menuitem', { name: 'Data validation' }).click()
  await expect(page.getByRole('complementary', { name: 'Data validation' })).toBeVisible()
  await menu(page, 'File').click()
  await expect(page.getByRole('menuitem', { name: 'Import' })).toBeVisible()
  await page.locator('[data-xyne-sheets="formula-input"]').click()
  await expect(page.getByRole('menu')).toHaveCount(0)
})

test('a read-only viewer finds the editing commands disabled', async ({ page }) => {
  const doc = await open(page)
  await page.goto(`/?doc=${doc}&readonly=1${process.env.E2E_ENGINE === 'ts' ? '&engine=ts' : ''}`)
  await page.locator('[data-xyne-sheets="grid"]').waitFor()
  await menu(page, 'Format').click()
  await expect(page.getByRole('menuitem', { name: 'Bold' })).toBeDisabled()
  await menu(page, 'Insert').click()
  await expect(page.getByRole('menuitem', { name: 'Chart' })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: /Insert row/ })).toHaveCount(0)
})

test('the document name is edited in place, and a second browser sees the new name', async ({ page, context }) => {
  await open(page)
  const name = (p: typeof page) => p.getByRole('button', { name: /^Rename / })
  const field = (p: typeof page) => p.getByRole('textbox', { name: 'Document name' })

  // Click the name, type, Enter.
  await name(page).click()
  await expect(field(page)).toBeFocused()
  await page.keyboard.type('Budget 2027')
  await page.keyboard.press('Enter')
  await expect(name(page)).toHaveText('Budget 2027')
  await expect(page).toHaveTitle(/Budget 2027/)
  await expect(page.locator('[data-xyne-sheets="grid"]')).toBeFocused()

  // Escape keeps the old name, and so does an empty one.
  await name(page).click()
  await page.keyboard.type('thrown away')
  await page.keyboard.press('Escape')
  await expect(name(page)).toHaveText('Budget 2027')
  await name(page).click()
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Enter')
  await expect(name(page)).toHaveText('Budget 2027')

  // File → Rename opens the same field; leaving it keeps the text.
  await menu(page, 'File').click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await expect(field(page)).toBeFocused()
  await page.keyboard.type('Plan')
  await page.locator('[data-xyne-sheets="grid"]').click({ position: { x: 200, y: 200 } })
  await expect(name(page)).toHaveText('Plan')

  // Typing a name does not reach the grid.
  expect(await value(page, 'A1')).toBe(null)

  // Another tab on the same document shows the name, and a rename there comes back.
  const other = await context.newPage()
  await other.goto(page.url())
  await expect(name(other)).toHaveText('Plan')
  await name(other).click()
  await other.keyboard.type('Shared plan')
  await other.keyboard.press('Enter')
  await expect(name(page)).toHaveText('Shared plan')

  // A viewer sees the name but cannot change it.
  await other.goto(page.url() + '&readonly=1')
  await expect(other.locator('.ys-title')).toHaveText('Shared plan')
  await expect(name(other)).toHaveCount(0)
})
