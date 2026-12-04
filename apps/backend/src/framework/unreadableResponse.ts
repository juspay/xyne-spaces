import { AnyUnreadable, isCiphertextValue, reveal, unreadableResponsePaths, type AnyRouteContract, type ResponseFieldPath, type Unreadable, type UnreadableValue } from '@xyne/shared';

/**
 * The response boundary, as unreadableTransaction.ts is the database write's: the one place an
 * answer's Unreadable fields are opened, right before the answer is sent. A controller
 * hands back what it holds (e.g. the bot's own `text`, echoed in a Slack answer) without
 * reading it; the framework opens only the fields the contract's response schema marks
 * `unreadable.text()`, and the answer step (answerEncryption.ts) then re-encrypts ciphertext for
 * the caller (DEK -> CEK, or the gateway's key). scripts/validate-unreadable-boundaries.sh lists this file.
 *
 * - An Unreadable in a field the contract does not mark is refused: nothing is sent that
 *   the contract does not say may go out.
 * - Readable text in a marked field is refused too: the contract says it is encrypted.
 */

/** A marked field held readable text, or an unmarked field held an Unreadable. Names the field, never a value. */
export class UnreadableResponseError extends Error {
  constructor(
    readonly field: string,
    readonly problem: string,
  ) {
    super(`${field}: ${problem}`);
    this.name = 'UnreadableResponseError';
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

const fieldName = (path: readonly (string | number)[]) => path.join('.') || '(answer)';

/** `value` with the field at `path` opened (containers copied on the way, the input untouched). */
function openAt(value: unknown, path: ResponseFieldPath, at: number, where: (string | number)[]): unknown {
  if (at === path.length) {
    if (value instanceof AnyUnreadable) return reveal(value as Unreadable<UnreadableValue>);
    // Ciphertext as it was read (a read replica row): sent as it is, and the answer step
    // re-encrypts it for the caller. Only readable text is refused.
    if (typeof value === 'string' && !isCiphertextValue(value)) throw new UnreadableResponseError(fieldName(where), 'is encrypted in the contract but holds readable text');
    return value; // absent or null: the answer check decides
  }
  const segment = path[at];
  if (segment === '[]') {
    return Array.isArray(value) ? value.map((item, index) => openAt(item, path, at + 1, [...where, index])) : value;
  }
  if (!isPlainObject(value) || !(segment in value)) return value;
  return { ...value, [segment]: openAt(value[segment], path, at + 1, [...where, segment]) };
}

/** The first Unreadable left in `value` (one no marked field accounts for), else undefined. */
function strayBox(value: unknown, where: (string | number)[]): string | undefined {
  if (value instanceof AnyUnreadable) return fieldName(where);
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = strayBox(item, [...where, index]);
      if (found) return found;
    }
  } else if (isPlainObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      const found = strayBox(inner, [...where, key]);
      if (found) return found;
    }
  }
  return undefined;
}

function openMarked(contract: AnyRouteContract, answer: unknown): unknown {
  let opened = answer;
  for (const path of unreadableResponsePaths(contract)) opened = openAt(opened, path, 0, []);
  const stray = strayBox(opened, []);
  if (stray) throw new UnreadableResponseError(stray, 'holds an Unreadable but is not encrypted in the contract');
  return opened;
}

/**
 * The answer as it goes out: its marked fields opened, then checked against the contract by
 * `check` (which wraps the marked fields again, as `unreadable.text()` does), then opened
 * once more. Throws UnreadableResponseError for a box outside the marked fields or readable
 * text in one.
 */
export function openResponseFields(contract: AnyRouteContract, answer: unknown, check: (opened: unknown) => unknown): unknown {
  return openMarked(contract, check(openMarked(contract, answer)));
}
