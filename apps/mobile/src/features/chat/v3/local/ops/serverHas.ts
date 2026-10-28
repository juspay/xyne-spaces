import { executeFallbackQueries } from '@/src/services/zeroFallbackClient';
import { queries } from '@/src/zero/queries';

import { serverRowsHave, withTimeout, type OpArgs, type ServerMessage } from './kinds';

const SERVER_READ_MS = 8_000;

/**
 * Whether the server already holds the end state of an op that may have been sent before (see
 * `serverRowsHave`). Read from the server itself, not Zero's view: that one replays the
 * optimistic mutations and would say yes to the op's own change. Throws when the server cannot be
 * asked; the op then waits and tries again.
 */
export async function serverHas(args: OpArgs): Promise<boolean> {
  if (args.kind !== 'react') return false;
  const request = queries.messagesByIds({ messageIds: [args.messageId] });
  const { results } = await withTimeout(
    executeFallbackQueries([{ name: request.query.queryName, args: request.args }]),
    SERVER_READ_MS,
  );
  const data = results[0]?.data;
  if (!Array.isArray(data)) throw new Error('no answer for the message');
  return serverRowsHave(data as ServerMessage[], args);
}
