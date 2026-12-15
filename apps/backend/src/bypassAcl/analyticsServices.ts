import { Prisma } from '@prisma/client';
import { AttachmentEntityType } from '@xyne/shared';
import { rawQuery, type RawNumber, type TableName } from './base';
import type { Db, DbTx } from '@/database/db';

type AnalyticsClient = Db | DbTx;

/** An analytics window; null bounds are open. ISO strings, compared as timestamps. */
export type AnalyticsRange = { gte: string | null; lte: string | null };

/**
 * How a time series is bucketed: floor((epoch ms + offsetMs) / sizeMs) * sizeMs. The bucket comes
 * back as that number, and the repository turns it into its date key.
 */
export type AnalyticsBucket = { offsetMs: number; sizeMs: number };

type FilteredMessageQuery = { range: AnalyticsRange; workspaceId: string; excludedChannels: readonly string[] };

/**
 * Bounds on one column as plain comparisons, not `($1 IS NULL OR col >= $1)`: that OR form is
 * non-sargable, so once a pooled connection's prepared statement flips to a generic plan it stops
 * using the (msgType, createdAt) index and scans `messages` regardless of the range.
 */
function bounds(column: Prisma.Sql, range: AnalyticsRange): Prisma.Sql {
  return Prisma.sql`${range.gte ? Prisma.sql`AND ${column} >= ${range.gte}::timestamp` : Prisma.empty}
    ${range.lte ? Prisma.sql`AND ${column} <= ${range.lte}::timestamp` : Prisma.empty}`;
}

function bucketOf(column: Prisma.Sql, bucket: AnalyticsBucket): Prisma.Sql {
  return Prisma.sql`(floor((extract(epoch from ${column}) * 1000 + ${bucket.offsetMs}::bigint) / ${bucket.sizeMs}::bigint) * ${bucket.sizeMs}::bigint)::float8`;
}

/**
 * The user messages analytics counts: USER messages in the window, in the workspace, outside the
 * excluded channels, not imported history (before an external source's own start), and not an
 * email thread's opening message. Workspace predicate written explicitly.
 */
function filteredMessagesFrom({ range, workspaceId, excludedChannels }: FilteredMessageQuery): Prisma.Sql {
  return Prisma.sql`
      FROM "public"."messages_without_content" m
      INNER JOIN "public"."conversations" c ON c."conversationId" = m."conversationId"
      INNER JOIN "public"."channels" ch ON ch."id" = c."channelId"
      WHERE m."msgType" = 'USER'
        ${bounds(Prisma.sql`m."createdAt"`, range)}
        AND ch."workspaceId" = ${workspaceId}
        AND c."channelId" NOT IN (${Prisma.join(excludedChannels)})
        AND NOT EXISTS (
          SELECT 1
          FROM "workflow"."external_sources" es
          WHERE es."channelId" = c."channelId"
            AND m."createdAt" < es."createdAt"
        )
        AND NOT (
          ch."type" = 'EMAIL'
          AND (c."parentMessageId" IS NULL OR m."messageId" = c."initialMessageId")
        )`;
}

const FILTERED_MESSAGE_TABLES: TableName[] = ['Message', 'Conversation', 'Channel', 'ExternalSource'];

/**
 * The only way analytics reaches raw SQL for its numbers: every value of every row must be a
 * number (counts, buckets), or the call throws. Raw SQL here never hands rows of data back.
 */
async function analyticsNumbers<T extends Record<string, number>>(
  client: AnalyticsClient,
  tables: TableName[],
  purpose: string,
  sql: Prisma.Sql,
): Promise<T[]> {
  const rows = await rawQuery(tables, purpose, () => client.$queryRaw<Array<{ [column: string]: RawNumber }>>(sql));
  return rows.map(row => {
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(row)) {
      const n = typeof value === 'bigint' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        throw new Error(`analytics raw SQL returned a non-number in "${key}"`);
      }
      out[key] = n;
    }
    return out as T;
  });
}

export type MessageStats = { messages: number; senders: number; activeChannels: number };

