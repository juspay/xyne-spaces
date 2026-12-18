import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import {
  AttachmentEntityType,
  EmailMergeMode,
  EmailType,
  TicketReferenceRelation,
  TicketPriority,
  TicketStatusV2,
  WorkspaceRole,
} from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { encrypt } from '@/services/encryptionService';
import { emailService } from '@/services/emailService';
import { mockDeskMailService, type SentMailFilter } from '@/services/mockDeskMailService';
import { externalSourceCore } from '@/integrations/core/core';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import {
  googleAdapter,
  type GooglePubSubData,
  type ParsedEmailData,
} from '@/integrations/adapters/google';
import { ChannelExternalSourceResolver } from '@/services/channelExternalSourceResolver';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import {
  buildMockDeskCredentials as buildMockDeskCredentialsPayload,
  MOCK_SLACK_BOT_OAUTH_TOKEN,
  parseMockDeskCredentials,
} from '@/utils/mockDeskCredentials';

/**
 * Mock Desk fixtures for the xyne-automation Desk suite (api.test.desk), mounted under
 * /api/test/desk/* with the rest of /test: only in tests, or with dev auth in development.
 * Every handler also refuses (403) outside those environments (config.testRoutesEnabled).
 * @security NEVER expose in production.
 */

const channelExternalSourceResolver = new ChannelExternalSourceResolver();
// Intentionally permissive for automation fixtures; provider-grade RFC validation
// is covered by the real Gmail/Microsoft integrations. Deliberately NOT a regex:
// the previous /^[^\s@]+@[^\s@]+\.[^\s@]+$/ backtracks polynomially (CodeQL
// js/polynomial-redos) and is evaluated over ~20 caller-supplied fields per
// request, on most routes before any rate limiting.
const MAX_EMAIL_LENGTH = 254;
const INCOMING_EMAIL_LIMIT = config.mockDeskIncomingEmailLimit;
const INCOMING_EMAIL_WINDOW_MS = 60_000;
// Mock-only, process-local rate limiting. This is best-effort protection for
// local/CI fixtures, not a production-grade distributed throttling mechanism.
const incomingEmailTimestampsByChannel = new Map<string, number[]>();

/** A refusal with the `{ error }` body these fixtures have always answered. */
function refuse(status: number, error: string, extra: Record<string, unknown> = {}): ContractError {
  return new ContractError(status, { error, ...extra });
}

function requireMockDeskEnabled(): void {
  if (!config.testRoutesEnabled) {
    throw refuse(403, 'Desk test mail routes are only available in test/dev auth mode');
  }
}

/** An Error that carries the HTTP `status` to answer with (the mock mail service's validation errors). */
function hasHttpStatus(error: unknown): error is Error & { status: number } {
  return error instanceof Error && 'status' in error && typeof error.status === 'number';
}

/** The mock mail service throws validation errors carrying an HTTP `status`: answer with it. */
function withMockMailStatus<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (hasHttpStatus(error)) throw refuse(error.status, error.message);
    throw error;
  }
}

/**
 * Runs an upsert, and once more if it lost a race. A Postgres upsert is not atomic: two
 * scenarios running in parallel that create the same row (a workspace's shared mailbox or
 * Slack install) can both insert, and one fails on the unique key (P2002). The second
 * attempt finds the row and updates it.
 */
async function upsertRetryingUniqueRace<T>(upsert: () => Promise<T>): Promise<T> {
  try {
    return await upsert();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return upsert();
    throw error;
  }
}

function requireWorkspaceUser(
  user: AuthenticatedUser | undefined,
  message = 'Authenticated user workspace is required'
): { workspaceId: string; userId: string } {
  const workspaceId = user?.workspaceId;
  const userId = user?.id;
  if (!workspaceId || !userId) throw refuse(401, message);
  return { workspaceId, userId };
}

