import { Prisma } from '@prisma/client';
import { EmailType, ActivityType, AttachmentEntityType } from '@xyne/shared';
import { hasText as hasValue, slackMrkdwnTemplate, type UnreadableString } from '@xyne/spec';
import { randomUUID } from 'crypto';
import { isEgressGatewayOn, sendExternal, uploadSlackFile } from '@/services/encryption/egress';
import { fileForEgressGateway, storageService } from '@/services/storage';
import { repositories } from '@/database/repositories';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { answerFact, gatewayAnswerFacts } from '@/services/callAi/gatewayLlm';
import { DatabaseClient } from '@/database/client';
import { ContractError } from '@/framework/api';
import { ConversationRepository } from '@/database/repositories/conversationRepository';
import { EmailRepository } from '@/database/repositories/emailRepository';
import { decrypt } from '@/services/encryptionService';
import { syncTicketEmailCount } from '@/database/syncTicketEmailCount';
import { extractSlackChannelId } from '@/integrations/core/deskSources';
import { dispatchEmailEventForEmailId } from '@/apps/core/emailUtils';
import { logger } from '@/utils/logger';
import { sendSlackReplyTx } from '@/bypassAcl/transactions/slackDeskService';

const TAG = '[SlackDeskService]';

/** Extensions for a file uploaded under a generic name (its real name is sealed). */
const GENERIC_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/zip': '.zip',
};

export class SlackDeskService {
  prisma = DatabaseClient.getInstance();
  private conversationRepo = new ConversationRepository();
  private emailRepo = new EmailRepository();

