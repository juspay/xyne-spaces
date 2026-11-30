import { expect, test, type Page } from '@playwright/test'
import { enter, goto, mod, open } from './helpers'

const DATA = 'Month\tNorth\tSouth\nJan\t10\t4\nFeb\t20\t8\nMar\t30\t16'

async function seed(page: Page) {
  await page.evaluate((text) => navigator.clipboard.writeText(text), DATA)
  await goto(page, 'A1')
  await page.keyboard.press(`${mod}+v`)
}

const chartInfo = (page: Page) =>
  page.evaluate(() => {
    const { charts } = (window as any).__xyneSheets
    return charts.list().map((c: any) => ({ ...c, data: charts.data(c.id) }))
  })

/** Heights of the bars of one series, in drawing order. */
const barHeights = (page: Page, series = 0) => page.locator(`.ys-chart-bar[data-series="${series}"]`).evaluateAll((els) => els.map((el) => Math.round(Number(el.getAttribute('height')))))

test('a chart: created from the selection, drawn from the data, and redrawn when the data changes', async ({ page }) => {
  await open(page)
  await seed(page)
  await page.getByRole('button', { name: 'Chart', exact: true }).click()

  const chart = page.locator('.ys-chart')
  await expect(chart).toHaveCount(1)
  // Two series of three bars, a legend naming them, and the months along the axis.
  await expect(chart.locator('.ys-chart-bar')).toHaveCount(6)
  await expect(chart.locator('.ys-chart-legend')).toHaveText(['North', 'South'])
  await expect(chart.locator('.ys-chart-tick', { hasText: 'Feb' })).toHaveCount(1)
  const [info] = await chartInfo(page)
  expect(info.source.range).toEqual({ r1: 0, c1: 0, r2: 3, c2: 2 })
  expect(info.data.series[0]).toEqual({ name: 'North', values: [10, 20, 30] })

  // Bars are proportional to their values.
  const before = await barHeights(page)
  expect(before[1]! / before[0]!).toBeCloseTo(2, 1)
  expect(before[2]! / before[0]!).toBeCloseTo(3, 1)

  // Editing a source cell redraws the chart.
  await enter(page, 'B2', '30')
  await expect.poll(async () => (await barHeights(page))[0]).toBe((await barHeights(page))[2])

  // A formula that depends on the source cell counts too.
  await enter(page, 'B3', '=B2/2')
  await expect.poll(async () => (await chartInfo(page))[0].data.series[0].values).toEqual([30, 15, 30])
  const after = await barHeights(page)
  expect(after[1]! / after[0]!).toBeCloseTo(0.5, 1)
})

test('the chart editor: type, title, layout and delete, each undoable', async ({ page }) => {
  await open(page)
  await seed(page)
  await page.getByRole('button', { name: 'Chart', exact: true }).click()
  const chart = page.locator('.ys-chart')
  await chart.click()
  const editor = page.getByRole('toolbar', { name: 'Chart editor' })
  await expect(editor).toBeVisible()
  await expect(editor).toContainText('Sheet1!A1:C4')

  await editor.getByLabel('Chart type').selectOption('line')
  await expect(chart.locator('.ys-chart-line')).toHaveCount(2)
  await expect(chart.locator('.ys-chart-bar')).toHaveCount(0)

  await editor.getByLabel('Chart type').selectOption('pie')
  await expect(chart.locator('.ys-chart-slice')).toHaveCount(3)
  await expect(chart.locator('.ys-chart-legend')).toHaveText(['Jan', 'Feb', 'Mar'])

  await editor.getByLabel('Chart type').selectOption('column')
  await editor.getByLabel('Stacked').check()
  // Stacked: the second series sits on top of the first instead of beside it.
  const xs = await chart.locator('.ys-chart-bar').evaluateAll((els) => els.map((el) => [el.getAttribute('data-index'), Math.round(Number(el.getAttribute('x')))]))
  expect(xs.filter(([i]) => i === '0').map(([, x]) => x)).toHaveLength(2)
  expect(new Set(xs.filter(([i]) => i === '0').map(([, x]) => x)).size).toBe(1)

  await editor.getByLabel('Chart title').fill('Sales by month')
  await expect(chart.locator('.ys-chart-title')).toHaveText('Sales by month')
  // Typing in the title must not leak into the grid.
  expect(await page.evaluate(() => (window as any).__xyneSheets.wb.getInput((window as any).__xyneSheets.wb.sheetIds[0], 0, 0))).toBe('Month')

  // Without the header row, the names are plotted as a (blank) first category.
  await editor.getByLabel('Header row').uncheck()
  await expect(chart.locator('.ys-chart-legend')).toHaveText(['Series 1', 'Series 2'])
  await editor.getByLabel('Header row').check()

  await editor.getByRole('button', { name: 'Delete chart' }).click()
  await expect(chart).toHaveCount(0)
  await page.locator('[data-xyne-sheets="grid"]').focus()
  await page.keyboard.press(`${mod}+z`)
  await expect(chart).toHaveCount(1)
  await expect(chart.locator('.ys-chart-title')).toHaveText('Sales by month')
})