function getStringQueryParam(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function getSentMailFilterFromQuery(query: { channelId?: unknown; conversationId?: unknown }): SentMailFilter {
  return {
    channelId: getStringQueryParam(query.channelId),
    conversationId: getStringQueryParam(query.conversationId),
  };
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function canManageWorkspaceDesk(role: string | undefined): boolean {
  return role === WorkspaceRole.OWNER || role === WorkspaceRole.ADMIN;
}

// Linear-time structural check: length cap, no whitespace, exactly one '@',
// non-empty local part, and a domain with an interior dot. No backtracking, so
// untrusted input cannot be shaped to burn CPU here.
function isValidEmail(email: string): boolean {
  const candidate = email.trim();
  if (!candidate || candidate.length > MAX_EMAIL_LENGTH) return false;
  if (/\s/.test(candidate)) return false;

  const atIndex = candidate.indexOf('@');
  if (atIndex <= 0 || atIndex !== candidate.lastIndexOf('@')) return false;

  const domain = candidate.slice(atIndex + 1);
  const dotIndex = domain.indexOf('.');
  return dotIndex > 0 && dotIndex < domain.length - 1;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** A path param holding an email, as the suite sends it (URI-encoded). */
function emailFromParam(value: string): string {
  return normalizeEmail(decodeURIComponent(value));
}

type MockDeskChannelSourceType =
  | ExternalSourcePlatform.GOOGLE
  | ExternalSourcePlatform.MICROSOFT
  | ExternalSourcePlatform.SLACK_DESK;

function getMockDeskChannelSourceType(value: unknown): MockDeskChannelSourceType {
  if (value === ExternalSourcePlatform.MICROSOFT) return ExternalSourcePlatform.MICROSOFT;
  if (value === ExternalSourcePlatform.SLACK_DESK) return ExternalSourcePlatform.SLACK_DESK;
  return ExternalSourcePlatform.GOOGLE;
}

function getOptionalDateOrNow(value: unknown): Date {
  if (typeof value !== 'string') return new Date();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function getValidEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const email = normalizeEmail(value);
  return isValidEmail(email) ? email : undefined;
}

function getOptionalEmailOrDefault(value: unknown, defaultEmail: string): string | undefined {
  if (typeof value === 'undefined' || value === null || value === '') return defaultEmail;
  return getValidEmail(value);
}

function assertValidEmail(email: string, label: string): void {
  if (!isValidEmail(email)) throw refuse(400, `Invalid ${label} email format`);
}

function assertValidEmails(emails: string[], label: string): void {
  const invalidEmail = emails.find((email) => !isValidEmail(email));
  if (invalidEmail) throw refuse(400, `Invalid ${label} email format`, { email: invalidEmail });
}

function buildMockDeskCredentials(payload: Record<string, unknown>): string {
  return encrypt(JSON.stringify(buildMockDeskCredentialsPayload(payload)));
}

function hasMockDeskCredentials(encryptedCredentials: string | null | undefined): boolean {
  return parseMockDeskCredentials(encryptedCredentials).isMock;
}

function rejectNonMockSourceOverwrite(source: { id: string; credentials: string | null } | null): void {
  if (!source || hasMockDeskCredentials(source.credentials)) return;
  throw refuse(
    409,
    'Existing non-mock Desk source found. Mock Desk test routes will not overwrite real provider credentials.'
  );
}

function recordIncomingEmailOrReject(channelId: string): void {
  const now = Date.now();
  const recentTimestamps = (incomingEmailTimestampsByChannel.get(channelId) ?? []).filter(
    (timestamp) => now - timestamp < INCOMING_EMAIL_WINDOW_MS
  );
  if (recentTimestamps.length >= INCOMING_EMAIL_LIMIT) {
    throw refuse(429, `Mock incoming email limit (${INCOMING_EMAIL_LIMIT}/minute) exceeded for channel`);
  }

  recentTimestamps.push(now);
  incomingEmailTimestampsByChannel.set(channelId, recentTimestamps.slice(-INCOMING_EMAIL_LIMIT));
}

function resetIncomingEmailRateLimit(): void {
  incomingEmailTimestampsByChannel.clear();
}

async function getCurrentWorkspaceUser(userId: string, workspaceId: string) {
  return db.user.findFirst({
    where: { id: userId, workspaceId },
    select: { id: true, role: true },
  });
}

async function requireWorkspaceDeskManager(
  user: AuthenticatedUser | undefined
): Promise<{ workspaceId: string; userId: string }> {
  const { workspaceId, userId } = requireWorkspaceUser(user);
  const workspaceUser = await getCurrentWorkspaceUser(userId, workspaceId);
  if (!canManageWorkspaceDesk(workspaceUser?.role)) {
    throw refuse(403, 'Only workspace owners and admins can manage mock Desk mail state');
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

/** Owners and admins manage any channel's mock source; anyone else only a channel they are in. */
async function requireChannelSourceManager(
  channelId: string,
  userId: string,
  workspaceId: string
): Promise<{ canManageWorkspaceSource: boolean }> {
  const requestingUser = await getCurrentWorkspaceUser(userId, workspaceId);
  const canManageWorkspaceSource = canManageWorkspaceDesk(requestingUser?.role);
  const membership = await db.channelParticipant.findUnique({
    where: { channelId_userId: { channelId, userId } },
    select: { id: true },
  });
  if (!canManageWorkspaceSource && !membership) throw refuse(403, 'Not a member of this channel');
  return { canManageWorkspaceSource };
}

async function requireFirstBoardId(projectId: string, purpose: string): Promise<string> {
  const firstBoard = await db.board.findFirst({
    where: { projectId },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!firstBoard) throw refuse(409, `Project has no boards configured - ${purpose}`);
  return firstBoard.id;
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

type ExternalSourceSummary = {
  id: string;
  name: string;
  sourceType: string;
  displayName: string;
  workspaceId: string;
  channelId: string | null;
  ownerUserId: string | null;
  isActive: boolean;
};

/** A source as the fixtures answer it: never its (mock) credentials. */
function summarizeExternalSource(source: ExternalSourceSummary): ExternalSourceSummary {
  return {
    id: source.id,
    name: source.name,
    sourceType: source.sourceType,
    displayName: source.displayName,
    workspaceId: source.workspaceId,
    channelId: source.channelId,
    ownerUserId: source.ownerUserId,
    isActive: source.isActive,
  };
}

interface MockAttachmentInput {
  filename: string;
  mimetype?: string;
  size?: number;
}

/** Attachment after asMockAttachments has filled in mimetype/size defaults. */
type MockAttachment = Required<MockAttachmentInput>;

function isMockAttachmentInput(value: unknown): value is MockAttachmentInput {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<Record<keyof MockAttachmentInput, unknown>>;
  return (
    typeof record.filename === 'string' &&
    (typeof record.mimetype === 'undefined' || typeof record.mimetype === 'string') &&
    (typeof record.size === 'undefined' || typeof record.size === 'number')
  );
}

// Kept local rather than derived from ParsedEmailData: this is untrusted fixture
// input, so optional fields stay `unknown` until normalized in preprocess below.
interface BulkGmailMessage {
  messageId: string;
  threadId: string;
  from: string;
  subject: string;
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  replyTo?: unknown;
  body?: unknown;
  date?: unknown;
}

/**
 * Thrown by the bulk Pub/Sub fixture to simulate a worker crash mid-batch, so
 * the route can answer the way a nacked Pub/Sub push would (retryable 503).
 */
class InjectedPubSubFailure extends Error {}

function isBulkGmailMessage(value: unknown): value is BulkGmailMessage {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.messageId === 'string' &&
    typeof record.threadId === 'string' &&
    typeof record.from === 'string' &&
    typeof record.subject === 'string'
  );
}

function asMockAttachments(value: unknown): MockAttachment[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item) => {
    if (!isMockAttachmentInput(item)) return [];
    const filename = item.filename.trim();
    const mimetype = item.mimetype?.trim() || 'text/plain';
    const size =
      typeof item.size === 'number' && Number.isFinite(item.size)
        ? Math.max(1, Math.trunc(item.size))
        : 128;

    return filename ? [{ filename, mimetype, size }] : [];
  });
}

async function createMockEmailAttachments(params: {
  attachments: MockAttachment[];
  emailId: string;
  conversationId: string;
  userId: string;
  workspaceId: string;
}) {
  if (params.attachments.length === 0) return;

  await db.messageAttachment.createMany({
    data: params.attachments.map((attachment) => ({
      entityType: AttachmentEntityType.EMAIL,
      entityId: params.emailId,
      conversationId: params.conversationId,
      workspaceId: params.workspaceId,
      storageProvider: 'mock-desk',
      originalFilename: attachment.filename,
      mimetype: attachment.mimetype,
      size: attachment.size,
      uploadedByUserId: params.userId,
      createdBy: params.userId,
      // Internal mock-only URL scheme used by automation; it is never dereferenced by providers.
      url: `mock-desk://${params.emailId}/${encodeURIComponent(attachment.filename)}`,
      metadata: {
        mock: true,
        source: 'desk-test-route',
      },
    })),
  });
}

type CreatedConversation = Awaited<ReturnType<typeof emailService.createConversationWithEmail>>;

/** The ids of the ticket createConversationWithEmail made (its transaction result is untyped). */
function isTicketIds(value: unknown): value is { id: string; xyneId: string } {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string' && typeof record.xyneId === 'string';
}

/** What the fixtures answer about a conversation they created: its ids, never its rows. */
function summarizeCreatedConversation(created: CreatedConversation): {
  isDuplicate?: boolean;
  conversationId?: string;
  conversation?: { conversationId: string };
  email?: { id: string };
  ticket?: { id: string; xyneId: string };
} {
  if ('isDuplicate' in created) return { isDuplicate: created.isDuplicate };
  const conversationId: string | undefined = created.conversation?.conversationId;
  const emailId: string | undefined = created.email?.id;
  const ticket: unknown = created.ticket;
  return {
    ...(conversationId && { conversationId, conversation: { conversationId } }),
    ...(emailId && { email: { id: emailId } }),
    ...(isTicketIds(ticket) && { ticket: { id: ticket.id, xyneId: ticket.xyneId } }),
  };
}

const TICKET_SUMMARY = {
  id: true,
  xyneId: true,
  title: true,
  priority: true,
  statusV2: true,
  channelId: true,
  conversationId: true,
} as const;

export const workspaceMailbox = controller(api.test.desk.workspaceMailbox, async ({ body, user }) => {
  requireMockDeskEnabled();
  const { workspaceId, userId } = await requireWorkspaceDeskManager(user);

  const sourceType =
    body.sourceType === ExternalSourcePlatform.MICROSOFT
      ? ExternalSourcePlatform.MICROSOFT
      : ExternalSourcePlatform.GOOGLE;
  const email = getOptionalEmailOrDefault(
    body.email,
    `xynedesk.internal+${workspaceId}@${config.deskMockDefaultEmailDomain}`
  );
  if (!email) throw refuse(400, 'Invalid workspace mailbox email format');
  assertValidEmail(email, 'workspace mailbox');
  const name = `${sourceType}-mock-workspace-${workspaceId}`;
  const existingSource = await db.externalSource.findUnique({
    where: { name },
    select: { id: true, credentials: true },
  });
  rejectNonMockSourceOverwrite(existingSource);

  const externalSource = await upsertRetryingUniqueRace(() =>
    db.externalSource.upsert({
      where: { name },
      create: {
        name,
        sourceType,
        displayName: email,
        workspaceId,
        // Workspace-level sources carry no channel/owner (see WORKSPACE_LEVEL in
        // integrations/core/sourceScope.ts); shared-desk lookups filter on it.
        ownerUserId: null,
        credentials: buildMockDeskCredentials({ email, sourceType }),
        isActive: true,
      },
      update: {
        displayName: email,
        ownerUserId: null,
        credentials: buildMockDeskCredentials({ email, sourceType }),
        isActive: true,
      },
      select: EXTERNAL_SOURCE_SUMMARY,
    })
  );

  logger.info('[TestDesk] Mock workspace Desk mailbox configured', {
    workspaceId,
    userId,
    sourceType,
    externalSourceId: externalSource.id,
  });

  return { success: true as const, externalSource: summarizeExternalSource(externalSource) };
});

export const channelSource = controller(api.test.desk.channelSource, async ({ body, user }) => {
  requireMockDeskEnabled();
  const { workspaceId, userId } = requireWorkspaceUser(user);

  const channelId = asString(body.channelId);
  if (!channelId) throw refuse(400, 'channelId is required');

  const channel = await db.channel.findFirst({
    where: { id: channelId, workspaceId },
    select: { id: true, projectId: true },
  });
  if (!channel) throw refuse(404, 'Desk channel not found in current workspace');

  // Match the authorization used by every other channel-scoped route: the
  // caller must be a workspace desk manager (owner/admin) or a member of the
  // channel. Without this, any workspace user could attach a mock source to a
  // channel they are not part of.
  await requireChannelSourceManager(channelId, userId, workspaceId);

  const boardId = await requireFirstBoardId(channel.projectId, 'cannot create personal Desk mailbox');

  // Persist the real provider sourceType (as the OAuth connect flow does) so
  // ChannelExternalSourceResolver and Pub/Sub delivery resolve this source.
  const sourceType = getMockDeskChannelSourceType(body.sourceType);
  const email = getOptionalEmailOrDefault(
    body.email,
    `mock-personal-${channelId}@${config.deskMockDefaultEmailDomain}`
  );
  if (!email) throw refuse(400, 'Invalid channel mailbox email format');
  assertValidEmail(email, 'channel mailbox');
  // Channel ids are globally unique, so this test source name remains globally
  // unique even though the ExternalSource schema does not include workspaceId
  // in the `name` unique lookup.
  const name = `${sourceType}-mock-channel-${channelId}`;
  const existingSource = await db.externalSource.findUnique({
    where: { name },
    select: { id: true, channelId: true, credentials: true },
  });
  if (existingSource && existingSource.channelId !== channelId) {
    throw refuse(409, 'Mock Desk channel source name collision detected for a different channel');
  }
  rejectNonMockSourceOverwrite(existingSource);

  const credentials = buildMockDeskCredentials({ email, sourceType });
  // The board preference and the source commit together. The two writes don't depend on
  // each other, so the array form is enough: each query goes through the ACL-wrapped db.
  const [, externalSource] = await upsertRetryingUniqueRace(() =>
    db.$transaction([
      // Upsert, not updateMany: a channel with no preference row must still get one
      // pointing at the resolved board, or the source lands on a channel with no board.
      db.emailChannelPreference.upsert({
        where: { channelId },
        create: { channelId, workspaceId, boardId },
        update: { boardId },
      }),
      db.externalSource.upsert({
        where: { name },
        create: {
          name,
          workspaceId,
          sourceType,
          displayName: email,
          channelId,
          ownerUserId: userId,
          credentials,
          isActive: true,
        },
        update: {
          sourceType,
          displayName: email,
          channelId,
          ownerUserId: userId,
          credentials,
          isActive: true,
        },
        select: EXTERNAL_SOURCE_SUMMARY,
      }),
    ])
  );

  logger.info('[TestDesk] Mock channel Desk source configured', {
    workspaceId,
    userId,
    channelId,
    sourceType,
    externalSourceId: externalSource.id,
  });

  return { success: true as const, externalSource: summarizeExternalSource(externalSource) };
});

export const channelSourceDisconnect = controller(
  api.test.desk.channelSourceDisconnect,
  async ({ params, user }) => {
    requireMockDeskEnabled();
    const { workspaceId, userId } = requireWorkspaceUser(user);
    const { channelId } = params;

    const channel = await db.channel.findFirst({
      where: { id: channelId, workspaceId },
      select: { id: true },
    });
    if (!channel) throw refuse(404, 'Desk channel not found in current workspace');

    const { canManageWorkspaceSource } = await requireChannelSourceManager(channelId, userId, workspaceId);

    const activeSources = await db.externalSource.findMany({
      where: { channelId, isActive: true },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, sourceType: true, credentials: true, ownerUserId: true },
    });
    const source = activeSources.find((candidate) => hasMockDeskCredentials(candidate.credentials));
    if (!source) {
      if (activeSources.length > 0) {
        throw refuse(
          409,
          'No active mock Desk source found for this channel. Refusing to modify real provider credentials.'
        );
      }
      throw refuse(404, 'No active mock Desk source found for this channel');
    }
    // Invariant: `source` was picked by `hasMockDeskCredentials` above, so it
    // always carries mock credentials - a rejectNonMockSourceOverwrite guard
    // here could never fire.
    if (!canManageWorkspaceSource && source.ownerUserId !== userId) {
      throw refuse(403, 'Only the source owner can disconnect this Desk source');
    }

    await db.externalSource.update({
      where: { id: source.id },
      data: {
        isActive: false,
        credentials: buildMockDeskCredentials({
          sourceType: source.sourceType,
          disconnected: true,
        }),
      },
    });

    logger.info('[TestDesk] Mock Desk channel source disconnected', {
      workspaceId,
      userId,
      channelId,
      externalSourceId: source.id,
      sourceType: source.sourceType,
    });

    return { success: true as const };
  }
);

// Deterministic test control for the per-channel Desk auto-merge preference.
export const autoMerge = controller(api.test.desk.autoMerge, async ({ params, body, user }) => {
  requireMockDeskEnabled();
  const { workspaceId } = await requireWorkspaceDeskManager(user);
  const { channelId } = params;
  const enabled = body.enabled;
  if (typeof enabled !== 'boolean') throw refuse(400, 'enabled boolean is required');

  const channel = await db.channel.findFirst({
    where: { id: channelId, workspaceId },
    select: { id: true, projectId: true },
  });
  if (!channel) throw refuse(404, 'Desk channel not found in current workspace');

  // Upsert (not update): a channel that never had a Desk source configured has
  // no preference row, and `update` throws Prisma P2025 -> 500. Mirrors the
  // /desk/channel-source sibling, which upserts for the same reason.
  const boardId = await requireFirstBoardId(channel.projectId, 'cannot set the Desk auto-merge preference');
  const emailMergeMode = enabled ? EmailMergeMode.ENABLED : EmailMergeMode.DISABLED;
  const preference = await db.emailChannelPreference.upsert({
    where: { channelId },
    create: { channelId, workspaceId, boardId, emailMergeMode },
    update: { emailMergeMode },
    select: { channelId: true, emailMergeMode: true },
  });
  return { success: true as const, channelId: preference.channelId, emailMergeMode: preference.emailMergeMode };
});

export const slackWorkspace = controller(api.test.desk.slackWorkspace, async ({ user }) => {
  requireMockDeskEnabled();
  // Workspace-wide source: same owner/admin gate as /desk/workspace-mailbox.
  // Without it, any authenticated member could create or re-own the shared
  // mock Slack ExternalSource (the upsert sets ownerUserId).
  const { workspaceId, userId } = await requireWorkspaceDeskManager(user);

  const name = `slack-mock-workspace-${workspaceId}`;
  const existingSource = await db.externalSource.findUnique({
    where: { name },
    select: { id: true, credentials: true },
  });
  rejectNonMockSourceOverwrite(existingSource);

  const credentials = buildMockDeskCredentials({
    signingSecret: 'mock-slack-signing-secret',
    botOauthToken: MOCK_SLACK_BOT_OAUTH_TOKEN,
  });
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
      update: {
        displayName: 'Mock Slack Workspace',
        ownerUserId: null,
        credentials,
        isActive: true,
      },
      select: EXTERNAL_SOURCE_SUMMARY,
    })
  );

  logger.info('[TestDesk] Mock Slack workspace configured', {
    workspaceId,
    userId,
    externalSourceId: externalSource.id,
  });

  return { success: true as const, externalSource: summarizeExternalSource(externalSource) };
});

