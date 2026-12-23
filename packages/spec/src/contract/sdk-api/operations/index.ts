import { z } from 'zod';

/**
 * An operation call: an SDK operation id (`projects.update`) and its arguments. Each operation's
 * own parser (api/sdk/catalog/parser.ts) checks and shapes the arguments, and an unknown id is refused,
 * so `args` is not described here.
 */
export const operationCall = z.object({ op: z.string().min(1), args: z.unknown().optional() });

/**
 * `POST /query`: run an operation that reads (a Zero catalog query). An id that resolves to a
 * direct route runs that route, which writes the answer itself (a stream answer); otherwise the
 * query's result is `data`.
 */
export const query = {
  method: 'POST',
  path: '/query',
  body: operationCall,
  response: z.object({ data: z.unknown() }),
  stream: true,
} as const;

/**
 * `POST /mutate`: run an operation that writes (a Zero catalog mutator). An id that resolves to a
 * direct route runs that route, which writes the answer itself (a stream answer). `generated`
 * carries the ids the server minted for the write.
 */
export const mutate = {
  method: 'POST',
  path: '/mutate',
  body: operationCall,
  response: z.object({ success: z.literal(true), generated: z.record(z.string(), z.string()).optional() }),
  stream: true,
} as const;

/**
 * `GET /encryption-rules`: the operations whose mutator has an argument the client encrypts, by
 * operation id, with the mutator (its rule's name in the client manifest) and the arguments whose
 * mention shorthand the client expands before encrypting them. Empty with client encryption off.
 */
export const encryptionRules = {
  method: 'GET',
  path: '/encryption-rules',
  response: z.object({
    ops: z.record(z.string(), z.object({ mutator: z.string(), mentionFields: z.array(z.string()) })),
    /**
     * Each SDK address (`POST /tickets`, relative to /api/sdk/v3): the name of the manifest rule its
     * request follows, and that rule's route (`POST /tickets`; another method or path when the SDK
     * address differs from the product route). The client finds the rule in its client manifest by
     * `route`. `plaintextFiles`: the route stores files as sent, so they are not sent encrypted.
     */
    routes: z.record(z.string(), z.object({ name: z.string(), route: z.string(), plaintextFiles: z.boolean().optional() })),
  }),
} as const;
