import { expect, test } from '@playwright/test'
import { cellPoint, enter, formulaBar, goto, input, mod, nameBox, open, style, value } from './helpers'

test('typing values and formulas recalculates dependents', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '10')
  await enter(page, 'A2', '32')
  await enter(page, 'B1', '=SUM(A1:A2)')
  expect(await value(page, 'B1')).toBe(42)
  await enter(page, 'A1', '100')
  expect(await value(page, 'B1')).toBe(132)
  await goto(page, 'B1')
  await expect(formulaBar(page)).toHaveValue('=SUM(A1:A2)')
})

test('infers types from what is typed', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '12%')
  await enter(page, 'A2', '2024-03-15')
  await enter(page, 'A3', "'007")
  await enter(page, 'A4', 'true')
  await enter(page, 'A5', '=1/0')
  expect(await value(page, 'A1')).toBe(0.12)
  expect(await style(page, 'A1')).toEqual({ numFmt: '0%' })
  expect(await value(page, 'A2')).toBe(45366)
  expect(await value(page, 'A3')).toBe('007')
  expect(await value(page, 'A4')).toBe(true)
  expect(await value(page, 'A5')).toMatchObject({ error: '#DIV/0!' })
})

test('keyboard navigation, Tab entry and Delete', async ({ page }) => {
  await open(page)
  await goto(page, 'B2')
  await page.keyboard.type('a')
  await page.keyboard.press('Tab')
  await page.keyboard.type('b')
  await page.keyboard.press('Enter')
  expect(await value(page, 'B2')).toBe('a')
  expect(await value(page, 'C2')).toBe('b')
  await expect(nameBox(page)).toHaveValue('C3')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowLeft')
  await expect(nameBox(page)).toHaveValue('B2')
  await page.keyboard.press('Shift+ArrowRight')
  await expect(nameBox(page)).toHaveValue('B2:C2')
  await page.keyboard.press('Delete')
  expect(await value(page, 'B2')).toBeNull()
  expect(await value(page, 'C2')).toBeNull()
})

test('Escape cancels an edit and F2 edits in place', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', 'keep')
  await goto(page, 'A1')
  await page.keyboard.type('discard')
  await page.keyboard.press('Escape')
  expect(await value(page, 'A1')).toBe('keep')
  await page.keyboard.press('F2')
  await page.keyboard.type('er')
  await page.keyboard.press('Enter')
  expect(await value(page, 'A1')).toBe('keeper')
})

test('mouse: click selects, drag selects a range, double-click edits', async ({ page }) => {
  await open(page)
  const c3 = await cellPoint(page, 'C3')
  await page.mouse.click(c3.x, c3.y)
  await expect(nameBox(page)).toHaveValue('C3')
  const e6 = await cellPoint(page, 'E6')
  await page.mouse.move(c3.x, c3.y)
  await page.mouse.down()
  await page.mouse.move(e6.x, e6.y, { steps: 5 })
  await page.mouse.up()
  await expect(nameBox(page)).toHaveValue('C3:E6')
  await page.mouse.dblclick(c3.x, c3.y)
  await expect(page.locator('[data-xyne-sheets="cell-editor"]')).toBeFocused()
  await page.keyboard.type('hi')
  await page.keyboard.press('Enter')
  expect(await value(page, 'C3')).toBe('hi')
})

test('clicking a cell while typing a formula inserts its address', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '5')
  await goto(page, 'C1')
  await page.keyboard.type('=2*')
  const a1 = await cellPoint(page, 'A1')
  await page.mouse.click(a1.x, a1.y)
  await page.keyboard.press('Enter')
  expect(await input(page, 'C1')).toBe('=2*A1')
  expect(await value(page, 'C1')).toBe(10)
})

test('editing through the formula bar', async ({ page }) => {
  await open(page)
  await goto(page, 'B2')
  await formulaBar(page).click()
  await formulaBar(page).fill('=3*7')
  await formulaBar(page).press('Enter')
  expect(await value(page, 'B2')).toBe(21)
})

test('undo and redo', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', 'one')
  await enter(page, 'A1', 'two')
  await page.keyboard.press(`${mod}+z`)
  expect(await value(page, 'A1')).toBe('one')
  await page.keyboard.press(`${mod}+Shift+z`)
  expect(await value(page, 'A1')).toBe('two')
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.getByRole('button', { name: 'Undo' }).click()
  expect(await value(page, 'A1')).toBeNull()
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
})

test('formatting from the toolbar and shortcuts', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '1234.5')
  await goto(page, 'A1')
  await page.getByRole('button', { name: 'Bold' }).click()
  await page.keyboard.press(`${mod}+i`)
  await page.getByLabel('Number format').selectOption({ label: 'Currency' })
  await page.getByRole('button', { name: 'Align center' }).click()
  await page.getByLabel('Fill colour').fill('#ffee00')
  expect(await style(page, 'A1')).toEqual({ bold: true, italic: true, numFmt: '$#,##0.00', align: 'center', fill: '#ffee00' })
  await expect(page.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true')
  // The fill is really painted: read a pixel inside the cell straight from the canvas.
  const pixel = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas.ys-canvas') as HTMLCanvasElement
      const dpr = window.devicePixelRatio
      // Header is 50 x 24; sample a little inside the top-left corner of A1.
      return [...canvas.getContext('2d')!.getImageData((50 + 6) * dpr, (24 + 6) * dpr, 1, 1).data.slice(0, 3)]
    })
  await expect.poll(pixel).toEqual([255, 238, 0])
  await page.getByRole('button', { name: 'Clear formatting' }).click()
  expect(await style(page, 'A1')).toEqual({})
})

test('status bar summarises the selection', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', '1')
  await enter(page, 'A2', '2')
  await enter(page, 'A3', '6')
  await goto(page, 'A1:A3')
  await expect(page.locator('.ys-summary')).toHaveText(/Sum: 9\s+Average: 3\s+Count: 3/)
})
