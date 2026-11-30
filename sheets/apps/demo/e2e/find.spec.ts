import { expect, test, type Page } from '@playwright/test'
import { cellPoint, enter, goto, input, mod, nameBox, open, style, value } from './helpers'

const DATA = 'Fruit\tNote\tQty\nApple\tgreen apple\t3\nPear\tripe\t5\nAPPLE\tred\t=C2+C3'

async function seed(page: Page) {
  await page.evaluate((text) => navigator.clipboard.writeText(text), DATA)
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+v`)
  await goto(page, 'A1')
}

test('find: Ctrl+F opens it, Next and Previous walk the matches, options narrow them', async ({ page }) => {
  await open(page)
  await seed(page)
  await page.keyboard.press(`${mod}+f`)
  const panel = page.getByLabel('Find and replace', { exact: true })
  await expect(panel).toBeVisible()
  await expect(panel.getByLabel('Find', { exact: true })).toBeFocused()

  await panel.getByLabel('Find', { exact: true }).fill('apple')
  const status = panel.getByRole('status')
  await expect(status).toHaveText('3 matches')
  // Typing in the panel must not reach the grid.
  expect(await value(page, 'A1')).toBe('Fruit')

  await panel.getByRole('button', { name: 'Next' }).click()
  await expect(nameBox(page)).toHaveValue('A2')
  await expect(status).toHaveText('1 of 3')
  await panel.getByRole('button', { name: 'Next' }).click()
  await expect(nameBox(page)).toHaveValue('B2')
  await panel.getByRole('button', { name: 'Next' }).click()
  await expect(nameBox(page)).toHaveValue('A4')
  // Wraps round.
  await panel.getByRole('button', { name: 'Next' }).click()
  await expect(nameBox(page)).toHaveValue('A2')
  await panel.getByRole('button', { name: 'Previous' }).click()
  await expect(nameBox(page)).toHaveValue('A4')
  // Enter in the box is Next.
  await panel.getByLabel('Find', { exact: true }).press('Enter')
  await expect(nameBox(page)).toHaveValue('A2')

  // Matches are tinted on the grid: B2 (a match that is not the cursor) is yellowish, C2 is not.
  const tint = async (address: string) => {
    const p = await cellPoint(page, address)
    return page.evaluate(
      ([x, y]) => {
        const canvas = document.querySelector('canvas.ys-canvas') as HTMLCanvasElement
        const dpr = window.devicePixelRatio
        return [...canvas.getContext('2d')!.getImageData(x! * dpr, y! * dpr, 1, 1).data.slice(0, 3)]
      },
      [p.left - p.box.x + 3, p.top - p.box.y + 3],
    )
  }
  await expect.poll(async () => (await tint('B2'))[2]).toBeLessThan(200)
  expect(await tint('C2')).toEqual([255, 255, 255])

  await panel.getByLabel('Match case').check()
  await expect(status).toHaveText('1 match')
  await panel.getByLabel('Match case').uncheck()
  await panel.getByLabel('Match entire cell contents').check()
  await expect(status).toHaveText(/of 2|2 matches/)
  await panel.getByLabel('Match entire cell contents').uncheck()

  await panel.getByLabel('Find', { exact: true }).fill('zzz')
  await expect(status).toHaveText('No matches')
  await expect(panel.getByRole('button', { name: 'Next' })).toBeDisabled()

  // Escape closes the panel and gives the grid back the keyboard.
  await panel.getByLabel('Find', { exact: true }).press('Escape')
  await expect(panel).toBeHidden()
  await expect(page.locator('[data-xyne-sheets="grid"]')).toBeFocused()
  // The canvas repaints on the next frame, so wait for it rather than sample at once.
  await expect.poll(() => tint('B2')).toEqual([255, 255, 255])
})

test('replace: one at a time, all at once, inside formulas only when asked, undone in one step', async ({ page }) => {
  await open(page)
  await seed(page)
  await page.getByRole('button', { name: 'Find', exact: true }).click()
  const panel = page.getByLabel('Find and replace', { exact: true })
  await panel.getByLabel('Find', { exact: true }).fill('apple')
  await panel.getByLabel('Replace with').fill('Plum')

  // Replace is for the match under the cursor.
  await expect(panel.getByRole('button', { name: 'Replace', exact: true })).toBeDisabled()
  await panel.getByRole('button', { name: 'Next' }).click()
  await panel.getByRole('button', { name: 'Replace', exact: true }).click()
  expect(await value(page, 'A2')).toBe('Plum')
  await expect(nameBox(page)).toHaveValue('B2') // moved on to the next match

  await panel.getByRole('button', { name: 'Replace all' }).click()
  await expect(panel.getByRole('status')).toHaveText('Replaced in 2 cells.')
  expect([await value(page, 'B2'), await value(page, 'A4')]).toEqual(['green Plum', 'Plum'])

  // One undo for "replace all".
  await page.locator('[data-xyne-sheets="grid"]').focus()
  await page.keyboard.press(`${mod}+z`)
  expect([await value(page, 'B2'), await value(page, 'A4'), await value(page, 'A2')]).toEqual(['green apple', 'APPLE', 'Plum'])

  // Formulas: "C2" appears only in the formula text.
  await panel.getByLabel('Find', { exact: true }).fill('C2')
  await expect(panel.getByRole('status')).toHaveText('No matches')
  await panel.getByLabel('Search within formulas').check()
  await expect(panel.getByRole('status')).toHaveText('1 match')
  await panel.getByLabel('Replace with').fill('C3')
  await panel.getByRole('button', { name: 'Replace all' }).click()
  expect(await input(page, 'C4')).toBe('=C3+C3')
  expect(await value(page, 'C4')).toBe(10)
})

test('borders, font size and vertical alignment from the toolbar', async ({ page }) => {
  await open(page)
  await enter(page, 'B2', 'x')
  await goto(page, 'B2:C3')
  await page.getByLabel('Borders').selectOption('outer')
  expect(Object.keys(await style(page, 'B2')).sort()).toEqual(['borderLeft', 'borderTop'])
  expect(Object.keys(await style(page, 'C3')).sort()).toEqual(['borderBottom', 'borderRight'])
  // The select goes back to its label, ready for the next choice.
  await expect(page.getByLabel('Borders')).toHaveValue('')
  await page.getByLabel('Borders').selectOption('all')
  expect(Object.keys(await style(page, 'B2')).sort()).toEqual(['borderBottom', 'borderLeft', 'borderRight', 'borderTop'])
  await page.getByLabel('Borders').selectOption('none')
  expect(await style(page, 'B2')).toEqual({})

  await goto(page, 'B2')
  await page.getByLabel('Font size').selectOption('18')
  expect((await style(page, 'B2')).fontSize).toBe(18)
  await expect(page.getByLabel('Font size')).toHaveValue('18')
  await page.getByRole('button', { name: 'Align top' }).click()
  expect((await style(page, 'B2')).valign).toBe('top')
  await expect(page.getByRole('button', { name: 'Align top' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Align middle' }).click()
  expect((await style(page, 'B2')).valign).toBe('middle')
  await page.getByLabel('Font size').selectOption('10')
  expect((await style(page, 'B2')).fontSize).toBeUndefined()
})

test('cleanup from the menu: remove duplicate rows and trim whitespace', async ({ page }) => {
  await open(page)
  await page.evaluate(() => navigator.clipboard.writeText('a\t1\nb\t2\nA\t1\n  c  d \t3'))
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+v`)
  await goto(page, 'A1:B4')
  const a1 = await cellPoint(page, 'A1')
  await page.mouse.click(a1.x, a1.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove duplicate rows' }).click()
  await expect(page.getByRole('alert')).toHaveText(/Removed 1 duplicate row\./)
  expect([await value(page, 'A1'), await value(page, 'A2'), await value(page, 'A3'), await value(page, 'A4')]).toEqual(['a', 'b', '  c  d ', null])

  await page.mouse.click(a1.x, a1.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Trim whitespace' }).click()
  await expect(page.getByRole('alert')).toHaveText(/Trimmed 1 cell\./)
  expect(await value(page, 'A3')).toBe('c d')
})

test('named ranges from the name box: define, use in a formula, jump back', async ({ page }) => {
  await open(page)
  await enter(page, 'B2', '10')
  await enter(page, 'B3', '32')
  await goto(page, 'B2:B3')
  // Typing a new name names the selection.
  await nameBox(page).click()
  await nameBox(page).fill('Totals')
  await nameBox(page).press('Enter')
  await enter(page, 'D1', '=SUM(Totals)')
  expect(await value(page, 'D1')).toBe(42)
  // Typing an existing name jumps to it.
  await nameBox(page).click()
  await nameBox(page).fill('totals')
  await nameBox(page).press('Enter')
  await expect(nameBox(page)).toHaveValue('B2:B3')
  // The name follows its cells when a row is inserted above.
  await page.evaluate(() => {
    const { wb } = (window as any).__xyneSheets
    wb.insertRows(wb.sheetIds[0], 0, 1)
  })
  expect(await value(page, 'D2')).toBe(42)
  await nameBox(page).click()
  await nameBox(page).fill('Totals')
  await nameBox(page).press('Enter')
  await expect(nameBox(page)).toHaveValue('B3:B4')
})