test('a chart can be dragged to another cell and resized, and stays with that cell', async ({ page }) => {
  await open(page)
  await seed(page)
  await page.getByRole('button', { name: 'Chart', exact: true }).click()
  const chart = page.locator('.ys-chart')
  const box = (await chart.boundingBox())!
  const start = (await chartInfo(page))[0]
  expect(start.anchor).toMatchObject({ row: 0, col: 4 })

  // Drag by the body: 200px right is two default columns, 72px down is three rows.
  await page.mouse.move(box.x + 60, box.y + 60)
  await page.mouse.down()
  await page.mouse.move(box.x + 160, box.y + 100, { steps: 4 })
  await page.mouse.move(box.x + 260, box.y + 132, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await chartInfo(page))[0].anchor).toEqual({ row: 3, col: 6, dx: start.anchor.dx, dy: start.anchor.dy })

  // Resize by the corner grip.
  const grip = (await page.locator('.ys-chart-grip').boundingBox())!
  await page.mouse.move(grip.x + 5, grip.y + 5)
  await page.mouse.down()
  await page.mouse.move(grip.x + 65, grip.y + 45, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => [(await chartInfo(page))[0].width, (await chartInfo(page))[0].height]).toEqual([start.width + 60, start.height + 40])

  // Insert a row above: the chart moves down with the cell it hangs from, and keeps its data.
  const top = (await chart.boundingBox())!.y
  await page.evaluate(() => {
    const { wb } = (window as any).__xyneSheets
    wb.insertRows(wb.sheetIds[0], 0, 1)
  })
  await expect.poll(async () => Math.round((await chart.boundingBox())!.y - top)).toBe(24)
  const moved = (await chartInfo(page))[0]
  expect(moved.anchor.row).toBe(4)
  expect(moved.source.range).toEqual({ r1: 1, c1: 0, r2: 4, c2: 2 })
  await expect(chart.locator('.ys-chart-bar')).toHaveCount(6)

  // Dragging did not disturb the grid selection or type into cells.
  await chart.focus()
  await page.keyboard.press('Delete')
  await expect(chart).toHaveCount(0)
})

test('a chart syncs to a collaborator and follows their edits', async ({ context, page }) => {
  const doc = await open(page)
  const other = await context.newPage()
  await open(other, doc)
  await seed(page)
  await page.getByRole('button', { name: 'Chart', exact: true }).click()

  await expect(other.locator('.ys-chart .ys-chart-bar')).toHaveCount(6)
  await enter(other, 'C4', '32')
  await expect.poll(async () => (await chartInfo(page))[0].data.series[1].values).toEqual([4, 8, 32])

  // One restyles while the other retitles; both land.
  await page.locator('.ys-chart').click()
  await page.getByLabel('Chart type').selectOption('area')
  await other.evaluate(() => {
    const { charts } = (window as any).__xyneSheets
    charts.update(charts.list()[0].id, { title: 'From the other side' })
  })
  await expect(page.locator('.ys-chart-title')).toHaveText('From the other side')
  await expect(other.locator('.ys-chart .ys-chart-area')).toHaveCount(2)
})

test('a read-only viewer sees the chart but cannot move, edit or delete it', async ({ context, page }) => {
  const doc = await open(page)
  await seed(page)
  await page.getByRole('button', { name: 'Chart', exact: true }).click()
  const viewer = await context.newPage()
  await viewer.goto(`/?doc=${doc}&readonly=1${process.env.E2E_ENGINE === 'ts' ? '&engine=ts' : ''}`)
  const chart = viewer.locator('.ys-chart')
  await expect(chart.locator('.ys-chart-bar')).toHaveCount(6)
  await expect(viewer.getByRole('button', { name: 'Chart', exact: true })).toBeDisabled()
  await chart.focus()
  await viewer.keyboard.press('Delete')
  await expect(viewer.getByLabel('Chart type')).toBeDisabled()
  await expect(viewer.locator('.ys-chart-grip')).toHaveCount(0)
  await expect(viewer.getByRole('button', { name: 'Delete chart' })).toHaveCount(0)
  // Dragging does nothing.
  const box = (await chart.boundingBox())!
  await viewer.mouse.move(box.x + 60, box.y + 60)
  await viewer.mouse.down()
  await viewer.mouse.move(box.x + 260, box.y + 160, { steps: 4 })
  await viewer.mouse.up()
  await expect(chart).toHaveCount(1)
  expect((await chartInfo(viewer))[0].anchor).toMatchObject({ row: 0, col: 4 })
  expect(await chartInfo(page)).toHaveLength(1)
})
