import { expect, test, type Page } from '@playwright/test'
import { cellPoint, enter, goto, mod, open, value } from './helpers'

const pixel = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([x, y]) => {
      const canvas = document.querySelector('canvas.ys-canvas') as HTMLCanvasElement
      const dpr = window.devicePixelRatio
      return [...canvas.getContext('2d')!.getImageData(x! * dpr, y! * dpr, 1, 1).data.slice(0, 3)]
    },
    [x, y],
  )

async function openPanel(page: Page) {
  await page.getByRole('button', { name: 'Data validation' }).click()
  const panel = page.getByRole('complementary', { name: 'Data validation' })
  await expect(panel).toBeVisible()
  return panel
}

test('a dropdown: created in the panel, picked from the list, and a wrong entry is refused with a reason', async ({ page }) => {
  await open(page)
  await goto(page, 'A1:A5')
  const panel = await openPanel(page)
  await expect(panel.getByLabel('Validation range')).toHaveValue('A1:A5')

  // An empty list is refused with a reason.
  await panel.getByRole('button', { name: 'Add rule' }).click()
  await expect(panel.getByRole('alert')).toContainText('Enter the items')
  await panel.getByLabel('Criteria value', { exact: true }).fill('Open, In progress, Done')
  // Typing in the panel must not reach the grid.
  expect(await value(page, 'A1')).toBeNull()
  await panel.getByRole('button', { name: 'Add rule' }).click()
  await expect(panel.getByRole('list', { name: 'Validation rules' }).getByRole('listitem')).toHaveText([/Dropdown: Open, In progress, Done.*A1:A5.*rejects other input/])

  // The active cell shows a dropdown button; choosing an item writes it.
  await goto(page, 'A2')
  await page.getByRole('button', { name: 'Open dropdown' }).click()
  const options = page.getByRole('listbox', { name: 'Dropdown options' })
  await expect(options.getByRole('option')).toHaveText(['Open', 'In progress', 'Done', 'Clear'])
  await options.getByRole('button', { name: 'In progress' }).click()
  expect(await value(page, 'A2')).toBe('In progress')
  await expect(options).toBeHidden()
  await expect(page.locator('[data-xyne-sheets="grid"]')).toBeFocused()

  // Reopen: the current item is marked; Clear empties the cell.
  await page.getByRole('button', { name: 'Open dropdown' }).click()
  await expect(options.getByRole('option', { name: 'In progress' })).toHaveAttribute('aria-selected', 'true')
  await options.getByRole('button', { name: 'Clear' }).click()
  expect(await value(page, 'A2')).toBeNull()

  // Typing something that is not in the list is refused, and the banner says what is allowed.
  await enter(page, 'A3', 'Later')
  expect(await value(page, 'A3')).toBeNull()
  await expect(page.getByRole('alert').filter({ hasText: 'Choose one of' })).toContainText('Open, In progress, Done')
  // A good entry clears nothing but goes through; case does not matter.
  await enter(page, 'A3', 'done')
  expect(await value(page, 'A3')).toBe('done')

  // Outside the range there is no dropdown.
  await goto(page, 'B2')
  await expect(page.getByRole('button', { name: 'Open dropdown' })).toHaveCount(0)
})

test('tick boxes: one click toggles, the word is hidden, formulas count them', async ({ page }) => {
  await open(page)
  await goto(page, 'B1:B3')
  const panel = await openPanel(page)
  await panel.getByLabel('Criteria', { exact: true }).selectOption('checkbox')
  await panel.getByRole('button', { name: 'Add rule' }).click()
  await panel.getByRole('button', { name: 'Close data validation' }).click()

  // New tick boxes start unticked, not empty.
  expect([await value(page, 'B1'), await value(page, 'B2'), await value(page, 'B3')]).toEqual([false, false, false])
  await enter(page, 'D1', '=COUNTIF(B1:B3,TRUE)')
  expect(await value(page, 'D1')).toBe(0)

  const boxes = page.getByRole('checkbox')
  await expect(boxes).toHaveCount(3)
  await page.getByRole('checkbox', { name: 'Tick box B2' }).click()
  expect(await value(page, 'B2')).toBe(true)
  await expect(page.getByRole('checkbox', { name: 'Tick box B2' })).toHaveAttribute('aria-checked', 'true')
  expect(await value(page, 'D1')).toBe(1)

  // The box is painted on the canvas: blue fill in the middle of B2, and no "TRUE" text beside it.
  const b2 = await cellPoint(page, 'B2')
  await goto(page, 'F12')
  await expect.poll(() => pixel(page, b2.x - b2.box.x - 4, b2.y - b2.box.y + 4)).toEqual([26, 115, 232])
  expect(await pixel(page, b2.x - b2.box.x + 30, b2.y - b2.box.y)).toEqual([255, 255, 255])

  await page.getByRole('checkbox', { name: 'Tick box B2' }).click()
  expect(await value(page, 'B2')).toBe(false)
  // Undo is one step per click.
  await page.locator('[data-xyne-sheets="grid"]').focus()
  await page.keyboard.press(`${mod}+z`)
  expect(await value(page, 'B2')).toBe(true)

  // Text is refused in a tick-box cell.
  await enter(page, 'B1', 'maybe')
  expect(await value(page, 'B1')).toBe(false)
  await expect(page.getByRole('alert')).toContainText('tick box')
})

