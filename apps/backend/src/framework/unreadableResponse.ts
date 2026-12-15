import { isCiphertextValue } from '@xyne/shared';
import { REPEAT_SEGMENT_PREFIX, UnreadableString, openForClient, unreadableResponsePaths, type AnyRouteContract, type ResponseFieldPath } from '@xyne/spec';

/**
 * The response boundary, as unreadableTransaction.ts is the database write's: the one place an
 * answer's UnreadableString fields are opened, right before the answer is sent. A controller
 * hands back what it holds (e.g. the bot's own `text`, echoed in a Slack answer) without
 * reading it; the framework opens only the fields the contract's response schema marks
 * `unreadableString()`, and the answer step (answerEncryption.ts) then re-encrypts ciphertext for
 * the caller (DEK -> CEK, or the gateway's key). scripts/validate-unreadable-boundaries.sh lists this file.
 *
 * - An UnreadableString in a field the contract does not mark is refused: nothing is sent that
 *   the contract does not say may go out.
 * - Readable text in a marked field is refused too: the contract says it is encrypted.
 */

/** A marked field held readable text, or an unmarked field held an UnreadableString. Names the field, never a value. */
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
function openAt(value: unknown, path: ResponseFieldPath, at: number, where: (string | number)[], all: readonly ResponseFieldPath[]): unknown {
  const segment = path[at];
  if (segment?.startsWith(REPEAT_SEGMENT_PREFIX)) {
    // A recursive schema: every field under the repeated prefix applies again from here.
    const from = Number(segment.slice(REPEAT_SEGMENT_PREFIX.length));
    const prefix = path.slice(0, from);
    // The repeated fields, re-based to here (a repeat marker inside them moves by `from` too).
    const relative = all
      .filter((other) => other.length > from && prefix.every((part, index) => other[index] === part))
      .map((other) =>
        other.slice(from).map((part) =>
          part.startsWith(REPEAT_SEGMENT_PREFIX) ? `${REPEAT_SEGMENT_PREFIX}${Number(part.slice(REPEAT_SEGMENT_PREFIX.length)) - from}` : part,
        ),
      );
    let opened = value;
    for (const field of relative) opened = openAt(opened, field, 0, where, relative);
    return opened;
  }
  if (at === path.length) {
    if (value instanceof UnreadableString) return openForClient(value);
    // Ciphertext as it was read (a read replica row): sent as it is, and the answer step
    // re-encrypts it for the caller. Only readable text is refused.
    if (typeof value === 'string' && !isCiphertextValue(value)) throw new UnreadableResponseError(fieldName(where), 'is encrypted in the contract but holds readable text');
    return value; // absent or null: the answer check decides
  }
  if (segment === '[]') {
    return Array.isArray(value) ? value.map((item, index) => openAt(item, path, at + 1, [...where, index], all)) : value;
  }
  if (!isPlainObject(value) || !(segment in value)) return value;
  return { ...value, [segment]: openAt(value[segment], path, at + 1, [...where, segment], all) };
}

/** The first UnreadableString left in `value` (one no marked field accounts for), else undefined. */
function strayBox(value: unknown, where: (string | number)[]): string | undefined {
  if (value instanceof UnreadableString) return fieldName(where);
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

/**
 * `value` with the fields at `paths` opened, for a value that leaves the process under a schema
 * that marks them: an answer here, an event in unreadableEvent.ts. Throws UnreadableResponseError
 * for a box outside the marked fields or readable text in one.
 */
export function openMarkedFields(paths: readonly ResponseFieldPath[], value: unknown): unknown {
  let opened = value;
  for (const path of paths) opened = openAt(opened, path, 0, [], paths);
  const stray = strayBox(opened, []);
  if (stray) throw new UnreadableResponseError(stray, 'holds an UnreadableString but is not encrypted in the contract');
  return opened;
}

function openMarked(contract: AnyRouteContract, answer: unknown): unknown {
  return openMarkedFields(unreadableResponsePaths(contract), answer);
}

/**
 * The answer as it goes out: its marked fields opened, then checked against the contract by
 * `check` (which wraps the marked fields again, as `unreadableString()` does), then opened
 * once more. Throws UnreadableResponseError for a box outside the marked fields or readable
 * text in one.
 */
export function openResponseFields(contract: AnyRouteContract, answer: unknown, check: (opened: unknown) => unknown): unknown {
  return openMarked(contract, check(openMarked(contract, answer)));
}

/**
 * A server-sent event (a stream has no route contract) with its one sealed field opened, right
 * before answerForCaller re-encrypts it for the caller: the stream's counterpart of the marked
 * response fields. Anything else in the event holding an UnreadableString is refused.
 */
export function openEventField<E extends Record<string, unknown>>(event: E, field: keyof E & string): Record<string, unknown> {
  const opened: Record<string, unknown> = { ...event };
  const value = event[field];
  if (value instanceof UnreadableString) opened[field] = openForClient(value);
  else if (value !== undefined && value !== null) throw new UnreadableResponseError(field, 'expected an UnreadableString');
  const stray = strayBox({ ...opened, [field]: null }, []);
  if (stray) throw new UnreadableResponseError(stray, 'an UnreadableString outside the sealed field');
  return opened;
}
