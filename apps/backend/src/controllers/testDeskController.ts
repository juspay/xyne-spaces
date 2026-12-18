import { Prisma } from '@prisma/client';
import { AttachmentEntityType, TicketReferenceRelation, WorkspaceRole } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { decrypt, encrypt } from '@/services/encryptionService';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

/**
 * Desk fixtures for the xyne-automation Desk suite (api.test.desk), mounted under
 * /api/test/desk/* with the rest of /test: only in tests, or with dev auth in development.
 * Every handler also refuses (403) outside those environments (config.testRoutesEnabled).
 *
 * Mail, Slack messages and setting changes go through the product's own routes against the
 * Desk mock server (a fake Google and Slack). What is left here has no product route:
 * - slackWorkspace stands in for the manual step that stores a workspace's Slack app
 *   credentials, with test values that point at the fake Slack;
 * - ticket and channelTickets read what ingestion wrote, which the app reads through Zero.
 * @security NEVER expose in production.
 */

/** A refusal with the `{ error }` body these fixtures have always answered. */
function refuse(status: number, error: string): ContractError {
  return new ContractError(status, { error });
}

function requireTestRoutesEnabled(): void {
  if (!config.testRoutesEnabled) {
    throw refuse(403, 'Desk test routes are only available in test/dev auth mode');
  }
}

function requireWorkspaceUser(user: AuthenticatedUser | undefined): { workspaceId: string; userId: string } {
  const workspaceId = user?.workspaceId;
  const userId = user?.id;
  if (!workspaceId || !userId) throw refuse(401, 'Authenticated user workspace is required');
  return { workspaceId, userId };
}

async function requireWorkspaceDeskManager(
  user: AuthenticatedUser | undefined
): Promise<{ workspaceId: string; userId: string }> {
  const { workspaceId, userId } = requireWorkspaceUser(user);
  const workspaceUser = await db.user.findFirst({
    where: { id: userId, workspaceId },
    select: { role: true },
  });
  if (workspaceUser?.role !== WorkspaceRole.OWNER && workspaceUser?.role !== WorkspaceRole.ADMIN) {
    throw refuse(403, 'Only workspace owners and admins can configure the test Slack workspace');
  }
  return { workspaceId, userId };
}

async function requireChannelMember(channelId: string, userId: string): Promise<void> {
  const membership = await db.channelParticipant.findUnique({
    where: { channelId_userId: { channelId, userId } },
    select: { id: true },
  });
  if (!membership) throw refuse(403, 'Not a member of this channel');
}

/**
 * Runs an upsert, and once more if it lost a race. A Postgres upsert is not atomic: two
 * scenarios running in parallel that create the same row (a workspace's Slack install) can
 * both insert, and one fails on the unique key (P2002). The second attempt updates the row.
 */
async function upsertRetryingUniqueRace<T>(upsert: () => Promise<T>): Promise<T> {
  try {
    return await upsert();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return upsert();
    throw error;
  }
}

/** Credentials this route wrote carry `mock: true`; it never overwrites any others. */
function isTestSlackCredentials(encryptedCredentials: string | null): boolean {
  if (!encryptedCredentials) return true;
  try {
    return (JSON.parse(decrypt(encryptedCredentials)) as { mock?: unknown }).mock === true;
  } catch {
    return false;
  }
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw refuse(400, `${name} is required`);
  return value.trim();
}

const EXTERNAL_SOURCE_SUMMARY = {
  id: true,
  name: true,
  sourceType: true,
  displayName: true,
  workspaceId: true,
  channelId: true,
  ownerUserId: true,
  isActive: true,
} as const;

const TICKET_SUMMARY = {
  id: true,
  xyneId: true,
  title: true,
  priority: true,
  statusV2: true,
  channelId: true,
  conversationId: true,
} as const;

/**
 * Stores the workspace's Slack app credentials (workspace owners and admins), as an operator
 * does by hand in production. Slack desk channels copy them, and the test signs its Slack
 * events with the same signing secret.
 */
