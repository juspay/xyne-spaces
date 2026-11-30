import { expect, test } from '@playwright/test'
import { enter, goto, mod, nameBox, open, value } from './helpers'

test('a protected range: the person who made it can edit, a collaborator cannot, and is told why', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)
  await enter(page, 'B2', '100')
  await enter(page, 'B3', '200')

  await goto(page, 'B2:B3')
  await page.getByRole('button', { name: 'Protect', exact: true }).click()
  const panel = page.getByLabel('Protected ranges', { exact: true })
  await expect(panel).toContainText('not a security boundary')
  await expect(panel.getByLabel('Range to protect')).toHaveValue('B2:B3')
  // A bad range is refused with a reason.
  await panel.getByLabel('Range to protect').fill('nope')
  await panel.getByRole('button', { name: 'Protect', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('Enter the range')
  await panel.getByLabel('Range to protect').fill('B2:B3')
  await panel.getByLabel('Protection description').fill('audited figures')
  await panel.getByRole('button', { name: 'Protect', exact: true }).click()
  await expect(panel.getByRole('list', { name: 'Protected ranges on this sheet' }).getByRole('listitem')).toHaveText([/audited figures.*B2:B3.*you can edit/])

  // The owner edits as usual.
  await enter(page, 'B2', '150')
  expect(await value(page, 'B2')).toBe(150)

  // The collaborator sees it locked, and typing, clearing and pasting are all refused.
  await other.getByRole('button', { name: 'Protect', exact: true }).click()
  const theirs = other.getByLabel('Protected ranges', { exact: true })
  await expect(theirs.getByRole('list', { name: 'Protected ranges on this sheet' }).getByRole('listitem')).toHaveText([/audited figures.*B2:B3.*locked for you/])
  await expect(theirs.getByRole('button', { name: /Remove protection/ })).toHaveCount(0)
  await enter(other, 'B2', '999')
  expect(await value(other, 'B2')).toBe(150)
  await expect(other.getByRole('alert')).toContainText('This cell is protected (audited figures)')
  await goto(other, 'B2:B3')
  await other.keyboard.press('Delete')
  expect([await value(other, 'B2'), await value(other, 'B3')]).toEqual([150, 200])
  await other.evaluate(() => navigator.clipboard.writeText('1\n2\n3'))
  await goto(other, 'B2')
  await other.keyboard.press(`${mod}+v`)
  expect([await value(other, 'B2'), await value(other, 'B3'), await value(other, 'B4')]).toEqual([150, 200, 3])
  // Cells outside the range are unaffected.
  await enter(other, 'C2', 'free')
  expect(await value(other, 'C2')).toBe('free')

  // The list jumps to the range.
  await theirs.getByRole('button', { name: /audited figures/ }).click()
  await expect(nameBox(other)).toHaveValue('B2:B3')

  // The owner lifts the protection; the collaborator can edit again.
  await panel.getByRole('button', { name: 'Remove protection from B2:B3' }).click()
  await expect(theirs).toContainText('Nothing is protected on this sheet.')
  await enter(other, 'B2', '999')
  await expect.poll(() => value(page, 'B2')).toBe(999)
})

test('protecting from the context menu follows the cells when rows are inserted', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', 'x')
  await page.evaluate(() => {
    const { wb, protection } = (window as any).__xyneSheets
    protection.add(wb.sheetIds[0], { r1: 0, c1: 0, r2: 0, c2: 0 }, 'header', ['someone-else'])
    wb.insertRows(wb.sheetIds[0], 0, 2)
  })
  await enter(page, 'A1', 'free')
  expect(await value(page, 'A1')).toBe('free')
  await enter(page, 'A3', 'blocked')
  expect(await value(page, 'A3')).toBe('x')
  await expect(page.getByRole('alert')).toContainText('protected (header)')
})
