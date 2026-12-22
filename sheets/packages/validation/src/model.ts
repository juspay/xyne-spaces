import { CONDITION_NAMES, conditionOperands, formatValue, normRange, type Condition, type RangePos, type Scalar } from '@xyne-sheets/core'
import { Formatting, SnapshotParts, posCol, posKey, posRow, shrinkSpan, sheetKey, splitSheetKey, type Workbook } from '@xyne-sheets/model'
import { allowed, explain, type Rule } from './index'

/**
 * Data validation: rules about what a range of cells may hold.
 *
 * Storage: `xyne-sheets.validation`, keyed `sheetId/ruleId`: the ids of two
 * opposite corners of the range, the rule, and whether a failing entry is
 * refused or only marked. Where two rules cover a cell, the later one counts.
 *
 * A rule can refuse an edit made here, but it cannot refuse one that arrives
 * from another replica: by then it is part of the document. So validity is
 * also something each replica works out and shows on the cell.
 */
type StoredRule = Exclude<Rule, { kind: 'range' }> | { kind: 'range'; src: [sheet: string, r1: string, c1: string, r2: string, c2: string] }

interface Stored {
  r: [r1: string, c1: string, r2: string, c2: string]
  z: number
  rule: StoredRule
  /** Refuse a failing entry (true) or accept and mark it (false). */
  strict: boolean
}

export interface ValidationInfo {
  /** `sheetId/ruleId`. */
  id: string
  sheetId: string
  range: RangePos
  rule: Rule
  strict: boolean
}

interface SavedRule {
  sheet: number
  range: RangePos
  rule: Exclude<Rule, { kind: 'range' }> | { kind: 'range'; source: { sheet: number; range: RangePos } | null }
  strict: boolean
}

const HIDDEN_TEXT = { color: 'rgba(0,0,0,0)' }

/** Past this many cells a rule's per-cell index covers only the part of its range that holds data. */
const MAX_CELLS = 400_000

const conditionText = (c: Condition) => {
  const n = conditionOperands(c.op)
  return `${CONDITION_NAMES[c.op].toLowerCase()}${n > 0 ? ` ${c.a ?? ''}` : ''}${n > 1 ? ` and ${c.b ?? ''}` : ''}`
}

export class Validations {
  private readonly map
  /** sheetId -> position -> key of the rule that counts there. Dropped when rules or structure change. */
  private readonly index = new Map<string, Map<number, string>>()
  /** sheetId -> positions holding a value their rule does not allow. Dropped on every recalculation. */
  private readonly bad = new Map<string, Set<number>>()
  private readonly lists = new Map<string, string[]>()

  constructor(private readonly wb: Workbook) {
    this.map = wb.shared<Stored>('xyne-sheets.validation', {
      onChange: () => {
        this.forget(true)
        return 'format'
      },
    })
    wb.hooks.load.add(() => this.forget(true))
    wb.hooks.recalc.add(() => {
      this.forget(false)
      return []
    })
    wb.hooks.guard.add((sheetId, row, col, next) => {
      if (this.map.size === 0 || next.formula !== undefined) return // a formula's value is not known yet; it is marked if it fails
      const info = this.at(sheetId, row, col)
      if (!info || !info.strict) return
      const v = next.value ?? null
      const text = formatValue(v, wb.use(Formatting).baseStyle(sheetId, row, col)?.numFmt, { date1904: wb.date1904 })
      const items = this.items(info.id)
      if (!allowed(info.rule, v, text, items)) return explain(info.rule, conditionText, items)
    })
    // A tick-box cell holds TRUE or FALSE; the box is drawn instead of the word.
    wb.use(Formatting).decorate((sheetId, row, col) => (this.map.size > 0 && typeof wb.getValue(sheetId, row, col) === 'boolean' && this.at(sheetId, row, col)?.rule.kind === 'checkbox' ? HIDDEN_TEXT : undefined), { over: true })
    wb.hooks.deleteAxis.add((sheetId, axis, doomed) => {
      const [a, b] = axis === 'rows' ? [0, 2] : [1, 3]
      for (const [k, def] of [...this.map.entries()]) {
        let next = def
        if (splitSheetKey(k)[0] === sheetId) {
          const ends = shrinkSpan(wb, sheetId, axis, def.r[a]!, def.r[b]!, doomed)
          if (!ends) {
            this.map.delete(k)
            continue
          }
          if (ends[0] !== def.r[a] || ends[1] !== def.r[b]) {
            const r = [...def.r] as Stored['r']
            r[a] = ends[0]
            r[b] = ends[1]
            next = { ...next, r }
          }
        }
        // A dropdown that reads a range on this sheet: pull that in too; if it is gone, the list is simply empty.
        if (next.rule.kind === 'range' && next.rule.src[0] === sheetId) {
          const src = next.rule.src
          const ends = shrinkSpan(wb, sheetId, axis, src[a + 1]!, src[b + 1]!, doomed)
          if (ends && (ends[0] !== src[a + 1] || ends[1] !== src[b + 1])) {
            const moved = [...src] as typeof src
            moved[a + 1] = ends[0]
            moved[b + 1] = ends[1]
            next = { ...next, rule: { kind: 'range', src: moved } }
          }
        }
        if (next !== def) this.map.set(k, next)
      }
    })
    wb.hooks.removeSheet.add((sheetId) => {
      for (const k of [...this.map.keys()]) if (splitSheetKey(k)[0] === sheetId) this.map.delete(k)
    })
    wb.hooks.clear.add(() => {
      for (const k of [...this.map.keys()]) this.map.delete(k)
    })
    wb.use(SnapshotParts).add({
      key: 'validation',
      save: () => {
        const sheets = wb.sheetIds
        const saved: SavedRule[] = sheets.flatMap((id, sheet) =>
          this.list(id).map((v) => ({
            sheet,
            range: v.range,
            strict: v.strict,
            rule: v.rule.kind === 'range' ? { kind: 'range' as const, source: v.rule.source ? { sheet: sheets.indexOf(v.rule.source.sheetId), range: v.rule.source.range } : null } : v.rule,
          })),
        )
        return saved.length ? saved : undefined
      },
      load: (_wb, data, sheetIds) => {
        for (const v of data as SavedRule[]) {
          const id = sheetIds[v.sheet]
          if (id === undefined) continue
          if (v.rule.kind !== 'range') this.add(id, v.range, v.rule, v.strict)
          else {
            const src = v.rule.source ? sheetIds[v.rule.source.sheet] : undefined
            if (v.rule.source && src !== undefined) this.add(id, v.range, { kind: 'range', source: { sheetId: src, range: v.rule.source.range } }, v.strict)
          }
        }
      },
    })
  }

