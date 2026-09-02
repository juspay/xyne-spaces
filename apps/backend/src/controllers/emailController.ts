/**
 * Email Controller
 * Handles email reply operations
 */

import { EmailRepository } from '@/database/repositories/emailRepository';
import { ConversationRepository } from '@/database/repositories/conversationRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { EmailDraftRepository } from '@/database/repositories/emailDraftRepository';
import { ExternalMessageRepository } from '@/database/repositories/externalMessageRepository';
import { MessageAttachmentRepository } from '@/database/repositories/messageAttachmentRepository';
import { EmailChannelPreferenceRepository } from '@/database/repositories/emailChannelPreferenceRepository';
import { UserRepository } from '@/database/repositories/users';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import { resolveChannelDefaultBoard } from '@/utils/channelDefaultBoard';
import { Prisma } from '@prisma/client';
import { EmailType, MessageDirection, ExternalEntityType, AttachmentEntityType, ActivityType } from '@xyne/shared';
import { api, joinTextTemplate, UnreadableString } from '@xyne/spec';
import { imgCids } from '@xyne/transform';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { db } from '@/database/client';
import { websocketService } from '@/services/websocketService';
import { advanceLastEmailAt } from '@/database/ticketLastEmailAt';
import {
  listS2SClawAgents,
  getConversationTranscript,
  forkClawConversation,
} from '@/services/clawAgentService';
import { vespaClient } from '@/services/vespaSearch';
import { mailSchema } from '@/vespa/src/types';
import { ZohoService } from '@/services/zohoService';
import { MicrosoftDeskService } from '@/services/microsoftDeskService';
import { GoogleService } from '@/services/googleService';
import { ExternalAttachmentService } from '@/services/externalAttachmentService';
import { applyInlineAttachments } from '@/utils/inlineAttachments';
import { appendReplyQuote } from '@/utils/replyQuote';
import { reattachTrailImages } from '@/utils/reattachTrailImages';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import { AttachmentUploadError } from '@/integrations/core/baseMailReplySender';
import { extractEmailAddress } from '@/utils/email';
import { emailService } from '@/services/emailService';
import { config as appConfig } from '@/config/env';
import { tagGenerationPipeline } from '@/tags/pipeline';
import { DESK_EMAIL_SOURCE_TYPE, deskEmailConfigKey } from '@/tags';
import { ChannelExternalSourceResolver } from '@/services/channelExternalSourceResolver';
import { mockDeskMailService } from '@/services/mockDeskMailService';
import { parseMockDeskCredentials } from '@/utils/mockDeskCredentials';
import { recordTicketTimelineEvent } from '@/services/ticketTimelineEventService';
import { v4 as uuidv4 } from 'uuid';
import { escapeYqlString } from '@/utils/yqlEscape';
import { ContractError, controller } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';

interface ReplyEmailRequest {
  body: string;
  type: 'REPLY' | 'REPLY_ALL';
  to?: string[];
  cc?: string[];
  bcc?: string[];
  attachmentIds?: string[];
  replyToEmailId?: string;
  subject?: string;
  draftId?: string;
  from?: string;
}

/** What a reply answers: the status and the JSON body (the success, or the refusal). */
export interface ReplyOutcome {
  status: number;
  body: Record<string, unknown>;
}

export class EmailController {
  private emailRepo = new EmailRepository();
  private conversationRepo = new ConversationRepository();
  private channelExternalSourceResolver = new ChannelExternalSourceResolver();
  private channelRepo = new ChannelRepository();
  private channelParticipantRepo = new ChannelParticipantRepository();
  private emailDraftRepo = new EmailDraftRepository();
  private externalMessageRepo = new ExternalMessageRepository();
  private messageAttachmentRepo = new MessageAttachmentRepository();
  private emailChannelPreferenceRepo = new EmailChannelPreferenceRepository();
  private userRepo = new UserRepository();

