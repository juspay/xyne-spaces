import { expect, test } from '@playwright/test'
import { cellPoint, goto, open } from './helpers'

test('a note: added from the menu, typed in a popover, marked on the cell, synced', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)

  const b2 = await cellPoint(page, 'B2')
  await page.mouse.click(b2.x, b2.y)
  await page.mouse.click(b2.x, b2.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Add note' }).click()
  const note = page.getByLabel('Note')
  await note.fill('check with finance')

  // Typing in the note must not leak into the grid.
  expect(await page.evaluate(() => (window as any).__xyneSheets.wb.getValue((window as any).__xyneSheets.wb.sheetIds[0], 1, 1))).toBeNull()

  // The cell carries an orange corner marker, painted on the canvas.
  const marker = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas.ys-canvas') as HTMLCanvasElement
      const dpr = window.devicePixelRatio
      // top-right corner of B2: header 50 + 2 columns of 100, header 24 + 1 row of 24
      return [...canvas.getContext('2d')!.getImageData((50 + 200 - 3) * dpr, (24 + 24 + 2) * dpr, 1, 1).data.slice(0, 3)]
    })
  await expect.poll(marker).toEqual([227, 116, 0])

  // The collaborator sees it on the same cell, even after a row is inserted above.
  await other.evaluate(() => {
    const { wb } = (window as any).__xyneSheets
    wb.insertRows(wb.sheetIds[0], 0, 1)
  })
  await goto(other, 'B3')
  await expect(other.getByLabel('Note')).toHaveValue('check with finance')

  await goto(page, 'B3')
  const b3 = await cellPoint(page, 'B3')
  await page.mouse.click(b3.x, b3.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete note' }).click()
  await expect(page.getByLabel('Note')).toBeHidden()
  await expect(other.getByLabel('Note')).toBeHidden()
})
