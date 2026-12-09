import { api } from '@xyne/spec';
import type { z } from 'zod';
import { ContractError, controller } from '@/framework/api';
import {
  brainStats,
  getBrainPage,
  listBrainFolders,
  readBrainSource,
  searchBrain,
  type BrainScope,
} from '@/services/brain/brainService';
import type { AuthenticatedUser } from '@/types/express';

/**
 * The second brain (/brain) on the typed framework, read only: Spaces channels' compiled wiki in Vespa, searched and
 * read by the MCP (through the SDK's direct routes, /api/sdk/v3/brain/...). The documents are fed straight through
 * vespa-gateway's document API, not through the backend.
 *
 * Every brain document belongs to one channel. Reads are filtered in Vespa on that channel's own access, imported into
 * every brain document from the channel's chat_container (`permissions contains <user> or isPrivate contains "false"`, as
 * chat_message is searched), so they follow the channel's membership as it changes. The answers carry the gateway's
 * ciphertext in the fields the contract marks, which the framework re-encrypts for the caller's transit key; nothing
 * here reads or decrypts them.
 */

type Answer<K extends keyof typeof api.brain> = z.output<(typeof api.brain)[K]['response']>;

/** The signed-in user as a reader (Vespa filters each document on its channel's permissions for them). */
function readerOf(user: AuthenticatedUser | undefined): BrainScope {
  if (!user) throw new ContractError(401, { error: 'Not signed in.' });
  if (!user.workspaceId) throw new ContractError(403, { error: 'The second brain needs a workspace.' });
  return { workspaceId: user.workspaceId, readerId: user.id };
}

/** POST /brain/search */
export const brainSearch = controller(api.brain.search, async ({ body, user }) => {
  return (await searchBrain(readerOf(user), body)) as Answer<'search'>;
});

/** GET /brain/page?slug= */
export const brainPage = controller(api.brain.page, async ({ query, user }) => {
  const found = await getBrainPage(readerOf(user), query.slug);
  if (!found) throw new ContractError(404, { error: `No page "${query.slug}" in your second brain.` });
  return found as Answer<'page'>;
});

/** GET /brain/source?sourceId=&from=&to= */
export const brainSource = controller(api.brain.source, async ({ query, user }) => {
  const found = await readBrainSource(readerOf(user), query.sourceId, { from: query.from, to: query.to });
  if (!found) throw new ContractError(404, { error: `No source "${query.sourceId}" in your second brain.` });
  return found as Answer<'source'>;
});

/** GET /brain/folders */
export const brainFolders = controller(api.brain.folders, async ({ user }) =>
  ({ folders: await listBrainFolders(readerOf(user)) }) as Answer<'folders'>,
);

/** GET /brain/stats */
export const brainStatsController = controller(api.brain.stats, async ({ user }) =>
  brainStats(readerOf(user)),
);
