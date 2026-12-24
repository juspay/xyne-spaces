import type { PromiseWithServerResult } from '@rocicorp/zero';

class AppMutationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppMutationError';
  }
}

/**
 * Zero normalizes every mutation rejection to `{ type: 'app' | 'zero', message }`.
 * What `zero` (protocol / connection / out-of-order) means depends on the half:
 * - client: Zero is not connected and refused the write. It was never queued, so
 *   nothing will send it later: as real a failure as an `app` rejection.
 * - server: transient. The write is queued and Zero re-sends it, so it MUST NOT
 *   be surfaced, or the caller undoes what is about to persist.
 */
const isZeroError = (error: unknown): boolean =>
  !!error &&
  typeof error === 'object' &&
  'type' in error &&
  (error as { type: unknown }).type === 'zero';

const OFFLINE = "You're offline.";

/** The reason to show for a rejected write: Zero's own wording for `zero` is not for users. */
const mutationErrorMessage = (error: unknown): string => {
  if (isZeroError(error)) return OFFLINE;
  if (error && typeof error === 'object' && 'message' in error) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === 'string') return m;
  }
  return String(error);
};

/**
 * Await a Zero custom-mutator result and throw on any client rejection, or a
 * non-transient server one.
 *
 * The client half is awaited first so a synchronous mutator throw surfaces
 * immediately (the server half never resolves in that case). If the client
 * apply succeeds, we await the server response — server-side rejections
 * (permission denied, validation, etc.) also throw.
 *
 * Prefer {@linkcode subscribeMutationRestore} in send flows so the composer
 * can commit its clear to paint before the restore runs.
 */
export const awaitMutation = async (mutation: PromiseWithServerResult): Promise<void> => {
  const clientResult = await mutation.client;
  if (clientResult.type === 'error') {
    throw new AppMutationError(mutationErrorMessage(clientResult.error));
  }

  const serverResult = await mutation.server;
  if (serverResult.type === 'error') {
    if (isZeroError(serverResult.error)) return;
    throw new AppMutationError(mutationErrorMessage(serverResult.error));
  }
};

/**
 * Fire-and-forget mutation lifecycle: calls `restore()` at most once, for any
 * client rejection or a non-transient server one, with a short sentence saying
 * what to do next ("You're offline." or "Please try again."). The caller returns
 * immediately so the composer can visibly clear before the mutation settles.
 *
 * `onSettled` runs once the client half has resolved (success or error) —
 * useful for cleanup like removing an optimistic row for a rejected write.
 */
export const subscribeMutationRestore = (
  mutation: PromiseWithServerResult,
  restore: (hint: string) => void,
  onSettled?: (result: 'ok' | 'app-error') => void,
): void => {
  let restored = false;
  const triggerRestore = (error: unknown): void => {
    if (restored) return;
    restored = true;
    restore(isZeroError(error) ? OFFLINE : 'Please try again.');
  };

  mutation.client
    .then(clientResult => {
      if (clientResult.type === 'error') {
        triggerRestore(clientResult.error);
        onSettled?.('app-error');
        return;
      }
      onSettled?.('ok');
    })
    .catch(err => {
      triggerRestore(err);
      onSettled?.('app-error');
    });

  mutation.server
    .then(serverResult => {
      if (serverResult.type === 'error' && !isZeroError(serverResult.error)) {
        triggerRestore(serverResult.error);
      }
    })
    .catch(err => {
      if (!isZeroError(err)) triggerRestore(err);
    });
};
