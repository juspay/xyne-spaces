import { getKeywordScanText, isCiphertextValue, matchKeywordsForUsers } from '@xyne/shared';
import { getOrgMemberIdsForUsersQuery } from '@/bypassAcl/notificationServices';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { AuthSessionStatus } from '@/services/authSessionService';
import { logger } from '@/utils/logger';
import { getEncryptionProvider } from './provider';

/** Entity type of the key message content is stored under. */
const WORKSPACE_ENTITY_TYPE = 'WORKSPACE';
/** Most sessions one encryption-service call encrypts for (its limit). */
const MAX_SESSIONS_PER_CALL = 5_000;

/** What a message's notification preview is built from: the message as the side effect holds it. */
export type NotificationPreviewSource = {
  workspaceId: string;
  /** As held: plaintext today, stored ciphertext once the side effect stops decrypting. */
  content: string;
  msgType: string;
  hasAttachment: boolean;
};

/** Previews and keyword matching go through the encryption service. */
export function notificationEncryptionEnabled(): boolean {
  return config.enc.notificationEncryptionEnabled;
}

/** Shown when the device cannot open its encrypted preview. */
export const ENCRYPTED_PREVIEW_PLACEHOLDER = 'New message';

/** The body the servers carry: the placeholder once a message's previews are encrypted, else the plaintext. */
export function notificationBody(message: string, previews: Record<string, string> | undefined): string {
  return previews ? ENCRYPTED_PREVIEW_PLACEHOLDER : message;
}

/** One user's notification ciphertext (`ENC:v1|tk-<n>|…`) by session id. */
export type UserNotificationCiphertext = {
  previews: Record<string, string>;
  /** The conversation's `initial_message_md`, when its first message was given. */
  initialMessageMd?: Record<string, string>;
};

/**
 * Each user's preview ciphertext by session id, built and encrypted to each active session by the
 * encryption service; with `initialMessage` (the conversation's first message row) its
 * `initial_message_md` too, in the same call. Empty when the flag is off or there is no source;
 * otherwise every user has an entry (empty when the call fails), so their notification carries
 * the placeholder, never the plaintext.
 */
export async function encryptNotificationPreviews(
  source: NotificationPreviewSource | undefined,
  userIds: readonly string[],
  initialMessage?: Record<string, unknown>,
): Promise<Map<string, UserNotificationCiphertext>> {
  const byUser = new Map<string, UserNotificationCiphertext>();
  if (!source || !notificationEncryptionEnabled() || userIds.length === 0) return byUser;
  for (const userId of userIds) byUser.set(userId, { previews: {} });
  try {
    const sessions = await activeSessionsOf(userIds);
    for (let i = 0; i < sessions.length; i += MAX_SESSIONS_PER_CALL) {
      const chunk = sessions.slice(i, i + MAX_SESSIONS_PER_CALL);
      const result = await getEncryptionProvider().notificationPreviews({
        entityId: source.workspaceId,
        entityType: WORKSPACE_ENTITY_TYPE,
        inputs: { content: source.content, msgType: source.msgType, hasAttachment: source.hasAttachment },
        ...(initialMessage && { initialMessage }),
        sessionIds: chunk.map(s => s.sessionId),
      });
      for (const { sessionId, userId } of chunk) {
        const entry = byUser.get(userId);
        if (!entry) continue;
        const preview = result.previews[sessionId];
        if (preview) entry.previews[sessionId] = preview;
        const initialMd = result.initialMessageMd?.[sessionId];
        if (initialMd) entry.initialMessageMd = { ...entry.initialMessageMd, [sessionId]: initialMd };
      }
    }
  } catch (error) {
    logger.warn('[NotificationPreviews] Encrypting previews failed; devices show the generic text', {
      workspaceId: source.workspaceId,
      users: userIds.length,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return byUser;
}

/** Active auth sessions (one per device) of `userIds`, each with its user. */
async function activeSessionsOf(userIds: readonly string[]): Promise<Array<{ sessionId: string; userId: string }>> {
  const users = await getOrgMemberIdsForUsersQuery([...new Set(userIds)]);
  const usersByMember = new Map<string, string[]>();
  for (const user of users) {
    if (user.orgMemberId) usersByMember.set(user.orgMemberId, [...(usersByMember.get(user.orgMemberId) ?? []), user.id]);
  }
  if (usersByMember.size === 0) return [];
  const rows = await db.authSession.findMany({
    where: {
      orgMemberId: { in: [...usersByMember.keys()] },
      status: AuthSessionStatus.ACTIVE,
      refreshTokenExpiry: { gt: new Date() },
    },
    select: { id: true, orgMemberId: true },
  });
  return rows.flatMap(row => (usersByMember.get(row.orgMemberId) ?? []).map(userId => ({ sessionId: row.id, userId })));
}

/**
 * Which of each user's keywords the message contains. With the flag on the encryption service
 * matches, since the backend may hold the content only encrypted; otherwise (or when that call
 * fails on plaintext content) the match runs here.
 */
export async function matchNotificationKeywords(
  workspaceId: string,
  content: string,
  keywordsByUser: ReadonlyMap<string, readonly string[]>,
): Promise<Map<string, string[]>> {
  if (keywordsByUser.size === 0) return new Map();
  if (notificationEncryptionEnabled()) {
    try {
      const matches = await getEncryptionProvider().matchKeywords({
        entityId: workspaceId,
        entityType: WORKSPACE_ENTITY_TYPE,
        content,
        keywordsByUser: Object.fromEntries([...keywordsByUser].map(([userId, keywords]) => [userId, [...keywords]])),
      });
      return new Map(Object.entries(matches));
    } catch (error) {
      logger.warn('[NotificationPreviews] Keyword matching in the encryption service failed', {
        workspaceId,
        users: keywordsByUser.size,
        error: error instanceof Error ? error.message : String(error),
      });
      if (isCiphertextValue(content)) return new Map();
    }
  }
  return matchKeywordsForUsers(getKeywordScanText(content), keywordsByUser);
}
