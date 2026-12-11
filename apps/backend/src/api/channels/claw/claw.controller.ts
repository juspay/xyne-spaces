import type { Prisma } from '@prisma/client';
import { api } from '@xyne/spec';
import { clawReader, readEach } from '@/api/clawReader';
import { controller } from '@/framework/api';

// ─── Channels for Claw (/channels/claw/...): the Spaces MCP tools and claw-auth ──
// The channel and member reads; each model through the caller's ACL (clawReader).

const participantFields = { channelId: true, userId: true, role: true } as const;
type ParticipantRow = { channelId: string; userId: string; role: string };

const labelled = (row: ParticipantRow, labels: Map<string, { name: string; email: string }>) => ({
  channelId: row.channelId,
  userId: row.userId,
  role: row.role,
  name: labels.get(row.userId)?.name ?? null,
  email: labels.get(row.userId)?.email ?? null,
});

/** GET /channels/claw: one page of the channels the caller can see. */
export const clawListChannels = controller(api.channels.claw.list, async ({ query, user }) => {
  const reader = clawReader(user);
  const filters: Prisma.ChannelWhereInput[] = [];
  if (query.ids) filters.push({ id: { in: query.ids } });
  if (query.idPrefix) filters.push({ id: { startsWith: query.idPrefix } });
  if (query.name) filters.push({ name: { contains: query.name, mode: 'insensitive' } });
  if (query.description) filters.push({ description: { contains: query.description, mode: 'insensitive' } });
  if (query.visibility) filters.push({ visibility: query.visibility });
  if (query.scopeType) filters.push({ scopeType: { in: query.scopeType } });
  if (query.excludeScopeType) filters.push({ scopeType: { notIn: query.excludeScopeType } });
  if (query.type) filters.push({ type: { in: query.type } });
  if (query.archived !== undefined) filters.push({ isArchived: query.archived });
  // Membership needs no participant ACL here: a channel the caller can see shows them its members.
  if (query.memberUserId) filters.push({ participants: { some: { userId: query.memberUserId } } });
  if (query.memberName) {
    const named = await reader.db.user.findMany({
      where: await reader.scope<Prisma.UserWhereInput>('user', { name: { contains: query.memberName, mode: 'insensitive' } }),
      select: { id: true },
      take: 500,
    });
    if (named.length === 0) return { channels: [], hasMore: false };
    filters.push({ participants: { some: { userId: { in: named.map((u) => u.id) } } } });
  }

  const rows = await reader.db.channel.findMany({
    where: await reader.scope<Prisma.ChannelWhereInput>('channel', { AND: filters }),
    orderBy: [{ [query.orderBy]: query.sortOrder } as Prisma.ChannelOrderByWithRelationInput, { id: 'asc' }],
    skip: query.offset,
    take: query.limit + 1,
    select: {
      id: true,
      name: true,
      description: true,
      type: true,
      scopeType: true,
      visibility: true,
      isArchived: true,
      createdBy: true,
      createdAt: true,
      updatedAt: true,
      lastActivityAt: true,
    },
  });
  if (rows.length === 0) return { channels: [], hasMore: false };
  const page = rows.slice(0, query.limit);
  const ids = page.map((c) => c.id);

  // The ACLs once: the per-channel reads below reuse them.
  const participantWhere = await reader.scope<Prisma.ChannelParticipantWhereInput>('channelParticipant', {});
  const conversationWhere = query.latestConversation
    ? await reader.scope<Prisma.ConversationWhereInput>('conversation', {})
    : undefined;
  const [counts, memberRows, latest] = await Promise.all([
    reader.db.channelParticipant.groupBy({
      by: ['channelId'],
      where: { AND: [participantWhere, { channelId: { in: ids } }] },
      _count: { _all: true },
    }),
    query.members > 0
      ? readEach(ids, (channelId) =>
          reader.db.channelParticipant.findMany({
            where: { AND: [participantWhere, { channelId }] },
            orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
            skip: query.membersOffset,
            take: query.members,
            select: participantFields,
          }),
        )
      : undefined,
    conversationWhere
      ? readEach(ids, (channelId) =>
          reader.db.conversation.findFirst({
            where: { AND: [conversationWhere, { channelId }] },
            orderBy: { lastActivityAt: 'desc' },
            select: { conversationId: true },
          }),
        )
      : undefined,
  ]);
  const countOf = new Map(counts.map((g) => [g.channelId, g._count._all]));
  const users = await reader.users([...page.map((c) => c.createdBy), ...(memberRows?.flat().map((m) => m.userId) ?? [])]);
  const labels = new Map(users.map((u) => [u.id, { name: u.name, email: u.email }]));

  return {
    channels: page.map((c, i) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      type: c.type,
      scopeType: c.scopeType,
      visibility: c.visibility,
      isArchived: c.isArchived,
      createdBy: c.createdBy,
      creator: labels.get(c.createdBy) ?? null,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      lastActivityAt: c.lastActivityAt.toISOString(),
      memberCount: countOf.get(c.id) ?? 0,
      ...(memberRows ? { members: (memberRows[i] ?? []).map((m) => labelled(m, labels)) } : {}),
      ...(latest ? { latestConversationId: latest[i]?.conversationId ?? null } : {}),
    })),
    hasMore: rows.length > query.limit,
  };
});

/** GET /channels/claw/info?ids=: the labels of the given channels the caller can see. */
export const clawChannelInfo = controller(api.channels.claw.info, async ({ query, user }) => {
  const reader = clawReader(user);
  const channels = await reader.db.channel.findMany({
    where: await reader.scope<Prisma.ChannelWhereInput>('channel', { id: { in: query.ids } }),
    select: { id: true, name: true, scopeType: true, type: true, visibility: true },
  });
  return { channels };
});