export const incomingEmail = controller(api.test.desk.incomingEmail, async ({ body: input, user }) => {
  requireMockDeskEnabled();
  const { workspaceId, userId } = requireWorkspaceUser(user);

  const channelId = asString(input.channelId);
  const subject = asString(input.subject);
  const body = asString(input.body);
  const from = getValidEmail(input.from) ?? '';
  const to = asStringArray(input.to).map(normalizeEmail);
  const cc = asStringArray(input.cc).map(normalizeEmail);
  const bcc = asStringArray(input.bcc).map(normalizeEmail);
  const replyTo = asStringArray(input.replyTo).map(normalizeEmail);
  const attachments = asMockAttachments(input.attachments);

  if (!channelId || !subject || !from || to.length === 0) {
    throw refuse(400, 'channelId, subject, from, and at least one to recipient are required');
  }
  assertValidEmail(from, 'from');
  assertValidEmails(to, 'to recipient');
  assertValidEmails(cc, 'cc recipient');
  assertValidEmails(bcc, 'bcc recipient');
  assertValidEmails(replyTo, 'reply-to recipient');

  const channel = await db.channel.findFirst({
    where: { id: channelId, workspaceId },
    select: { id: true },
  });
  if (!channel) throw refuse(404, 'Desk channel not found in current workspace');

  await requireChannelMember(channelId, userId);
  recordIncomingEmailOrReject(channelId);

  const externalThreadId =
    typeof input.threadId === 'string' && input.threadId.trim()
      ? input.threadId.trim()
      : `mock-thread-${crypto.randomUUID()}`;
  const externalMessageId =
    typeof input.messageId === 'string' && input.messageId.trim()
      ? input.messageId.trim()
      : `mock-message-${crypto.randomUUID()}`;
  const receivedAt = getOptionalDateOrNow(input.receivedAt);

  const existingEmail = await db.email.findFirst({
    where: { channelId, externalThreadId },
    orderBy: { createdAt: 'asc' },
    select: { conversationId: true },
  });

  if (existingEmail) {
    const email = await emailService.addEmailToConversation({
      conversationId: existingEmail.conversationId,
      emailSubject: subject,
      emailBody: body,
      emailTo: to,
      emailFrom: from,
      emailCc: cc,
      emailBcc: bcc,
      emailReplyTo: replyTo,
      externalThreadId,
      externalMessageId,
      emailType: EmailType.DEFAULT,
      receivedAt,
    });
    await createMockEmailAttachments({
      attachments,
      emailId: email.email.id,
      conversationId: existingEmail.conversationId,
      userId,
      workspaceId,
    });

    logger.info('[TestDesk] Mock incoming Desk email appended', {
      workspaceId,
      userId,
      channelId,
      conversationId: existingEmail.conversationId,
      emailId: email.email.id,
      attachmentCount: attachments.length,
    });

    return {
      success: true as const,
      mode: 'reply' as const,
      conversationId: existingEmail.conversationId,
      emailId: email.email.id,
      externalThreadId,
      externalMessageId,
    };
  }

  const created = await emailService.createConversationWithEmail({
    channelId,
    userId,
    emailSubject: subject,
    emailBody: body,
    emailTo: to,
    emailFrom: from,
    emailCc: cc,
    emailBcc: bcc,
    emailReplyTo: replyTo,
    externalThreadId,
    externalMessageId,
    receivedAt,
  });
  const summary = summarizeCreatedConversation(created);
  if (!summary.isDuplicate && summary.email && summary.conversationId) {
    await createMockEmailAttachments({
      attachments,
      emailId: summary.email.id,
      conversationId: summary.conversationId,
      userId,
      workspaceId,
    });
  }

  logger.info('[TestDesk] Mock incoming Desk email created', {
    workspaceId,
    userId,
    channelId,
    conversationId: summary.conversationId,
    emailId: summary.email?.id,
    attachmentCount: attachments.length,
  });

  return { success: true as const, mode: 'new' as const, ...summary };
});