  async sendSlackReply(params: {
    conversationId: string;
    body: UnreadableString | undefined;
    userId: string;
    attachmentIds?: string[];
  }): Promise<{ emailId: string; slackTs: string }> {
    const { conversationId, body, userId, attachmentIds = [] } = params;

    // 1. Fetch conversation and thread info
    const conversation = await this.conversationRepo.findById(conversationId);
    if (!conversation) throw new Error(`Conversation not found: ${conversationId}`);

    // Only the sender's own files, still pending for this conversation, may be sent.
    const requested = new Set(attachmentIds);
    const rows = await repositories.messageAttachments.findByIds([...requested]);
    const allowed = rows.filter(r => r.uploadedByUserId === userId && r.entityId === `pending-email:${conversationId}`);
    if (allowed.length !== requested.size) throw new ContractError(403, { error: 'Unauthorized attachment access' });

    const emails = await this.emailRepo.findByConversationId(conversationId);
    if (emails.length === 0) throw new Error(`No emails in conversation ${conversationId}`);

    // Initial email has the thread_ts (externalThreadId)
    const initialEmail = emails[emails.length - 1];
    const threadTs = initialEmail.externalThreadId;
    if (!threadTs) throw new Error(`No thread_ts found for conversation ${conversationId}`);

    // Reply via the Slack channel this thread came from: a desk can hold several, and any email in
    // the conversation identifies it (a merge or an agent-started thread leaves the first one unlinked).
    const origin = await this.prisma.externalMessage.findFirst({
      where: { entityId: { in: emails.map(e => e.id) }, externalThreadId: threadTs },
      select: { externalSourceId: true },
      orderBy: { createdAt: 'asc' },
    });
    // Scoped to this desk: a channel rebound elsewhere must not keep receiving this desk's replies.
    let externalSource = origin
      ? await this.prisma.externalSource.findFirst({
          where: {
            id: origin.externalSourceId,
            channelId: conversation.channelId,
            sourceType: 'slack-desk',
          },
        })
      : null;
    if (!externalSource) {
      // Unlinked thread: only one Slack channel on the desk, ever, makes the guess safe.
      const candidates = await this.prisma.externalSource.findMany({
        where: { channelId: conversation.channelId, sourceType: 'slack-desk' },
        take: 2,
      });
      if (candidates.length > 1) {
        throw new Error(
          `Cannot route reply: conversation ${conversationId} is not linked to one of this desk's Slack channels`,
        );
      }
      externalSource = candidates[0] ?? null;
    }
    if (!externalSource) throw new Error(`No external source for channel ${conversation.channelId}`);

    // 2. Get Slack channel ID and bot token from credentials
    const decryptedCreds = decrypt(externalSource.credentials);
    const creds = JSON.parse(decryptedCreds) as { botOauthToken?: string; signingSecret?: string };
    if (!creds.botOauthToken) {
      throw new Error('No botOauthToken in ExternalSource credentials');
    }

    // Determine Slack channel ID from source name (slack-desk-C09RF2JQTE1 → C09RF2JQTE1)
    const slackChannelId = extractSlackChannelId(externalSource.name);
    if (!slackChannelId) {
      throw new Error(`Cannot extract Slack channel ID from source name: ${externalSource.name}`);
    }

    // 2b. Check for per-user Slack token (send-as-user)
    let authToken = creds.botOauthToken;
    let senderName = 'Xyne Bot';

    const userExternalToken = await this.prisma.userExternalToken.findUnique({
      where: { userId_provider: { userId, provider: 'slack' } },
    });
    if (userExternalToken) {
      authToken = decrypt(userExternalToken.encryptedToken);
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });
      senderName = user?.email ? `${user.name} <${user.email}>` : user?.name ?? senderName;
    }

    // The reply is sealed: the mrkdwn is built by compose and opened only inside the egress seal.
    let text: UnreadableString | null = null;
    if (body && hasValue(body)) {
      const built = await composeSafe(
        { template: slackMrkdwnTemplate, inputs: { html: body } },
        { workspaceId: conversation.workspaceId },
      );
      if (!built.unchanged) text = built.value;
    }
    if (!text && attachmentIds.length === 0) {
      throw new Error('Reply must have text or at least one attachment');
    }
    let messageTs = `att-${randomUUID()}`;
    let hasText = false;

    if (text) {
      const postMessage = async (token: string) => {
        const response = await sendExternal({
          direct: { url: 'https://slack.com/api/chat.postMessage', headers: { Authorization: `Bearer ${token}` } },
          body: { channel: slackChannelId, thread_ts: threadTs, text },
          workspaceId: conversation.workspaceId,
          operation: 'slack.chat.postMessage',
        });
        const raw = response.body;
        const data = (typeof raw === 'string' ? JSON.parse(raw || '{}') : raw ?? {}) as { ok?: unknown };
        const facts = await gatewayAnswerFacts('slackApiResult', response, conversation.workspaceId);
        return {
          ok: data.ok === true,
          error: answerFact(facts, 'error', 'externalId'),
          ts: answerFact(facts, 'ts', 'externalId'),
        };
      };

      let slackData = await postMessage(authToken);

      // Self-heal: if user token is revoked, delete it and retry with bot token
      if (
        !slackData.ok &&
        userExternalToken &&
        /token_revoked|invalid_auth|not_authed|account_inactive/.test(slackData.error || '')
      ) {
        logger.warn(`${TAG} User token revoked, falling back to bot token`, {
          userId,
          slackError: slackData.error,
        });
        await this.prisma.userExternalToken.delete({
          where: { id: userExternalToken.id },
        });
        authToken = creds.botOauthToken;
        senderName = 'Xyne Bot';
        slackData = await postMessage(authToken);
      }

      if (slackData.ok) {
        if (!slackData.ts) {
          throw new Error('Slack API returned ok but no message timestamp');
        }
        messageTs = slackData.ts;
        hasText = true;
      } else if (slackData.error !== 'no_text' || attachmentIds.length === 0) {
        // `no_text`: the editor's HTML held no text (an attachment-only reply), seen only by Slack.
        logger.error(`${TAG} Slack chat.postMessage failed`, {
          error: slackData.error,
          channel: slackChannelId,
          threadTs,
        });
        throw new Error(`Slack API error: ${slackData.error}`);
      }
    }

    // 3b. Upload reply attachments into the same Slack thread (best-effort). Collect
    //     the staged rows so we can rebind them to the reply email below.
    const stagedAttachmentRowIds: string[] = [];
    if (attachmentIds.length > 0) {
      try {
        for (const id of new Set(attachmentIds)) {
          const row = await repositories.messageAttachments.findById(id);
          if (!row) {
            logger.warn(`${TAG} Staged attachment not found`, { id });
            continue;
          }
          // One file failing must not stop the rest; only a sent file is recorded on the reply.
          try {
            await this.uploadAttachmentToSlack(creds.botOauthToken, slackChannelId, threadTs, row, conversation.workspaceId);
            stagedAttachmentRowIds.push(row.id);
          } catch (err) {
            logger.error(`${TAG} Failed to upload an attachment to Slack`, { id: row.id, err });
          }
        }
      } catch (err) {
        logger.error(`${TAG} Failed to upload attachments to Slack`, { err });
      }
    }

    // An attachment-only reply with no file sent reached Slack as nothing: it fails, and the files stay staged.
    if (!hasText && stagedAttachmentRowIds.length === 0) {
      throw new Error('None of the attachments could be sent to Slack');
    }

    // 4. Create Email + ExternalMessage dedup atomically.
    //    If the inbound webhook already processed this messageTs, the unique
    //    constraint on ExternalMessage fails and the transaction rolls back
    //    both records — no duplicate Email.
    let email: { id: string; createdAt: Date };
    try {
      email = await sendSlackReplyTx(this, initialEmail, hasText, body, senderName, conversationId, conversation, threadTs, messageTs, userId, externalSource);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // Webhook already processed this message — look up the existing record
        const existing = await this.prisma.externalMessage.findUnique({
          where: {
            externalSourceId_externalId: {
              externalSourceId: externalSource.id,
              externalId: messageTs,
            },
          },
          select: { entityId: true },
        });
        if (existing?.entityId) {
          logger.info(`${TAG} Webhook already processed this message`, { messageTs });
          return { emailId: existing.entityId, slackTs: messageTs };
        }
      }
      throw err;
    }

    if (stagedAttachmentRowIds.length > 0) {
      await this.prisma.messageAttachment.updateMany({
        where: { id: { in: stagedAttachmentRowIds } },
        data: {
          entityType: AttachmentEntityType.EMAIL,
          entityId: email.id,
          conversationId,
          channelId: conversation.channelId,
        },
      }).catch(err => logger.error(`${TAG} Failed to rebind attachments to reply email`, { err }));
    }

    await syncTicketEmailCount(this.prisma, conversationId);
    void dispatchEmailEventForEmailId(email.id);

    // 6. Record SLA first-response time
    try {
      await this.prisma.ticket.updateMany({
        where: { conversationId, firstRespondedAt: null },
        data: { firstRespondedAt: email.createdAt },
      });
    } catch (err) {
      logger.error(`${TAG} Failed to record first response time`, { conversationId, err });
    }

    // 7. Audit trail + desk metrics: manual agent reply
    try {
      const tickets = await this.prisma.ticket.findMany({
        where: { conversationId },
        select: { id: true, channelId: true },
      });
      await this.prisma.ticketActivity.createMany({
        data: tickets.map(ticket => ({
          ticketId: ticket.id,
          updatedBy: userId,
          workspaceId: conversation.workspaceId,
          timestamp: email.createdAt,
          activityType: ActivityType.EMAIL_SENT,
          channelId: ticket.channelId,
          value: {
            field: 'emailSent',
            emailId: email.id,
            emailType: EmailType.REPLY,
          } as Prisma.InputJsonValue,
        })),
        skipDuplicates: true,
      });
    } catch (err) {
      logger.error(`${TAG} Failed to record email sent activity`, { conversationId, err });
    }

    logger.info(`${TAG} Reply sent to Slack`, {
      conversationId,
      slackChannelId,
      messageTs,
      emailId: email.id,
    });

    return { emailId: email.id, slackTs: messageTs };
  }

  /**
   * One staged file into the Slack thread. With the egress gateway the file is not read here: the gateway gets it
   * encrypted for itself and sends it to Slack. Without the gateway it is read and sent here.
   */
  private async uploadAttachmentToSlack(
    botToken: string,
    slackChannelId: string,
    threadTs: string,
    /** A staged attachment's name is sealed (MessageAttachment.originalFilename). */
    row: { url: string; mimetype: string; originalFilename: string | UnreadableString },
    workspaceId: string,
  ): Promise<void> {
    const sealed = isEgressGatewayOn() ? await fileForEgressGateway(row.url) : null;
    if (isEgressGatewayOn() && !sealed) throw new Error('The file could not be prepared for the egress gateway');
    const buffer = sealed ? null : await storageService.getFileBuffer(row.url);
    // A sealed name cannot go in the form-encoded / multipart upload: the file is uploaded under
    // a generic name and the real one is set as its title (a whole JSON value) on completion.
    const plainName = typeof row.originalFilename === 'string' ? row.originalFilename : null;
    const uploadName = plainName ?? `attachment${GENERIC_EXTENSIONS[row.mimetype] ?? ''}`;

    const getResp = await fetch('https://slack.com/api/files.getUploadURLExternal', {
      method: 'POST',
      headers: { Authorization: `Bearer ${botToken}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ filename: uploadName, length: String(sealed?.size ?? buffer!.length) }),
    });
    const getData = (await getResp.json()) as { ok: boolean; error?: string; upload_url?: string; file_id?: string };
    if (!getData.ok || !getData.upload_url || !getData.file_id) {
      throw new Error(`files.getUploadURLExternal failed: ${getData.error ?? 'unknown'}`);
    }

    if (sealed) {
      await uploadSlackFile({ url: getData.upload_url, file: await sealed.open(), size: sealed.size, workspaceId });
    } else {
      const form = new FormData();
      form.append('file', new Blob([buffer!], { type: row.mimetype || 'application/octet-stream' }), uploadName);
      const uploadResp = await fetch(getData.upload_url, { method: 'POST', body: form });
      if (!uploadResp.ok) {
        throw new Error(`Slack upload_url POST failed: ${uploadResp.status}`);
      }
    }

    const authorization = `Bearer ${botToken}`;
    const completeResp = await sendExternal({
      direct: { url: 'https://slack.com/api/files.completeUploadExternal', headers: { Authorization: authorization } },
      body: {
        files: [{ id: getData.file_id, title: row.originalFilename }],
        channel_id: slackChannelId,
        thread_ts: threadTs,
      },
      workspaceId,
      // The answer comes back encrypted for this lane: `ok` (a boolean) is read as it is, the
      // error code as a fact.
      operation: 'slack.files.completeUploadExternal',
    });
    const rawComplete = completeResp.body;
    const completeData = (typeof rawComplete === 'string' ? JSON.parse(rawComplete || '{}') : rawComplete ?? {}) as { ok?: unknown };
    if (completeData.ok !== true) {
      const facts = await gatewayAnswerFacts('slackApiResult', completeResp, workspaceId);
      throw new Error(`files.completeUploadExternal failed: ${facts.error?.externalId ?? 'unknown'}`);
    }
    logger.info(`${TAG} Uploaded attachment to Slack thread`, { name: uploadName, threadTs });
  }
}

export const slackDeskService = new SlackDeskService();