export const slackWorkspace = controller(api.test.desk.slackWorkspace, async ({ body, user }) => {
  requireTestRoutesEnabled();
  const { workspaceId, userId } = await requireWorkspaceDeskManager(user);
  const signingSecret = requiredString(body.signingSecret, 'signingSecret');
  const botOauthToken = requiredString(body.botOauthToken, 'botOauthToken');

  const name = `slack-mock-workspace-${workspaceId}`;
  const existing = await db.externalSource.findUnique({ where: { name }, select: { credentials: true } });
  if (existing && !isTestSlackCredentials(existing.credentials)) {
    throw refuse(409, 'A Slack source with real credentials exists; the test route will not overwrite it.');
  }

  const credentials = encrypt(JSON.stringify({ mock: true, signingSecret, botOauthToken }));
  const externalSource = await upsertRetryingUniqueRace(() =>
    db.externalSource.upsert({
      where: { name },
      create: {
        name,
        sourceType: ExternalSourcePlatform.SLACK,
        displayName: 'Mock Slack Workspace',
        workspaceId,
        // Workspace-level (no channel/owner) like a real Slack install; the
        // slack-desk routes look it up with WORKSPACE_LEVEL.
        ownerUserId: null,
        credentials,
        isActive: true,
      },
      update: { displayName: 'Mock Slack Workspace', ownerUserId: null, credentials, isActive: true },
      select: EXTERNAL_SOURCE_SUMMARY,
    })
  );

  logger.info('[TestDesk] Test Slack workspace configured', {
    workspaceId,
    userId,
    externalSourceId: externalSource.id,
  });
  return { success: true as const, externalSource };
});

/** A Desk ticket with its emails, their attachments and the ticket it was merged into. */
export const ticket = controller(api.test.desk.ticket, async ({ params, user }) => {
  requireTestRoutesEnabled();
  const { workspaceId, userId } = requireWorkspaceUser(user);
  const { conversationId } = params;

  const found = await db.ticket.findFirst({
    where: { conversationId, workspaceId },
    select: { ...TICKET_SUMMARY, description: true, isArchived: true },
  });
  if (!found) throw refuse(404, 'Desk ticket not found');

  await requireChannelMember(found.channelId, userId);

  const emails = await db.email.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      subject: true,
      body: true,
      from: true,
      to: true,
      cc: true,
      bcc: true,
      replyTo: true,
      externalThreadId: true,
      externalMessageId: true,
    },
  });
  const attachments = await db.messageAttachment.findMany({
    where: {
      entityType: AttachmentEntityType.EMAIL,
      entityId: { in: emails.map((email) => email.id) },
    },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      entityId: true,
      originalFilename: true,
      mimetype: true,
      size: true,
    },
  });
  const mergeMapping = await db.ticketReferenceMapping.findFirst({
    where: {
      sourceTicketId: found.id,
      relationType: TicketReferenceRelation.MERGED_INTO,
    },
    select: { targetTicketId: true },
  });

  return {
    success: true as const,
    ticket: {
      ...found,
      mergedIntoTicketId: mergeMapping?.targetTicketId ?? null,
    },
    emails,
    attachments,
  };
});

/** A channel's tickets, oldest first. */
export const channelTickets = controller(api.test.desk.channelTickets, async ({ params, user }) => {
  requireTestRoutesEnabled();
  const { workspaceId, userId } = requireWorkspaceUser(user);
  const { channelId } = params;
  await requireChannelMember(channelId, userId);
  const tickets = await db.ticket.findMany({
    where: { channelId, workspaceId },
    select: { id: true, conversationId: true, title: true },
    orderBy: { createdAt: 'asc' },
  });
  return { tickets };
});

/** The controllers of api.test.desk, in its shape, for the routes file. */
export const testDeskControllers = {
  slackWorkspace,
  ticket,
  channelTickets,
};
