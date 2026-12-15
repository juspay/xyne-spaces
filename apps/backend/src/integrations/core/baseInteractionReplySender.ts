import type { ExternalSource } from '@prisma/client';
import type { NormalizedData } from './types';

export interface InteractionReplyContext {
  source: ExternalSource;
  externalThreadId: string;
  body: string;
  userId: string;
  authorName: string;
}

/**
 * A reply's subject as a sender returns it (`emailData.subject`): only its prefix. The thread's
 * subject (Email.subject) is sealed, so socialMediaService.reply appends it where the value is built.
 */
export const REPLY_SUBJECT_PREFIX = 'Re: ';

export class InteractionReplyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InteractionReplyValidationError';
  }
}

export abstract class BaseInteractionReplySender {
  abstract sendReply(context: InteractionReplyContext): Promise<NormalizedData>;
}
