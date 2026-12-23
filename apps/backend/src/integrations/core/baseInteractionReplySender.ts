import type { UnreadableString } from '@xyne/spec';
import type { DbExternalSource } from '@/database/db';
import type { NormalizedData } from './types';

export interface InteractionReplyContext {
  source: DbExternalSource;
  externalThreadId: string;
  /** Plain, or an UnreadableString (an automation reply using an email's text): Google Play and App Store only. */
  body: string | UnreadableString;
  userId: string;
  authorName: string;
}

/** The workspace of the reply's source: the keys an UnreadableString body is under. */
export function sourceWorkspaceId(context: InteractionReplyContext): string {
  const workspaceId = (context.source as { workspaceId?: string | null }).workspaceId;
  if (!workspaceId) throw new Error('The reply source has no workspace');
  return workspaceId;
}

export class InteractionReplyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InteractionReplyValidationError';
  }
}

export abstract class BaseInteractionReplySender {
  abstract sendReply(context: InteractionReplyContext): Promise<NormalizedData>;
}
