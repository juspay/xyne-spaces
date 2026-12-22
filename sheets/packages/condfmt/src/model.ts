import { formatValue, normRange, shiftFormula, type CellStyle, type Condition, type RangePos, type Scalar } from '@xyne-sheets/core'
import { Formatting, SnapshotParts, anchorFormula, posKey, renderFormula, shrinkSpan, sheetKey, splitSheetKey, type StoredFormula, type Workbook } from '@xyne-sheets/model'
import { applyRule, type Rule, type RuleStyle } from './index'

/**
 * Conditional formatting rules.
 *
 * Storage: `xyne-sheets.condfmt`, keyed `sheetId/ruleId`: the ids of two opposite
 * corners of the range, the rule, and its place in the order. A formula rule
 * is stored anchored to ids like any other formula, so it keeps pointing at
 * the same cells when rows are inserted.
 *
 * The styles a rule produces are never stored. Each replica computes them
 * from its own values and lays them over the cells' own formatting.
 */
type StoredRule =
  | { kind: 'cell'; condition: Condition; style: RuleStyle }
  | { kind: 'formula'; f: StoredFormula; style: RuleStyle }
  | Exclude<Rule, { kind: 'cell' } | { kind: 'formula' }>

interface Stored {
  r: [r1: string, c1: string, r2: string, c2: string]
  /** Lower comes first and wins where two rules set the same attribute. */
  z: number
  rule: StoredRule
}

export interface RuleInfo {
  /** `sheetId/ruleId`. */
  id: string
  sheetId: string
  range: RangePos
  rule: Rule
}

interface SavedRule {
  sheet: number
  range: RangePos
  rule: Rule
}

/** Past this many cells a rule is applied to the part of its range that holds data. */
const MAX_CELLS = 400_000