test('a condition rule, a lenient rule that only marks, and editing and deleting rules', async ({ page }) => {
  await open(page)
  await goto(page, 'C1:C4')
  const panel = await openPanel(page)
  await panel.getByLabel('Criteria', { exact: true }).selectOption('between')
  await panel.getByLabel('Criteria value', { exact: true }).fill('1')
  await panel.getByLabel('Criteria second value').fill('10')
  await panel.getByLabel('Show a warning').check()
  await panel.getByRole('button', { name: 'Add rule' }).click()
  const rules = panel.getByRole('list', { name: 'Validation rules' }).getByRole('listitem')
  await expect(rules).toHaveText([/Is between 1 and 10.*C1:C4.*warns only/])

  // A lenient rule accepts the entry and marks the cell with a red corner.
  await enter(page, 'C1', '50')
  expect(await value(page, 'C1')).toBe(50)
  const c1 = await cellPoint(page, 'C1')
  await expect.poll(() => pixel(page, c1.left - c1.box.x + 2, c1.top - c1.box.y + 2)).toEqual([217, 48, 37])
  await enter(page, 'C2', '5')
  const c2 = await cellPoint(page, 'C2')
  expect(await pixel(page, c2.left - c2.box.x + 2, c2.top - c2.box.y + 2)).toEqual([255, 255, 255])

  // Make it strict: the same entry is now refused.
  await rules.first().getByTitle('Edit this rule').click()
  await panel.getByLabel('Reject the input').check()
  await panel.getByRole('button', { name: 'Save rule' }).click()
  await expect(rules).toHaveText([/rejects other input/])
  await enter(page, 'C3', '99')
  expect(await value(page, 'C3')).toBeNull()
  // A formula is let in (its value is not known when typed) and marked when it breaks the rule.
  await enter(page, 'C4', '=C1*2')
  expect(await value(page, 'C4')).toBe(100)
  expect(await page.evaluate(() => (window as any).__xyneSheets.validation.isInvalid((window as any).__xyneSheets.wb.sheetIds[0], 3, 2))).toBe(true)

  // Delete the rule: nothing is refused or marked any more; undo restores it.
  await panel.getByRole('button', { name: 'Delete validation rule 1' }).click()
  await expect(rules).toHaveText(['No rules on this sheet yet.'])
  await enter(page, 'C3', '99')
  expect(await value(page, 'C3')).toBe(99)
  await goto(page, 'F12')
  await expect.poll(() => pixel(page, c1.left - c1.box.x + 2, c1.top - c1.box.y + 2)).toEqual([255, 255, 255])
})

test('validation rules sync, and an entry made before the rule arrived is marked, not lost', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)
  await page.evaluate(() => {
    const { wb, validation } = (window as any).__xyneSheets
    const s = wb.sheetIds[0]
    wb.setCells(s, ['Red', 'Green'].map((input, row) => ({ row, col: 5, input })))
    validation.add(s, { r1: 0, c1: 0, r2: 4, c2: 0 }, { kind: 'range', source: { sheetId: s, range: { r1: 0, c1: 5, r2: 3, c2: 5 } } })
  })

  // The collaborator gets the dropdown, with the items read from the range.
  await goto(other, 'A1')
  await other.getByRole('button', { name: 'Open dropdown' }).click()
  await expect(other.getByRole('listbox', { name: 'Dropdown options' }).getByRole('option')).toHaveText(['Red', 'Green', 'Clear'])
  await other.getByRole('listbox', { name: 'Dropdown options' }).getByRole('button', { name: 'Green' }).click()
  await expect.poll(() => value(page, 'A1')).toBe('Green')

  // Adding an item to the source range extends the list for everyone.
  await enter(page, 'F3', 'Blue')
  await goto(other, 'A2')
  await other.getByRole('button', { name: 'Open dropdown' }).click()
  await expect(other.getByRole('listbox', { name: 'Dropdown options' }).getByRole('option')).toHaveText(['Red', 'Green', 'Blue', 'Clear'])
  await other.keyboard.press('Escape')

  // An entry that is no longer in the list is marked on both sides.
  await enter(page, 'F2', 'Teal')
  await expect.poll(() => other.evaluate(() => (window as any).__xyneSheets.validation.isInvalid((window as any).__xyneSheets.wb.sheetIds[0], 0, 0))).toBe(true)
  expect(await page.evaluate(() => (window as any).__xyneSheets.validation.isInvalid((window as any).__xyneSheets.wb.sheetIds[0], 0, 0))).toBe(true)
  expect(await value(other, 'A1')).toBe('Green')
})
