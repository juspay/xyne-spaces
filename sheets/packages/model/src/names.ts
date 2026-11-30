import { anchorFormula, renderFormula, type StoredFormula } from './anchor'
import type { Workbook } from './workbook'

/**
 * Defined names ("TaxRate" -> Sheet1!$B$2).
 * Storage: `xyne-sheets.names`, name -> anchored formula plus the sheet unqualified references belong to.
 */
export class Names {
  private readonly map
  private inEngine = new Set<string>()

  constructor(private readonly wb: Workbook) {
    // A name can appear in any formula, so a change reloads the engine.
    this.map = wb.shared<{ f: StoredFormula; h: string }>('xyne-sheets.names', { structural: true })
    wb.hooks.load.add(() => this.load())
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    this.load()
    wb.engine.recalc()
  }

  private load(): void {
    for (const name of this.inEngine) if (!this.map.has(name)) this.wb.engine.setName(name, null)
    this.inEngine = new Set(this.map.keys())
    this.map.forEach((def, name) => this.wb.engine.setName(name, renderFormula(def.f, def.h, this.wb)))
  }

  /** Define, redefine or (with null) remove a name. */
  set(name: string, formula: string | null, homeSheetId = this.wb.sheetIds[0]): void {
    this.wb.batch(() => {
      if (formula === null || homeSheetId === undefined) this.map.delete(name)
      else this.map.set(name, { f: anchorFormula(formula, homeSheetId, this.wb), h: homeSheetId })
    })
  }

  list(): { name: string; formula: string }[] {
    const out: { name: string; formula: string }[] = []
    this.map.forEach((def, name) => out.push({ name, formula: renderFormula(def.f, def.h, this.wb) }))
    return out
  }
}
