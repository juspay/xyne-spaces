import { expect, test, type Page } from '@playwright/test'
import { cellPoint, enter, goto, mod, nameBox, open, value } from './helpers'

const threads = (page: Page) =>
  page.evaluate(() => {
    const { wb, comments } = (window as any).__xyneSheets
    return comments.list(wb.sheetIds[0]).map((t: any) => ({ row: t.row, col: t.col, resolved: t.resolved, texts: t.replies.map((r: any) => r.text), authors: t.replies.map((r: any) => r.author.name) }))
  })

/** Colour at the top-right corner of a cell, where a comment is marked. */
const corner = async (page: Page, address: string) => {
  const p = await cellPoint(page, address)
  return page.evaluate(
    ([x, y]) => {
      const canvas = document.querySelector('canvas.ys-canvas') as HTMLCanvasElement
      const dpr = window.devicePixelRatio
      return [...canvas.getContext('2d')!.getImageData(x! * dpr, y! * dpr, 1, 1).data.slice(0, 3)]
    },
    [p.left - p.box.x + 100 - 3, p.top - p.box.y + 2],
  )
}

test('a comment thread: started from the menu, replied to, resolved, reopened and deleted', async ({ page }) => {
  await open(page)
  await enter(page, 'B2', '120')
  await goto(page, 'B2')
  const b2 = await cellPoint(page, 'B2')
  await page.mouse.click(b2.x, b2.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Comment', exact: true }).click()

  const fresh = page.getByRole('region', { name: 'New comment on B2' })
  await expect(fresh.getByLabel('Comment', { exact: true })).toBeFocused()
  // An empty comment cannot be sent.
  await expect(fresh.getByRole('button', { name: 'Comment', exact: true })).toBeDisabled()
  await fresh.getByLabel('Comment', { exact: true }).fill('Is this total right?')
  // Typing here must not reach the grid.
  expect(await value(page, 'B2')).toBe(120)
  await fresh.getByRole('button', { name: 'Comment', exact: true }).click()

  const thread = page.getByRole('region', { name: 'Comment thread on B2' })
  await expect(thread).toContainText('Is this total right?')
  await expect(thread).toContainText('just now')
  // The cell is marked with a gold corner, and the toolbar counts open threads.
  await goto(page, 'F12')
  await expect.poll(() => corner(page, 'B2')).toEqual([249, 171, 0])
  await expect(page.getByRole('button', { name: 'Comments (1)' })).toBeVisible()
  await expect(thread).toBeHidden() // only shown beside the cell it belongs to

  // Reply with Ctrl+Enter.
  await goto(page, 'B2')
  await thread.getByLabel('Reply').fill('Yes, checked against the ledger.')
  await thread.getByLabel('Reply').press(`${mod}+Enter`)
  await expect(thread.getByRole('listitem')).toHaveCount(2)
  expect((await threads(page))[0].texts).toEqual(['Is this total right?', 'Yes, checked against the ledger.'])

  // Resolve: the mark goes, and the count drops.
  await thread.getByRole('button', { name: 'Resolve' }).click()
  await expect(page.getByRole('button', { name: 'Comments', exact: true })).toBeVisible()
  await goto(page, 'F12')
  await expect.poll(() => corner(page, 'B2')).toEqual([255, 255, 255])

  // The panel lists resolved threads on request, and jumps to their cell.
  await page.getByRole('button', { name: 'Comments', exact: true }).click()
  const panel = page.getByRole('complementary', { name: 'Comments' })
  await expect(panel).toContainText('No open comments')
  await panel.getByLabel(/Show resolved/).check()
  await expect(panel.getByRole('region', { name: 'Comment thread on B2' })).toContainText('Resolved')
  await panel.getByRole('button', { name: 'B2', exact: true }).click()
  await expect(nameBox(page)).toHaveValue('B2')
  await panel.getByRole('region', { name: 'Comment thread on B2' }).getByRole('button', { name: 'Reopen' }).click()
  expect((await threads(page))[0].resolved).toBe(false)

  // Delete one comment, then the thread; undo brings the thread back.
  const inPanel = panel.getByRole('region', { name: 'Comment thread on B2' })
  await inPanel.getByRole('button', { name: /Delete comment by/ }).last().click()
  await expect(inPanel.getByRole('listitem')).toHaveCount(1)
  await inPanel.getByRole('button', { name: 'Delete thread' }).click()
  expect(await threads(page)).toEqual([])
  await page.locator('[data-xyne-sheets="grid"]').focus()
  await page.keyboard.press(`${mod}+z`)
  expect((await threads(page))[0].texts).toEqual(['Is this total right?'])
})

test('comments sync between people, carry their names, and follow the cell when rows move', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)
  const names = await Promise.all([page, other].map((p) => p.evaluate(() => JSON.parse(sessionStorage.getItem('xyne-sheets:user')!).name)))

  await goto(page, 'C3')
  await page.keyboard.press(`${mod}+Shift+m`)
  await page.getByLabel('Comment', { exact: true }).fill('Please review')
  await page.getByLabel('Comment', { exact: true }).press(`${mod}+Enter`)

  // The collaborator sees the mark and the thread, with the author's name.
  await goto(other, 'C3')
  const theirs = other.getByRole('region', { name: 'Comment thread on C3' })
  await expect(theirs).toContainText('Please review')
  await expect(theirs).toContainText(names[0])
  await theirs.getByLabel('Reply').fill('Looks good')
  await theirs.getByRole('button', { name: 'Reply' }).click()

  const mine = page.getByRole('region', { name: 'Comment thread on C3' })
  await expect(mine.getByRole('listitem')).toHaveCount(2)
  expect((await threads(page))[0].authors).toEqual(names)
  // Each person can delete their own comment only.
  await expect(mine.getByRole('button', { name: /Delete comment by/ })).toHaveCount(1)

  // Insert rows above on one side: the thread is on C5 for both.
  await other.evaluate(() => {
    const { wb } = (window as any).__xyneSheets
    wb.insertRows(wb.sheetIds[0], 0, 2)
  })
  await expect.poll(async () => (await threads(page))[0].row).toBe(4)
  await goto(page, 'C5')
  await expect(page.getByRole('region', { name: 'Comment thread on C5' })).toContainText('Looks good')
})

test('a read-only viewer can read comments but not add, reply or resolve', async ({ context, page }) => {
  const doc = await open(page)
  await page.evaluate(() => {
    const { wb, comments } = (window as any).__xyneSheets
    comments.add(wb.sheetIds[0], 0, 0, { id: 'x', name: 'Xi' }, 'read me')
  })
  const viewer = await context.newPage()
  await viewer.goto(`/?doc=${doc}&readonly=1${process.env.E2E_ENGINE === 'ts' ? '&engine=ts' : ''}`)
  await viewer.locator('[data-xyne-sheets="grid"]').waitFor()
  const thread = viewer.getByRole('region', { name: 'Comment thread on A1' })
  await expect(thread).toContainText('read me')
  await expect(thread.getByLabel('Reply')).toHaveCount(0)
  await expect(thread.getByRole('button')).toHaveCount(0)
  const a1 = await cellPoint(viewer, 'A1')
  await viewer.mouse.click(a1.x, a1.y, { button: 'right' })
  await expect(viewer.getByRole('menuitem', { name: 'Comment', exact: true })).toHaveCount(0)
})
