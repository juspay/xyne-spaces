import { expect, test } from '@playwright/test'
import { enter, formulaBar, goto, input, mod, open, value } from './helpers'

test('an array formula fills its neighbours, follows its data, and is blocked by content in its way', async ({ page }) => {
  await open(page)
  await page.evaluate(() => navigator.clipboard.writeText('Fruit\tQty\nPear\t5\nApple\t12\nFig\t20'))
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+v`)

  await enter(page, 'D1', '=SORT(A2:B4)')
  expect([await value(page, 'D1'), await value(page, 'E1'), await value(page, 'D2'), await value(page, 'D3'), await value(page, 'E3')]).toEqual(['Apple', 12, 'Fig', 'Pear', 5])
  // Only D1 holds the formula; the rest show values and no formula in the bar.
  expect(await input(page, 'D1')).toBe('=SORT(A2:B4)')
  await goto(page, 'D2')
  await expect(formulaBar(page)).toHaveValue('Fig')
  expect(await page.evaluate(() => (window as any).__xyneSheets.wb.isFilled((window as any).__xyneSheets.wb.sheetIds[0], 1, 3))).toBe(true)

  // Change the data: the array re-sorts.
  await enter(page, 'A2', 'Zucchini')
  expect([await value(page, 'D1'), await value(page, 'D2'), await value(page, 'D3')]).toEqual(['Apple', 'Fig', 'Zucchini'])

  // A formula elsewhere can read a cell the array filled in.
  await enter(page, 'G1', '=E1+E2+E3')
  expect(await value(page, 'G1')).toBe(37)

  // Type into the array's path: #SPILL!, and what was typed stays.
  await enter(page, 'D3', 'mine')
  expect(await value(page, 'D1')).toMatchObject({ error: '#SPILL!' })
  expect(await value(page, 'D3')).toBe('mine')
  expect(await value(page, 'D2')).toBeNull()

  // Undo: the array fills in again.
  await page.keyboard.press(`${mod}+z`)
  expect([await value(page, 'D1'), await value(page, 'D2'), await value(page, 'D3')]).toEqual(['Apple', 'Fig', 'Zucchini'])

  // FILTER and UNIQUE in one more place, and SEQUENCE across.
  await enter(page, 'A7', '=FILTER(A2:B4,B2:B4>10)')
  expect([await value(page, 'A7'), await value(page, 'B7'), await value(page, 'A8'), await value(page, 'A9')]).toEqual(['Apple', 12, 'Fig', null])
  await enter(page, 'D7', '=SEQUENCE(1,4)*10')
  expect([await value(page, 'D7'), await value(page, 'G7')]).toEqual([10, 40])
})

test('an array formula syncs as a formula: the collaborator computes the same cells', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)
  await enter(page, 'A1', '=SEQUENCE(3,2)')
  await expect.poll(() => value(other, 'B3')).toBe(6)
  // Nothing was stored for the filled cells on either side.
  const stored = (p: typeof page) =>
    p.evaluate(() => {
      const { wb } = (window as any).__xyneSheets
      return wb.doc.getMap('xyne-sheets.sheets').get(wb.sheetIds[0]).get('cells').size
    })
  expect(await stored(page)).toBe(1)
  expect(await stored(other)).toBe(1)

  // The collaborator blocks it; both see #SPILL!.
  await enter(other, 'B2', 'x')
  await expect.poll(() => value(page, 'A1')).toMatchObject({ error: '#SPILL!' })
  expect(await value(other, 'A1')).toMatchObject({ error: '#SPILL!' })
  await goto(other, 'B2')
  await other.keyboard.press('Delete')
  await expect.poll(() => value(page, 'B3')).toBe(6)
})
