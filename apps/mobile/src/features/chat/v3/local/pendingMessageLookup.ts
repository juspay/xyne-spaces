/**
 * A notification tap fetches the notified message over HTTP while the chat opens. The open
 * resolves where that message sits; on a cold start Zero may not be connected yet, so the HTTP
 * answer is handed over here. An entry stays until it expires, so an answer that comes after the
 * open's own wait, or a second read of it (StrictMode runs effects twice), is not lost; where
 * the message sits does not change meanwhile.
 */
export const PENDING_LOOKUP_TTL_MS = 30_000;

type Entry = {
  promise: Promise<unknown>;
  settle: (message: unknown) => void;
  expire: ReturnType<typeof setTimeout>;
};

const entries = new Map<string, Entry>();

/** The fetched message as the app's own query returns it: one row, or null. */
export const normalizeFetchedMessage = (data: unknown): Record<string, unknown> | null => {
  const row = Array.isArray(data) ? data[0] : data;
  return row && typeof row === 'object' && !Array.isArray(row)
    ? (row as Record<string, unknown>)
    : null;
};

/**
 * Starts waiting for the message's HTTP answer; returns what settles it (null when there is
 * none). Call before the chat opens.
 */
export function registerPendingMessageLookup(
  messageId: string,
  ttlMs: number = PENDING_LOOKUP_TTL_MS,
): (message: unknown) => void {
  let settle: (message: unknown) => void = () => undefined;
  const promise = new Promise<unknown>(resolve => {
    settle = (message): void => resolve(normalizeFetchedMessage(message));
  });
  const previous = entries.get(messageId);
  if (previous) {
    clearTimeout(previous.expire);
    previous.settle(null);
  }
  const expire = setTimeout(() => {
    if (entries.get(messageId)?.expire === expire) {
      entries.delete(messageId);
    }
    settle(null);
  }, ttlMs);
  entries.set(messageId, { promise, settle, expire });
  return settle;
}

/** The pending answer for the message until it expires; null when none was registered. */
export function takePendingMessageLookup(messageId: string): Promise<unknown> | null {
  return entries.get(messageId)?.promise ?? null;
}

/** The first answer that is not null; null when every source has none. A failing source has none. */
export function firstAnswer(sources: readonly Promise<unknown>[]): Promise<unknown> {
  return new Promise<unknown>(resolve => {
    let remaining = sources.length;
    if (remaining === 0) {
      resolve(null);
    }
    for (const source of sources) {
      source
        .catch(() => null)
        .then(answer => {
          remaining -= 1;
          if (answer !== null && answer !== undefined) {
            resolve(answer);
          } else if (remaining === 0) {
            resolve(null);
          }
        });
    }
  });
}

/**
 * Where the notified or linked message sits: a stored row first (also offline), then the
 * pending HTTP answer of a notification tap raced with the live query, the first real one wins.
 */
export async function lookUpMessage(
  messageId: string,
  sources: { stored: () => unknown; live: () => Promise<unknown> },
): Promise<unknown> {
  const stored = sources.stored();
  if (stored) {
    return stored;
  }
  const fetched = takePendingMessageLookup(messageId);
  const live = sources.live();
  return fetched ? firstAnswer([fetched, live]) : live;
}
