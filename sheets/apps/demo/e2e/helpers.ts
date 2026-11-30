import { expect, type Page } from '@playwright/test'

// Default geometry of the grid: header sizes and cell sizes in CSS pixels.
const HEADER_W = 50 // for a 1000-row sheet (it widens with the row count)
const HEADER_H = 24
const COL_W = 100
const ROW_H = 24

export const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

export async function open(page: Page, doc = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`) {
  // E2E_ENGINE=ts runs the whole suite on the TypeScript engine; the default is Rust/WebAssembly.
  const engine = process.env.E2E_ENGINE === 'ts' ? 'ts' : 'wasm'
  await page.goto(`/?doc=${doc}${engine === 'ts' ? '&engine=ts' : ''}`)
  await page.locator('[data-xyne-sheets="grid"]').waitFor()
  expect(await page.evaluate(() => (window as any).__xyneSheets.engine)).toBe(engine)
  return doc
}

/** Select a cell or range by typing its address into the name box. */
export async function goto(page: Page, address: string) {
  const box = page.locator('[data-xyne-sheets="name-box"]')
  await box.click()
  await box.fill(address)
  await box.press('Enter')
  await expect(page.locator('[data-xyne-sheets="grid"]')).toBeFocused()
}

export async function enter(page: Page, address: string, text: string) {
  await goto(page, address)
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/** Centre of a cell on screen, assuming default sizes and no scrolling. */
export async function cellPoint(page: Page, address: string) {
  const m = /^([A-Z])(\d+)$/.exec(address)!
  const box = (await page.locator('[data-xyne-sheets="grid"]').boundingBox())!
  const col = m[1]!.charCodeAt(0) - 65
  const row = parseInt(m[2]!, 10) - 1
  return { x: box.x + HEADER_W + col * COL_W + COL_W / 2, y: box.y + HEADER_H + row * ROW_H + ROW_H / 2, left: box.x + HEADER_W + col * COL_W, top: box.y + HEADER_H + row * ROW_H, box }
}

type Scalar = number | string | boolean | null | { error: string }

/** Read computed values straight from the model: the grid is a canvas, so there is no DOM to query. */
export async function value(page: Page, address: string, sheet = 0): Promise<Scalar> {
  return page.evaluate(
    ([address, sheet]) => {
      const { wb } = (window as any).__xyneSheets
      const m = /^([A-Z]+)(\d+)$/.exec(address as string)!
      const col = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
      return wb.getValue(wb.sheetIds[sheet as number], parseInt(m[2]!, 10) - 1, col)
    },
    [address, sheet] as const,
  )
}

export async function input(page: Page, address: string, sheet = 0): Promise<string> {
  return page.evaluate(
    ([address, sheet]) => {
      const { wb } = (window as any).__xyneSheets
      const m = /^([A-Z]+)(\d+)$/.exec(address as string)!
      const col = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
      return wb.getInput(wb.sheetIds[sheet as number], parseInt(m[2]!, 10) - 1, col)
    },
    [address, sheet] as const,
  )
}

export async function style(page: Page, address: string): Promise<Record<string, unknown>> {
  return page.evaluate((address) => {
    const { wb, fmt } = (window as any).__xyneSheets
    const m = /^([A-Z]+)(\d+)$/.exec(address)!
    return fmt.getStyle(wb.sheetIds[0], parseInt(m[2]!, 10) - 1, m[1]!.charCodeAt(0) - 65) ?? {}
  }, address)
}

export const nameBox = (page: Page) => page.locator('[data-xyne-sheets="name-box"]')
export const formulaBar = (page: Page) => page.locator('[data-xyne-sheets="formula-input"]')
