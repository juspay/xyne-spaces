// Takes every screenshot the README uses. Needs the dev server on port 5199. From sheets/:
//   NODE_PATH=$PWD/node_modules node docs/screenshots/take.cjs docs/screenshots [name-filter]
const { chromium } = require('@playwright/test')

const OUT = process.argv[2]
const BASE = 'http://localhost:5199'
const only = process.argv[3]

async function scene(browser, name, seed, after) {
  if (only && !name.includes(only)) return
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  await page.addInitScript(() => sessionStorage.setItem('xyne-sheets:user', JSON.stringify({ name: 'Otter', color: '#1967d2' })))
  await page.goto(`${BASE}/?doc=shot${Date.now().toString(36)}`)
  await page.locator('[data-xyne-sheets="grid"]').waitFor()
  await page.evaluate(seed)
  if (after) await after(page)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${OUT}/${name}.png` })
  await context.close()
}

const goto = async (page, address) => {
  const box = page.locator('[data-xyne-sheets="name-box"]')
  await box.click()
  await box.fill(address)
  await box.press('Enter')
}

;(async () => {
  const browser = await chromium.launch()

  await scene(
    browser,
    '6-charts',
    () => {
      const { wb, fmt, charts, sizes } = window.__xyneSheets
      const s = wb.sheetIds[0]
      const rows = [
        ['Month', 'Revenue', 'Costs'],
        ['Jan', '42000', '31000'],
        ['Feb', '46500', '32500'],
        ['Mar', '51200', '34800'],
        ['Apr', '49800', '36100'],
        ['May', '58300', '37900'],
        ['Jun', '64100', '39400'],
      ]
      wb.setCells(s, rows.flatMap((r, row) => r.map((input, col) => ({ row, col, input }))))
      wb.setCells(s, [
        { row: 7, col: 0, input: 'Total' },
        { row: 7, col: 1, input: '=SUM(B2:B7)' },
        { row: 7, col: 2, input: '=SUM(C2:C7)' },
      ])
      fmt.setStyle(s, { r1: 0, c1: 0, r2: 0, c2: 2 }, { bold: true, fill: '#1a73e8', color: '#ffffff' })
      fmt.setStyle(s, { r1: 1, c1: 1, r2: 7, c2: 2 }, { numFmt: '$#,##0' })
      fmt.setStyle(s, { r1: 7, c1: 0, r2: 7, c2: 2 }, { bold: true })
      const data = { r1: 0, c1: 0, r2: 6, c2: 2 }
      charts.add(s, 0, 4, s, data, { type: 'column', title: 'Revenue and costs', width: 440, height: 270 })
      charts.add(s, 0, 9, s, { r1: 0, c1: 0, r2: 6, c2: 1 }, { type: 'pie', title: 'Revenue by month', width: 320, height: 270 })
      charts.add(s, 12, 4, s, data, { type: 'area', title: 'Trend', width: 770, height: 250, anchor: { row: 12, col: 4 } })
      charts.add(s, 9, 0, s, data, { type: 'line', title: 'Revenue against costs', width: 380, height: 320 })
    },
    (page) => goto(page, 'B8'),
  )

  await scene(
    browser,
    '7-filter-and-conditional-formatting',
    () => {
      const { wb, fmt, filters, condfmt } = window.__xyneSheets
      const s = wb.sheetIds[0]
      const rows = [
        ['Region', 'Product', 'Units', 'Revenue', 'Growth'],
        ['East', 'Apples', '320', '4160', '12%'],
        ['West', 'Apples', '280', '3640', '-4%'],
        ['North', 'Pears', '150', '2400', '8%'],
        ['East', 'Pears', '210', '3360', '-9%'],
        ['South', 'Plums', '95', '1900', '21%'],
        ['West', 'Plums', '130', '2600', '3%'],
        ['North', 'Apples', '410', '5330', '15%'],
        ['South', 'Pears', '75', '1200', '-12%'],
        ['East', 'Plums', '180', '3600', '6%'],
        ['West', 'Pears', '240', '3840', '-2%'],
        ['North', 'Plums', '160', '3200', '18%'],
        ['South', 'Apples', '300', '3900', '1%'],
      ]
      wb.setCells(s, rows.flatMap((r, row) => r.map((input, col) => ({ row, col, input }))))
      wb.setCells(s, [
        { row: 14, col: 1, input: 'Shown' },
        { row: 14, col: 2, input: '=SUBTOTAL(109,C2:C13)' },
        { row: 14, col: 3, input: '=SUBTOTAL(109,D2:D13)' },
      ])
      fmt.setStyle(s, { r1: 0, c1: 0, r2: 0, c2: 4 }, { bold: true, fill: '#f1f3f4' })
      fmt.setStyle(s, { r1: 1, c1: 3, r2: 14, c2: 3 }, { numFmt: '$#,##0' })
      fmt.setStyle(s, { r1: 14, c1: 1, r2: 14, c2: 3 }, { bold: true })
      condfmt.add(s, { r1: 1, c1: 3, r2: 12, c2: 3 }, { kind: 'scale', min: '#ffffff', max: '#57bb8a' })
      condfmt.add(s, { r1: 1, c1: 4, r2: 12, c2: 4 }, { kind: 'cell', condition: { op: 'lt', a: '0' }, style: { fill: '#fce8e6', color: '#c5221f', bold: true } })
      condfmt.add(s, { r1: 1, c1: 2, r2: 12, c2: 2 }, { kind: 'top', n: 3, style: { fill: '#fef7e0', bold: true } })
      filters.set(s, { r1: 0, c1: 0, r2: 12, c2: 4 })
      const west = filters.values(s, 0).find((v) => /west/i.test(JSON.stringify(v)))
      filters.setCriterion(s, 0, { hide: [west.key] })
    },
    async (page) => {
      await goto(page, 'D15')
      await page.getByRole('button', { name: 'Conditional formatting' }).click()
    },
  )

  await scene(
    browser,
    '8-validation-and-comments',
    () => {
      const { wb, fmt, validation, comments, sizes } = window.__xyneSheets
      const s = wb.sheetIds[0]
      const rows = [
        ['Task', 'Owner', 'Status', 'Done', 'Hours'],
        ['Draft the proposal', 'Asha', 'Done', 'TRUE', '6'],
        ['Review the budget', 'Ben', 'In progress', 'FALSE', '4'],
        ['Book the venue', 'Chen', 'Blocked', 'FALSE', '2'],
        ['Send invitations', 'Asha', 'To do', 'FALSE', '3'],
        ['Order catering', 'Dana', 'In progress', 'FALSE', '45'],
        ['Print name badges', 'Ben', 'Done', 'TRUE', '1'],
        ['Confirm speakers', 'Chen', 'To do', 'FALSE', '5'],
      ]
      wb.setCells(s, rows.flatMap((r, row) => r.map((input, col) => ({ row, col, input }))))
      sizes.setColWidth(s, 0, 170)
      sizes.setColWidth(s, 2, 120)
      fmt.setStyle(s, { r1: 0, c1: 0, r2: 0, c2: 4 }, { bold: true, fill: '#f1f3f4' })
      fmt.setStyle(s, { r1: 1, c1: 3, r2: 7, c2: 3 }, { align: 'center' })
      validation.add(s, { r1: 1, c1: 1, r2: 7, c2: 1 }, { kind: 'list', items: ['Asha', 'Ben', 'Chen', 'Dana'] })
      validation.add(s, { r1: 1, c1: 2, r2: 7, c2: 2 }, { kind: 'list', items: ['To do', 'In progress', 'Blocked', 'Done'] })
      validation.add(s, { r1: 1, c1: 3, r2: 7, c2: 3 }, { kind: 'checkbox' })
      validation.add(s, { r1: 1, c1: 4, r2: 7, c2: 4 }, { kind: 'condition', condition: { op: 'between', a: '0', b: '40' } }, false)
      const t0 = Date.now() - 3600_000
      const id = comments.add(s, 5, 4, { id: 'heron', name: 'Heron' }, 'Is 45 hours right? The limit for one task is 40.', t0)
      comments.reply(id, { id: 'Otter-#1967d2', name: 'Otter' }, 'It covers two events. I will split the row.', t0 + 600_000)
      comments.add(s, 3, 2, { id: 'heron', name: 'Heron' }, 'The venue has not confirmed the date.', t0 + 900_000)
    },
    async (page) => {
      await goto(page, 'E6')
    },
  )

  await (async () => {
    if (only && !'sales'.includes(only)) return
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
    const page = await context.newPage()
    await page.addInitScript(() => sessionStorage.getItem('xyne-sheets:user') || sessionStorage.setItem('xyne-sheets:user', JSON.stringify({ name: 'Otter', color: '#1967d2' })))
    const doc = `shot${Date.now().toString(36)}s`
    await page.goto(`${BASE}/?doc=${doc}`)
    await page.locator('[data-xyne-sheets="grid"]').waitFor()
    await page.evaluate(() => {
      const { wb, fmt, sizes, view } = window.__xyneSheets
      const s = wb.sheetIds[0]
      wb.renameSheet(s, 'Sales')
      const regions = ['North', 'West', 'West', 'East', 'East', 'South', 'South', 'North', 'North']
      const products = [['Laptop', 899], ['Monitor', 249], ['Keyboard', 59], ['Headset', 129]]
      const edits = ['Date', 'Region', 'Product', 'Units', 'Unit price', 'Revenue', 'Share'].map((input, col) => ({ row: 0, col, input }))
      const start = Date.UTC(2026, 0, 3)
      for (let i = 0; i < 36; i++) {
        const row = i + 1
        const [product, price] = products[(i * 5 + (i >> 2)) % 4]
        const d = new Date(start + i * 10 * 86400000).toISOString().slice(0, 10)
        const units = ((i * 11 + 2) % 23) + 2
        edits.push({ row, col: 0, input: d }, { row, col: 1, input: regions[i % 9] }, { row, col: 2, input: product }, { row, col: 3, input: String(units) }, { row, col: 4, input: String(price) }, { row, col: 5, input: `=D${row + 1}*E${row + 1}` }, { row, col: 6, input: `=F${row + 1}/$F$38` })
      }
      edits.push({ row: 37, col: 0, input: 'Total' }, { row: 37, col: 3, input: '=SUM(D2:D37)' }, { row: 37, col: 5, input: '=SUM(F2:F37)' }, { row: 37, col: 6, input: '=SUM(G2:G37)' })
      const side = [['Largest order', '=MAX(F2:F37)'], ['Laptop revenue', '=SUMIF(C2:C37,"Laptop",F2:F37)'], ['Avg order', '=AVERAGE(F2:F37)'], ['Orders over $5k', '=COUNTIF(F2:F37,">5000")']]
      side.forEach(([label, f], i) => edits.push({ row: i + 1, col: 8, input: label }, { row: i + 1, col: 9, input: f }))
      wb.setCells(s, edits)
      fmt.setStyle(s, { r1: 0, c1: 0, r2: 0, c2: 6 }, { bold: true, fill: '#1f3a5f', color: '#ffffff' })
      fmt.setStyle(s, { r1: 0, c1: 3, r2: 0, c2: 6 }, { align: 'right' })
      for (let r = 2; r <= 36; r += 2) fmt.setStyle(s, { r1: r, c1: 0, r2: r, c2: 6 }, { fill: '#f5f7fb' })
      fmt.setStyle(s, { r1: 1, c1: 0, r2: 36, c2: 0 }, { numFmt: 'd mmm yyyy', align: 'right' })
      fmt.setStyle(s, { r1: 1, c1: 4, r2: 37, c2: 5 }, { numFmt: '$#,##0' })
      fmt.setStyle(s, { r1: 1, c1: 6, r2: 37, c2: 6 }, { numFmt: '0.0%' })
      fmt.setStyle(s, { r1: 37, c1: 0, r2: 37, c2: 6 }, { bold: true })
      fmt.setBorders(s, { r1: 37, c1: 0, r2: 37, c2: 6 }, 'top')
      fmt.setStyle(s, { r1: 1, c1: 8, r2: 4, c2: 8 }, { bold: true, color: '#5b6470' })
      fmt.setStyle(s, { r1: 1, c1: 9, r2: 4, c2: 9 }, { fill: '#fff4d6', align: 'right' })
      fmt.setStyle(s, { r1: 1, c1: 9, r2: 3, c2: 9 }, { numFmt: '$#,##0' })
      sizes.setColWidth(s, 0, 110)
      sizes.setColWidth(s, 7, 40)
      sizes.setColWidth(s, 8, 130)
      sizes.setColWidth(s, 9, 110)
      view.setFrozen(s, 1, 0)
    })
    const shot = async (name) => (await page.waitForTimeout(400), page.screenshot({ path: `${OUT}/${name}.png` }))
    await goto(page, 'J3')
    await shot('1-formulas-and-formatting')
    await goto(page, 'F2:F37')
    await shot('3-selection-summary')
    await goto(page, 'F38')
    await shot('5-frozen-header-and-totals')

    // A second person, in another tab of the same browser.
    const other = await context.newPage()
    await other.addInitScript(() => sessionStorage.setItem('xyne-sheets:user', JSON.stringify({ name: 'Arjun', color: '#d93025' })))
    await other.goto(`${BASE}/?doc=${doc}`)
    await other.locator('[data-xyne-sheets="grid"]').waitFor()
    await goto(other, 'B5:C8')
    await page.bringToFront()
    await goto(page, 'A2')
    await goto(page, 'G12')
    const grid = await page.locator('[data-xyne-sheets="grid"]').boundingBox()
    const x = grid.x + 50 + 110 + 500 + 50
    const y = grid.y + 24 + 11 * 24 + 12
    await page.mouse.click(x, y, { button: 'right' })
    await page.getByRole('menuitem', { name: 'Add note' }).click()
    await page.getByLabel('Note').fill('12.6% of the year in one order. Bulk purchase for the Chennai office.')
    await shot('2-collaboration-and-notes')
    await page.keyboard.press('Escape')
    await other.close()

    await goto(page, 'A1:F37')
    await page.getByRole('button', { name: 'Pivot table' }).click()
    const panel = page.getByLabel('Pivot table editor')
    await panel.getByLabel('Add to Rows').selectOption({ label: 'Region' })
    await panel.getByLabel('Add to Columns').selectOption({ label: 'Product' })
    await panel.getByLabel('Add to Values').selectOption({ label: 'Revenue' })
    await page.evaluate(() => {
      const { wb, fmt } = window.__xyneSheets
      const s = wb.sheetIds[wb.sheetIds.length - 1]
      fmt.setStyle(s, { r1: 1, c1: 1, r2: 5, c2: 5 }, { numFmt: '$#,##0' })
    })
    await shot('4-pivot-table')
    await context.close()
  })()

  await browser.close()
})().catch((e) => (console.error(e), process.exit(1)))