  /**
   * POST /api/email/:conversationId/reply (and the Xyne Apps /api/apps/email/:conversationId/reply):
   * send an email reply (REPLY or REPLY_ALL). Both routes are typed (api/email/email.controller.ts,
   * api/apps/email/email.controller.ts) and answer what this returns: the status and JSON body.
   *
   * Allows attachment-only sends (empty body) when at least one
   * `attachmentIds` entry is provided.
   */
  sendReply = async (
    conversationId: string,
    reqBody: ReplyEmailRequest,
    user: AuthenticatedUser | undefined,
  ): Promise<ReplyOutcome> => {
    const out = (status: number, body: ReplyOutcome['body']): ReplyOutcome => ({ status, body });
    try {
      const { body, type, to: customTo, cc: customCc, bcc: customBcc, replyToEmailId, subject: requestSubject } =
        reqBody;
      const {
        draftId,
      } = reqBody;
      const attachmentIds: string[] = Array.isArray(reqBody.attachmentIds) ? reqBody.attachmentIds : [];

      // Validate input — body OR at least one attachment is required.
      if ((typeof body !== 'string' || body.trim().length === 0) && attachmentIds.length === 0) {
        return out(400, { error: 'Body or at least one attachment is required' });
      }
      if (typeof body !== 'undefined' && typeof body !== 'string') {
        return out(400, { error: 'Body must be a string' });
      }

      if (!type || !['REPLY', 'REPLY_ALL'].includes(type)) {
        return out(400, { error: 'Type must be REPLY or REPLY_ALL' });
      }

      const safeBody = typeof body === 'string' ? body : '';

      // 1. Fetch conversation
      const conversation = await this.conversationRepo.findById(conversationId);
      if (!conversation) {
        return out(404, { error: 'Conversation not found' });
      }

      // 1a. Channel membership gate: only participants of the conversation's
      // channel may send replies. Mirrors the Zero ACL enforcement on the read
      // side so the write path can't be used to bypass channel ACLs.
      const userId = user?.id;
      if (!userId) {
        return out(401, { error: 'Unauthenticated' });
      }
      const isMember = await this.channelParticipantRepo.isParticipant(
        conversation.channelId,
        userId,
      );
      if (!isMember) {
        logger.warn('[EmailController] Reply blocked: user is not a channel member', {
          userId,
          channelId: conversation.channelId,
          conversationId,
        });
        return out(403, { error: 'Not a member of this channel' });
      }

      // Check if email reply is disabled for this ticket (e.g., during Auto RCA generation)
      try {
        const ticket = await db.ticket.findFirst({
          where: { conversationId },
          select: { id: true, emailReplyEnabled: true },
        });
        if (ticket && ticket.emailReplyEnabled === false) {
          logger.warn('[EmailController] Reply blocked: emailReplyEnabled is false', {
            userId,
            ticketId: ticket.id,
            conversationId,
          });
          return out(403, {
            error: 'email_reply_disabled',
            message: 'Email sending is temporarily disabled for this ticket. An automated process is in progress.',
          });
        }
        // If no ticket found, allow reply (this is a conversation without a ticket)
      } catch (lockCheckError) {
        // On any error, fail-open - NEVER block email replies due to lock check errors
        logger.warn('[EmailController] Email reply check failed, allowing reply (fail-open)', {
          userId,
          conversationId,
          error: lockCheckError instanceof Error ? lockCheckError.message : 'Unknown error',
        });
      }

      // 2. Fetch initial email (first email in conversation by createdAt)
      const emails = await this.emailRepo.findByConversationId(conversationId);

      // A desk ticket can exist before any email does — one raised from
      // WhatsApp, from a chat message or from the ticket form, where nobody
      // has written to the customer yet. The first outbound mail on such a
      // thread is not a reply to anything: it OPENS the provider thread
      // (sendMailNew, as compose does) and the request must carry the subject,
      // because there is no earlier email to take one from.
      const isFirstEmail = emails.length === 0;
      // Last in the array: findByConversationId orders by createdAt DESC.
      const initialEmail = emails[emails.length - 1];
      // Most recent email (first in DESC-ordered array) — used as isReplyTo for Zoho threading
      const latestEmail = emails[0];
      if (isFirstEmail && !requestSubject?.trim()) {
        return out(400, {
          error: 'subject is required for the first email on this ticket — there is no earlier email to reply to',
        });
      }

      // 4. Get external source for credentials
      const channel = await this.channelRepo.findById(conversation.channelId);
      if (!channel) {
        return out(404, { error: 'Channel not found' });
      }

      const externalSource = await this.channelExternalSourceResolver.resolveForChannel(channel.id);
      if (!externalSource) {
        return out(400, {
          error: 'no_mailbox',
          message: `#${channel.name} has no mailbox connected, so email cannot be sent from it. Email replies need an EMAIL desk with a connected Google, Microsoft or Zoho mailbox; this channel is ${channel.type}.`,
        });
      }

      const quoteSource =
        (replyToEmailId && emails.find(e => e.id === replyToEmailId)) || latestEmail;
      const isGmail = externalSource.sourceType === ExternalSourcePlatform.GOOGLE;

      const preference = await this.emailChannelPreferenceRepo.findByChannelId(channel.id);
      if (!preference?.ownerUserId) {
        return out(400, {
          error: 'Desk owner not configured for this channel. Set ownerUserId in EmailChannelPreference.',
        });
      }
      const owner = await this.userRepo.findById(preference.ownerUserId);
      if (!owner?.email) {
        return out(400, { error: 'Desk owner user not found or has no email.' });
      }
      // Resolution priority for the From address on outbound mail:
      //   0. Caller-supplied `from` — explicit override, highest priority.
      //   1. Admin-configured Gmail send-as alias (`preference.sendAsEmail`) —
      //      explicit user intent, highest priority.
      //   2. The bound mailbox from the OAuth integration, with `extractEmailAddress`
      //      cleaning legacy displayName wrappers like "Microsoft (foo@bar.com)".
      //   3. Owner's user-account email — last-resort fallback when there's no
      //      integration or the displayName doesn't contain a parseable email.
      const { from: requestedFrom } = reqBody;
      const fromEmailAddress =
        requestedFrom ||
        preference.sendAsEmail ||
        extractEmailAddress(externalSource.displayName) ||
        owner.email;

      if (!customTo || customTo.length === 0) {
        return out(400, { error: 'Recipients required' });
      }
      const toRecipients = customTo;
      const ccRecipients = customCc || [];
      const bccRecipients = customBcc || [];

      logger.info(`[EmailController] Sending ${type} via ${externalSource.sourceType} for conversation ${conversationId}`);

      // Mail-providers (those with a registered mail-reply sender) take
      if (attachmentIds.length > 0) {
        const rows = await this.messageAttachmentRepo.findByIds(attachmentIds);
        const allowed = new Set(
          rows.filter(r => r.uploadedByUserId === userId).map(r => r.id),
        );
        const denied = attachmentIds.filter(id => !allowed.has(id));
        if (denied.length > 0) {
          logger.warn('[EmailController] Reply blocked: unauthorized attachment ids', {
            userId,
            conversationId,
            denied,
          });
          return out(403, { error: 'Unauthorized attachment access' });
        }
      }

      // attachment bytes inline; Zoho takes its own native attachmentIds in
      // the send body and doesn't need buffer resolution here.
      const adapter = adapterRegistry.getAdapter(externalSource.name);
      const isMailProvider = !!adapter.sendMailReply;
      const { attachments: preparedAttachments, stagedRowIds: stagedAttachmentRowIds } =
        await new ExternalAttachmentService().prepareOutboundAttachments(
          isMailProvider ? { attachmentIds } : {},
        );

      // The new uploads' images are rewritten in the reply itself (plain), before the previous mail
      // (sealed) is quoted under it.
      const inlineRewrite = isMailProvider
        ? applyInlineAttachments(safeBody, preparedAttachments)
        : {
            body: safeBody,
            attachments: preparedAttachments,
            inlineCidByAttachmentId: new Map<string, string>(),
          };

      const quoted =
        isGmail && quoteSource
          ? await appendReplyQuote(
              inlineRewrite.body,
              { from: quoteSource.from, body: quoteSource.body, createdAt: quoteSource.createdAt },
              conversation.workspaceId,
            )
          : { body: inlineRewrite.body, quotedCids: [] };
      const outboundBody = quoted.body;
      const inlineCidByAttachmentId = inlineRewrite.inlineCidByAttachmentId;
      const priorEmailIds = emails.map(e => e.id).filter(id => id);
      const priorAttachments = priorEmailIds.length > 0
        ? await db.messageAttachment.findMany({
            where: {
              entityType: AttachmentEntityType.EMAIL,
              entityId: { in: priorEmailIds },
            },
            select: {
              id: true,
              url: true,
              originalFilename: true,
              mimetype: true,
              metadata: true,
            },
          })
        : [];
      const trailAttachments = isMailProvider
        ? await reattachTrailImages({
            cids: [...imgCids(inlineRewrite.body), ...quoted.quotedCids],
            excludeCids: inlineCidByAttachmentId.values(),
            priorAttachments,
          })
        : [];
      const fileAttachments = [...inlineRewrite.attachments, ...trailAttachments];

      // 5. Send reply via the appropriate provider
      // messageId (optional) is the per-message unique id from the provider —
      // used for the email row's externalMessageId + webhook dedup. Falls back
      // to threadId for providers (Zoho/Microsoft) that don't expose one.
      // "Re:" would be a lie on a thread nobody has written to yet. Without a subject in the request
      // it comes from the thread's first mail, whose subject is sealed: composed with its prefixes stripped.
      const replyPrefix = isFirstEmail ? '' : 'Re: ';
      const replySubject: string | UnreadableString = requestSubject?.trim()
        ? `${replyPrefix}${requestSubject.trim().replace(/^(re:\s*)+/i, '').trim()}`
        : await composeSafe(
            {
              template: joinTextTemplate,
              inputs: { parts: [replyPrefix, { sealed: initialEmail?.subject ?? null, steps: ['stripReplyPrefix'] }] },
              current: null,
            },
            { workspaceId: conversation.workspaceId },
          ).then(r => (r.unchanged ? replyPrefix : r.value));

      let result: { threadId: string; messageId?: string };

      // Mock Desk short-circuit (test/dev only). When the resolved source carries
      // mock credentials AND the DESK_MOCK_ENABLED flag is on, capture the outbound
      // reply into the in-memory mock mailbox instead of dispatching to a real
      // provider — whose credentials are fabricated and would fail auth. Everything
      // after this branch (DB persistence, activity, dedup) runs unchanged.
      const isMockDeskSource =
        appConfig.isDeskMockEnabled &&
        parseMockDeskCredentials(externalSource.credentials).isMock;

      if (isMockDeskSource) {
        const captured = mockDeskMailService.captureSentMail({
          kind: 'reply',
          channelId: conversation.channelId,
          conversationId,
          from: fromEmailAddress,
          to: toRecipients,
          cc: ccRecipients,
          bcc: bccRecipients,
          subject: replySubject,
          body: outboundBody,
          threadId:
            latestEmail?.externalThreadId ?? initialEmail?.externalThreadId ?? undefined,
          attachmentCount: fileAttachments.length,
        });
        result = { threadId: captured.threadId, messageId: captured.messageId };
      } else if (isFirstEmail) {
        // No provider thread exists yet, so every provider takes the same
        // path: send a new mail and let its thread id become this ticket's.
        if (!adapter.sendMailNew) {
          return out(400, {
            error: `Provider ${externalSource.sourceType} cannot start a new email thread on an existing ticket`,
          });
        }
        result = await adapter.sendMailNew({
          encryptedCredentials: externalSource.credentials,
          sourceId: externalSource.id,
          subject: replySubject,
          body: outboundBody,
          to: toRecipients,
          cc: ccRecipients,
          bcc: bccRecipients,
          ...(fromEmailAddress && { fromEmailAddress }),
          ...(fileAttachments.length > 0 && { fileAttachments }),
        });
      } else if (externalSource.sourceType === ExternalSourcePlatform.MICROSOFT) {
        const sender = MicrosoftDeskService.createEmailSender(
          externalSource.credentials,
          externalSource.id
        );
         result = await sender.replyToConversation({
          content: outboundBody,
          subject: replySubject,
          to: toRecipients,
          cc: ccRecipients,
          bcc: bccRecipients,
          latestExternalMessageId: latestEmail.externalMessageId,
          threadId: latestEmail.externalThreadId,
          ...(fromEmailAddress && { fromEmailAddress }),
          ...(fileAttachments.length > 0 && { attachments: fileAttachments }),
        });
      } else if (externalSource.sourceType === ExternalSourcePlatform.GOOGLE) {
        const sender = GoogleService.createEmailSender(
          externalSource.credentials,
          externalSource.id
        );
        try {
          result = await sender.replyToConversation({
            content: outboundBody,
            subject: replySubject,
            to: toRecipients,
            cc: ccRecipients,
            bcc: bccRecipients,
            threadId: initialEmail.externalThreadId,
            latestExternalMessageId: latestEmail.externalMessageId,
            ...(fromEmailAddress && { fromEmailAddress }),
            ...(fileAttachments.length > 0 && { attachments: fileAttachments }),
          });
        } catch (sendErr: any) {
          logger.error('[EmailController] Google replyToConversation failed', {
            conversationId,
            message: sendErr?.message,
          });
          throw sendErr;
        }
      } else {
        // Zoho (default)
        const ticketId = initialEmail.externalThreadId;
        const sourceId = externalSource.id;

        const zohoService = ZohoService.fromEncryptedCredentials(
          externalSource.credentials,
          sourceId
        );

        const zohoResult = await zohoService.sendReply({
          ticketId,
          content: safeBody,
          to: toRecipients,
          cc: ccRecipients,
          bcc: bccRecipients,
          fromEmailAddress,
          attachmentIds,
          inReplyToThreadId: latestEmail.externalMessageId !== latestEmail.externalThreadId
            ? latestEmail.externalMessageId
            : undefined,
        });
        result = { threadId: zohoResult.threadId };
      }

      logger.info('[EmailController] email_sent', {
        event: 'email_sent',
        type,
        channelName: channel.name,
        userEmail: user?.email,
      });

      // 6. Save reply in database
      const externalMessageId = result.messageId || result.threadId;
      // COMPOSE is what an outbound mail that starts a thread is recorded as
      // everywhere else (see composeEmail), so the desk thread and the metrics
      // read the same whether the thread was opened here or from Compose.
      const emailType = isFirstEmail
        ? EmailType.COMPOSE
        : type === 'REPLY'
          ? EmailType.REPLY
          : EmailType.REPLY_ALL;
      const newEmail = await this.emailRepo.create({
        type: emailType,
        subject: replySubject,
        body: outboundBody,
        to: toRecipients,
        from: fromEmailAddress,
        cc: ccRecipients,
        bcc: bccRecipients,
        conversationId,
        channelId: conversation.channelId,
        externalThreadId: result.threadId,
        externalMessageId,
        sentByUserId: userId,
      });
      
      await advanceLastEmailAt(db, { conversationId }, newEmail.createdAt);
      websocketService.broadcastLabelUnreadCountsUpdate(conversation.channelId);

      // Claim the brand-new provider thread NOW, before the awaited side
      // effects below. Until this row exists the inbound sync has no mapping
      // from the thread to this conversation, so a fast webhook (our own sent
      // message, or an instant reply) would open a SECOND ticket for it.
      // Best-effort: the mail is already sent.
      // `threadClaimed` then skips the general claim in step 7.
      let threadClaimed = false;
      if (isFirstEmail) {
        try {
          await this.externalMessageRepo.create({
            externalSourceId: externalSource.id,
            externalId: externalMessageId,
            externalThreadId: result.threadId,
            entityId: newEmail.id,
            direction: MessageDirection.OUTGOING,
            entityType: ExternalEntityType.EMAIL,
          });
          threadClaimed = true;
        } catch (error) {
          // Already claimed (a retry, or the webhook beat us to it) is a
          // success for our purposes: the mapping exists either way.
          threadClaimed =
            error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
          if (!threadClaimed) {
            logger.warn('[EmailController] Failed to claim the new email thread', {
              conversationId,
              threadId: result.threadId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }

      // 6a. Record the reply as a ticket event, mirroring how stage changes surface: a
      // ticket_activities row for the Details → Activity timeline, plus a SYSTEM message for the
      // Messages thread. Non-blocking — the email is already sent, so a failure here must never
      // fail the reply. Uses ActivityType.METADATA with a `field: 'emailReply'` discriminator so
      // no new enum value / migration is needed (see also 'stageFormFile' / 'customField').
      try {
        const replyingUser = await this.userRepo.findById(userId);
        const replierName = replyingUser?.name || user?.name || 'Someone';
        const verb = isFirstEmail ? 'sent an email' : 'replied to the email';

        const ticketForActivity = await db.ticket.findFirst({
          where: { conversationId },
          select: { id: true, workspaceId: true },
        });

        await recordTicketTimelineEvent({
          activity: ticketForActivity
            ? {
                ticketId: ticketForActivity.id,
                updatedBy: userId,
                workspaceId: ticketForActivity.workspaceId,
                activityType: ActivityType.METADATA,
                value: {
                  field: 'emailReply',
                  type: emailType,
                  to: toRecipients,
                } as Prisma.InputJsonValue,
              }
            : undefined,
          message: {
            conversationId,
            senderId: userId,
            content: `${replierName} ${verb}`,
            activityType: 'EMAIL_REPLY',
            workspaceId: channel.workspaceId,
          },
        });
      } catch (activityError) {
        logger.warn('[EmailController] Failed to record reply activity/message', {
          conversationId,
          error: activityError instanceof Error ? activityError.message : String(activityError),
        });
      }

      // Record the first response time for SLA tracking.
      // Uses newEmail.createdAt so the timestamp matches the persisted email record.
      //
      // Skipped when this mail OPENS the thread: first-response time measures
      // how long a customer waited for an answer, and there was no inbound
      // message to answer. Counting it would quietly improve the desk's SLA
      // numbers every time an agent reaches out first.
      if (!isFirstEmail) {
        await emailService.recordFirstResponse(conversationId, newEmail.createdAt);
      }

      // Audit trail + desk metrics: manual agent reply.
      await emailService.recordEmailSentActivity(
        conversationId,
        newEmail.id,
        emailType,
        userId,
        newEmail.createdAt,
      );

      if (appConfig.enableTagGenerationPipeline && channel.workspaceId) {
        void tagGenerationPipeline.addGenerationJob({
          sourceId: newEmail.id,
          sourceType: DESK_EMAIL_SOURCE_TYPE,
          workspaceId: channel.workspaceId,
          configKey: deskEmailConfigKey(conversation.channelId),
        }, 2).then((jobId) => {
          logger.info(`[TagFramework] Enqueued tag generation job ${jobId} for reply email ${newEmail.id}`);
        }).catch((err: unknown) => {
          logger.error(`[TagFramework] Failed to enqueue tag generation for reply email ${newEmail.id}`, err);
        });
      }

      void (async (): Promise<void> => {
        try {
          const { emitEmailSent } = await import('@/automations/triggers/email-sent.trigger');
          await emitEmailSent(newEmail.id);
        } catch (err) {
          logger.warn('[EmailController] emitEmailSent failed for reply', {
            emailId: newEmail.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();

      // 7. Create ExternalMessage tracking record for deduplication.
      // Prevents the provider sync from re-creating an Email row for the
      // outbound message we just sent. Skipped when the first-email branch
      // above already claimed this exact row.
      if (!threadClaimed) {
        try {
          await this.externalMessageRepo.create({
            externalSourceId: externalSource.id,
            externalId: externalMessageId,
            externalThreadId: isFirstEmail ? result.threadId : initialEmail!.externalThreadId,
            entityId: newEmail.id,
            direction: MessageDirection.OUTGOING,
            entityType: ExternalEntityType.EMAIL,
          });
          logger.info(`[EmailController] ExternalMessage tracking record created for email: ${newEmail.id}`);
        } catch (error) {
          if (
            !(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
          ) {
            logger.warn(`[EmailController] Failed to create ExternalMessage tracking record:`, error);
          }
        }
      }

      // 7a. Rebind any pre-staged GCS attachments (MS/Google) to the sent
      // Email row so the UI renders them under this message. The upload
      // endpoint stages them with `entityId='pending-email:<conversationId>'`.
      if (stagedAttachmentRowIds.length > 0) {
        try {
          await this.messageAttachmentRepo.updateManyEntityTypeAndId(
            stagedAttachmentRowIds,
            AttachmentEntityType.EMAIL,
            newEmail.id,
          );
        } catch (error) {
          logger.warn(`[EmailController] Failed to rebind staged attachments to email ${newEmail.id}:`, error);
        }

        if (inlineCidByAttachmentId.size > 0) {
          await Promise.allSettled(
            [...inlineCidByAttachmentId.entries()].map(async ([attId, cid]) => {
              const row = await db.messageAttachment.findUnique({
                where: { id: attId },
                select: { metadata: true },
              });
              const existing = (row?.metadata ?? {}) as Record<string, unknown>;
              await db.messageAttachment.update({
                where: { id: attId },
                data: { metadata: { ...existing, contentId: cid, isInline: true } },
              });
            }),
          );
        }
      }

      if (draftId) {
        try {
          await this.emailDraftRepo.deleteById(draftId);
          logger.info(`[EmailController] Draft deleted after send: ${draftId}`);
        } catch (error) {
          logger.warn(`[EmailController] Failed to delete draft ${draftId}:`, error);
        }
      }

      // The opening mail that was auto-drafted for this ticket has now gone
      // out, so the draft is spent — whether it was sent from the composer or
      // from WhatsApp. `draftId` above only covers a draft the sender owned;
      // this one is the ownerless auto-draft seed.
      if (isFirstEmail) {
        await emailService.discardOpeningAutoDraft(conversationId);
      }

      // 8. Store Zoho attachment references in MessageAttachment table for UI display.
      let storedAttachments: Array<{
        id: string;
        url: string;
        originalFilename: UnreadableString;
        size: number;
        mimetype: string;
      }> = [];
      if (externalSource.sourceType === 'zoho' && attachmentIds.length > 0) {
        try {
          const emailWorkspaceId = await this.channelRepo.getWorkspaceId(conversation.channelId);
          await Promise.all(
            attachmentIds.map(attachmentId =>
              this.messageAttachmentRepo.create({
                entityType: AttachmentEntityType.EMAIL,
                entityId: newEmail.id,
                url: `https://desk.zoho.com/api/v1/uploads/${attachmentId}`,
                originalFilename: `attachment-${attachmentId}`,
                size: 0,
                mimetype: 'application/octet-stream',
                createdBy: userId,
                uploadedByUserId: userId,
                storageProvider: 'zoho',
                conversationId: conversationId,
                channelId: conversation.channelId,
                workspaceId: emailWorkspaceId,
                metadata: { zohoAttachmentId: attachmentId, source: 'zoho_upload' },
              }),
            ),
          );
          logger.info(`[EmailController] Stored ${attachmentIds.length} Zoho attachment references for email: ${newEmail.id}`);
        } catch (error) {
          logger.warn(`[EmailController] Failed to store Zoho attachment references:`, error);
        }
      }

      // Always surface the canonical attachments-for-this-email list (covers
      // both Zoho rows just created and MS/Google rows rebound above).
      try {
        const stored = await this.messageAttachmentRepo.findByEntityIdAndType(
          newEmail.id,
          AttachmentEntityType.EMAIL,
        );
        storedAttachments = stored.map(att => ({
          id: att.id,
          url: att.url,
          originalFilename: att.originalFilename,
          size: att.size,
          mimetype: att.mimetype,
        }));
      } catch (error) {
        logger.warn(`[EmailController] Failed to fetch stored attachments:`, error);
      }

      logger.info(`[EmailController] Reply sent. Email ID: ${newEmail.id}, Thread ID: ${result.threadId}`);

      return out(200, {
        success: true,
        emailId: newEmail.id,
        threadId: result.threadId,
        attachments: storedAttachments,
      });
    } catch (error: any) {
      if (error instanceof AttachmentUploadError) {
        logger.error('[EmailController] Reply aborted — attachment upload failed', {
          failed: error.failedAttachments.map(f => f.name),
        });
        return out(422, {
          error: 'attachment_upload_failed',
          message: error.message,
          failedAttachments: error.failedAttachments,
        });
      }
      // Log only the safe fields. Provider SDKs (Gaxios/Graph) attach the
      // entire request config — including the raw MIME body + base64 attachment
      // bytes — to thrown errors. Logging `error` directly leaks that payload.
      logger.error('[EmailController] Failed to send email reply', {
        message: error?.message,
        code: error?.code,
        status: error?.response?.status,
      });
      return out(500, {
        error: 'Failed to send email reply',
        message: error?.message,
      });
    }
  };

  contacts = controller(api.email.contacts, async (input, reply) => {
    try {
      const { channelId } = input.params;
      if (!channelId) throw new ContractError(400, { error: 'channelId required' });

      const userId = input.user?.id;
      if (!userId) throw new ContractError(401, { error: 'Unauthenticated' });
      const isMember = await this.channelParticipantRepo.isParticipant(channelId, userId);
      if (!isMember) {
        throw new ContractError(403, { error: 'Not a member of this channel' });
      }

      const externalSource = await this.channelExternalSourceResolver.resolveForChannel(channelId);
      if (!externalSource) {
        return { contacts: [] };
      }

      let contacts: Array<{ name: UnreadableString | null; email: string }> = [];
      if (externalSource.sourceType === ExternalSourcePlatform.GOOGLE) {
        contacts = await GoogleService.listContacts(externalSource.credentials, externalSource.id);
      } else if (externalSource.sourceType === ExternalSourcePlatform.MICROSOFT) {
        // Microsoft's names are read directly (not through the gateway): boxed as the route marks them.
        contacts = (await MicrosoftDeskService.listContacts(externalSource.credentials, externalSource.id)).map(contact => ({
          ...contact,
          name: contact.name === null ? null : UnreadableString.make(contact.name),
        }));
      }
      reply.status(200);
      reply.header('Cache-Control', 'private, max-age=300, stale-while-revalidate=3600');
      return { contacts };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      logger.error('[EmailController] listContacts error:', {
        message: error?.message,
        status: error?.response?.status,
      });
      throw new ContractError(500, { error: 'Failed to list desk contacts' });
    }
  });

  people = controller(api.email.people, async (input, reply) => {
    try {
      // /people has no channel; /:channelId/people has one.
      const channelId = (input.params as { channelId?: string } | undefined)?.channelId;
      const userId = input.user?.id;
      if (!userId) throw new ContractError(401, { error: 'Unauthenticated' });
      if (channelId) {
        const isMember = await this.channelParticipantRepo.isParticipant(channelId, userId);
        if (!isMember) {
          throw new ContractError(403, { error: 'Not a member of this channel' });
        }
      }

      const cond =
        (channelId ? `channelId contains "${escapeYqlString(channelId)}" and ` : '') +
        `entity contains "support_desk" and permissions contains "${escapeYqlString(userId)}"`;

      const dedupeByEmail = (
        raws: Array<{ value: string; count: number }>,
      ): Array<{ name: string | null; email: string; count: number }> => {
        const byEmail = new Map<string, { name: string | null; email: string; count: number }>();
        for (const { value, count } of raws) {
          const m = value.match(/<([^>]+)>/);
          const email = (m ? m[1] : value).trim().toLowerCase();
          if (!email || !email.includes('@')) continue;
          const name = m ? value.slice(0, value.indexOf('<')).trim() || null : null;
          const existing = byEmail.get(email);
          if (existing) existing.count += count;
          else byEmail.set(email, { name, email, count });
        }
        return Array.from(byEmail.values()).sort((a, b) => b.count - a.count);
      };

      const grouping = (field: string): string =>
        `all(group(${field}) order(-count()) max(500) each(output(count())))`;
      const yql =
        `select * from ${mailSchema} where ${cond} ` +
        `| all(${grouping('from')} ${grouping('to')} ${grouping('cc')})`;
      const resp = await vespaClient.search<any>({
        yql,
        hits: 0,
        'ranking.profile': 'unranked',
      });

      // Bucket grouped entries by their field label (grouplist:from / :to / :cc).
      const byField: Record<string, Array<{ value: string; count: number }>> = {};
      const walk = (node: any): void => {
        for (const c of node?.children ?? []) {
          if (typeof c?.id === 'string' && c.id.startsWith('grouplist:') && c.label) {
            const bucket = (byField[c.label] ??= []);
            for (const g of c.children ?? []) {
              if (g?.value != null && g?.fields?.['count()'] != null) {
                bucket.push({ value: String(g.value), count: Number(g.fields['count()']) });
              }
            }
          }
          walk(c);
        }
      };
      walk(resp?.root ?? {});

      // Senders feed `from:`; recipients (to + cc, merged on dedupe) feed `to:`.
      const senders = dedupeByEmail(byField['from'] ?? []);
      const recipients = dedupeByEmail([...(byField['to'] ?? []), ...(byField['cc'] ?? [])]);

      reply.status(200);
      reply.header('Cache-Control', 'private, max-age=300, stale-while-revalidate=3600');
      return { senders, recipients };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      logger.error('[EmailController] listPeople error:', {
        message: error?.message,
      });
      throw new ContractError(500, { error: 'Failed to list desk people' });
    }
  });

  /** `email.channelPeople`: the same as `people`, for one channel (`people` reads the optional `params.channelId`). */
  channelPeople = controller(api.email.channelPeople, (input, reply) => this.people.fn(input as unknown as Parameters<typeof this.people.fn>[0], reply));

  clawAgents = controller(api.email.clawAgents, async (input, reply) => {
    try {
      const { channelId } = input.params;
      if (!channelId) throw new ContractError(400, { error: 'channelId required' });

      const userId = input.user?.id;
      const workspaceId = input.user?.workspaceId;
      if (!userId || !workspaceId) throw new ContractError(401, { error: 'Unauthenticated' });
      const isMember = await this.channelParticipantRepo.isParticipant(channelId, userId);
      if (!isMember) {
        throw new ContractError(403, { error: 'Not a member of this channel' });
      }

      const participantUserIds = new Set(
        await this.channelParticipantRepo.getBotAppParticipantUserIds(channelId),
      );
      if (participantUserIds.size === 0) {
        return { agents: [] };
      }

      // The member's workspace: Spaces user ids are per workspace, so the channel's.
      const allAgents = await listS2SClawAgents(workspaceId);
      const agents = allAgents
        .filter(a => a.spacesAppUserId && participantUserIds.has(a.spacesAppUserId))
        .map(a => ({ slug: a.slug, name: a.name, color: a.color }));

      reply.status(200);
      reply.header('Cache-Control', 'no-store');
      return { agents };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      logger.error('[EmailController] listClawAgents error:', {
        message: error?.message,
        status: error?.response?.status,
      });
      throw new ContractError(502, { error: 'Failed to list channel claw agents' });
    }
  });

  autoDraftTranscript = controller(api.email.autoDraftTranscript, async (input, reply) => {
    try {
      const { conversationId } = input.params;
      const channelId = (input.query.channelId as string | undefined)?.trim();
      if (!conversationId || !channelId) {
        throw new ContractError(400, { error: 'conversationId and channelId are required' });
      }

      const userId = input.user?.id;
      if (!userId) throw new ContractError(401, { error: 'Unauthenticated' });
      const isMember = await this.channelParticipantRepo.isParticipant(channelId, userId);
      if (!isMember) {
        throw new ContractError(403, { error: 'Not a member of this channel' });
      }

      const preference = await this.emailChannelPreferenceRepo.findByChannelId(channelId);
      const agentSlug = preference?.autoDraftAgentSlug?.trim() || 'draft-agent';
      const personaUserId = preference?.ownerUserId || null;
      if (!personaUserId) {
        return { available: false, messages: [] };
      }

      const transcript = await getConversationTranscript({
        agentSlug,
        conversationId,
        userId: personaUserId,
        // The insight is scoped to the current channel, so use the
        // authenticated viewer's verified workspace context to disambiguate
        // the persona's Spaces surface identity for the S2S Claw request.
        spacesWorkspaceId: input.user?.workspaceId,
      });

      reply.status(200);
      reply.header('Cache-Control', 'no-store');
      return { available: true, agentSlug, ...transcript };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      logger.error('[EmailController] getAutoDraftTranscript error:', {
        message: error?.message,
      });
      throw new ContractError(502, { error: 'Failed to fetch auto-draft transcript' });
    }
  });

  autoDraftContinue = controller(api.email.autoDraftContinue, async (input) => {
    try {
      const { conversationId } = input.params;
      const channelId = (input.body?.channelId as string | undefined)?.trim();
      if (!conversationId || !channelId) {
        throw new ContractError(400, { error: 'conversationId and channelId are required' });
      }

      const userId = input.user?.id;
      if (!userId) throw new ContractError(401, { error: 'Unauthenticated' });
      const isMember = await this.channelParticipantRepo.isParticipant(channelId, userId);
      if (!isMember) {
        throw new ContractError(403, { error: 'Not a member of this channel' });
      }

      const preference = await this.emailChannelPreferenceRepo.findByChannelId(channelId);
      const agentSlug = preference?.autoDraftAgentSlug?.trim() || 'draft-agent';
      // A chat of the user's own: claw-auth lets a person claim only `chat-` conversations.
      const targetConversationId = `chat-${uuidv4()}`;

      const forked = await forkClawConversation({
        agentSlug,
        sourceConversationId: conversationId,
        targetConversationId,
        userId,
        spacesWorkspaceId: input.user?.workspaceId,
        deviceSignature: input.body?.deviceSignature,
      });

      if (!forked.success) {
        logger.warn('[EmailController] continueAutoDraft: fork failed', {
          conversationId,
          agentSlug,
          error: forked.error,
        });
        throw new ContractError(409, { error: 'Auto-draft conversation is no longer available to continue' });
      }

      return { conversationId: targetConversationId, agentSlug };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      logger.error('[EmailController] continueAutoDraft error:', {
        message: error?.message,
      });
      throw new ContractError(502, { error: 'Failed to continue auto-draft' });
    }
  });

  composeEmail = controller(api.email.composeEmail, async (input) => {
    try {
      const {
        channelId,
        to,
        cc = [],
        bcc = [],
        subject,
        body,
      } = input.body as {
        channelId?: string;
        to?: string[];
        cc?: string[];
        bcc?: string[];
        subject?: string;
        body?: string;
      };
      const attachmentIds: string[] = Array.isArray(input.body.attachmentIds)
        ? input.body.attachmentIds
        : [];

      if (!channelId) {
        throw new ContractError(400, { error: 'channelId is required' });
      }
      if (!Array.isArray(to) || to.length === 0) {
        throw new ContractError(400, { error: 'At least one recipient is required' });
      }
      if (typeof subject !== 'string' || subject.trim().length === 0) {
        throw new ContractError(400, { error: 'Subject is required' });
      }
      const hasContent = typeof body === 'string' && body.trim().length > 0;
      if (!hasContent && attachmentIds.length === 0) {
        throw new ContractError(400, { error: 'Body or at least one attachment is required' });
      }

      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthenticated' });
      }

      const isMember = await this.channelParticipantRepo.isParticipant(channelId, userId);
      if (!isMember) {
        throw new ContractError(403, { error: 'Not a member of this channel' });
      }

      const channel = await this.channelRepo.findById(channelId);
      if (!channel) {
        throw new ContractError(404, { error: 'Channel not found' });
      }
      if (channel.type !== 'EMAIL') {
        throw new ContractError(400, { error: 'Channel must be of type EMAIL' });
      }

      const externalSource = await this.channelExternalSourceResolver.resolveForChannel(channel.id);
      if (!externalSource) {
        throw new ContractError(404, { error: 'External source not found for channel' });
      }

      const adapter = adapterRegistry.getAdapter(externalSource.name);
      if (!adapter.sendMailNew) {
        throw new ContractError(400, {
          error: `Provider ${externalSource.sourceType} does not support new mail`,
        });
      }

      const safeSubject = subject.trim();
      const safeBody = hasContent ? body : '';

      // Resolve send-as before dispatching so the provider sets the right
      // `From:` header (Gmail alias / Graph send-as / DL). Priority mirrors
      // the reply path:
      //   1. Admin-configured alias on EmailChannelPreference.sendAsEmail
      //   2. Bound mailbox from the OAuth integration (cleaned of legacy
      //      "Microsoft (foo@bar)" wrappers via extractEmailAddress)
      //   3. Owner's user-account email — last-resort fallback
      const preference = await this.emailChannelPreferenceRepo.findByChannelId(channel.id);
      let ownerEmail = '';
      if (preference?.ownerUserId) {
        const owner = await this.userRepo.findById(preference.ownerUserId);
        ownerEmail = owner?.email || '';
      }
      const fromEmail =
        preference?.sendAsEmail ||
        extractEmailAddress(externalSource.displayName) ||
        ownerEmail ||
        externalSource.displayName ||
        '';

      if (attachmentIds.length > 0) {
        const rows = await this.messageAttachmentRepo.findByIds(attachmentIds);
        const allowed = new Set(rows.filter(r => r.uploadedByUserId === userId).map(r => r.id));
        const denied = attachmentIds.filter(id => !allowed.has(id));
        if (denied.length > 0) {
          logger.warn('[EmailController] Compose blocked: unauthorized attachment ids', {
            userId,
            channelId,
            denied,
          });
          throw new ContractError(403, { error: 'Unauthorized attachment access' });
        }
      }

      const { attachments: preparedAttachments, stagedRowIds: stagedAttachmentRowIds } =
        await new ExternalAttachmentService().prepareOutboundAttachments({ attachmentIds });

      const inlineRewrite = applyInlineAttachments(safeBody, preparedAttachments);
      const outboundBody = inlineRewrite.body;
      const fileAttachments = inlineRewrite.attachments;
      const inlineCidByAttachmentId = inlineRewrite.inlineCidByAttachmentId;

      // Mock Desk short-circuit (test/dev only) — mirror the reply path. Capture
      // the composed mail into the in-memory mock mailbox instead of calling the
      // real provider when the source carries mock credentials and the flag is on.
      const isMockDeskSource =
        appConfig.isDeskMockEnabled &&
        parseMockDeskCredentials(externalSource.credentials).isMock;

      const sendResult = isMockDeskSource
        ? ((): { threadId: string; messageId?: string } => {
            const captured = mockDeskMailService.captureSentMail({
              kind: 'compose',
              channelId,
              from: fromEmail,
              to: [...new Set(to)],
              cc: [...new Set(cc)],
              bcc: [...new Set(bcc)],
              subject: safeSubject,
              body: outboundBody,
              attachmentCount: fileAttachments.length,
            });
            return { threadId: captured.threadId, messageId: captured.messageId };
          })()
        : await adapter.sendMailNew({
            encryptedCredentials: externalSource.credentials,
            sourceId: externalSource.id,
            subject: safeSubject,
            body: outboundBody,
            to: [...new Set(to)],
            cc: [...new Set(cc)],
            bcc: [...new Set(bcc)],
            ...(fromEmail && { fromEmailAddress: fromEmail }),
            ...(fileAttachments.length > 0 && { fileAttachments }),
          });

      const externalMessageId = sendResult.messageId || sendResult.threadId;

      try {
        let boardId: string | undefined =
          preference?.boardId ?? externalSource.boardId ?? undefined;
        if (!boardId) {
          const resolved = await resolveChannelDefaultBoard(db, channelId);
          boardId = resolved?.boardId;
        }

        const created = await emailService.createConversationWithEmail({
          channelId,
          userId,
          ...(boardId && { boardId }),
          emailSubject: safeSubject,
          emailBody: outboundBody,
          emailTo: [...new Set(to)],
          emailFrom: fromEmail,
          emailCc: [...new Set(cc)],
          emailBcc: [...new Set(bcc)],
          externalThreadId: sendResult.threadId,
          externalMessageId,
          receivedAt: new Date(),
          emailType: EmailType.COMPOSE,
          sentByUserId: userId,
        });

        if (!created || !('conversation' in created) || !('ticket' in created) || !('email' in created)) {
          logger.warn('[EmailController] composeEmail: conversation creation skipped', { created });
          return {
            success: true,
            sent: true,
            threadId: sendResult.threadId,
          };
        }

        const { conversation, ticket, email: newEmail } = created;

        // Audit trail + desk metrics: manual compose counts as an agent send.
        await emailService.recordEmailSentActivity(
          conversation.conversationId,
          newEmail.id,
          EmailType.COMPOSE,
          userId,
          newEmail.createdAt,
        );

        // Compose-only: the agent who composes a new email owns the resulting
        // ticket — assign it to them so it doesn't sit unassigned. Reply/Reply-all
        // on an existing thread never reaches this path and keeps its assignee.
        try {
          await repositories.tickets.updateTicketAssignee(ticket.id, userId, userId);
        } catch (error) {
          if (error instanceof ContractError) throw error;
          logger.warn('[EmailController] composeEmail: auto-assign to composer failed', {
            ticketId: ticket.id,
            userId,
            error: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }

        try {
          await this.externalMessageRepo.create({
            externalSourceId: externalSource.id,
            externalId: externalMessageId,
            externalThreadId: sendResult.threadId,
            entityId: newEmail.id,
            direction: MessageDirection.OUTGOING,
            entityType: ExternalEntityType.EMAIL,
          });
        } catch (error) {
          if (error instanceof ContractError) throw error;
          if (
            !(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
          ) {
            logger.warn('[EmailController] Failed to create ExternalMessage record:', error);
          }
        }

        if (stagedAttachmentRowIds.length > 0) {
          try {
            // Atomic two-phase rebind: if the second updateMany throws after
            // the first commits, the rows would otherwise be left with
            // entityType=EMAIL + entityId=newEmail.id but conversationId=NULL,
            // breaking any read path that filters attachments by both.
            // $transaction ensures all-or-nothing.
            await db.$transaction([
              db.messageAttachment.updateMany({
                where: { id: { in: stagedAttachmentRowIds } },
                data: {
                  entityType: AttachmentEntityType.EMAIL,
                  entityId: newEmail.id,
                },
              }),
              db.messageAttachment.updateMany({
                where: { id: { in: stagedAttachmentRowIds } },
                data: {
                  conversationId: conversation.conversationId,
                  channelId: conversation.channelId,
                },
              }),
            ]);
          } catch (error) {
            if (error instanceof ContractError) throw error;
            logger.warn(
              `[EmailController] Failed to rebind staged attachments to email ${newEmail.id}:`,
              error,
            );
          }

          if (inlineCidByAttachmentId.size > 0) {
            await Promise.allSettled(
              [...inlineCidByAttachmentId.entries()].map(async ([attId, cid]) => {
                const row = await db.messageAttachment.findUnique({
                  where: { id: attId },
                  select: { metadata: true },
                });
                const existing = (row?.metadata ?? {}) as Record<string, unknown>;
                await db.messageAttachment.update({
                  where: { id: attId },
                  data: { metadata: { ...existing, contentId: cid, isInline: true } },
                });
              }),
            );
          }
        }

        logger.info('[EmailController] email_sent', {
          event: 'email_sent',
          type: 'COMPOSE',
          channelName: channel.name,
          ticketId: ticket.id,
          userEmail: input.user?.email,
        });

        return {
          success: true,
          sent: true,
          ticketId: ticket.id,
          ticketXyneId: ticket.xyneId,
          conversationId: conversation.conversationId,
          channelId,
          emailId: newEmail.id,
          threadId: sendResult.threadId,
        };
      } catch (postSendError: any) {
        if (postSendError instanceof ContractError) throw postSendError;
        logger.error(
          '[EmailController] new email sent but failed to create local ticket/conversation',
          {
            channelId,
            threadId: sendResult.threadId,
            externalMessageId,
            message: postSendError?.message,
          },
        );

        if (stagedAttachmentRowIds.length > 0) {
          try {
            await db.messageAttachment.deleteMany({
              where: { id: { in: stagedAttachmentRowIds } },
            });
          } catch (cleanupError) {
            if (cleanupError instanceof ContractError) throw cleanupError;
            logger.warn(
              '[EmailController] Failed to clean up orphaned staged attachments',
              { stagedAttachmentRowIds, error: cleanupError },
            );
          }
        }
        return {
          success: true,
          sent: true,
          threadId: sendResult.threadId,
          warning:
            postSendError?.message ||
            'Email sent, but xyne could not record it. It will appear when the recipient replies.',
        };
      }
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      if (error instanceof AttachmentUploadError) {
        throw new ContractError(422, {
          error: 'attachment_upload_failed',
          message: error.message,
          failedAttachments: error.failedAttachments,
        });
      }

      const responseData = error?.response?.data;
      const oauthError =
        typeof responseData === 'object' && responseData !== null
          ? {
              providerError: responseData.error,
              providerErrorDescription: responseData.error_description,
              providerMessage:
                typeof responseData.error === 'object'
                  ? responseData.error.message
                  : undefined,
            }
          : undefined;
      logger.error('[EmailController] Failed to send new email', {
        message: error?.message,
        code: error?.code,
        status: error?.response?.status,
        ...oauthError,
      });
      throw new ContractError(500, {
        error: 'Failed to send new email',
        message: error?.message,
      });
    }
  });
}
