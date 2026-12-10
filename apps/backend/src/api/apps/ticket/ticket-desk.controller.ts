import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import type { BoardMetadata } from '@xyne/shared';
import { DeskType, EmailType, ExternalEntityType, MessageDirection, isDeskChannelType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { z } from 'zod';
import { appPermission, botChannel } from '@/apps/access';
import { applyAppDeskInboundAssignment } from '@/bypassAcl/appServices';
import { repositories } from '@/database/repositories';
import { EmailChannelPreferenceRepository } from '@/database/repositories/emailChannelPreferenceRepository';
import { ExternalMessageRepository } from '@/database/repositories/externalMessageRepository';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { ContractError, controller } from '@/framework/api';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import { scopeExternalMessageIdToSource } from '@/integrations/core/deskSources';
import { uploadMultiple } from '@/middleware/upload';
import { emailService } from '@/services/emailService';
import { uploadFiles } from '@/services/fileUploadService';
import { ticketAssignmentService, primaryUserIdOf } from '@/services/ticketAssignmentService';
import {
  buildPartialCustomFieldWritePayload,
  syncCustomFieldValues,
  type CustomFieldWritePayload,
} from '@/services/ticketCustomFieldService';
import type { DuplicateScopeFieldValue } from '@/services/ticketDuplicateService';
import { evaluateAssignmentRule } from '@/utils/assignmentEngine';
import { acquireLock, releaseLock, type LockHandle } from '@/utils/distributedLock';
import { extractEmailAddress } from '@/utils/email';
import { logger } from '@/utils/logger';
import { syncConversationTicketMdFromPrismaTicket } from '@/utils/ticketMd';
import { prismaClient } from '../../../apps/controllers/ticketController';
import { buildEmailTicketAcknowledgmentBody } from '../../../apps/core/emailUtils';

// ─── Desk tickets from apps (/apps/ticket/createEmailTicket, /apps/ticket/appDeskInbound) ──
// Email-thread tickets, stored as Gmail-ingested ones are (the Email table). The app's install must
// hold the permission and the bot must be in the body's channel, as requirePermission and
// validateChannelAccessForPost checked on the Express routes. Refusals answer as they always have.

const externalSourceRepo = new ExternalSourceRepository();
const externalMessageRepo = new ExternalMessageRepository();
const emailChannelPreferenceRepo = new EmailChannelPreferenceRepository();

const internalError = () => new ContractError(500, { error: 'Internal server error', code: 'INTERNAL_ERROR' });

/**
 * POST /apps/ticket/createEmailTicket (201): an email-type ticket on behalf of an external sender,
 * shown as an email thread like a Gmail-ingested ticket. When the desk's mailbox can send, the
 * acknowledgment email goes out first and its provider thread is claimed before the ticket exists.
 */
export const createEmailTicket = controller(
  api.apps.ticket.createEmailTicket,
  { checks: { permission: appPermission('tickets:write'), channel: botChannel({ allowDm: false }) } },
  async ({ body: requestBody, user }, reply) => {
    try {
      const { channelId, subject, body, senderEmail, boardId, priority, assignedToEmail, assignedUserGroupAlias, stageName, ticketType } =
        requestBody;

      const userId = user!.id;
      const workspaceId = user!.workspaceId;

      const channel = await repositories.channels.findById(channelId);
      if (!channel) {
        throw new ContractError(404, { error: `Channel with ID ${channelId} not found`, code: 'CHANNEL_NOT_FOUND' });
      }

      const channelPref = await prismaClient.emailChannelPreference.findUnique({
        where: { channelId },
        select: { sendAsEmail: true, ownerUserId: true, boardId: true, deskType: true },
      });

      const boardIdToConfigure = boardId || undefined;

      if (boardIdToConfigure) {
        const board = await prismaClient.board.findUnique({
          where: { id: boardIdToConfigure },
          select: { id: true, projectId: true },
        });
        if (!board) {
          throw new ContractError(404, { error: `Board with ID ${boardIdToConfigure} not found`, code: 'BOARD_NOT_FOUND' });
        }
        await emailChannelPreferenceRepo.upsert({
          channelId,
          deskType: (channelPref?.deskType ?? DeskType.EMAIL) as DeskType,
          boardId: boardIdToConfigure,
        });
      }

      const effectiveBoardId = boardIdToConfigure || channelPref?.boardId;
      if (!effectiveBoardId) {
        throw new ContractError(503, {
          error: 'Email desk board is not configured. Set email_channel_preferences.boardId or pass boardId in the request body.',
          code: 'MISCONFIGURED',
        });
      }

      // Resolve recipientEmail using same 3-level priority as outbound reply sender:
      //   1. EmailChannelPreference.sendAsEmail — admin-configured alias (highest priority)
      //   2. ExternalSource.displayName — connected mailbox from OAuth integration
      //   3. Desk owner's user email — last-resort fallback
      const externalSource = await externalSourceRepo.findChannelSource(channelId, {
        sourceTypes: ['google', 'microsoft'],
      });
      const ownerUser = channelPref?.ownerUserId ? await repositories.users.findById(channelPref.ownerUserId) : null;

      const recipientEmail = channelPref?.sendAsEmail || extractEmailAddress(externalSource?.displayName ?? '') || ownerUser?.email;

      if (!recipientEmail) {
        throw new ContractError(503, { error: 'Channel recipient email is not configured', code: 'MISCONFIGURED' });
      }

      // Resolve assignedToEmail → userId (same as createTicket)
      let assignedTo: string | undefined;
      if (assignedToEmail) {
        const assignee = await repositories.users.findByEmail(assignedToEmail, workspaceId);
        if (!assignee) {
          throw new ContractError(404, { error: `User with email ${assignedToEmail} not found`, code: 'USER_NOT_FOUND' });
        }
        assignedTo = assignee.id;
      }

      // Resolve assignedUserGroupAlias → userGroupId (same as createTicket)
      let userGroupId: string | undefined;
      if (assignedUserGroupAlias) {
        const userGroup = await repositories.userGroups.findByAlias(assignedUserGroupAlias, workspaceId);
        if (!userGroup) {
          throw new ContractError(404, {
            error: `User group with alias ${assignedUserGroupAlias} not found`,
            code: 'USER_GROUP_NOT_FOUND',
          });
        }
        userGroupId = userGroup.id;
      }

      let pendingFullRoleAssignment = false;
      let resolvedAssignedTo = assignedTo;

      // Avoid UUID→provider thread ID races with webhooks:
      // 1) send acknowledgment email first and claim the provider thread immediately,
      // 2) create the desk ticket with real external IDs,
      // 3) link ExternalMessage to the Email row.
      let externalThreadId: string;
      let externalMessageId: string;
      let claimedExternalMessageId: string | undefined;

      const mailAdapter = externalSource ? adapterRegistry.getAdapter(externalSource.name) : null;
      const canSendViaProvider = !!(externalSource && mailAdapter?.sendMailNew);

      if (canSendViaProvider) {
        const acknowledgmentBody = buildEmailTicketAcknowledgmentBody(subject, body);
        let sent: { threadId: string; messageId?: string };
        try {
          sent = await mailAdapter!.sendMailNew!({
            encryptedCredentials: externalSource!.credentials,
            sourceId: externalSource!.id,
            subject,
            body: acknowledgmentBody,
            to: [senderEmail],
            cc: [],
            bcc: [],
            fromEmailAddress: recipientEmail,
          });
        } catch (sendErr) {
          logger.error('[Apps Email Ticket Creation] Failed to send acknowledgment email:', sendErr);
          throw new ContractError(502, { error: 'Failed to send initial email via provider', code: 'EMAIL_SEND_FAILED' });
        }

        externalThreadId = sent.threadId;
        externalMessageId = sent.messageId || sent.threadId;

        // Claim thread before ticket creation so Gmail/MS webhooks dedupe instead of
        // spawning a second ticket while we persist the conversation.
        try {
          const claimed = await prismaClient.externalMessage.create({
            data: {
              externalSourceId: externalSource!.id,
              externalId: externalMessageId,
              externalThreadId,
              messageId: externalMessageId,
              direction: MessageDirection.OUTGOING,
              entityType: ExternalEntityType.EMAIL,
              workspaceId,
            },
          });
          claimedExternalMessageId = claimed.id;
        } catch (claimErr) {
          if (claimErr instanceof Prisma.PrismaClientKnownRequestError && claimErr.code === 'P2002') {
            throw new ContractError(409, { error: 'Duplicate ticket', code: 'DUPLICATE' });
          }
          throw claimErr;
        }
      } else {
        if (externalSource) {
          logger.warn(
            `[Apps Email Ticket Creation] Adapter "${externalSource.name}" does not support sendMailNew — using local-only thread ids`,
          );
        }
        externalThreadId = randomUUID();
        externalMessageId = externalThreadId;
      }

      let result: Awaited<ReturnType<typeof emailService.createConversationWithEmail>>;
      try {
        result = await emailService.createConversationWithEmail({
          channelId,
          userId,
          emailSubject: subject,
          emailBody: body,
          emailFrom: senderEmail,
          emailTo: [recipientEmail],
          externalThreadId,
          externalMessageId,
          ticketMetadata: {
            reporterEmail: extractEmailAddress(senderEmail) ?? senderEmail.trim().toLowerCase(),
            fromEmailAddress: senderEmail,
          },
          receivedAt: new Date(),
          emailType: EmailType.COMPOSE,
          sentByUserId: userId,
          ...(effectiveBoardId && { boardId: effectiveBoardId }),
        });
      } catch (createErr) {
        if (claimedExternalMessageId) {
          await prismaClient.externalMessage.delete({ where: { id: claimedExternalMessageId } }).catch(cleanupErr => {
            logger.warn('[Apps Email Ticket Creation] Failed to release thread claim after create error', {
              claimedExternalMessageId,
              cleanupErr,
            });
          });
        }
        throw createErr;
      }

      if (result && 'blocked' in result && result.blocked) {
        if (claimedExternalMessageId) {
          await prismaClient.externalMessage.delete({ where: { id: claimedExternalMessageId } }).catch(() => undefined);
        }
        throw new ContractError(403, { error: 'Ticket creation blocked by configuration', code: 'BLOCKED' });
      }

      if (result && 'isDuplicate' in result && result.isDuplicate) {
        throw new ContractError(409, { error: 'Duplicate ticket', code: 'DUPLICATE' });
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { ticket, conversation, email: initialEmail } = result as { ticket: any; conversation: any; email: any };

      // Audit trail + desk metrics: outbound compose counts as an agent send.
      await emailService.recordEmailSentActivity(conversation.conversationId, initialEmail.id, EmailType.COMPOSE, userId, initialEmail.createdAt);

      if (claimedExternalMessageId) {
        await prismaClient.externalMessage.update({
          where: { id: claimedExternalMessageId },
          data: {
            entityId: initialEmail.id,
            messageId: initialEmail.id,
          },
        });
        logger.info(`[Apps Email Ticket Creation] Acknowledgment sent, threadId=${externalThreadId} ticket=${ticket.id}`);
      }

      // Duplicate detection runs inside emailService.createConversationWithEmail.

      // Apply optional fields to the created ticket
      if (
        priority !== undefined ||
        resolvedAssignedTo !== undefined ||
        userGroupId !== undefined ||
        stageName !== undefined ||
        ticketType !== undefined
      ) {
        const ticketUpdate: Record<string, unknown> = {};

        if (priority !== undefined) ticketUpdate.priority = priority;
        if (resolvedAssignedTo !== undefined) ticketUpdate.assignedTo = resolvedAssignedTo;
        if (userGroupId !== undefined) ticketUpdate.userGroupId = userGroupId;
        if (ticketType !== undefined) ticketUpdate.ticketType = ticketType;

        if (stageName !== undefined) {
          const stage = await prismaClient.stage.findFirst({
            where: { boardId: ticket.boardId, name: stageName },
            select: { name: true },
          });
          if (!stage) {
            throw new ContractError(400, {
              error: `Stage "${stageName}" does not exist on board ${ticket.boardId}`,
              code: 'STAGE_NOT_FOUND',
            });
          }
          ticketUpdate.stageName = stage.name;
        }

        if (Object.keys(ticketUpdate).length > 0) {
          const updatedTicket = await prismaClient.ticket.update({
            where: { id: ticket.id },
            data: ticketUpdate,
          });
          await syncConversationTicketMdFromPrismaTicket(prismaClient, updatedTicket);
        }
      }

      // Full role assignment
      if (userGroupId && !assignedTo) {
        try {
          const boardRow = await prismaClient.board.findUnique({
            where: { id: ticket.boardId },
            select: { metadata: true },
          });
          const boardMetadata = boardRow?.metadata as BoardMetadata | undefined;

          if (boardMetadata?.fullRoleAssignment === true) {
            pendingFullRoleAssignment = true;
          } else {
            const assignmentResult = await evaluateAssignmentRule(
              userGroupId,
              ticket.boardId,
              undefined,
              undefined,
              ticket.projectId,
              ticket.channelId ?? null,
            );
            if (assignmentResult.assignedUserId) {
              resolvedAssignedTo = assignmentResult.assignedUserId;
              const updatedTicket = await prismaClient.ticket.update({
                where: { id: ticket.id },
                data: { assignedTo: resolvedAssignedTo },
              });
              await syncConversationTicketMdFromPrismaTicket(prismaClient, updatedTicket);
            }
          }
        } catch (error) {
          logger.error('[Apps Email Ticket Creation] Error during auto-assignment:', error);
        }
      }

      if (pendingFullRoleAssignment && userGroupId && ticket.id) {
        try {
          const fullRoles = await ticketAssignmentService.assignFullRolesToTicket({
            ticketId: ticket.id,
            userGroupId,
            boardId: ticket.boardId,
            createdBy: userId,
            projectId: ticket.projectId,
            channelId: ticket.channelId ?? null,
          });
          const primaryUserId = primaryUserIdOf(fullRoles);
          if (primaryUserId) {
            const updatedTicket = await prismaClient.ticket.update({
              where: { id: ticket.id },
              data: { assignedTo: primaryUserId },
            });
            await syncConversationTicketMdFromPrismaTicket(prismaClient, updatedTicket);
          }
        } catch (error) {
          logger.error('[Apps Email Ticket Creation] Error during full role assignment:', error);
        }
      }

      reply.status(201);
      return {
        ticketId: ticket?.id,
        xyneId: ticket?.xyneId,
        conversationId: conversation?.conversationId,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[TicketController] createEmailTicket error:', error);

      if (error instanceof Error) {
        if (error.message.includes('not found') || error.message.includes('No stages found')) {
          throw new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
        }
        if (error.message.includes('boardId configured') || error.message.includes('not configured')) {
          throw new ContractError(503, { error: error.message, code: 'MISCONFIGURED' });
        }
      }

      throw internalError();
    }
  },
);

type FormFieldValidationError = { error: string; code: 'VALIDATION_ERROR' };

const additionalFormFieldsRecord = z.record(z.string(), z.unknown());

/**
 * POST /apps/ticket/appDeskInbound: a message an app desk received, JSON or multipart (`files`).
 * The first message of a thread creates the ticket (201, `isNew: true`); later ones are appended
 * to it (200). `additionalFormFields` that fail their checks are skipped and listed in
 * `validationErrors`; the message is stored either way.
 */
export const appDeskInbound = controller(
  api.apps.ticket.appDeskInbound,
  {
    checks: { permission: appPermission('desk:write'), channel: botChannel({ allowDm: false }) },
    upload: uploadMultiple,
    invalidRequest: (issues) => {
      logger.warn('[AppDeskInbound] returning 400: payload validation failed', { schemaIssues: issues });
      return new ContractError(400, { error: 'Validation error', code: 'VALIDATION_ERROR', details: issues });
    },
  },
  async ({ body: requestBody, user, app, files: uploaded }, reply) => {
    // Request arrival, as near as the handler can see it (after the upload step).
    const receivedAt = Date.now();
    let creationLock: LockHandle | null = null;
    try {
      const additionalFormFieldValidationErrors: FormFieldValidationError[] = [];

      // Multipart sends additionalFormFields as JSON text. Text that is not JSON drops the fields
      // (reported in validationErrors); JSON that is not an object is a bad request.
      let additionalFormFields: Record<string, unknown> | undefined;
      const rawAdditionalFormFields = requestBody.additionalFormFields;
      if (typeof rawAdditionalFormFields === 'string') {
        let parsed: unknown;
        let parsedOk = false;
        try {
          parsed = JSON.parse(rawAdditionalFormFields);
          parsedOk = true;
        } catch {
          logger.warn('[AppDeskInbound] additionalFormFields is not valid JSON - ignoring all additional form fields', {
            channelId: requestBody.channelId,
            threadId: requestBody.threadId,
            rawAdditionalFormFields: rawAdditionalFormFields.slice(0, 500),
          });
          additionalFormFieldValidationErrors.push({
            error: 'additionalFormFields must be valid JSON',
            code: 'VALIDATION_ERROR',
          });
        }
        if (parsedOk) {
          const checked = additionalFormFieldsRecord.safeParse(parsed);
          if (!checked.success) {
            const details = checked.error.issues.map(issue => ({ ...issue, path: ['additionalFormFields', ...issue.path] }));
            logger.warn('[AppDeskInbound] returning 400: payload validation failed', { schemaIssues: details });
            throw new ContractError(400, { error: 'Validation error', code: 'VALIDATION_ERROR', details });
          }
          additionalFormFields = checked.data;
        }
      } else {
        additionalFormFields = rawAdditionalFormFields;
      }

      const files = (uploaded ?? []).filter(file => file.fieldname === 'files');
      const thumbnails = (uploaded ?? []).filter(file => file.fieldname === 'thumbnails');

      logger.info('[AppDeskInbound] payload received', {
        channelId: requestBody.channelId,
        threadId: requestBody.threadId,
        externalId: requestBody.externalId,
        subject: requestBody.subject,
        senderName: requestBody.senderName,
        senderEmail: requestBody.senderEmail,
        bodyLength: typeof requestBody.body === 'string' ? requestBody.body.length : 0,
        additionalFormFields,
        receivedKeys: Object.keys(requestBody),
        fileFields: uploaded ? { files: files.length, thumbnails: thumbnails.length } : undefined,
      });

      const {
        channelId,
        threadId,
        externalId: bodyExternalId,
        subject,
        body,
        senderEmail,
        senderName,
        timestamp,
        assignedToEmail,
        assignedUserGroupAlias,
      } = requestBody;

      const userId = user!.id;
      const workspaceId = user!.workspaceId!;

      if (thumbnails.length) {
        logger.warn('[AppDeskInbound] thumbnails received but not used - ignoring them', {
          channelId,
          threadId,
          thumbnailCount: thumbnails.length,
        });
      }
      const emailBody = body ?? '';
      if (!emailBody && files.length === 0) {
        logger.warn('[AppDeskInbound] returning 400: no body and no files', {
          channelId,
          threadId,
          bodyProvided: body !== undefined,
          filesFieldCount: files.length,
          fileFields: [...new Set((uploaded ?? []).map(file => file.fieldname))],
        });
        throw new ContractError(400, { error: 'body or at least one file is required', code: 'VALIDATION_ERROR' });
      }

      const channel = await repositories.channels.findById(channelId);
      if (!channel) {
        logger.warn('[AppDeskInbound] returning 404: channel not found', { channelId, threadId });
        throw new ContractError(404, { error: `Channel with ID ${channelId} not found`, code: 'CHANNEL_NOT_FOUND' });
      }

      const channelPref = await prismaClient.emailChannelPreference.findUnique({
        where: { channelId },
        select: { sendAsEmail: true, ownerUserId: true, boardId: true },
      });
      if (!channelPref || !isDeskChannelType(channel.type)) {
        logger.warn('[AppDeskInbound] returning 400: channel is not a desk channel', {
          channelId,
          threadId,
          channelType: channel.type,
          hasEmailChannelPreference: !!channelPref,
          isDeskChannelType: isDeskChannelType(channel.type),
        });
        throw new ContractError(400, { error: 'Channel is not a desk channel', code: 'NOT_DESK_CHANNEL' });
      }

      const installedAppId = app?.installedAppId || undefined;
      if (!installedAppId) {
        logger.warn('[AppDeskInbound] returning 403: app identity not established', { channelId, threadId });
        throw new ContractError(403, { error: 'App identity not established', code: 'APP_NOT_CONNECTED' });
      }
      const externalSource = await externalSourceRepo.findChannelAppSource(channelId, installedAppId);
      if (!externalSource) {
        logger.warn('[AppDeskInbound] returning 403: app is not connected to this channel', {
          channelId,
          threadId,
          installedAppId,
        });
        throw new ContractError(403, { error: 'App is not connected to this channel', code: 'APP_NOT_CONNECTED' });
      }
      if (!externalSource.isActive) {
        logger.warn('[AppDeskInbound] returning 409: app desk is disconnected', {
          channelId,
          threadId,
          installedAppId,
          externalSourceId: externalSource.id,
        });
        throw new ContractError(409, { error: 'App desk is disconnected', code: 'DESK_DISCONNECTED' });
      }

      const externalThreadId = threadId;
      // Prefer the app's send time; otherwise request arrival, not processing time, so
      // lock waits and slow uploads can't reorder a thread.
      const arrivedAt = timestamp ? new Date(timestamp) : new Date(receivedAt);
      const appExternalId = bodyExternalId || randomUUID();
      // Source-namespaced, and written to BOTH Email.externalMessageId and
      // ExternalMessage.externalId. Those two columns are the same identifier
      // throughout this repo (core.ts writes normalizedData.externalId to both,
      // emailService.ts:2517 copies one into the other), and joins rely on that —
      // so the namespace has to be applied on both sides or not at all. Applying it
      // is what stops two apps on one channel from colliding on a shared id, since
      // Email's unique is (externalMessageId, channelId) and the id is app-chosen.
      const externalMessageId = scopeExternalMessageIdToSource(externalSource.id, appExternalId);

      let customFieldValues: CustomFieldWritePayload | undefined;
      let emailFrom = (senderName && senderEmail && `${senderName} <${senderEmail}>`) || senderName || senderEmail || '';
      if (!emailFrom) {
        const botUser = await repositories.users.findById(userId);
        emailFrom = botUser?.email ? `${botUser.name} <${botUser.email}>` : (botUser?.name ?? 'External user');
        logger.warn('[AppDeskInbound] senderName/senderEmail not sent - using app bot user as sender', {
          channelId,
          threadId,
          senderNameReceived: senderName,
          senderEmailReceived: senderEmail,
          fallbackEmailFrom: emailFrom,
        });
      }
      if (!senderEmail) {
        logger.warn('[AppDeskInbound] senderEmail not sent - reporterEmail will not be set; fromEmailAddress falls back to senderName', {
          channelId,
          threadId,
          senderNameReceived: senderName,
        });
      }
      const uploadedFiles = files.length > 0 ? await uploadFiles(files) : [];

      const ownerUser = channelPref.ownerUserId ? await repositories.users.findById(channelPref.ownerUserId) : null;
      // The desk's own address comes from its mailbox source, never from the app
      // binding — an app-desk displayName is the app's name and holds no address, so
      // reading it here would skip a perfectly good mailbox for the owner's personal
      // address on any EMAIL desk without sendAsEmail.
      const mailboxSource = await externalSourceRepo.findChannelSource(channelId, {
        sourceTypes: ['google', 'microsoft', 'zoho'],
      });
      const recipientEmail =
        channelPref.sendAsEmail ||
        extractEmailAddress(mailboxSource?.displayName ?? '') ||
        ownerUser?.email ||
        `desk-${channelId}@apps.xyne.ai`;

      if (!channelPref.sendAsEmail) {
        logger.warn('[AppDeskInbound] channel has no sendAsEmail - recipient email resolved via fallback', {
          channelId,
          threadId,
          mailboxSourceDisplayName: mailboxSource?.displayName,
          ownerUserEmail: ownerUser?.email,
          recipientEmail,
        });
      }

      logger.info('[AppDeskInbound] received', {
        channelId,
        threadId: externalThreadId,
        externalId: appExternalId,
        externalMessageId,
        externalIdProvided: !!bodyExternalId,
        from: emailFrom,
        recipientEmail,
        hasBody: emailBody.length > 0,
        fileCount: uploadedFiles.length,
        appUserId: userId,
      });

      // `externalId` must identify a message uniquely within the source, not just
      // within its thread. Email's unique is (externalMessageId, channelId), so an
      // id reused under a second thread cannot be stored.
      // Scoped first, then the raw id: source-scoping (#1248) is recent, so an id
      // this app pushed before it is stored unscoped.
      const existingLink =
        (await externalMessageRepo.findByExternalId(externalSource.id, externalMessageId)) ??
        (await externalMessageRepo.findByExternalId(externalSource.id, appExternalId));
      if (existingLink && existingLink.externalThreadId !== externalThreadId) {
        logger.warn('[AppDeskInbound] externalId reused across threads — rejecting', {
          channelId,
          externalId: appExternalId,
          externalMessageId,
          incomingThreadId: externalThreadId,
          alreadyUsedByThreadId: existingLink.externalThreadId,
          externalSourceId: externalSource.id,
        });
        throw new ContractError(409, {
          error:
            `externalId "${appExternalId}" is already in use by thread "${existingLink.externalThreadId}". ` +
            'externalId must be unique per app, not per thread — send a globally unique id ' +
            '(for example your message id combined with your thread id).',
          code: 'EXTERNAL_ID_NOT_UNIQUE',
        });
      }

      // Thread continuation is source-scoped via the app's ExternalMessage link; the
      // channel-scoped fallback only covers pre-existing threads with a missing link
      // (self-healed by the externalSourceLink write below). Do not remove the fallback.
      let collisionLogged = false;
      const findThreadEmail = async () => {
        const linkedMessage = await externalMessageRepo.findByThreadId(externalSource.id, externalThreadId, ExternalEntityType.EMAIL);
        let threadEmail = linkedMessage?.entityId ? await repositories.emails.findById(linkedMessage.entityId) : null;
        if (!threadEmail) {
          const candidate = await repositories.emails.findFirstByThreadAndChannel(externalThreadId, channelId);
          if (candidate) {
            // The candidate matched on (threadId, channelId) alone, which says nothing
            // about who owns it. On a shared desk another app — or the mailbox — can
            // already own that thread, and adopting it would file this app's message
            // into someone else's ticket. Only adopt a thread no other source claims.
            const conversationEmails = await repositories.emails.findByConversationId(candidate.conversationId);
            const foreignLink = await externalMessageRepo.findForeignLinkByEmailIds(
              conversationEmails.map(e => e.id),
              externalSource.id,
            );
            if (foreignLink) {
              if (!collisionLogged) {
                logger.info('[AppDeskInbound] thread id collides with another source on this channel — starting a new ticket', {
                  channelId,
                  threadId: externalThreadId,
                  externalSourceId: externalSource.id,
                  ownedByExternalSourceId: foreignLink.externalSourceId,
                });
                collisionLogged = true;
              }
            } else {
              threadEmail = candidate;
              logger.warn('[AppDeskInbound] legacy channel-scoped thread fallback used (ExternalMessage link missing)', {
                channelId,
                threadId: externalThreadId,
                externalSourceId: externalSource.id,
              });
            }
          }
        }
        return threadEmail;
      };

      let threadEmail = await findThreadEmail();
      if (!threadEmail) {
        // Concurrent first messages of one thread would each create a ticket. Serialize
        // creation per thread and re-check once the lock is held; appends stay unlocked.
        creationLock = await acquireLock(`lock:app-desk-inbound:${externalSource.id}:${externalThreadId}`, {
          ttlSeconds: 60,
          waitTimeoutMs: 60_000,
        });
        if (!creationLock) {
          logger.warn('[AppDeskInbound] thread creation lock not acquired - proceeding unlocked', {
            channelId,
            threadId: externalThreadId,
            externalSourceId: externalSource.id,
          });
        }
        threadEmail = await findThreadEmail();
        if (threadEmail) {
          await releaseLock(creationLock);
          creationLock = null;
        }
      }

      if (threadEmail) {
        const { email } = await emailService.addEmailToConversation({
          conversationId: threadEmail.conversationId,
          emailSubject: subject,
          emailBody,
          emailTo: [recipientEmail],
          emailFrom,
          externalSourceId: externalSource.id,
          externalThreadId,
          externalMessageId,
          emailType: EmailType.DEFAULT,
          ...(uploadedFiles.length > 0 && { uploadedFiles }),
          receivedAt: arrivedAt,
        });
        const existingTicket = await prismaClient.ticket.findFirst({
          where: { conversationId: threadEmail.conversationId },
          select: { id: true, xyneId: true, boardId: true },
        });

        if (additionalFormFields && existingTicket?.id) {
          if (!existingTicket.boardId) {
            logger.warn('[AppDeskInbound] additionalFormFields not saved: existing ticket has no board', {
              channelId,
              threadId: externalThreadId,
              ticketId: existingTicket.id,
              receivedFieldNames: Object.keys(additionalFormFields),
            });
            additionalFormFieldValidationErrors.push({
              error: 'Ticket board is not configured for additional form fields',
              code: 'VALIDATION_ERROR',
            });
          } else {
            const partialResult = await buildPartialCustomFieldWritePayload(existingTicket.boardId, workspaceId, additionalFormFields, {
              requireAllRequiredFields: false,
            });
            customFieldValues = partialResult.customFieldValues;
            additionalFormFieldValidationErrors.push(...partialResult.validationErrors);

            logger[partialResult.validationErrors.length > 0 ? 'warn' : 'info']('[AppDeskInbound] additionalFormFields result for existing ticket', {
              channelId,
              threadId: externalThreadId,
              ticketId: existingTicket.id,
              boardId: existingTicket.boardId,
              receivedFieldNames: Object.keys(additionalFormFields),
              savedFieldNames: customFieldValues?.fieldValues.map(fv => fv.fieldName) ?? [],
              validationErrors: partialResult.validationErrors,
            });

            if (customFieldValues && customFieldValues.fieldValues.length > 0) {
              await syncCustomFieldValues(existingTicket.id, customFieldValues, userId);
            }
          }
        } else if (additionalFormFields) {
          logger.warn('[AppDeskInbound] additionalFormFields not saved: no ticket found for existing thread', {
            channelId,
            threadId: externalThreadId,
            conversationId: threadEmail.conversationId,
            receivedFieldNames: Object.keys(additionalFormFields),
          });
        }

        logger[additionalFormFieldValidationErrors.length > 0 ? 'warn' : 'info']('[AppDeskInbound] appended message to existing thread', {
          threadId: externalThreadId,
          conversationId: threadEmail.conversationId,
          emailId: email.id,
          ticketId: existingTicket?.id,
          xyneId: existingTicket?.xyneId,
          fileCount: uploadedFiles.length,
          additionalFormFieldsCount: additionalFormFields ? Object.keys(additionalFormFields).length : 0,
          savedFieldNames: customFieldValues?.fieldValues.map(fv => fv.fieldName) ?? [],
          validationErrors: additionalFormFieldValidationErrors,
        });
        return {
          ticketId: existingTicket?.id,
          xyneId: existingTicket?.xyneId,
          conversationId: threadEmail.conversationId,
          isNew: false,
          ...(additionalFormFieldValidationErrors.length > 0 && {
            validationErrors: additionalFormFieldValidationErrors,
          }),
        };
      }

      const effectiveBoardId = channelPref.boardId || undefined;
      if (!effectiveBoardId) {
        logger.warn('[AppDeskInbound] returning 503: desk channel has no board configured', {
          channelId,
          threadId: externalThreadId,
          receivedFieldNames: additionalFormFields ? Object.keys(additionalFormFields) : [],
        });
        throw new ContractError(503, { error: 'App desk board is not configured', code: 'MISCONFIGURED' });
      }

      // Assignment applies to a new ticket only; a follow-up message never reassigns.
      let assigneeId: string | undefined;
      if (assignedToEmail) {
        const assignee = await repositories.users.findByEmail(assignedToEmail, workspaceId);
        if (!assignee) {
          logger.warn('[AppDeskInbound] returning 404: assignedToEmail user not found', { channelId, threadId: externalThreadId });
          throw new ContractError(404, { error: `User with email ${assignedToEmail} not found`, code: 'USER_NOT_FOUND' });
        }
        assigneeId = assignee.id;
      }
      let assignedGroupId: string | undefined;
      if (assignedUserGroupAlias) {
        const userGroup = await repositories.userGroups.findByAlias(assignedUserGroupAlias, workspaceId);
        if (!userGroup) {
          logger.warn('[AppDeskInbound] returning 404: assignedUserGroupAlias not found', {
            channelId,
            threadId: externalThreadId,
            assignedUserGroupAlias,
          });
          throw new ContractError(404, {
            error: `User group with alias ${assignedUserGroupAlias} not found`,
            code: 'USER_GROUP_NOT_FOUND',
          });
        }
        assignedGroupId = userGroup.id;
      }
      const hasExplicitAssignment = !!(assigneeId || assignedGroupId);

      if (additionalFormFields) {
        const partialResult = await buildPartialCustomFieldWritePayload(effectiveBoardId, workspaceId, additionalFormFields);
        customFieldValues = partialResult.customFieldValues;
        additionalFormFieldValidationErrors.push(...partialResult.validationErrors);

        logger[partialResult.validationErrors.length > 0 ? 'warn' : 'info']('[AppDeskInbound] additionalFormFields result for new ticket', {
          channelId,
          threadId: externalThreadId,
          boardId: effectiveBoardId,
          receivedFieldNames: Object.keys(additionalFormFields),
          savedFieldNames: customFieldValues?.fieldValues.map(fv => fv.fieldName) ?? [],
          validationErrors: partialResult.validationErrors,
        });
      }

      // Duplicate detection fires inside createConversationWithEmail BEFORE the
      // field sync below (timing constraint) — hand it the precomputed payload.
      const scopeFieldValues: DuplicateScopeFieldValue[] | undefined =
        customFieldValues && customFieldValues.fieldValues.length > 0
          ? customFieldValues.fieldValues.map(fv => ({ fieldId: fv.fieldId, value: fv.value }))
          : undefined;

      const result = await emailService.createConversationWithEmail({
        channelId,
        userId,
        emailSubject: subject,
        emailBody,
        emailFrom,
        emailTo: [recipientEmail],
        externalSourceId: externalSource.id,
        externalThreadId,
        externalMessageId,
        ...(uploadedFiles.length > 0 && { uploadedFiles }),
        ticketMetadata: {
          deskSource: {
            type: 'app',
            installedAppId,
            appName: externalSource.displayName ?? installedAppId,
          },
          ...(senderEmail && {
            reporterEmail: extractEmailAddress(senderEmail) ?? senderEmail.trim().toLowerCase(),
            fromEmailAddress: senderEmail,
          }),
          // Chat apps send a name with no email; the ticket list's sender column
          // reads fromEmailAddress and renders a bare name as-is.
          ...(!senderEmail?.trim() && senderName?.trim() && { fromEmailAddress: senderName.trim() }),
        },
        receivedAt: arrivedAt,
        boardId: effectiveBoardId,
        scopeFieldValues,
        skipAutoAssignment: hasExplicitAssignment,
        // The thread link is committed here; waiters can find it, so stop holding them.
        onThreadCommitted: async () => {
          await releaseLock(creationLock);
          creationLock = null;
        },
      });

      if (result && 'blocked' in result && result.blocked) {
        logger.warn('[AppDeskInbound] returning 403: ticket creation blocked by configuration', {
          channelId,
          threadId: externalThreadId,
          boardId: effectiveBoardId,
        });
        throw new ContractError(403, { error: 'Ticket creation blocked by configuration', code: 'BLOCKED' });
      }
      if (result && 'isDuplicate' in result && result.isDuplicate) {
        logger.warn('[AppDeskInbound] returning 409: duplicate ticket', {
          channelId,
          threadId: externalThreadId,
          boardId: effectiveBoardId,
          scopeFieldIds: scopeFieldValues?.map(sfv => sfv.fieldId) ?? [],
        });
        throw new ContractError(409, { error: 'Duplicate ticket', code: 'DUPLICATE' });
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { ticket, conversation, email: initialEmail } = result as { ticket: any; conversation: any; email: any };

      if (customFieldValues && customFieldValues.fieldValues.length > 0 && ticket?.id) {
        await syncCustomFieldValues(ticket.id, customFieldValues, userId);
      } else if (customFieldValues && customFieldValues.fieldValues.length > 0) {
        logger.warn('[AppDeskInbound] custom fields not saved: created ticket has no id', {
          channelId,
          threadId: externalThreadId,
          conversationId: conversation?.conversationId,
          acceptedFieldNames: customFieldValues.fieldValues.map(fv => fv.fieldName),
        });
      }

      // Best-effort: the message is already stored, so a failed assignment must not fail the request.
      if (hasExplicitAssignment && ticket?.id) {
        await applyAppDeskInboundAssignment({
          ticket,
          botUserId: userId,
          workspaceId,
          assigneeId,
          groupId: assignedGroupId,
        }).catch(error => {
          logger.error('[AppDeskInbound] failed to apply assignment to new ticket', { ticketId: ticket.id, error });
        });
      }

      logger[additionalFormFieldValidationErrors.length > 0 ? 'warn' : 'info']('[AppDeskInbound] created new ticket', {
        threadId: externalThreadId,
        ticketId: ticket?.id,
        xyneId: ticket?.xyneId,
        conversationId: conversation?.conversationId,
        emailId: initialEmail?.id,
        boardId: effectiveBoardId,
        fileCount: uploadedFiles.length,
        additionalFormFieldsCount: additionalFormFields ? Object.keys(additionalFormFields).length : 0,
        savedFieldNames: customFieldValues?.fieldValues.map(fv => fv.fieldName) ?? [],
        validationErrors: additionalFormFieldValidationErrors,
      });

      reply.status(201);
      return {
        ticketId: ticket?.id,
        xyneId: ticket?.xyneId,
        conversationId: conversation?.conversationId,
        isNew: true,
        ...(additionalFormFieldValidationErrors.length > 0 && {
          validationErrors: additionalFormFieldValidationErrors,
        }),
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[AppDeskInbound] returning 500: unhandled error', {
        channelId: requestBody.channelId,
        threadId: requestBody.threadId,
        externalId: requestBody.externalId,
      });
      logger.error('[TicketController] appDeskInbound error:', error);
      throw internalError();
    } finally {
      await releaseLock(creationLock);
    }
  },
);
