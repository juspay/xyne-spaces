import { expect, test } from '@playwright/test'
import { cellPoint, enter, goto, input, mod, nameBox, open, value } from './helpers'

test('inserting and deleting rows keeps formulas attached', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '1')
  await enter(page, 'A2', '2')
  await enter(page, 'A3', '3')
  await enter(page, 'C1', '=SUM(A1:A3)')
  const a2 = await cellPoint(page, 'A2')
  await page.mouse.click(a2.x, a2.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Insert row above' }).click()
  expect(await input(page, 'C1')).toBe('=SUM(A1:A4)')
  expect(await value(page, 'A3')).toBe(2)
  expect(await value(page, 'C1')).toBe(6)
  await page.mouse.click(a2.x, a2.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete row' }).click()
  expect(await input(page, 'C1')).toBe('=SUM(A1:A3)')
  await page.mouse.click(a2.x, a2.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Insert column left' }).click()
  expect(await input(page, 'D1')).toBe('=SUM(B1:B3)')
  expect(await value(page, 'D1')).toBe(6)
})

test('copy and paste moves relative references', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '1')
  await enter(page, 'A2', '2')
  await enter(page, 'B1', '=A1*10')
  await goto(page, 'B1')
  await page.keyboard.press(`${mod}+c`)
  await goto(page, 'B2')
  await page.keyboard.press(`${mod}+v`)
  expect(await input(page, 'B2')).toBe('=A2*10')
  expect(await value(page, 'B2')).toBe(20)
})

test('pasting tab-separated text from another application', async ({ page }) => {
  await open(page)
  await page.evaluate(() => navigator.clipboard.writeText('Name\tQty\nPear\t4\nPlum\t=2+3'))
  await goto(page, 'B2')
  await page.keyboard.press(`${mod}+v`)
  expect(await value(page, 'B2')).toBe('Name')
  expect(await value(page, 'C3')).toBe(4)
  expect(await value(page, 'C4')).toBe(5)
  await expect(nameBox(page)).toHaveValue('B2:C4')
})

