import type { PromiseWithServerResult } from '@rocicorp/zero';

import { Event, logger } from '@/src/utils/logger';

/**
 * Every change the new design's card lists (Bookmarks, Drafts & Sent) make,
 * one after another: an Undo tapped while its change is still applying waits
 * for it, rather than asking for a row that is not there yet.
 */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs a Zero mutation after the ones before it. A local failure, thrown or
 * returned, is logged (the shared instrumentation logs the server's) and
 * resolves `false`; a change the client applied resolves `true`.
 */
export const runQueuedMutation = (
  name: string,
  start: () => PromiseWithServerResult,
): Promise<boolean> => {
  const fail = (error: unknown): false => {
    logger.error(Event.ZERO_MUTATION_ERROR, { mutation: name, error });
    return false;
  };
  const run = queue.then(async (): Promise<boolean> => {
    try {
      const result = await start().client;
      return result.type === 'error' ? fail(result.error) : true;
    } catch (error) {
      return fail(error);
    }
  });
  queue = run;
  return run;
};
