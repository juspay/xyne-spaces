import { expect, test, type Page } from '@playwright/test'
import { enter, goto, mod, open, value } from './helpers'

const DATA = 'Name\tScore\nAnn\t10\nBob\t25\nCy\t40\nDi\t25'

async function seed(page: Page) {
  await page.evaluate((text) => navigator.clipboard.writeText(text), DATA)
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+v`)
}

/** Colour painted near the left edge of a cell (away from its text), assuming default sizes. */
const pixel = (page: Page, address: string) =>
  page.evaluate((address) => {
    const m = /^([A-Z])(\d+)$/.exec(address)!
    const canvas = document.querySelector('canvas.ys-canvas') as HTMLCanvasElement
    const dpr = window.devicePixelRatio
    const x = 50 + (m[1]!.charCodeAt(0) - 65) * 100 + 4
    const y = 24 + (parseInt(m[2]!, 10) - 1) * 24 + 4
    return [...canvas.getContext('2d')!.getImageData(x * dpr, y * dpr, 1, 1).data.slice(0, 3)]
  }, address)

const styleOf = (page: Page, row: number, col: number) =>
  page.evaluate(([row, col]) => (window as any).__xyneSheets.fmt.getStyle((window as any).__xyneSheets.wb.sheetIds[0], row, col) ?? {}, [row, col] as const)

const GREEN = [183, 225, 205] // #b7e1cd, the default rule fill
const WHITE = [255, 255, 255]

test('a rule from the panel paints the cells that pass, and repaints when values change', async ({ page }) => {
  await open(page)
  await seed(page)
  await goto(page, 'B2:B5')
  await page.getByRole('button', { name: 'Conditional formatting' }).click()
  const panel = page.getByRole('complementary', { name: 'Conditional formatting' })
  await expect(panel).toBeVisible()
  // The form starts on the selection.
  await expect(panel.getByLabel('Apply to range')).toHaveValue('B2:B5')
  await panel.getByLabel('Format cells if').selectOption('gte')
  await panel.getByLabel('Rule value', { exact: true }).fill('25')
  // Typing in the panel must not reach the grid.
  expect(await value(page, 'B2')).toBe(10)
  await panel.getByRole('button', { name: 'Add rule' }).click()

  await expect(panel.getByRole('list', { name: 'Rules' }).getByRole('listitem')).toHaveText([/Greater than or equal to 25.*B2:B5/])
  // Move the selection away: its tint would colour the cells being sampled.
  await goto(page, 'F12')
  await expect.poll(() => pixel(page, 'B3')).toEqual(GREEN)
  expect(await pixel(page, 'B2')).toEqual(WHITE)
  expect(await pixel(page, 'B4')).toEqual(GREEN)

  // Edit a value: the cell gains the fill without anyone touching its formatting.
  await enter(page, 'B2', '99')
  await expect.poll(() => pixel(page, 'B2')).toEqual(GREEN)
  await enter(page, 'B3', '1')
  await expect.poll(() => pixel(page, 'B3')).toEqual(WHITE)
  // The cell's own formatting is untouched: the fill is laid over it, not stored.
  expect(await page.evaluate(() => (window as any).__xyneSheets.fmt.baseStyle((window as any).__xyneSheets.wb.sheetIds[0], 1, 1) ?? null)).toBeNull()
})

test('rule kinds, validation messages, editing, ordering and deleting', async ({ page }) => {
  await open(page)
  await seed(page)
  await goto(page, 'A2:B5')
  await page.getByRole('button', { name: 'Conditional formatting' }).click()
  const panel = page.getByRole('complementary', { name: 'Conditional formatting' })
  const rules = panel.getByRole('list', { name: 'Rules' }).getByRole('listitem')

  // A rule with nothing to apply is refused with a reason.
  await panel.getByLabel('Format cells if').selectOption('formula')
  await panel.getByRole('button', { name: 'Add rule' }).click()
  await expect(panel.getByRole('alert')).toContainText('Enter a formula')

  // Custom formula: shade the whole row when the score is at least 25.
  await panel.getByLabel('Rule value', { exact: true }).fill('=$B2>=25')
  await panel.getByRole('button', { name: 'Add rule' }).click()
  await expect(rules).toHaveCount(1)
  await goto(page, 'F12')
  await expect.poll(() => pixel(page, 'A3')).toEqual(GREEN)
  expect(await pixel(page, 'A2')).toEqual(WHITE)
  expect(await pixel(page, 'B4')).toEqual(GREEN)

  // A bad range is refused.
  await panel.getByLabel('Apply to range').fill('nonsense')
  await panel.getByLabel('Format cells if').selectOption('duplicate')
  await panel.getByRole('button', { name: 'Add rule' }).click()
  await expect(panel.getByRole('alert')).toContainText('Enter the range')

  // Duplicates in B, bold only.
  await panel.getByLabel('Apply to range').fill('B2:B5')
  await panel.getByLabel('Rule fill colour').fill('#ffffff')
  await panel.getByLabel('Bold').check()
  await panel.getByRole('button', { name: 'Add rule' }).click()
  await expect(rules).toHaveCount(2)
  expect((await styleOf(page, 2, 1)).bold).toBe(true)
  expect((await styleOf(page, 3, 1)).bold).toBeUndefined()

  // Colour scale on the scores, added last, so the earlier fill still wins where both apply.
  await panel.getByLabel('Apply to range').fill('B2:B5')
  await panel.getByLabel('Format cells if').selectOption('scale')
  await panel.getByLabel('Lowest colour').fill('#ff0000')
  await panel.getByLabel('Highest colour').fill('#0000ff')
  await panel.getByRole('button', { name: 'Add rule' }).click()
  await expect(rules).toHaveCount(3)
  expect((await styleOf(page, 1, 1)).fill).toBe('#ff0000') // lowest score, no other fill
  expect((await styleOf(page, 3, 1)).fill).toBe('#b7e1cd') // the row rule comes first

  // Move the scale to the top: now it wins.
  await panel.getByRole('button', { name: 'Move rule 3 up' }).click()
  await panel.getByRole('button', { name: 'Move rule 2 up' }).click()
  await expect(rules.first()).toContainText('Colour scale')
  expect((await styleOf(page, 3, 1)).fill).toBe('#0000ff')

  // Edit the first rule into "top 1" with the default fill.
  await rules.first().getByTitle('Edit this rule').click()
  await expect(panel.getByRole('heading', { name: 'Edit rule' })).toBeVisible()
  await panel.getByLabel('Format cells if').selectOption('top')
  await panel.getByLabel('Rule value', { exact: true }).fill('1')
  await panel.getByLabel('Rule fill colour').fill('#ffff00')
  await panel.getByRole('button', { name: 'Save rule' }).click()
  await expect(rules.first()).toContainText('Top 1')
  await expect(rules).toHaveCount(3)
  expect((await styleOf(page, 3, 1)).fill).toBe('#ffff00')

  // Delete it; undo brings it back.
  await panel.getByRole('button', { name: 'Delete rule 1' }).click()
  await expect(rules).toHaveCount(2)
  await page.locator('[data-xyne-sheets="grid"]').focus()
  await page.keyboard.press(`${mod}+z`)
  await expect(rules).toHaveCount(3)

  await panel.getByRole('button', { name: 'Close conditional formatting' }).click()
  await expect(panel).toBeHidden()
  // Closing the panel does not remove the formatting.
  expect((await styleOf(page, 3, 1)).fill).toBe('#ffff00')
})

test('rules sync to a collaborator and stay on their cells when rows move', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)
  await seed(page)
  await goto(page, 'F12')
  await goto(other, 'F12')
  await page.evaluate(() => {
    const { wb, condfmt } = (window as any).__xyneSheets
    condfmt.add(wb.sheetIds[0], { r1: 1, c1: 1, r2: 4, c2: 1 }, { kind: 'cell', condition: { op: 'gt', a: '30' }, style: { fill: '#b7e1cd' } })
  })
  await expect.poll(() => pixel(other, 'B4')).toEqual(GREEN)
  await other.getByRole('button', { name: 'Conditional formatting' }).click()
  await expect(other.getByRole('complementary', { name: 'Conditional formatting' }).getByRole('list', { name: 'Rules' }).getByRole('listitem')).toHaveText([/Greater than 30.*B2:B5/])

  // The collaborator inserts two rows above; the rule follows on both sides.
  await other.evaluate(() => {
    const { wb } = (window as any).__xyneSheets
    wb.insertRows(wb.sheetIds[0], 0, 2)
  })
  await expect.poll(() => pixel(page, 'B6')).toEqual(GREEN)
  expect(await pixel(page, 'B4')).toEqual(WHITE)
  await expect(other.getByRole('complementary', { name: 'Conditional formatting' })).toContainText('B4:B7')

  // And an edit on one side repaints the other.
  await enter(page, 'B4', '500')
  await goto(page, 'F12')
  await expect.poll(() => pixel(other, 'B4')).toEqual(GREEN)
})
