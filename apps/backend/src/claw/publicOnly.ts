/**
 * Public-only reads: what a Claw agent may read for a person whose own access its run doesn't have.
 *
 * claw-auth asks for a public-only agent token (claw/agentApps.ts) and Spaces signs that into it, so
 * its holder can't widen it. authenticateApp then:
 *   - serves only PUBLIC_ONLY_ROUTES, whose reads all go through clawReader;
 *   - reads as PUBLIC_READER_ID, who is in no channel and owns nothing, never as the agent's bot;
 *     for a guest, as that guest, who may read only the public channels they were given.
 * clawReader adds publicRows on top of each table's own access rule.
 */
import type { Prisma } from '@prisma/client';
import { ChannelScopeType, ChannelVisibility } from '@xyne/shared';
import { api } from '@xyne/spec';

/** Not a real user: no row holds this id, so a rule that looks for the caller's own rows finds none. */
export const PUBLIC_READER_ID = 'claw-public-reader';

export const isPublicReader = (user: { publicOnly?: true } | undefined): boolean => user?.publicOnly === true;

/** Every route a public-only token is good for. */
export const PUBLIC_ONLY_ROUTES: ReadonlySet<unknown> = new Set<unknown>([
  api.messages.claw.list,
  api.messages.claw.count,
  api.messages.claw.get,
  api.channels.claw.list,
  api.channels.claw.info,
  api.conversations.claw.meta,
  api.conversations.claw.list,
  api.tickets.claw.list,
  api.tickets.claw.refs,
  api.tickets.claw.get,
  api.vespaSearch.claw.areaSearch,
  // The transit proxy's token check, before it relays a call to one of the routes above.
  api.internal.transitProxy.verifyToken,
]);

/** A DM is never public, whatever its visibility says. */
const publicChannel = {
  visibility: ChannelVisibility.PUBLIC,
  scopeType: { notIn: [ChannelScopeType.DM, ChannelScopeType.GROUP_DM] },
} satisfies Prisma.ChannelWhereInput;

/** Each table the routes above read, and its public rows. Any other table is refused. */
const PUBLIC_ROWS: Partial<Record<Uncapitalize<Prisma.ModelName>, object>> = {
  channel: publicChannel,
  channelParticipant: { channel: publicChannel } satisfies Prisma.ChannelParticipantWhereInput,
  conversation: { channel: publicChannel } satisfies Prisma.ConversationWhereInput,
  message: { visibleTo: null, conversation: { channel: publicChannel } } satisfies Prisma.MessageWhereInput,
  ticket: { channel: publicChannel } satisfies Prisma.TicketWhereInput,
  ticketTag: { ticket: { channel: publicChannel } } satisfies Prisma.TicketTagWhereInput,
  // The names and labels on those rows, which every member of the workspace can read.
  user: {},
  board: {},
  project: {},
  globalField: {},
  formFields: {},
  // Read only for tickets already found through `ticket`.
  formEntityValues: {},
};

/** The public rows of `model`; undefined when a public-only read may not use that table. */
export const publicRows = (model: Uncapitalize<Prisma.ModelName>): object | undefined => PUBLIC_ROWS[model];
