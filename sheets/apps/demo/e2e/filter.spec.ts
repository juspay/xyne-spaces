import { expect, test, type Page } from '@playwright/test'
import { cellPoint, enter, goto, mod, nameBox, open, value } from './helpers'

const DATA = 'Region\tProduct\tQty\nEast\tApple\t3\nWest\tApple\t5\nEast\tPear\t2\nWest\tPlum\t14'

async function seed(page: Page) {
  await page.evaluate((text) => navigator.clipboard.writeText(text), DATA)
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+v`)
  await goto(page, 'A1')
}

/** 1-based numbers of the rows that take room on screen, among the first `n`. */
const visibleRows = (page: Page, n = 6) =>
  page.evaluate((n) => {
    const { wb, sizes } = (window as any).__xyneSheets
    const out: number[] = []
    for (let r = 0; r < n; r++) if (sizes.rowHeight(wb.sheetIds[0], r) > 0) out.push(r + 1)
    return out
  }, n)

test('filtering by values, by a condition, and clearing', async ({ page }) => {
  await open(page)
  await seed(page)
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Filter', exact: true })).toHaveAttribute('aria-pressed', 'true')

  // Every header cell gets a button named after it.
  await expect(page.getByRole('button', { name: 'Filter Region' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Filter Qty' })).toBeVisible()

  await page.getByRole('button', { name: 'Filter Region' }).click()
  const menu = page.getByRole('dialog', { name: 'Filter Region' })
  await expect(menu.getByRole('group', { name: 'Values' }).locator('label')).toHaveText(['East2', 'West2'])
  await menu.getByLabel('West').uncheck()
  expect(await visibleRows(page)).toEqual([1, 2, 4, 6])
  await expect(menu).toContainText('2 of 4 rows')
  await expect(page.getByLabel('Filter status')).toHaveText('2 of 4 rows')
  await expect(page.getByRole('button', { name: 'Filter Region' })).toHaveAttribute('aria-pressed', 'true')
  await menu.getByRole('button', { name: 'Done' }).click()
  await expect(menu).toBeHidden()

  // A condition on another column narrows it further.
  await page.getByRole('button', { name: 'Filter Qty' }).click()
  const qty = page.getByRole('dialog', { name: 'Filter Qty' })
  await qty.getByLabel('Condition').selectOption('gt')
  await qty.getByLabel('Value', { exact: true }).fill('2')
  expect(await visibleRows(page)).toEqual([1, 2, 6])
  // Typing in the menu must not reach the grid.
  expect(await value(page, 'A1')).toBe('Region')

  await qty.getByRole('button', { name: 'Clear filter' }).click()
  expect(await visibleRows(page)).toEqual([1, 2, 4, 6])
  await page.keyboard.press('Escape')
  await expect(qty).toBeHidden()

  // Turning the filter off shows everything; undo brings the filter back as it was.
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  expect(await visibleRows(page)).toEqual([1, 2, 3, 4, 5, 6])
  await page.locator('[data-xyne-sheets="grid"]').focus()
  await page.keyboard.press(`${mod}+z`)
  expect(await visibleRows(page)).toEqual([1, 2, 4, 6])
})

test('a filtered sheet: the cursor skips hidden rows, copy takes only what is shown, edits re-filter', async ({ page }) => {
  await open(page)
  await seed(page)
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await page.evaluate(() => {
    const { wb, filters } = (window as any).__xyneSheets
    filters.setCriterion(wb.sheetIds[0], 0, { hide: ['s:west'] })
  })
  expect(await visibleRows(page)).toEqual([1, 2, 4, 6])

  // Arrow down from A2 lands on A4, not on the hidden A3.
  await goto(page, 'A2')
  await page.keyboard.press('ArrowDown')
  await expect(nameBox(page)).toHaveValue('A4')
  await page.keyboard.press('ArrowUp')
  await expect(nameBox(page)).toHaveValue('A2')

  // The row that was at 72px (row 4) is now drawn where row 3 would be.
  const a3 = await cellPoint(page, 'A3')
  await page.mouse.click(a3.x, a3.y)
  await expect(nameBox(page)).toHaveValue('A4')

  // Copy A1:C5 gives only the three visible rows.
  await goto(page, 'A1:C5')
  await page.keyboard.press(`${mod}+c`)
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Region\tProduct\tQty\nEast\tApple\t3\nEast\tPear\t2')

  // Changing a value so the row no longer passes hides it at once.
  await enter(page, 'A2', 'West')
  expect(await visibleRows(page)).toEqual([1, 4, 6])
  // Sum of the range still counts hidden rows, as in a spreadsheet.
  await enter(page, 'E1', '=SUM(C2:C5)')
  expect(await value(page, 'E1')).toBe(24)
})

test('sorting from the filter menu, and a filter synced to a collaborator', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)
  await seed(page)
  await page.getByRole('button', { name: 'Filter', exact: true }).click()

  await page.getByRole('button', { name: 'Filter Qty' }).click()
  await page.getByRole('dialog', { name: 'Filter Qty' }).getByRole('button', { name: 'Sort Z → A' }).click()
  expect([await value(page, 'C2'), await value(page, 'C3'), await value(page, 'C4'), await value(page, 'C5')]).toEqual([14, 5, 3, 2])
  expect(await value(page, 'A1')).toBe('Region') // the header stays put

  // The collaborator sees the header buttons and the same hidden rows.
  await expect(other.getByRole('button', { name: 'Filter Product' })).toBeVisible()
  await other.getByRole('button', { name: 'Filter Product' }).click()
  const menu = other.getByRole('dialog', { name: 'Filter Product' })
  await menu.getByRole('button', { name: 'Clear', exact: true }).click()
  await menu.getByLabel('Search values').fill('pl')
  await menu.getByLabel('Plum').check()
  await expect.poll(() => visibleRows(page)).toEqual([1, 2, 6])
  expect(await visibleRows(other)).toEqual([1, 2, 6])

  // Two people filter different columns at once; both criteria hold.
  await page.evaluate(() => {
    const { wb, filters } = (window as any).__xyneSheets
    filters.setCriterion(wb.sheetIds[0], 1, null)
    filters.setCriterion(wb.sheetIds[0], 0, { hide: ['s:east'] })
  })
  await other.evaluate(() => {
    const { wb, filters } = (window as any).__xyneSheets
    filters.setCriterion(wb.sheetIds[0], 2, { op: 'lt', a: '10' })
  })
  await expect.poll(() => visibleRows(page)).toEqual([1, 3, 6])
  await expect.poll(() => visibleRows(other)).toEqual([1, 3, 6])
})

test('hiding and unhiding rows and columns from the menu', async ({ page }) => {
  await open(page)
  await seed(page)
  await goto(page, 'A2:A3')
  const a2 = await cellPoint(page, 'A2')
  await page.mouse.click(a2.x, a2.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Hide 2 rows' }).click()
  expect(await visibleRows(page)).toEqual([1, 4, 5, 6])

  // The header shows a marker where rows are missing: accent colour at the seam under row 1.
  const seam = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas.ys-canvas') as HTMLCanvasElement
      const dpr = window.devicePixelRatio
      return [...canvas.getContext('2d')!.getImageData(10 * dpr, (24 + 24 - 2) * dpr, 1, 1).data.slice(0, 3)]
    })
  await expect.poll(seam).toEqual([26, 115, 232])

  // Select the rows either side (1 and 4) and unhide.
  await goto(page, 'A1:A4')
  await page.mouse.click(a2.x, a2.y - 24, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Unhide rows' }).click()
  expect(await visibleRows(page)).toEqual([1, 2, 3, 4, 5, 6])

  // Columns: hide B, then Tab from A1 skips to C1.
  await goto(page, 'B1')
  const b1 = await cellPoint(page, 'B1')
  await page.mouse.click(b1.x, b1.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Hide column' }).click()
  await goto(page, 'A1')
  await page.keyboard.press('ArrowRight')
  await expect(nameBox(page)).toHaveValue('C1')
  expect(await page.evaluate(() => (window as any).__xyneSheets.hidden.list((window as any).__xyneSheets.wb.sheetIds[0], 'cols'))).toEqual([1])
  await page.keyboard.press(`${mod}+z`)
  expect(await page.evaluate(() => (window as any).__xyneSheets.hidden.list((window as any).__xyneSheets.wb.sheetIds[0], 'cols'))).toEqual([])
})

test('SUBTOTAL totals only the rows a filter leaves on screen', async ({ page }) => {
  await open(page)
  await seed(page)
  await enter(page, 'E1', '=SUBTOTAL(9,C2:C5)')
  await enter(page, 'E2', '=SUM(C2:C5)')
  expect([await value(page, 'E1'), await value(page, 'E2')]).toEqual([24, 24])
  await goto(page, 'A1')
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await page.getByRole('button', { name: 'Filter Region' }).click()
  await page.getByRole('dialog', { name: 'Filter Region' }).getByLabel('West').uncheck()
  await expect.poll(() => value(page, 'E1')).toBe(5) // East: 3 + 2
  expect(await value(page, 'E2')).toBe(24)
  await page.getByRole('dialog', { name: 'Filter Region' }).getByLabel('West').check()
  await expect.poll(() => value(page, 'E1')).toBe(24)

  // Rows hidden by hand: the plain code still counts them, the 100-series does not.
  await enter(page, 'E3', '=SUBTOTAL(109,C2:C5)')
  await page.evaluate(() => {
    const { wb, hidden } = (window as any).__xyneSheets
    hidden.set(wb.sheetIds[0], 'rows', 4, 1, true) // row 5: 14
  })
  await expect.poll(() => value(page, 'E3')).toBe(10)
  expect(await value(page, 'E1')).toBe(24)
})
