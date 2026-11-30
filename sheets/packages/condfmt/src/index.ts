import { isError, testCondition, type CellStyle, type Condition, type Scalar } from '@xyne-sheets/core'

/**
 * Conditional formatting computation: pure functions from a block of values
 * and a rule to the style each cell gets. No workbook, no DOM.
 */

/** The part of a cell's style a rule may set. */
export type RuleStyle = Pick<CellStyle, 'fill' | 'color' | 'bold' | 'italic' | 'underline' | 'strike'>

export type Rule =
  /** Cells whose own value passes a condition. */
  | { kind: 'cell'; condition: Condition; style: RuleStyle }
  /** Cells for which a formula is true. Written for the top-left cell of the range; relative references shift with each cell. */
  | { kind: 'formula'; formula: string; style: RuleStyle }
  /** A fill that runs from one colour to another across the numbers in the range. */
  | { kind: 'scale'; min: string; mid?: string; max: string }
  /** Values that occur more than once in the range. */
  | { kind: 'duplicate'; style: RuleStyle }
  /** The n largest (or smallest) numbers in the range. */
  | { kind: 'top'; n: number; bottom?: boolean; style: RuleStyle }

export const RULE_KINDS = ['cell', 'formula', 'scale', 'duplicate', 'top'] as const

const hex = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')
function rgb(color: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim())
  const v = m ? parseInt(m[1]!, 16) : 0xffffff
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/** A colour a fraction `t` of the way from one to another. */
export function mix(from: string, to: string, t: number): string {
  const a = rgb(from)
  const b = rgb(to)
  const k = Math.max(0, Math.min(1, t))
  return `#${hex(a[0] + (b[0] - a[0]) * k)}${hex(a[1] + (b[1] - a[1]) * k)}${hex(a[2] + (b[2] - a[2]) * k)}`
}

const dupKey = (v: Scalar): string | null => (v === null || v === '' ? null : typeof v === 'string' ? `s:${v.toLowerCase()}` : isError(v) ? null : `${typeof v}:${v}`)

/**
 * The style each cell of a block gets from one rule, or undefined where the
 * rule does not apply. `text(r, c)` is what a cell displays; `truth(r, c)`
 * answers a formula rule for one cell.
 */
export function applyRule(rule: Rule, cells: Scalar[][], text: (row: number, col: number) => string, truth: (row: number, col: number) => boolean = () => false): (RuleStyle | undefined)[][] {
  const out: (RuleStyle | undefined)[][] = cells.map((line) => line.map(() => undefined))
  const each = (cb: (v: Scalar, r: number, c: number) => RuleStyle | undefined) => cells.forEach((line, r) => line.forEach((v, c) => (out[r]![c] = cb(v, r, c))))
  switch (rule.kind) {
    case 'cell':
      each((v, r, c) => (testCondition(v, text(r, c), rule.condition) ? rule.style : undefined))
      break
    case 'formula':
      each((_v, r, c) => (truth(r, c) ? rule.style : undefined))
      break
    case 'duplicate': {
      const seen = new Map<string, number>()
      each((v) => {
        const k = dupKey(v)
        if (k !== null) seen.set(k, (seen.get(k) ?? 0) + 1)
        return undefined
      })
      each((v) => {
        const k = dupKey(v)
        return k !== null && seen.get(k)! > 1 ? rule.style : undefined
      })
      break
    }
    case 'top': {
      const nums: number[] = []
      for (const line of cells) for (const v of line) if (typeof v === 'number') nums.push(v)
      if (nums.length === 0 || rule.n < 1) break
      nums.sort((a, b) => (rule.bottom ? a - b : b - a))
      // Ties with the n-th value are all included, as in a spreadsheet.
      const cut = nums[Math.min(nums.length, Math.floor(rule.n)) - 1]!
      each((v) => (typeof v === 'number' && (rule.bottom ? v <= cut : v >= cut) ? rule.style : undefined))
      break
    }
    case 'scale': {
      let lo = Infinity
      let hi = -Infinity
      for (const line of cells) for (const v of line) if (typeof v === 'number') (lo = Math.min(lo, v)), (hi = Math.max(hi, v))
      if (lo === Infinity) break
      const span = hi - lo
      each((v) => {
        if (typeof v !== 'number') return undefined
        const t = span === 0 ? 0.5 : (v - lo) / span
        const fill = rule.mid === undefined ? mix(rule.min, rule.max, t) : t < 0.5 ? mix(rule.min, rule.mid, t * 2) : mix(rule.mid, rule.max, (t - 0.5) * 2)
        return { fill }
      })
      break
    }
  }
  return out
}

/** One line that says what a rule does, for a list of rules. */
export function describeRule(rule: Rule, conditionName: (c: Condition) => string): string {
  switch (rule.kind) {
    case 'cell':
      return conditionName(rule.condition)
    case 'formula':
      return `Formula: =${rule.formula}`
    case 'scale':
      return 'Colour scale'
    case 'duplicate':
      return 'Duplicate values'
    case 'top':
      return `${rule.bottom ? 'Bottom' : 'Top'} ${rule.n}`
  }
}