  private forget(rules: boolean): void {
    if (rules) this.index.clear()
    this.bad.clear()
    this.lists.clear()
  }

  private span(sheetId: string, ids: readonly string[], from = 0): RangePos | undefined {
    const wb = this.wb
    const r1 = wb.rowIndex(sheetId, ids[from]!)
    const c1 = wb.colIndex(sheetId, ids[from + 1]!)
    const r2 = wb.rowIndex(sheetId, ids[from + 2]!)
    const c2 = wb.colIndex(sheetId, ids[from + 3]!)
    return r1 === undefined || c1 === undefined || r2 === undefined || c2 === undefined ? undefined : normRange(r1, c1, r2, c2)
  }

  private toRule(rule: StoredRule): Rule {
    if (rule.kind !== 'range') return rule
    const range = this.wb.hasSheet(rule.src[0]) ? this.span(rule.src[0], rule.src, 1) : undefined
    return { kind: 'range', source: range ? { sheetId: rule.src[0], range } : null }
  }

  private toStored(rule: Rule): StoredRule | null {
    if (rule.kind !== 'range') return rule
    if (!rule.source) return null
    const wb = this.wb
    const s = rule.source.sheetId
    const r = wb.clip(s, rule.source.range)
    return { kind: 'range', src: [s, wb.rowId(s, r.r1)!, wb.colId(s, r.c1)!, wb.rowId(s, r.r2)!, wb.colId(s, r.c2)!] }
  }

  private entries(sheetId: string): { key: string; def: Stored; range: RangePos }[] {
    const out: { key: string; def: Stored; range: RangePos }[] = []
    this.map.forEach((def, key) => {
      if (splitSheetKey(key)[0] !== sheetId) return
      const range = this.span(sheetId, def.r)
      if (range) out.push({ key, def, range })
    })
    return out.sort((x, y) => x.def.z - y.def.z || (x.key < y.key ? -1 : 1))
  }

  /** The rules of a sheet, oldest first. */
  list(sheetId: string): ValidationInfo[] {
    return this.entries(sheetId).map(({ key, def, range }) => ({ id: key, sheetId, range, rule: this.toRule(def.rule), strict: def.strict }))
  }