test('cut and paste', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', 'moved')
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+x`)
  expect(await value(page, 'A1')).toBeNull()
  await goto(page, 'C3')
  await page.keyboard.press(`${mod}+v`)
  expect(await value(page, 'C3')).toBe('moved')
})

test('dragging the fill handle extends a formula', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '1')
  await enter(page, 'A2', '2')
  await enter(page, 'A3', '3')
  await enter(page, 'B1', '=A1+100')
  await goto(page, 'B1')
  const b1 = await cellPoint(page, 'B1')
  const b3 = await cellPoint(page, 'B3')
  await page.mouse.move(b1.left + 100, b1.top + 24)
  await page.mouse.down()
  await page.mouse.move(b3.x, b3.y, { steps: 5 })
  await page.mouse.up()
  expect(await input(page, 'B3')).toBe('=A3+100')
  expect(await value(page, 'B3')).toBe(103)
  await expect(nameBox(page)).toHaveValue('B1:B3')
})

test('Ctrl+D fills down', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '7')
  await goto(page, 'A1:A4')
  await page.keyboard.press(`${mod}+d`)
  expect(await value(page, 'A4')).toBe(7)
})

test('dragging a column border resizes it', async ({ page }) => {
  await open(page)
  const b1 = await cellPoint(page, 'B1')
  await page.mouse.move(b1.left, b1.box.y + 12) // border between A and B, in the header
  await page.mouse.down()
  await page.mouse.move(b1.left + 60, b1.box.y + 12, { steps: 4 })
  await page.mouse.up()
  const width = await page.evaluate(() => {
    const { wb, sizes } = (window as any).__xyneSheets
    return sizes.colWidth(wb.sheetIds[0], 0)
  })
  expect(width).toBe(160)
})

test('sheets: add, rename, reference across, delete', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '21')
  await page.getByRole('button', { name: 'Add sheet' }).click()
  await expect(page.getByRole('tab', { selected: true })).toContainText('Sheet2')
  await enter(page, 'A1', '=Sheet1!A1*2')
  expect(await value(page, 'A1', 1)).toBe(42)
  await page.getByRole('tab', { name: 'Sheet1' }).dblclick()
  await page.locator('.ys-tab-rename').fill('Inputs')
  await page.locator('.ys-tab-rename').press('Enter')
  expect(await input(page, 'A1', 1)).toBe('=Inputs!A1*2')
  expect(await value(page, 'A1', 1)).toBe(42)
  page.once('dialog', (d) => d.accept())
  await page.getByRole('tab', { name: 'Inputs' }).click()
  await page.getByRole('button', { name: 'Delete Inputs' }).click()
  await expect(page.getByRole('tab')).toHaveCount(1)
  expect(await value(page, 'A1', 0)).toMatchObject({ error: '#REF!' })
})

test('merging cells', async ({ page }) => {
  await open(page)
  await goto(page, 'A1:C2')
  await page.getByRole('button', { name: 'Merge cells' }).click()
  const merges = () => page.evaluate(() => (window as any).__xyneSheets.merges.list((window as any).__xyneSheets.wb.sheetIds[0]))
  expect(await merges()).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 2 }])
  await page.getByRole('button', { name: 'Merge cells' }).click()
  expect(await merges()).toEqual([])
})

test('a large sheet scrolls and grows', async ({ page }) => {
  await open(page)
  await enter(page, 'Z1000', 'far')
  expect(await value(page, 'Z1000')).toBe('far')
  const scrollTop = await page.locator('[data-xyne-sheets="grid"]').evaluate((el) => el.scrollTop)
  expect(scrollTop).toBeGreaterThan(20000)
  await page.getByRole('button', { name: '+ 1000 rows' }).click()
  await enter(page, 'A2000', 'further')
  expect(await value(page, 'A2000')).toBe('further')
  await enter(page, 'AB5', 'grown') // beyond the last column: the grid extends
  expect(await value(page, 'AB5')).toBe('grown')
})

test('frozen rows and columns stay put while the rest scrolls', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', 'Header')
  await enter(page, 'B40', 'deep')
  await goto(page, 'A1') // back to the top, so screen positions match cell names again
  const b2 = await cellPoint(page, 'B2')
  await page.mouse.click(b2.x, b2.y)
  const a1 = await cellPoint(page, 'A1')
  await page.mouse.click(a1.x, a1.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Freeze up to row 1', exact: true }).click()
  await page.mouse.click(a1.x, a1.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Freeze up to column A' }).click()

  await page.locator('[data-xyne-sheets="grid"]').evaluate((el) => el.scrollTo(300, 24 * 30))
  // The frozen corner still answers as A1; the cell beside and below it is far into the sheet.
  await page.mouse.click(a1.x, a1.y)
  await expect(nameBox(page)).toHaveValue('A1')
  await page.mouse.click(b2.x, b2.y)
  await expect(nameBox(page)).toHaveValue('E32')
  // Frozen header cell is still painted at the top-left while scrolled.
  const headerInk = await page.evaluate(() => {
    const canvas = document.querySelector('canvas.ys-canvas') as HTMLCanvasElement
    const dpr = window.devicePixelRatio
    const data = canvas.getContext('2d')!.getImageData(52 * dpr, 26 * dpr, 60 * dpr, 20 * dpr).data
    let dark = 0
    for (let i = 0; i < data.length; i += 4) if (data[i]! < 120 && data[i + 1]! < 120 && data[i + 2]! < 120) dark++
    return dark
  })
  expect(headerInk).toBeGreaterThan(20)
  // Keyboard navigation scrolls a cell out from under the frozen band.
  await goto(page, 'C20')
  const scrollTop = await page.locator('[data-xyne-sheets="grid"]').evaluate((el) => el.scrollTop)
  expect(scrollTop).toBeLessThanOrEqual(24 * 18)
  await page.mouse.click(a1.x, a1.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Unfreeze panes' }).click()
  expect(await page.evaluate(() => (window as any).__xyneSheets.view.frozen((window as any).__xyneSheets.wb.sheetIds[0]))).toEqual({ rows: 0, cols: 0 })
})

test('sorting a table from the context menu', async ({ page }) => {
  await open(page)
  await page.evaluate(() => navigator.clipboard.writeText('Name\tAge\nCy\t30\nAl\t41\nBo\t7'))
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+v`)
  const b2 = await cellPoint(page, 'B2')
  await page.mouse.click(b2.x, b2.y)
  await page.mouse.click(b2.x, b2.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Sort Z → A' }).click()
  expect(await value(page, 'A1')).toBe('Name') // header row stays
  expect([await value(page, 'A2'), await value(page, 'A3'), await value(page, 'A4')]).toEqual(['Al', 'Cy', 'Bo'])
})
