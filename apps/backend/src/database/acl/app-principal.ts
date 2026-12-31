import type { Db } from '@/database/db';
import type { AppPrincipal } from '@/database/tenant/context';
import type { ACLContext } from './base-acl';

/**
 * Scopes only a system app (apps.scope = 'SYSTEM') can hold. They are seeded with the apps
 * (prisma/migrations/*_system_app_permissions), hidden from the permission catalog and refused by
 * every dashboard path that grants scopes (appPermissionRepository).
 *
 * Each one is a basis in the table ACLs, like channel membership: "this app holds X, and the row
 * belongs to the run's subject". Without a subject it grants nothing.
 */
export const SystemScope = {
  /** Post and update its own messages in the subject call's thread; read that thread. */
  CALL_THREAD: 'system.call_thread:write',
  /**
   * Create the subject call's canvases (PRD, detailed summary) and grant their first access; read
   * and update the subject call and read its participants.
   */
  CALL_ARTIFACTS: 'system.call_artifacts:write',
  /** Post its own messages in the subject Meet conversation (a ticket thread or chat); read it. */
  MEET_SUMMARY: 'system.meet_summary:write',
  /**
   * Act within the reach of the subject automation's author: on every table, the run may do what
   * the app's own rule allows or what the author's rule would allow (acl/either-acl.ts).
   */
  AUTOMATION_RUN: 'system.automation_run:write',
} as const;
export type SystemScope = (typeof SystemScope)[keyof typeof SystemScope];

/** Resource-name prefix shared by every system scope ("system.<resource>:<action>"). */
export const SYSTEM_SCOPE_PREFIX = 'system.';

export function isSystemScope(scope: string): boolean {
  return scope.startsWith(SYSTEM_SCOPE_PREFIX);
}

/**
 * True when the caller is an app that holds `scope`. A system scope also needs the app to be a
 * system app: a row in the catalog is not enough, so a scope granted by mistake still grants
 * nothing to an external app.
 */
export function hasScope(ctx: Pick<ACLContext, 'app'>, scope: string): boolean {
  const app = ctx.app;
  if (!app) return false;
  if (isSystemScope(scope) && !app.system) return false;
  return app.permissions.includes(scope);
}

/** The subject call's externalId when the caller holds `scope` and runs for a call; else null. */
export function subjectCall(ctx: Pick<ACLContext, 'app'>, scope: SystemScope): string | null {
  if (!hasScope(ctx, scope)) return null;
  const subject = ctx.app!.subject;
  return subject && 'call' in subject ? subject.call : null;
}

/**
 * Per-run cache of the subject call's thread ids. Keyed by the principal, which lives as long as
 * the run's context. Only a found thread is kept: a run must never remember "no thread" across
 * the moment a thread is created.
 */
const callThreadCache = new WeakMap<AppPrincipal, string[]>();

/**
 * The conversations that are the subject call's thread: the conversation of its head message
 * (msgType SYSTEM from 'system', metadata.callId = the call's externalId, and metadata.isCallMessage,
 * or metadata.isRecordingMessage for a thread-linked recording's anchor). A recording shared into a
 * ticket is a person's USER message, so it never makes that ticket the call's thread. Empty unless
 * the caller holds `scope` and runs for a call. Runs on the ACL's lookup client.
 */
export async function subjectCallThreadIds(
  prisma: Db,
  ctx: Pick<ACLContext, 'app' | 'workspaceId'>,
  scope: SystemScope,
): Promise<string[]> {
  const callId = subjectCall(ctx, scope);
  if (!callId) return [];
  const cached = callThreadCache.get(ctx.app!);
  if (cached) return cached;
  const heads = await prisma.message.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      msgType: 'SYSTEM',
      senderId: 'system',
      metadata: { path: ['callId'], equals: callId },
      // A call's head message, or the anchor a thread-linked recording posts in its thread.
      OR: [
        { metadata: { path: ['isCallMessage'], equals: true } },
        { metadata: { path: ['isRecordingMessage'], equals: true } },
      ],
    },
    select: { conversationId: true },
  });
  const ids = [...new Set(heads.map((h) => h.conversationId))];
  if (ids.length > 0) callThreadCache.set(ctx.app!, ids);
  return ids;
}

/**
 * Every conversation a system app may read and post in (as itself) for its run: the subject
 * call's thread (system.call_thread:write), or the subject Meet conversation
 * (system.meet_summary:write). Empty for people and for apps without these scopes.
 */
export async function subjectConversationIds(
  prisma: Db,
  ctx: Pick<ACLContext, 'app' | 'workspaceId'>,
): Promise<string[]> {
  const subject = ctx.app?.subject;
  if (subject && 'meetConversation' in subject) {
    return hasScope(ctx, SystemScope.MEET_SUMMARY) ? [subject.meetConversation] : [];
  }
  return subjectCallThreadIds(prisma, ctx, SystemScope.CALL_THREAD);
}

/**
 * The context of the person a system app's run acts within the reach of: the subject automation's
 * author, when the caller holds system.automation_run:write. Null for everyone else. The table
 * ACLs evaluate it as that person (no app), and the run gets either rule (acl/either-acl.ts).
 */
export function onBehalfOfContext(ctx: ACLContext): ACLContext | null {
  if (!hasScope(ctx, SystemScope.AUTOMATION_RUN)) return null;
  const subject = ctx.app!.subject;
  if (!subject || !('automationRun' in subject)) return null;
  const { userId, role, orgRole, memberId } = subject.automationRun.author;
  return {
    userId,
    workspaceId: ctx.workspaceId,
    ...(role ? { role } : {}),
    ...(orgRole ? { orgRole } : {}),
    ...(memberId ? { memberId } : {}),
  };
}
