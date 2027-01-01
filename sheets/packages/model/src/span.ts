import type { Axis, Workbook } from './workbook'

/**
 * A stretch of rows or columns named by the ids of its two ends, as modules
 * store ranges. When some rows or columns are about to be deleted, the ends
 * that rest on them are pulled in to what stays.
 *
 * Returns the new ends, the same ends when neither was affected, or null when
 * nothing of the span survives. Call it from `hooks.deleteAxis`, while the
 * doomed rows are still in the sheet.
 */
export function shrinkSpan(wb: Workbook, sheetId: string, axis: Axis, a: string, b: string, doomed: ReadonlySet<string>): [a: string, b: string] | null {
  if (!doomed.has(a) && !doomed.has(b)) return [a, b]
  const ids = wb.axisIds(sheetId, axis)
  const index = (id: string) => (axis === 'rows' ? wb.rowIndex(sheetId, id) : wb.colIndex(sheetId, id))
  const ia = index(a)
  const ib = index(b)
  if (ia === undefined || ib === undefined) return null
  const lo = Math.min(ia, ib)
  const hi = Math.max(ia, ib)
  let first = lo
  while (first <= hi && doomed.has(ids[first]!)) first++
  let last = hi
  while (last >= first && doomed.has(ids[last]!)) last--
  if (first > last) return null
  return ia <= ib ? [ids[first]!, ids[last]!] : [ids[last]!, ids[first]!]
}

/**
 * The row or column a floating object should hang from once its own is
 * deleted: the next one that stays, or failing that the one before.
 */
export function nextSurvivor(wb: Workbook, sheetId: string, axis: Axis, id: string, doomed: ReadonlySet<string>): string | undefined {
  if (!doomed.has(id)) return id
  const ids = wb.axisIds(sheetId, axis)
  const at = axis === 'rows' ? wb.rowIndex(sheetId, id) : wb.colIndex(sheetId, id)
  if (at === undefined) return undefined
  for (let i = at; i < ids.length; i++) if (!doomed.has(ids[i]!)) return ids[i]
  for (let i = at; i >= 0; i--) if (!doomed.has(ids[i]!)) return ids[i]
  return undefined
}