/** Message count, distinct senders and distinct active (DEFAULT-scope) channels over the window. */
export async function filteredMessageStats(client: AnalyticsClient, query: FilteredMessageQuery): Promise<MessageStats> {
  const [row] = await analyticsNumbers<MessageStats>(client, FILTERED_MESSAGE_TABLES,
    'analytics: message counts across a workspace, workspace predicate written explicitly in the SQL',
    Prisma.sql`
      SELECT COUNT(*)::int AS "messages",
             COUNT(DISTINCT NULLIF(m."senderId", ''))::int AS "senders",
             COUNT(DISTINCT c."channelId") FILTER (WHERE ch."scopeType" = 'DEFAULT')::int AS "activeChannels"
      ${filteredMessagesFrom(query)}`);
  return row ?? { messages: 0, senders: 0, activeChannels: 0 };
}

export type MessageBucketStats = MessageStats & {
  bucket: number;
  channelMessages: number;
  dmMessages: number;
  groupDmMessages: number;
  /** messages that carry a sender, the numerator of messages-per-user */
  messagesWithSender: number;
};

/** The same counts per time bucket, plus the per-scope split; only buckets with messages come back. */
export async function filteredMessageStatsByBucket(client: AnalyticsClient, query: FilteredMessageQuery, bucket: AnalyticsBucket): Promise<MessageBucketStats[]> {
  return analyticsNumbers<MessageBucketStats>(client, FILTERED_MESSAGE_TABLES,
    'analytics: message counts per time bucket across a workspace, workspace predicate written explicitly in the SQL',
    Prisma.sql`
      SELECT ${bucketOf(Prisma.sql`m."createdAt"`, bucket)} AS "bucket",
             COUNT(*)::int AS "messages",
             COUNT(*) FILTER (WHERE ch."scopeType" = 'DEFAULT')::int AS "channelMessages",
             COUNT(*) FILTER (WHERE ch."scopeType" = 'DM')::int AS "dmMessages",
             COUNT(*) FILTER (WHERE ch."scopeType" = 'GROUP_DM')::int AS "groupDmMessages",
             COUNT(NULLIF(m."senderId", ''))::int AS "messagesWithSender",
             COUNT(DISTINCT NULLIF(m."senderId", ''))::int AS "senders",
             COUNT(DISTINCT c."channelId") FILTER (WHERE ch."scopeType" = 'DEFAULT')::int AS "activeChannels"
      ${filteredMessagesFrom(query)}
      GROUP BY 1`);
}

/** Chat attachments on the counted messages; bot/system uploads left out. */
function chatAttachmentsFrom(query: FilteredMessageQuery): Prisma.Sql {
  return Prisma.sql`
      FROM "public"."message_attachments" a
      WHERE a."entityType" = ${AttachmentEntityType.CHAT}
        AND a."workspaceId" = ${query.workspaceId}
        AND a."createdBy" NOT IN ('Unified Alerts', 'system')
        AND a."entityId" IN (SELECT m."messageId" ${filteredMessagesFrom(query)})`;
}

const CHAT_ATTACHMENT_TABLES: TableName[] = [...FILTERED_MESSAGE_TABLES, 'MessageAttachment'];

export async function chatAttachmentCount(client: AnalyticsClient, query: FilteredMessageQuery): Promise<number> {
  const [row] = await analyticsNumbers<{ count: number }>(client, CHAT_ATTACHMENT_TABLES,
    'analytics: chat attachment count, workspace predicate written explicitly in the SQL',
    Prisma.sql`SELECT COUNT(*)::int AS "count" ${chatAttachmentsFrom(query)}`);
  return row?.count ?? 0;
}

export async function chatAttachmentCountsByBucket(client: AnalyticsClient, query: FilteredMessageQuery, bucket: AnalyticsBucket): Promise<Array<{ bucket: number; count: number }>> {
  return analyticsNumbers<{ bucket: number; count: number }>(client, CHAT_ATTACHMENT_TABLES,
    'analytics: chat attachment count per time bucket, workspace predicate written explicitly in the SQL',
    Prisma.sql`
      SELECT ${bucketOf(Prisma.sql`a."createdAt"`, bucket)} AS "bucket", COUNT(*)::int AS "count"
      ${chatAttachmentsFrom(query)}
      GROUP BY 1`);
}