  private ruleKeys(sheetId: string): Map<number, string> {
    let index = this.index.get(sheetId)
    if (index) return index
    index = new Map()
    this.index.set(sheetId, index)
    const used = this.wb.usedRange(sheetId)
    // Oldest first, so a later rule overwrites an earlier one where they overlap.
    for (const { key, range } of this.entries(sheetId)) {
      let { r1, c1, r2, c2 } = range
      if ((r2 - r1 + 1) * (c2 - c1 + 1) > MAX_CELLS) (r2 = Math.min(r2, Math.max(r1, used.rows - 1))), (c2 = Math.min(c2, Math.max(c1, used.cols - 1)))
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) index.set(posKey(r, c), key)
    }
    return index
  }

  /** The rule that applies to a cell, if any. */
  at(sheetId: string, row: number, col: number): ValidationInfo | undefined {
    if (this.map.size === 0) return undefined
    const key = this.ruleKeys(sheetId).get(posKey(row, col))
    const def = key === undefined ? undefined : this.map.get(key)
    const range = def && this.span(sheetId, def.r)
    return key !== undefined && def && range ? { id: key, sheetId, range, rule: this.toRule(def.rule), strict: def.strict } : undefined
  }

  /** The entries a dropdown rule offers, as text. Empty for other kinds of rule. */
  items(id: string): string[] {
    const cached = this.lists.get(id)
    if (cached) return cached
    const def = this.map.get(id)
    let items: string[] = []
    if (def?.rule.kind === 'list') items = def.rule.items
    else if (def?.rule.kind === 'range') {
      const rule = this.toRule(def.rule)
      if (rule.kind === 'range' && rule.source) {
        const { sheetId, range } = rule.source
        const fmt = this.wb.use(Formatting)
        const seen = new Set<string>()
        for (let r = range.r1; r <= range.r2; r++)
          for (let c = range.c1; c <= range.c2; c++) {
            const v = this.wb.getValue(sheetId, r, c)
            if (v === null || v === '') continue
            const text = formatValue(v, fmt.baseStyle(sheetId, r, c)?.numFmt, { date1904: this.wb.date1904 })
            if (!seen.has(text.toLowerCase())) (seen.add(text.toLowerCase()), items.push(text))
          }
      }
    }
    this.lists.set(id, items)
    return items
  }

  private check(info: ValidationInfo, row: number, col: number): boolean {
    const v: Scalar = this.wb.getValue(info.sheetId, row, col)
    if (v === null || v === '') return true
    const text = formatValue(v, this.wb.use(Formatting).baseStyle(info.sheetId, row, col)?.numFmt, { date1904: this.wb.date1904 })
    return allowed(info.rule, v, text, this.items(info.id))
  }

  /** True when the cell holds a value its rule does not allow (it got there by a formula, a paste elsewhere, or a lenient rule). */
  isInvalid(sheetId: string, row: number, col: number): boolean {
    if (this.map.size === 0) return false
    let bad = this.bad.get(sheetId)
    if (!bad) {
      bad = new Set()
      this.bad.set(sheetId, bad)
      const infos = new Map<string, ValidationInfo | undefined>()
      for (const [pos, key] of this.ruleKeys(sheetId)) {
        if (!infos.has(key)) infos.set(key, this.list(sheetId).find((v) => v.id === key))
        const info = infos.get(key)
        const r = posRow(pos)
        const c = posCol(pos)
        if (info && this.wb.getValue(sheetId, r, c) !== null && !this.check(info, r, c)) bad.add(pos)
      }
    }
    return bad.has(posKey(row, col))
  }

  /** Add a rule over a range. Returns its id, or undefined when a dropdown's source range is missing. */
  add(sheetId: string, range: RangePos, rule: Rule, strict = true): string | undefined {
    const wb = this.wb
    const stored = this.toStored(rule)
    if (!stored) return undefined
    const key = sheetKey(sheetId, wb.newId())
    wb.batch(() => {
      const r = wb.clip(sheetId, range)
      const last = this.entries(sheetId).reduce((m, e) => Math.max(m, e.def.z), 0)
      this.map.set(key, { r: [wb.rowId(sheetId, r.r1)!, wb.colId(sheetId, r.c1)!, wb.rowId(sheetId, r.r2)!, wb.colId(sheetId, r.c2)!], z: last + 1, rule: stored, strict })
    })
    return key
  }

  update(id: string, patch: { range?: RangePos; rule?: Rule; strict?: boolean }): void {
    const def = this.map.get(id)
    if (!def) return
    const wb = this.wb
    const sheetId = splitSheetKey(id)[0]
    const stored = patch.rule ? this.toStored(patch.rule) : def.rule
    if (!stored) return
    wb.batch(() => {
      let r = def.r
      if (patch.range) {
        const c = wb.clip(sheetId, patch.range)
        r = [wb.rowId(sheetId, c.r1)!, wb.colId(sheetId, c.c1)!, wb.rowId(sheetId, c.r2)!, wb.colId(sheetId, c.c2)!]
      }
      this.map.set(id, { r, z: def.z, rule: stored, strict: patch.strict ?? def.strict })
    })
  }

  remove(id: string): void {
    if (this.map.has(id)) this.wb.batch(() => this.map.delete(id))
  }
}