export class ConditionalFormats {
  private readonly map
  /** sheetId -> position -> style, built when first asked for and dropped when anything changes. */
  private readonly cache = new Map<string, Map<number, CellStyle>>()

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<Stored>('xyne-sheets.condfmt', {
      onChange: () => {
        this.cache.clear()
        return 'format'
      },
    })
    wb.hooks.load.add(() => this.cache.clear())
    // Any value can feed a rule (a formula rule reads anywhere), so every recalculation starts over.
    wb.hooks.recalc.add(() => {
      this.cache.clear()
      return []
    })
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      for (const [k, def] of [...this.map.entries()]) {
        if (splitSheetKey(k)[0] !== sheetId) continue
        const [a, b] = axis === 'rows' ? [0, 2] : [1, 3]
        const ends = shrinkSpan(wb, sheetId, axis, def.r[a]!, def.r[b]!, doomed)
        if (!ends) this.map.delete(k)
        else if (ends[0] !== def.r[a] || ends[1] !== def.r[b]) {
          const r = [...def.r] as Stored['r']
          r[a] = ends[0]
          r[b] = ends[1]
          this.map.set(k, { ...def, r })
        }
      }
    })
    wb.hooks.removeSheet.add((sheetId) => {
      for (const k of [...this.map.keys()]) if (splitSheetKey(k)[0] === sheetId) this.map.delete(k)
    })
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    wb.use(Formatting).decorate((sheetId, row, col) => (this.map.size === 0 ? undefined : this.styles(sheetId).get(posKey(row, col))), { over: true })
    wb.use(SnapshotParts).add({
      key: 'condfmt',
      save: () => {
        const sheets = wb.sheetIds
        const saved: SavedRule[] = sheets.flatMap((id, sheet) => this.list(id).map((r) => ({ sheet, range: r.range, rule: r.rule })))
        return saved.length ? saved : undefined
      },
      load: (_wb, data, sheetIds) => {
        for (const r of data as SavedRule[]) {
          const id = sheetIds[r.sheet]
          if (id !== undefined) this.add(id, r.range, r.rule)
        }
      },
    })
  }

  private resolve(sheetId: string, def: Stored): RangePos | undefined {
    const wb = this.wb
    const r1 = wb.rowIndex(sheetId, def.r[0])
    const c1 = wb.colIndex(sheetId, def.r[1])
    const r2 = wb.rowIndex(sheetId, def.r[2])
    const c2 = wb.colIndex(sheetId, def.r[3])
    return r1 === undefined || c1 === undefined || r2 === undefined || c2 === undefined ? undefined : normRange(r1, c1, r2, c2)
  }

  private entries(sheetId: string): { key: string; def: Stored; range: RangePos }[] {
    const out: { key: string; def: Stored; range: RangePos }[] = []
    this.map.forEach((def, key) => {
      if (splitSheetKey(key)[0] !== sheetId) return
      const range = this.resolve(sheetId, def)
      if (range) out.push({ key, def, range })
    })
    // The key breaks ties, so two replicas that added rules at the same moment agree on the order.
    return out.sort((x, y) => x.def.z - y.def.z || (x.key < y.key ? -1 : 1))
  }

  private toRule(sheetId: string, rule: StoredRule): Rule {
    return rule.kind === 'formula' ? { kind: 'formula', formula: renderFormula(rule.f, sheetId, this.wb), style: rule.style } : rule
  }

  private toStored(sheetId: string, rule: Rule): StoredRule {
    return rule.kind === 'formula' ? { kind: 'formula', f: anchorFormula(rule.formula.replace(/^=/, ''), sheetId, this.wb), style: rule.style } : rule
  }

  /** The rules of a sheet, first in order first. */
  list(sheetId: string): RuleInfo[] {
    return this.entries(sheetId).map(({ key, def, range }) => ({ id: key, sheetId, range, rule: this.toRule(sheetId, def.rule) }))
  }

  private styles(sheetId: string): Map<number, CellStyle> {
    let styles = this.cache.get(sheetId)
    if (styles) return styles
    styles = new Map()
    this.cache.set(sheetId, styles)
    const wb = this.wb
    const fmt = wb.use(Formatting)
    const used = wb.usedRange(sheetId)
    // Last rule first, so that earlier rules overwrite later ones attribute by attribute.
    for (const { def, range } of this.entries(sheetId).reverse()) {
      let { r1, c1, r2, c2 } = range
      if ((r2 - r1 + 1) * (c2 - c1 + 1) > MAX_CELLS) (r2 = Math.min(r2, Math.max(r1, used.rows - 1))), (c2 = Math.min(c2, Math.max(c1, used.cols - 1)))
      const cells: Scalar[][] = []
      for (let r = r1; r <= r2; r++) {
        const line: Scalar[] = []
        for (let c = c1; c <= c2; c++) line.push(wb.getValue(sheetId, r, c))
        cells.push(line)
      }
      const text = (r: number, c: number) => formatValue(cells[r]![c]!, fmt.baseStyle(sheetId, r1 + r, c1 + c)?.numFmt, { date1904: wb.date1904 })
      let truth: ((r: number, c: number) => boolean) | undefined
      if (def.rule.kind === 'formula') {
        // Written for the top-left cell of the range as it is now; each other cell sees it shifted.
        const base = renderFormula(def.rule.f, sheetId, wb)
        truth = (r, c) => {
          const v = wb.engine.evaluate(sheetId, r === 0 && c === 0 ? base : shiftFormula(base, r, c), r1 + r, c1 + c)
          return v === true || (typeof v === 'number' && v !== 0)
        }
      }
      const result = applyRule(this.toRule(sheetId, def.rule), cells, text, truth)
      result.forEach((line, r) =>
        line.forEach((style, c) => {
          if (!style) return
          const k = posKey(r1 + r, c1 + c)
          const under = styles!.get(k)
          styles!.set(k, under ? { ...under, ...style } : style)
        }),
      )
    }
    return styles
  }

  /** What the rules add to one cell, if anything. */
  styleAt(sheetId: string, row: number, col: number): CellStyle | undefined {
    return this.map.size === 0 ? undefined : this.styles(sheetId).get(posKey(row, col))
  }

  /** Add a rule after the existing ones. */
  add(sheetId: string, range: RangePos, rule: Rule): string {
    const wb = this.wb
    const key = sheetKey(sheetId, wb.newId())
    wb.batch(() => {
      wb.ensureSize(sheetId, Math.min(range.r1 + 1, wb.rowCount(sheetId)), Math.min(range.c1 + 1, wb.colCount(sheetId)))
      const r = wb.clip(sheetId, range)
      const last = this.entries(sheetId).reduce((m, e) => Math.max(m, e.def.z), 0)
      this.map.set(key, { r: [wb.rowId(sheetId, r.r1)!, wb.colId(sheetId, r.c1)!, wb.rowId(sheetId, r.r2)!, wb.colId(sheetId, r.c2)!], z: last + 1, rule: this.toStored(sheetId, rule) })
    })
    return key
  }

  update(id: string, patch: { range?: RangePos; rule?: Rule }): void {
    const def = this.map.get(id)
    if (!def) return
    const wb = this.wb
    const sheetId = splitSheetKey(id)[0]
    wb.batch(() => {
      let r = def.r
      if (patch.range) {
        const c = wb.clip(sheetId, patch.range)
        r = [wb.rowId(sheetId, c.r1)!, wb.colId(sheetId, c.c1)!, wb.rowId(sheetId, c.r2)!, wb.colId(sheetId, c.c2)!]
      }
      this.map.set(id, { r, z: def.z, rule: patch.rule ? this.toStored(sheetId, patch.rule) : def.rule })
    })
  }

  /** Move a rule one place earlier (-1) or later (+1) in the order. */
  move(id: string, by: -1 | 1): void {
    const sheetId = splitSheetKey(id)[0]
    const list = this.entries(sheetId)
    const i = list.findIndex((e) => e.key === id)
    const j = i + by
    if (i < 0 || j < 0 || j >= list.length) return
    const a = list[i]!
    const b = list[j]!
    // Renumber so the two are distinct even if they were tied.
    this.wb.batch(() => {
      list.forEach((e, n) => {
        const z = e === a ? j + 1 : e === b ? i + 1 : n + 1
        if (e.def.z !== z) this.map.set(e.key, { ...e.def, z })
      })
    })
  }

  remove(id: string): void {
    if (this.map.has(id)) this.wb.batch(() => this.map.delete(id))
  }
}
