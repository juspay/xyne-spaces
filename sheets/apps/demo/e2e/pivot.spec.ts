import { expect, test } from '@playwright/test'
import { enter, goto, mod, open, value } from './helpers'

const grid = (page: import('@playwright/test').Page, h: number, w: number) =>
  page.evaluate(
    ([h, w]) => {
      const { wb } = (window as any).__xyneSheets
      const s = wb.sheetIds[wb.sheetIds.length - 1]
      return Array.from({ length: h! }, (_, r) => Array.from({ length: w! }, (_, c) => wb.getValue(s, r, c)))
    },
    [h, w],
  )

test('building a pivot table from pasted data', async ({ page }) => {
  await open(page)
  await page.evaluate(() => navigator.clipboard.writeText('Region\tProduct\tQty\nEast\tApple\t3\nWest\tApple\t5\nEast\tPear\t2\nWest\tPlum\t4'))
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+v`)
  await page.getByRole('button', { name: 'Pivot table' }).click()

  const panel = page.getByLabel('Pivot table editor')
  await expect(panel).toContainText('Sheet1!A1:C5')
  await panel.getByLabel('Add to Rows').selectOption({ label: 'Region' })
  await panel.getByLabel('Add to Values').selectOption({ label: 'Qty' })
  expect(await grid(page, 4, 2)).toEqual([['Region', 'Sum of Qty'], ['East', 5], ['West', 9], ['Grand Total', 14]])

  await panel.getByLabel('Add to Columns').selectOption({ label: 'Product' })
  expect(await grid(page, 2, 5)).toEqual([['Region', 'Apple', 'Pear', 'Plum', 'Grand Total'], ['East', 3, 2, null, 5]])

  await panel.getByLabel('Summarise Qty by').selectOption('max')
  expect((await grid(page, 4, 5))[3]).toEqual(['Grand Total', 5, 2, 4, 5])

  // Filter out a region.
  await panel.getByLabel('Add to Filters').selectOption({ label: 'Region' })
  await panel.getByLabel('West').uncheck()
  // With West hidden, the Plum column has no records left and disappears.
  expect(await grid(page, 3, 4)).toEqual([['Region', 'Apple', 'Pear', 'Grand Total'], ['East', 3, 2, 3], ['Grand Total', 3, 2, 3]])
  await panel.getByLabel('West').check()

  // Pivot cells are computed: typing on them does nothing.
  await goto(page, 'B2')
  await page.keyboard.type('99')
  await page.keyboard.press('Enter')
  expect((await grid(page, 2, 2))[1]).toEqual(['East', 3])

  // Editing the source updates the pivot live.
  await page.getByRole('tab', { name: 'Sheet1' }).click()
  await enter(page, 'C2', '30')
  expect(await value(page, 'C2')).toBe(30)
  expect((await grid(page, 2, 2))[1]).toEqual(['East', 30])

  // Undo steps back through the pivot configuration too.
  await page.getByRole('tab', { name: 'Pivot' }).click()
  await goto(page, 'A1')
  await panel.getByRole('button', { name: 'Delete pivot table' }).click()
  await expect(panel).toBeHidden()
  expect((await grid(page, 1, 1))[0]).toEqual([null])
})

test('a pivot table syncs to a collaborator', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)
  await page.evaluate(() => {
    const { wb, pivots } = (window as any).__xyneSheets
    const s = wb.sheetIds[0]
    wb.setCells(s, [['k', 'v'], ['x', '1'], ['y', '2'], ['x', '4']].flatMap((line, row) => line.map((input, col) => ({ row, col, input }))))
    pivots.add(s, 0, 4, s, { r1: 0, c1: 0, r2: 3, c2: 1 }, { rows: [wb.colId(s, 0)], values: [{ field: wb.colId(s, 1), agg: 'sum' }] })
  })
  await expect.poll(() => value(other, 'F2')).toBe(5)
  await enter(other, 'B3', '20')
  await expect.poll(() => value(page, 'F3')).toBe(20)
  await expect.poll(() => value(page, 'F4')).toBe(25)
})