export const slackEvent = controller(api.test.desk.slackEvent, async ({ body: input, user }) => {
  requireMockDeskEnabled();
  const { userId } = requireWorkspaceUser(user, 'Authenticated workspace required');
  const channelId = asString(input.channelId);
  const from = getValidEmail(input.from) ?? '';
  const subject = asString(input.subject);
  const body = asString(input.body);
  if (!channelId || !from || !subject) {
    throw refuse(400, 'channelId, from, and subject are required');
  }
  // `to` is one address or a list; each must be a valid email (default: the mock Slack channel).
  const requestedTo = (typeof input.to === 'string' ? [input.to] : asStringArray(input.to))
    .map((email) => email.trim())
    .filter(Boolean);
  const to = requestedTo.length > 0 ? requestedTo : ['slack-channel@slack.example.test'];
  assertValidEmails(to, 'to recipient');
  await requireChannelMember(channelId, userId);

  const created = await emailService.createConversationWithEmail({
    channelId,
    userId,
    emailSubject: subject,
    emailBody: body,
    emailTo: to,
    emailFrom: from,
    externalThreadId: String(input.threadId ?? `mock-slack-thread-${crypto.randomUUID()}`),
    externalMessageId: String(input.messageId ?? `mock-slack-message-${crypto.randomUUID()}`),
    emailType: EmailType.DEFAULT,
  });
  return { success: true as const, ...summarizeCreatedConversation(created) };
});

