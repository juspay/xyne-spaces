import { timingSafeEqual } from 'crypto';

/** Whether `provided` equals `expected`, compared in constant time (UTF-8 bytes). Every shared-key login compares through it. */
export function keysMatch(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  // timingSafeEqual throws on unequal lengths, so check length first.
  return expectedBuf.length === providedBuf.length && timingSafeEqual(expectedBuf, providedBuf);
}