/**
 * Every (user, time) of activity in the window: message senders, reactions, file uploads, ticket
 * creates, ticket edits, canvas creates and canvas edits. Reactions and canvases count only real
 * users (userType USER) of the workspace. Every source carries its workspace predicate.
 */
function activitySources(query: FilteredMessageQuery): Prisma.Sql {
  const { range, workspaceId } = query;
  const realUsers = Prisma.sql`(SELECT u."id" FROM "public"."users" u WHERE u."userType" = 'USER' AND u."workspaceId" = ${workspaceId})`;
  return Prisma.sql`
      SELECT m."senderId" AS "userId", m."createdAt" AS "at" ${filteredMessagesFrom(query)}
      UNION ALL
      SELECT r."userId", r."createdAt" FROM "public"."reactions" r
        WHERE r."workspaceId" = ${workspaceId} AND r."userId" IN ${realUsers} ${bounds(Prisma.sql`r."createdAt"`, range)}
      UNION ALL
      SELECT a."createdBy", a."createdAt" FROM "public"."message_attachments" a
        WHERE a."workspaceId" = ${workspaceId} ${bounds(Prisma.sql`a."createdAt"`, range)}
      UNION ALL
      SELECT t."createdBy", t."createdAt" FROM "public"."tickets" t
        WHERE t."workspaceId" = ${workspaceId} ${bounds(Prisma.sql`t."createdAt"`, range)}
      UNION ALL
      SELECT ta."updatedBy", ta."timestamp" FROM "public"."ticket_activities" ta
        INNER JOIN "public"."tickets" tt ON tt."id" = ta."ticketId"
        WHERE tt."workspaceId" = ${workspaceId} AND ta."workspaceId" = ${workspaceId} ${bounds(Prisma.sql`ta."timestamp"`, range)}
      UNION ALL
      SELECT cv."createdBy", cv."createdAt" FROM "public"."canvases" cv
        WHERE cv."workspaceId" = ${workspaceId} AND cv."createdBy" IN ${realUsers} ${bounds(Prisma.sql`cv."createdAt"`, range)}
      UNION ALL
      SELECT cp."userId", cp."updatedAt" FROM "public"."canvas_participants" cp
        WHERE cp."workspaceId" = ${workspaceId} AND cp."userId" IN ${realUsers} ${bounds(Prisma.sql`cp."updatedAt"`, range)}`;
}

const ACTIVITY_TABLES: TableName[] = [
  ...FILTERED_MESSAGE_TABLES,
  'Reaction', 'MessageAttachment', 'Ticket', 'TicketActivity', 'Canvas', 'CanvasParticipant', 'User',
];

/** Distinct active users over the window, across every activity source. */
export async function activeUserCount(client: AnalyticsClient, query: FilteredMessageQuery): Promise<number> {
  const [row] = await analyticsNumbers<{ count: number }>(client, ACTIVITY_TABLES,
    'analytics: active users is a workspace-wide distinct count across activity sources, workspace predicate written explicitly on every source',
    Prisma.sql`
      SELECT COUNT(DISTINCT act."userId")::int AS "count"
      FROM (${activitySources(query)}) act
      WHERE act."userId" IS NOT NULL AND act."userId" <> ''`);
  return row?.count ?? 0;
}

/** Distinct active users per time bucket; only buckets with activity come back. */
export async function activeUserCountsByBucket(client: AnalyticsClient, query: FilteredMessageQuery, bucket: AnalyticsBucket): Promise<Array<{ bucket: number; count: number }>> {
  return analyticsNumbers<{ bucket: number; count: number }>(client, ACTIVITY_TABLES,
    'analytics: active users per time bucket, a workspace-wide distinct count across activity sources, workspace predicate written explicitly on every source',
    Prisma.sql`
      SELECT ${bucketOf(Prisma.sql`act."at"`, bucket)} AS "bucket", COUNT(DISTINCT act."userId")::int AS "count"
      FROM (${activitySources(query)}) act
      WHERE act."userId" IS NOT NULL AND act."userId" <> ''
      GROUP BY 1`);
}