/**
 * Deterministic Pub/Sub-shaped Gmail bulk fixture. It bypasses Google network
 * calls but executes the real Google transformer, ExternalSourceCore dedupe/
 * DL routing, ticket persistence, and Google postprocessor cursor update.
 */
export const bulkGmail = controller(api.test.desk.bulkGmail, async ({ body, user }) => {
  requireMockDeskEnabled();
  const { workspaceId, userId } = requireWorkspaceUser(user, 'Authenticated workspace required');
  const channelId = asString(body.channelId);
  const historyId = asString(body.historyId);
  const messages: unknown[] = Array.isArray(body.messages) ? body.messages : [];
  // Optional: fail at this message on this delivery only. Messages before it
  // are persisted; the caller redelivers the whole batch to simulate a retry.
  const failAtMessageId = asString(body.failAtMessageId);
  if (!channelId || !/^\d+$/.test(historyId) || messages.length === 0) {
    throw refuse(400, 'channelId, numeric historyId, and messages are required');
  }
  if (messages.length > 1000) {
    throw refuse(400, 'A maximum of 1000 messages may be published per fixture');
  }
  await requireChannelMember(channelId, userId);
  const source = await channelExternalSourceResolver.resolveForChannel(channelId);
  if (!source || source.workspaceId !== workspaceId) {
    throw refuse(404, 'No Google Desk source found for channel');
  }
  // Only ever ingest against a mock source: the resolver can return a real Google source
  // (directly, or through the DL workspace fallback), and this fixture's history ids are fake.
  if (!hasMockDeskCredentials(source.credentials)) {
    throw refuse(
      409,
      'Channel resolves to a non-mock Desk source. Mock Desk test routes will not ingest against real provider credentials.'
    );
  }
  if (!messages.every(isBulkGmailMessage)) {
    throw refuse(400, 'Each message requires messageId, threadId, from, and subject');
  }
  if (failAtMessageId && !messages.some((message) => message.messageId === failAtMessageId)) {
    throw refuse(400, 'failAtMessageId must match a message in the batch');
  }
  // Same per-channel limit as /desk/incoming-email, counted per published batch.
  recordIncomingEmailOrReject(channelId);
  const deterministicAdapter = {
    ...googleAdapter,
    transform: (...[payload, src]: Parameters<typeof googleAdapter.transform>) => {
      const parsedEmail = (payload as { parsedEmail?: Pick<ParsedEmailData, 'messageId'> } | undefined)
        ?.parsedEmail;
      if (failAtMessageId && parsedEmail?.messageId === failAtMessageId) {
        throw new InjectedPubSubFailure(`Injected retryable failure at ${failAtMessageId}`);
      }
      return googleAdapter.transform(payload, src);
    },
    preprocess: async (): Promise<Array<{ pubsubData: GooglePubSubData; parsedEmail: ParsedEmailData }>> =>
      messages.map((message) => ({
        pubsubData: { emailAddress: source.displayName, historyId },
        parsedEmail: {
          messageId: message.messageId,
          threadId: message.threadId,
          subject: message.subject,
          from: message.from,
          to: Array.isArray(message.to) ? message.to : [source.displayName],
          cc: Array.isArray(message.cc) ? message.cc : [],
          bcc: Array.isArray(message.bcc) ? message.bcc : [],
          replyTo: Array.isArray(message.replyTo) ? message.replyTo : [],
          body: typeof message.body === 'string' ? message.body : '',
          date: typeof message.date === 'string' ? message.date : new Date().toISOString(),
        },
      })),
  };
  let results;
  try {
    results = await externalSourceCore.ingest(deterministicAdapter, source.name, { messages }, source);
  } catch (error) {
    if (error instanceof InjectedPubSubFailure) {
      throw new ContractError(503, { success: false, retryable: true, error: error.message });
    }
    throw error;
  }
  return {
    success: true as const,
    published: messages.length,
    processed: results.length,
    created: results.filter((result) => result.action === 'created').length,
    duplicates: results.filter((result) => result.action === 'duplicate').length,
    skipped: results.filter((result) => result.action === 'skipped').length,
    results: results.map((result) => ({ action: result.action })),
  };
});

