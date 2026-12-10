import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { controller } from '@/framework/api';

// ─── Projects for Claw (/projects/claw/...) ────────────────────────────────────
// Read through the caller's ACL (clawReader). Nothing sealed is read, so the answers are not encrypted.

/** GET /projects/claw: the caller's projects, `search` matching the name or the code. */
export const clawListProjects = controller(api.projects.claw.list, async ({ query, user }) => {
  const reader = clawReader(user);
  const search = query.search
    ? { OR: [{ name: { contains: query.search, mode: 'insensitive' as const } }, { code: { contains: query.search, mode: 'insensitive' as const } }] }
    : {};
  const projects = await reader.db.project.findMany({
    where: await reader.scope('project', search),
    orderBy: [query.orderBy === 'createdAt' ? { createdAt: 'desc' } : { updatedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    take: query.limit,
    skip: query.offset,
    select: { id: true, name: true, code: true, description: true, createdAt: true, updatedAt: true },
  });
  return { projects };
});

/** Channels a project's team is gathered from, at most. */
const PROJECT_CHANNELS_MAX = 1000;

/** People a project's team lists, at most. */
const PROJECT_MEMBERS_MAX = 500;

/** GET /projects/claw/:projectId/members: the people in the project's channels, by name. */
export const clawProjectMembers = controller(api.projects.claw.members, async ({ params, user }) => {
  const reader = clawReader(user);
  const channels = await reader.db.channel.findMany({
    where: await reader.scope('channel', { projectId: params.projectId }),
    select: { id: true },
    take: PROJECT_CHANNELS_MAX,
  });
  if (channels.length === 0) return { channelCount: 0, members: [], truncated: false };
  // groupBy, not distinct: Prisma's distinct dedupes in memory after reading every row.
  const participants = await reader.db.channelParticipant.groupBy({
    by: ['userId'],
    where: await reader.scope('channelParticipant', { channelId: { in: channels.map((channel) => channel.id) } }),
    orderBy: { userId: 'asc' },
    take: PROJECT_MEMBERS_MAX + 1,
  });
  const members = await reader.users(participants.slice(0, PROJECT_MEMBERS_MAX).map((participant) => participant.userId));
  members.sort((a, b) => a.name.localeCompare(b.name));
  return { channelCount: channels.length, members, truncated: participants.length > PROJECT_MEMBERS_MAX };
});
