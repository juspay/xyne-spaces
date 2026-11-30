import { CONDITION_OPS, conditionOperands, isError, testCondition, type ConditionOp, type Scalar } from '@xyne-sheets/core'

/**
 * Filter computation: pure functions that decide whether a row's value passes
 * a column's criterion. No workbook, no DOM.
 */

/** The conditions a column can be filtered by. */
export const FILTER_OPS = CONDITION_OPS
export type FilterOp = ConditionOp

/**
 * What one column lets through. Both parts are optional and both must pass:
 * `hide` lists the values unticked in the checklist, and `op` is a condition.
 */
export interface Criterion {
  /** Value keys (see `valueKey`) that are filtered out. */
  hide?: string[]
  op?: FilterOp
  a?: string
  b?: string
}

/** How many operands a condition takes. */
export const operands = conditionOperands

/** A stable name for a value, so a checklist entry survives reformatting: text is case-insensitive, 1 and 1.0 are one. */
export function valueKey(v: Scalar): string {
  if (v === null || v === '') return ''
  if (typeof v === 'number') return `n:${v}`
  if (typeof v === 'boolean') return `b:${v}`
  if (isError(v)) return `e:${v.error}`
  return `s:${v.toLowerCase()}`
}

export const isActive = (c: Criterion | undefined): boolean => c !== undefined && ((c.hide?.length ?? 0) > 0 || c.op !== undefined)

/** Does a value pass? `text` is what the cell displays, used for text conditions. */
export function passes(v: Scalar, text: string, c: Criterion): boolean {
  if (c.hide?.length && c.hide.includes(valueKey(v))) return false
  return c.op === undefined ? true : testCondition(v, text, { op: c.op, ...(c.a !== undefined ? { a: c.a } : {}), ...(c.b !== undefined ? { b: c.b } : {}) })
}

export interface DistinctValue {
  key: string
  label: string
  count: number
}

/** The distinct values of a column for the checklist: numbers ascending, then text A to Z, blanks last. */
export function distinct(values: Scalar[], texts: string[]): DistinctValue[] {
  const seen = new Map<string, { label: string; count: number; sort: [number, number | string] }>()
  values.forEach((v, i) => {
    const key = valueKey(v)
    const hit = seen.get(key)
    if (hit) return void hit.count++
    const sort: [number, number | string] = key === '' ? [3, 0] : typeof v === 'number' ? [0, v] : typeof v === 'string' ? [1, v.toLowerCase()] : [2, String(texts[i])]
    seen.set(key, { label: key === '' ? '(Blanks)' : texts[i]!, count: 1, sort })
  })
  return [...seen.entries()]
    .sort(([, x], [, y]) => x.sort[0] - y.sort[0] || (typeof x.sort[1] === 'number' && typeof y.sort[1] === 'number' ? x.sort[1] - y.sort[1] : String(x.sort[1]).localeCompare(String(y.sort[1]))))
    .map(([key, { label, count }]) => ({ key, label, count }))
}
