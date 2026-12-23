export { mapWithConcurrency } from '../../../../lib/concurrency.js'

export function chunk<T>(items: T[], size: number): T[][] {
  if (size <= 0) throw new Error('chunk size must be positive')
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size))
  }
  return out
}

/**
 * Batches by a size budget as well as a count, so batches stay even when
 * document length varies by orders of magnitude — which it does once threads
 * are folded into single documents. An item exceeding the budget alone becomes
 * its own batch rather than being dropped.
 */
export function chunkBySize<T>(
  items: T[],
  sizeOf: (item: T) => number,
  maxSize: number,
  maxCount: number,
): T[][] {
  if (maxSize <= 0 || maxCount <= 0) {
    throw new Error('maxSize and maxCount must be positive')
  }

  const out: T[][] = []
  let current: T[] = []
  let total = 0

  for (const item of items) {
    const size = sizeOf(item)
    if (
      current.length > 0 &&
      (total + size > maxSize || current.length >= maxCount)
    ) {
      out.push(current)
      current = []
      total = 0
    }
    current.push(item)
    total += size
  }

  if (current.length > 0) out.push(current)
  return out
}
