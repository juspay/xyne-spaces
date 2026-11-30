import { isError, type Scalar } from './values'

/**
 * A test on one cell value: "greater than 10", "text contains x", "is empty".
 * Shared vocabulary for everything that asks such a question: filters,
 * conditional formatting, data validation.
 */
export const CONDITION_OPS = ['empty', 'notEmpty', 'contains', 'notContains', 'startsWith', 'endsWith', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'notBetween'] as const
export type ConditionOp = (typeof CONDITION_OPS)[number]

export interface Condition {
  op: ConditionOp
  a?: string
  b?: string
}

export const CONDITION_NAMES: Record<ConditionOp, string> = {
  empty: 'Is empty',
  notEmpty: 'Is not empty',
  contains: 'Text contains',
  notContains: 'Text does not contain',
  startsWith: 'Text starts with',
  endsWith: 'Text ends with',
  eq: 'Is equal to',
  neq: 'Is not equal to',
  gt: 'Greater than',
  gte: 'Greater than or equal to',
  lt: 'Less than',
  lte: 'Less than or equal to',
  between: 'Is between',
  notBetween: 'Is not between',
}

/** How many operands a condition takes. */
export const conditionOperands = (op: ConditionOp): 0 | 1 | 2 => (op === 'empty' || op === 'notEmpty' ? 0 : op === 'between' || op === 'notBetween' ? 2 : 1)

/** A number as a person types it: "1,200", "$5", "50%". */
export function parseOperand(s: string | undefined): number | null {
  if (s === undefined || s.trim() === '') return null
  const n = Number(s.replace(/[,\s$€£₹%]/g, ''))
  return isFinite(n) ? (s.trim().endsWith('%') ? n / 100 : n) : null
}

/** Does a value pass? `text` is what the cell displays, used by the text conditions. */
export function testCondition(v: Scalar, text: string, c: Condition): boolean {
  const blank = v === null || v === ''
  const a = c.a ?? ''
  const shown = text.toLowerCase()
  const needle = a.toLowerCase()
  switch (c.op) {
    case 'empty':
      return blank
    case 'notEmpty':
      return !blank
    case 'contains':
      return shown.includes(needle)
    case 'notContains':
      return !shown.includes(needle)
    case 'startsWith':
      return shown.startsWith(needle)
    case 'endsWith':
      return shown.endsWith(needle)
    case 'eq':
    case 'neq': {
      const n = parseOperand(a)
      const same = typeof v === 'number' && n !== null ? v === n : !isError(v) && (shown === needle || (typeof v === 'string' && v.toLowerCase() === needle))
      return c.op === 'eq' ? same : !same
    }
    default: {
      // Ordering conditions compare numbers; anything else does not pass.
      const n = parseOperand(a)
      if (typeof v !== 'number' || n === null) return false
      if (c.op === 'gt') return v > n
      if (c.op === 'gte') return v >= n
      if (c.op === 'lt') return v < n
      if (c.op === 'lte') return v <= n
      const m = parseOperand(c.b)
      if (m === null) return false
      const inside = v >= Math.min(n, m) && v <= Math.max(n, m)
      return c.op === 'between' ? inside : !inside
    }
  }
}
