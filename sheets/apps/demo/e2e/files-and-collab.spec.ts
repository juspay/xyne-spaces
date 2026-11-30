import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { enter, goto, input, open, style, value } from './helpers'

test('exporting to .xlsx and importing it back preserves the workbook', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', 'Item')
  await enter(page, 'B1', '1234.5')
  await enter(page, 'B2', '=B1*2')
  await enter(page, 'C1', '2024-03-15')
  await goto(page, 'A1')
  await page.getByRole('button', { name: 'Bold' }).click()
  await page.getByRole('button', { name: 'Add sheet' }).click()
  await enter(page, 'A1', '=Sheet1!B2+1')

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export' }).click()])
  const path = await download.path()
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/)

  await open(page) // a fresh, empty document
  await page.locator('[data-xyne-sheets="file-input"]').setInputFiles({ name: 'book.xlsx', mimeType: 'application/octet-stream', buffer: readFileSync(path) })
  await expect(page.getByRole('tab')).toHaveCount(2)
  expect(await value(page, 'A1')).toBe('Item')
  expect(await style(page, 'A1')).toMatchObject({ bold: true })
  expect(await input(page, 'B2')).toBe('=B1*2')
  expect(await value(page, 'B2')).toBe(2469)
  expect(await value(page, 'C1')).toBe(45366)
  expect(await style(page, 'C1')).toMatchObject({ numFmt: 'yyyy-mm-dd' })
  expect(await value(page, 'A1', 1)).toBe(2470)
})

test('importing a CSV file', async ({ page }) => {
  await open(page)
  await page.locator('[data-xyne-sheets="file-input"]').setInputFiles({ name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from('name,age\n"Lee, Ann",41\nBo,7\n') })
  await expect(page.getByRole('tab', { selected: true })).toContainText('people')
  expect(await value(page, 'A2')).toBe('Lee, Ann')
  expect(await value(page, 'B3')).toBe(7)
})

test('a file that is not a spreadsheet reports an error and changes nothing', async ({ page }) => {
  await open(page)
  await enter(page, 'A1', 'safe')
  await page.locator('[data-xyne-sheets="file-input"]').setInputFiles({ name: 'broken.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('not a zip') })
  await expect(page.getByRole('alert')).toContainText('Could not open broken.xlsx')
  expect(await value(page, 'A1')).toBe('safe')
})

test('edits survive a reload (local-first persistence)', async ({ page }) => {
  const doc = await open(page)
  await enter(page, 'A1', 'persisted')
  await enter(page, 'A2', '=LEN(A1)')
  await page.waitForTimeout(300) // let IndexedDB flush
  await page.reload()
  await page.locator('[data-xyne-sheets="grid"]').waitFor()
  expect(page.url()).toContain(doc)
  expect(await value(page, 'A1')).toBe('persisted')
  expect(await value(page, 'A2')).toBe(9)
})

test('two people editing the same document', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)

  await enter(page, 'A1', '5')
  await expect.poll(() => value(other, 'A1')).toBe(5)
  await enter(other, 'B1', '=A1*3')
  await expect.poll(() => value(page, 'B1')).toBe(15)

  // Each sees the other's cursor.
  await goto(other, 'C4')
  await expect(page.locator('.ys-peer')).toHaveCount(1)
  await expect(page.locator('.ys-peer')).toHaveAttribute('title', /Sheet1!C4/)

  // A row inserted by one moves the other's formula, and still only one sheet exists.
  await page.evaluate(() => {
    const { wb } = (window as any).__xyneSheets
    wb.insertRows(wb.sheetIds[0], 0, 1)
  })
  await expect.poll(() => input(other, 'B2')).toBe('=A2*3')
  expect(await value(other, 'B2')).toBe(15)
  await expect(other.getByRole('tab')).toHaveCount(1)

  // Undo is per person: the first user's undo does not remove the second user's formula.
  await page.locator('[data-xyne-sheets="grid"]').focus()
  await page.getByRole('button', { name: 'Undo' }).click() // undoes the row insert
  await expect.poll(() => input(other, 'B1')).toBe('=A1*3')
})

test('stays responsive with 50,000 cells', async ({ page }) => {
  await open(page)
  const timings = await page.evaluate(async () => {
    const { wb } = (window as any).__xyneSheets
    const s = wb.sheetIds[0]
    const edits = []
    for (let r = 0; r < 10000; r++) {
      edits.push({ row: r, col: 0, value: r + 1 }, { row: r, col: 1, value: (r % 7) * 1.5 }, { row: r, col: 2, formula: `A${r + 1}*B${r + 1}` }, { row: r, col: 3, formula: r === 0 ? 'C1' : `D${r}+C${r + 1}` }, { row: r, col: 4, value: `row ${r}` })
    }
    let t = performance.now()
    wb.setCells(s, edits)
    const load = performance.now() - t
    t = performance.now()
    wb.setCellInput(s, 0, 0, '2') // dirties a 10,000-long dependency chain
    const edit = performance.now() - t
    const frames: number[] = []
    const el = document.querySelector('[data-xyne-sheets="grid"]') as HTMLElement
    for (let i = 0; i < 30; i++) {
      const start = performance.now()
      el.scrollTop += 600
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      frames.push(performance.now() - start)
    }
    frames.sort((a, b) => a - b)
    return { load, edit, frameP90: frames[26]!, last: wb.getValue(s, 9999, 3) }
  })
  console.log('perf', JSON.stringify(timings))
  expect(typeof timings.last).toBe('number')
  expect(timings.load).toBeLessThan(3000)
  expect(timings.edit).toBeLessThan(300)
  expect(timings.frameP90).toBeLessThan(50)
})
