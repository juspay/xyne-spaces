import type { Prisma } from '@prisma/client';
import type { Builder, DocFields, IndexJob } from '@xyne/orchestrator';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { messageSchema, ticketSchema, VespaDocType } from '@/vespa/src/types';
import { readThreadPeople, type MessageRow } from './fetchMessage';
import { readFirstMessage, TICKET_THREAD_FIELDS, type TicketThreadRow } from './fetchTicket';
import { orchestratorWrites } from './orchestratorClient';

/** Thread message documents updated per Vespa batch. */
const PAGE_SIZE = 1000;

/** The job that brings a thread's message documents, and its ticket's, up to date with the thread. */
export const THREAD_SCHEMA = 'thread';

type ThreadPeople = Awaited<ReturnType<typeof readThreadPeople>>;
type ThreadUpdate = { docId: string; workspaceId: string; fields: Record<string, unknown> };

/**
 * After a message is written, sync its thread. One sync job waits per thread (dedupeKey), so a burst of messages in a
 * long thread rewrites its documents once, not once per message. On the backfill queue, as mapMessage does with
 * VESPA_BACKFILL_WORKER_FANOUT_LAST_MESSAGE_ONLY, only the thread's newest message asks for it.
 */
export async function messageFollowUps(job: IndexJob, row: DocFields): Promise<IndexJob[]> {
  const { message } = row as MessageRow;
  const onlyLatestFansOut = job.backfill && config.vespa.backfillWorkerFanoutLastMessageOnly;
  if (onlyLatestFansOut && !(await isLatestInThread(message))) {
    return [];
  }

  const sync: IndexJob = {
    schema: THREAD_SCHEMA,
    jobType: 'update',
    docId: message.conversationId,
    workspaceId: message.workspaceId,
    priority: job.priority,
    dedupeKey: `${THREAD_SCHEMA}:${message.conversationId}`,
  };
  if (job.backfill) {
    sync.backfill = true;
  }
  return [sync];
}

async function isLatestInThread(message: MessageRow['message']): Promise<boolean> {
  const latest = await db.message.findFirst({
    where: { conversationId: message.conversationId },
    orderBy: [{ createdAt: 'desc' }, { messageId: 'desc' }],
    select: { messageId: true },
  });
  if (!latest) {
    return true;
  }
  return latest.messageId === message.messageId;
}

/**
 * Writes the thread's people and reply count to every message document in it, and the thread fields of its ticket if
 * it has one: what mapAndUpdatePreviousMessagesMentions and updateTicketThreadFields do today, read once per sync.
 * Every write is an idempotent assign, so a retry repeats the whole sync safely. It only reads rows: the ticket's
 * fields hold the thread's first message, so `build` (the orchestrator, when ORCHESTRATOR_URL is set) makes them, as it
 * does whole tickets.
 */
export async function syncThread(job: IndexJob, build: Builder): Promise<void> {
  const conversationId = job.docId;
  const [people, conversation] = await Promise.all([
    readThreadPeople(conversationId),
    db.conversation.findUnique({ where: { conversationId }, select: { replyCount: true } }),
  ]);
  const replyCount = conversation?.replyCount || 0;
  const threadFields = { ...people, replyCount };

  let cursor: string | undefined;
  for (;;) {
    const page = await readMessagePage(conversationId, cursor);
    if (page.length === 0) {
      break;
    }
    const updates = page.map(message => messageThreadUpdate(message, threadFields));
    await writeMessages(updates);
    cursor = page[page.length - 1]!.messageId;
  }

  await syncTicket(job, people, replyCount, build);
}

/** The thread's next PAGE_SIZE messages after `cursor`, in id order. */
function readMessagePage(conversationId: string, cursor: string | undefined) {
  const query: Prisma.MessageFindManyArgs = {
    where: { conversationId, isDeleted: false },
    select: { messageId: true, workspaceId: true },
    orderBy: { messageId: 'asc' },
    take: PAGE_SIZE,
  };
  if (cursor) {
    query.cursor = { messageId: cursor };
    query.skip = 1;
  }
  return db.message.findMany(query);
}

function messageThreadUpdate(message: { messageId: string; workspaceId: string }, threadFields: Record<string, unknown>): ThreadUpdate {
  return {
    docId: message.messageId,
    workspaceId: message.workspaceId,
    fields: { docType: VespaDocType.MESSAGE, docId: message.messageId, ...threadFields },
  };
}

async function syncTicket(threadJob: IndexJob, people: ThreadPeople, replyCount: number, build: Builder): Promise<void> {
  const conversationId = threadJob.docId;
  const ticket = await db.ticket.findFirst({ where: { conversationId }, select: { id: true, workspaceId: true } });
  if (!ticket) {
    return;
  }

  const row: TicketThreadRow = {
    threadOnly: true,
    ticket,
    conversation: { replyCount },
    ...people,
    firstMessage: await readFirstMessage(conversationId),
  };
  const job: IndexJob = {
    schema: ticketSchema,
    jobType: 'update',
    docId: ticket.id,
    workspaceId: ticket.workspaceId,
    fields: [...TICKET_THREAD_FIELDS],
    priority: threadJob.priority,
  };
  await build(job, row);
}

async function writeMessages(updates: ThreadUpdate[]): Promise<void> {
  const results = await orchestratorWrites.update(updates, messageSchema);
  const failed = results.filter(result => !result.success).length;
  // Thrown so the job retries: today's fan-out only logged these, leaving the documents stale.
  if (failed > 0) {
    throw new Error(`thread sync: ${failed}/${results.length} ${messageSchema} updates failed`);
  }
}
