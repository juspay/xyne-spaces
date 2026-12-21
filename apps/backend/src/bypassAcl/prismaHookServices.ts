import type { Prisma } from '@prisma/client';
import type { Db } from '@/database/db';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { isWorkspaceScopedModel } from '@/database/tenant/acl-extension';
import { inWorkspace, type TableName } from './base';

// Lookups and writes made by the Prisma hooks themselves: the $use middlewares in
// database/middleware/ and the audit extension (database/audit-extension.ts).
//
// Those hooks run BEFORE the ACL extension, so the `where` they see is the caller's own, unscoped
// one. Every query they make goes through the ACL-scoped client (`db`, handed in by the hook) with
// the caller's workspace scope: the whole workspace, never narrower than the rows the caller's write
// can reach (so bookkeeping never misses one), never past it. Under `system` the scope is left as
// it is (unscoped, on purpose); with no context the ACL refuses, as it refuses the write itself.
//
// `db` is a parameter rather than an import: these run from inside database/client.ts's own setup,
// before the exported client exists.

/** Workspace scope for a table with a workspaceId; a table with none keeps the caller's own context. */
function hookScoped<T>(model: TableName, reason: string, fn: () => Promise<T>): Promise<T> {
  if (!isWorkspaceScopedModel(model)) return fn();
  return inWorkspace([model], reason, currentWorkspaceScope(), fn);
}

type Delegate = {
  findUnique(args: { where: unknown }): Promise<unknown>;
  findMany(args: { where: unknown }): Promise<unknown[]>;
};

/** The client's delegate for `model` ('StageTransition' → db.stageTransition), or undefined. */
function delegateOf(db: Db, model: string): Delegate | undefined {
  const name = model.charAt(0).toLowerCase() + model.slice(1);
  return (db as unknown as Record<string, Delegate | undefined>)[name];
}

// ─── database/middleware/messageMetadataSync.ts ─────────────────────────────────

/** The ids of the messages an updateMany is about to touch (its `where` may stop matching after it). */
export async function findMessageIdsForMetadataSync(db: Db, where: Prisma.MessageWhereInput | undefined): Promise<string[]> {
  const messages = await hookScoped('Message', 'message metadata sync: ids an updateMany is about to touch', async () =>
    await db.message.findMany({ where, select: { messageId: true } }),
  );
  return messages.map(message => message.messageId);
}

/** The initial and parent message ids a conversation points at. */
export function findConversationMessageRefsForMetadataSync(db: Db, conversationId: string) {
  return hookScoped('Conversation', 'message metadata sync: the conversation a write points at', async () =>
    await db.conversation.findUnique({
      where: { conversationId },
      select: { initialMessageId: true, parentMessageId: true },
    }),
  );
}

/** The conversations that use any of these messages as their initial or parent message. */
export function findConversationsReferencingMessagesForMetadataSync(db: Db, messageIds: string[]) {
  return hookScoped('Conversation', 'message metadata sync: conversations that reference the written messages', async () =>
    await db.conversation.findMany({
      where: {
        OR: [
          { initialMessageId: { in: messageIds } },
          { parentMessageId: { in: messageIds } },
        ],
      },
      select: { conversationId: true, initialMessageId: true, parentMessageId: true },
    }),
  );
}

// ─── database/middleware/ticketActivityChannelSync.ts ───────────────────────────

/** Ticket id → its channelId, to denormalize onto ticket activities. */
export async function findTicketChannelIdsForActivitySync(db: Db, ticketIds: string[]): Promise<Map<string, string | null>> {
  const tickets = await hookScoped('Ticket', 'ticket activity channel sync: denormalize the ticket\'s channelId onto its activity', async () =>
    await db.ticket.findMany({
      where: { id: { in: ticketIds } },
      select: { id: true, channelId: true },
    }),
  );
  return new Map(tickets.map(ticket => [ticket.id, ticket.channelId]));
}

// ─── database/middleware/ticketCreatedActivity.ts ───────────────────────────────

/** The TICKET_CREATED activity recorded after a ticket is created. */
export function createTicketCreatedActivity(db: Db, data: Prisma.TicketActivityUncheckedCreateInput) {
  return hookScoped('TicketActivity', 'ticket created activity: record TICKET_CREATED for the new ticket', async () =>
    await db.ticketActivity.create({ data }),
  );
}

// ─── database/middleware/userSessionLogging.ts ──────────────────────────────────

/** The email of a session's user, for the session debug log. */
export async function findUserEmailForSessionLog(db: Db, userId: string): Promise<string | null> {
  const user = await hookScoped('User', 'user session logging: email of the session\'s user for the debug log', async () =>
    await db.user.findUnique({ where: { id: userId }, select: { email: true } }),
  );
  return user?.email ?? null;
}

// ─── database/audit-extension.ts ────────────────────────────────────────────────

/** The row an update/upsert is about to change, for the audit diff. Null when the model has no delegate. */
export function findAuditBeforeRow(db: Db, model: string, where: unknown): Promise<unknown> {
  const delegate = delegateOf(db, model);
  if (!delegate) return Promise.resolve(null);
  return hookScoped(model as TableName, 'audit: before-state of an update', async () => await delegate.findUnique({ where }));
}

/** The rows an updateMany/deleteMany is about to change, for the audit diff. */
export function findAuditBeforeRows(db: Db, model: string, where: unknown): Promise<unknown[]> {
  const delegate = delegateOf(db, model);
  if (!delegate) return Promise.resolve([]);
  return hookScoped(model as TableName, 'audit: before-state of a bulk write', async () => await delegate.findMany({ where }));
}

/** Rows of `model` by id, to put names into an audit diff. */
export function findAuditRowsByIds(db: Db, model: string, ids: string[]): Promise<unknown[]> {
  const delegate = delegateOf(db, model);
  if (!delegate || ids.length === 0) return Promise.resolve([]);
  return hookScoped(model as TableName, 'audit: rows named in a diff', async () => await delegate.findMany({ where: { id: { in: ids } } }));
}

/** The board/stage contexts the given forms are attached to. */
export function findAuditFormContextMappings(db: Db, formIds: string[]) {
  return hookScoped('FormContextMapping', 'audit: boards a form is attached to', async () =>
    await db.formContextMapping.findMany({ where: { formId: { in: formIds } } }),
  );
}

/** Which of these channels have a desk (email channel) preference. */
export function findAuditDeskChannelPreferences(db: Db, channelIds: string[]) {
  return hookScoped('EmailChannelPreference', 'audit: which channels are desk channels', async () =>
    await db.emailChannelPreference.findMany({ where: { channelId: { in: channelIds } }, select: { channelId: true } }),
  );
}

/** One audit log row with its changes. */
export function createAuditLogEntry(db: Db, data: Prisma.AuditLogUncheckedCreateInput) {
  return hookScoped('AuditLog', 'audit: write the audit row', async () => await db.auditLog.create({ data }));
}