export const ticket = controller(api.test.desk.ticket, async ({ params, user }) => {
  requireMockDeskEnabled();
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

export const channelTickets = controller(api.test.desk.channelTickets, async ({ params, user }) => {
  requireMockDeskEnabled();
  const { workspaceId, userId } = requireWorkspaceUser(user, 'Authenticated workspace required');
  const { channelId } = params;
  await requireChannelMember(channelId, userId);
  const tickets = await db.ticket.findMany({
    where: { channelId, workspaceId },
    select: { id: true, conversationId: true, title: true },
    orderBy: { createdAt: 'asc' },
  });
  return { tickets };
});

export const updateTicket = controller(api.test.desk.updateTicket, async ({ params, body, user }) => {
  requireMockDeskEnabled();
  const { workspaceId, userId } = requireWorkspaceUser(user);
  const { conversationId } = params;

  const priority = typeof body.priority === 'string' ? body.priority : undefined;
  const status = typeof body.status === 'string' ? body.status : undefined;
  if (priority && !Object.values(TicketPriority).includes(priority.toUpperCase() as TicketPriority)) {
    throw refuse(400, 'Invalid priority');
  }
  if (status && !Object.values(TicketStatusV2).includes(status.toUpperCase() as TicketStatusV2)) {
    throw refuse(400, 'Invalid status');
  }

  const found = await db.ticket.findFirst({
    where: { conversationId, workspaceId },
    select: { id: true, channelId: true },
  });
  if (!found) throw refuse(404, 'Desk ticket not found');

  await requireChannelMember(found.channelId, userId);

  const updated = await db.ticket.update({
    where: { id: found.id },
    data: {
      ...(priority && { priority: priority.toUpperCase() as TicketPriority }),
      ...(status && {
        statusV2: status.toUpperCase() as TicketStatusV2,
        statusUpdatedAt: new Date(),
      }),
      updatedBy: userId,
    },
    select: TICKET_SUMMARY,
  });

  return { success: true as const, ticket: updated };
});

export const sentMails = controller(api.test.desk.sentMails, async ({ query, user }) => {
  requireMockDeskEnabled();
  await requireWorkspaceDeskManager(user);

  const filter = getSentMailFilterFromQuery(query);
  const mails = mockDeskMailService.listSentMails(filter);
  logger.info('[TestDesk] Mock sent mails listed', {
    count: mails.length,
    channelId: filter.channelId,
    conversationId: filter.conversationId,
  });
  return { sentMails: mails };
});

export const resetSentMails = controller(api.test.desk.resetSentMails, async ({ query, user }) => {
  requireMockDeskEnabled();
  await requireWorkspaceDeskManager(user);

  const filter = getSentMailFilterFromQuery(query);
  if (!filter.channelId && !filter.conversationId) {
    throw refuse(400, 'channelId or conversationId query parameter is required to reset mock Desk sent mails');
  }

  mockDeskMailService.reset(filter);
  logger.info('[TestDesk] Mock sent mails reset', {
    channelId: filter.channelId,
    conversationId: filter.conversationId,
  });
  return { success: true as const };
});

export const resetMockDl = controller(api.test.desk.resetMockDl, async ({ user }) => {
  requireMockDeskEnabled();
  await requireWorkspaceDeskManager(user);

  mockDeskMailService.resetDlState();
  resetIncomingEmailRateLimit();
  logger.info('[TestDesk] Mock DL state reset');
  return { success: true as const };
});

export const createMockDl = controller(api.test.desk.createMockDl, async ({ body, user }) => {
  requireMockDeskEnabled();
  await requireWorkspaceDeskManager(user);

  const dlEmail = getValidEmail(body.email) ?? '';
  if (!dlEmail) throw refuse(400, 'Valid email is required');

  const dl = withMockMailStatus(() => mockDeskMailService.createDl(dlEmail));
  logger.info('[TestDesk] Mock DL created', { dlEmail: dl.email });
  return { success: true as const, dl };
});

export const addMockDlMember = controller(api.test.desk.addMockDlMember, async ({ params, body, user }) => {
  requireMockDeskEnabled();
  await requireWorkspaceDeskManager(user);

  const dlEmail = emailFromParam(params.dlEmail);
  const memberEmail = getValidEmail(body.memberEmail) ?? '';
  assertValidEmail(dlEmail, 'DL');
  if (!memberEmail) throw refuse(400, 'Valid memberEmail is required');

  const dl = withMockMailStatus(() => mockDeskMailService.addDlMember(dlEmail, memberEmail));
  logger.info('[TestDesk] Mock DL member added', { dlEmail: dl.email, memberEmail });
  return { success: true as const, dl };
});

export const removeMockDlMember = controller(api.test.desk.removeMockDlMember, async ({ params, user }) => {
  requireMockDeskEnabled();
  await requireWorkspaceDeskManager(user);

  const dlEmail = emailFromParam(params.dlEmail);
  const memberEmail = emailFromParam(params.memberEmail);
  assertValidEmail(dlEmail, 'DL');
  assertValidEmail(memberEmail, 'member');

  const dl = withMockMailStatus(() => mockDeskMailService.removeDlMember(dlEmail, memberEmail));
  logger.info('[TestDesk] Mock DL member removed', { dlEmail: dl.email, memberEmail });
  return { success: true as const, dl };
});

export const sendToMockDl = controller(api.test.desk.sendToMockDl, async ({ params, body: input, user }) => {
  requireMockDeskEnabled();
  await requireWorkspaceDeskManager(user);

  const dlEmail = emailFromParam(params.dlEmail);
  const from = getValidEmail(input.from) ?? '';
  const subject = asString(input.subject);
  const body = asString(input.body);
  assertValidEmail(dlEmail, 'DL');
  if (!from || !subject) throw refuse(400, 'Valid from email and subject are required');

  const dl = withMockMailStatus(() => mockDeskMailService.getDl(dlEmail));
  if (dl.members.length === 0) throw refuse(404, 'Mock DL not found or has no members');

  const mail = withMockMailStatus(() => mockDeskMailService.sendToDl({ dlEmail, from, subject, body }));
  logger.info('[TestDesk] Mock DL mail sent', {
    dlEmail: mail.dlEmail,
    recipientCount: mail.to.length,
    mailId: mail.id,
  });
  return { success: true as const, mail };
});

export const mockInbox = controller(api.test.desk.mockInbox, async ({ params, user }) => {
  requireMockDeskEnabled();
  await requireWorkspaceDeskManager(user);

  const email = emailFromParam(params.email);
  assertValidEmail(email, 'inbox');

  const inbox = withMockMailStatus(() => mockDeskMailService.getInbox(email));
  logger.info('[TestDesk] Mock inbox listed', { email, count: inbox.length });
  return { inbox };
});

/** The controllers of api.test.desk, in its shape, for the routes file. */
export const testDeskControllers = {
  workspaceMailbox,
  channelSource,
  channelSourceDisconnect,
  autoMerge,
  channelTickets,
  slackWorkspace,
  incomingEmail,
  slackEvent,
  bulkGmail,
  ticket,
  updateTicket,
  sentMails,
  resetSentMails,
  resetMockDl,
  createMockDl,
  addMockDlMember,
  removeMockDlMember,
  sendToMockDl,
  mockInbox,
};
