import type { Request } from 'express';
import { createRecurringSeriesTx, scheduleCallTx, updateRecurringSeriesTx } from '@/bypassAcl/transactions/scheduleCallController';
import { listWorkspaceUserIds } from '@/bypassAcl/workspace/api';
import { repositories } from '@/database/repositories';
import { DatabaseClient } from '@/database/client';
import { logger } from '@/utils/logger';
import { v4 as uuidv4 } from 'uuid';
import type { SeriesUpdate } from '@/database/repositories/recurringCallSeriesRepository';
import { CallOrigin, CallStatus, ChannelScopeType } from '@xyne/shared';
import { api, derive, type RouteBody, type RouteQuery, type RouteResponse } from '@xyne/spec';
import { readRowFacts } from '@/database/readFacts';
import { concatMailText, type MailText } from '@/services/email/unreadableMail';
import { z } from 'zod';
import { scheduledCallNotificationService } from '@/services/scheduledCallNotificationService';
import { recurringCallService } from '@/services/recurringCallService';
import { addHHMMDuration } from '@/utils/dateUtils';
import { findNewEmails, normalizeEmailList } from '@/utils/email';
import { deriveEndsOnFromRRule } from '@/utils/recurrenceUtils';
import {
  type CallChangeEmailParams,
  type CallInvitationParams,
  formatCallWindow,
  resolveEmailTimezone,
  sanitizeForLog,
  sendCallChangeEmails,
  sendCallInvitationEmail,
  sendCallInvitationReply,
} from '@/services/callInvitationEmailService';
import { CallVespaFeedSource, queueCallVespaFeed } from '@/services/callVespaQueue';
import { queueCallCalendarPush, queueCallCalendarPushMany } from '@/queues/callCalendarPushQueue';
import { buildCallInviteUrl } from '@/utils/urlUtils';
import { messageMetadataService } from '@/services/messageMetadataService';
import { summaryTemplateService } from '@/services/summaryTemplateService';
import { ContractError } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';

// Number of milliseconds to buffer recurring call instances ahead of time (60 days)
export const INSTANCE_BUFFER_DAYS = 60 * 24 * 60 * 60 * 1000;

type ExternalInvitationDelivery = 'standalone' | 'conversation_reply';

/** A bad schedule body, answered as POST /calls/schedule always has. */
export const invalidScheduleRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { success: false, error: 'Invalid schedule call request', details: issues });

/** A bad edit body (a call or a series): zod's message, the issues as JSON, as the edit routes always answered. */
export const invalidEditRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { success: false, error: new z.ZodError(issues).message });

function defaultCallInvitation(timezone?: string | null): CallInvitationParams['invitation'] {
  return {
    bodyHtml: "<p>You've been invited to a call. Details below.</p>",
    ...(timezone && { timezone }),
  };
}

export class ScheduleCallController {
  private sendExternalInvitationInBackground(params: {
    invitationParams: CallInvitationParams;
    delivery?: ExternalInvitationDelivery;
    conversationId?: string;
    context: string;
  }): void {
    const { invitationParams, delivery, conversationId, context } = params;

    setImmediate(() => {
      void (async () => {
        try {
          if (delivery === 'conversation_reply' && conversationId) {
            await sendCallInvitationReply({
              ...invitationParams,
              conversationId,
            });
          } else {
            await sendCallInvitationEmail(invitationParams);
          }
        } catch (error) {
          logger.error(
            `[${context}] Failed to send external call invitation in background | callExternalId=${invitationParams.externalId} invitees=${invitationParams.externalInvitees.join(', ')} error=${error instanceof Error ? error.message : String(error)}`,
          );
        }
      })();
    });
  }

  sendCallChangeEmailsInBackground(context: string, params: CallChangeEmailParams): void {
    setImmediate(() => {
      void sendCallChangeEmails(params).catch((error) => {
        logger.error(
          `[${context}] Failed to send call change email in background | callExternalId=${sanitizeForLog(params.externalId)} kind=${params.kind} error=${sanitizeForLog(error instanceof Error ? error.message : error)}`,
        );
      });
    });
  }

  /**
   * Email the people affected by an edit: those still invited hear what changed, newly added
   * internals get an invitation, and people taken off the call are not told. Newly added externals are left
   * out; they already receive the invite email.
   */
  private emailCallEdit(args: {
    context: string;
    call: Pick<
      CallChangeEmailParams,
      'externalId' | 'callTitle' | 'startsAt' | 'endsAt' | 'timezone' | 'organizerUserId'
    >;
    actorUserId: string;
    /** May hold the call's sealed old title. */
    changeLines: MailText[];
    previousInternalUserIds: string[];
    next: { externalEmails: string[]; internalUserIds: string[] };
    newlyAddedExternalEmails: string[];
  }): void {
    const { context, call, actorUserId, changeLines, previousInternalUserIds, next } = args;
    const common = { ...call, excludeUserIds: [actorUserId] };
    const previousInternal = new Set(previousInternalUserIds);
    const addedInternal = next.internalUserIds.filter((id) => !previousInternal.has(id));
    const stayingExternals = findNewEmails(next.externalEmails, args.newlyAddedExternalEmails);

    if (changeLines.length > 0) {
      this.sendCallChangeEmailsInBackground(context, {
        ...common,
        kind: 'updated',
        changeLines,
        externalEmails: stayingExternals,
        internalUserIds: next.internalUserIds.filter((id) => previousInternal.has(id)),
      });
    }
    if (addedInternal.length > 0) {
      this.sendCallChangeEmailsInBackground(context, {
        ...common,
        kind: 'created',
        bodyHtml: defaultCallInvitation(call.timezone).bodyHtml,
        externalEmails: [],
        internalUserIds: addedInternal,
      });
    }
  }

  /** A call belongs to its channel, so putting one there takes being in it. */
  private async assertInCallChannel(channelId: string, userId: string): Promise<void> {
    if (await repositories.channelParticipants.isParticipant(channelId, userId)) return;
    throw new ContractError(403, { success: false, error: 'Join this channel to schedule a call' });
  }

  /**
   * A thread-linked call posts into its thread, and may mail guests from the desk mailbox behind it.
   * Membership is checked on the call's channel, so the thread must be in that channel.
   */
  private async assertThreadInChannel(conversationId: string, channelId: string): Promise<void> {
    const conversation = await repositories.conversations.findById(conversationId);
    if (conversation?.channelId === channelId) return;
    throw new ContractError(403, { success: false, error: "The thread is not in the call's channel" });
  }

  /**
   * A thread-linked call keeps posting into its thread, so it stays in the thread's channel.
   * DM threads are exempt: adding someone to a DM call moves it to a new group DM.
   */
  private async assertThreadCallNotMoved(call: { callOrigin: string; channelId: string | null }): Promise<void> {
    if (call.callOrigin !== CallOrigin.CONVERSATION || !call.channelId) return;
    const scopeType = await repositories.channels.getScopeType(call.channelId);
    if (scopeType === ChannelScopeType.DM || scopeType === ChannelScopeType.GROUP_DM) return;
    throw new ContractError(400, { success: false, error: 'A call scheduled from a thread cannot be moved to another channel' });
  }

  /** Posting call updates into a channel takes being in it. Skips values already checked or already stored. */
  private async assertInUpdatesChannel(
    updatesChannel: string | null | undefined,
    userId: string,
    ...alreadyOk: Array<string | null | undefined>
  ): Promise<void> {
    if (!updatesChannel || alreadyOk.includes(updatesChannel)) return;
    if (await repositories.channelParticipants.isParticipant(updatesChannel, userId)) return;
    throw new ContractError(403, { success: false, error: 'Join the updates channel to post call updates there' });
  }

  /** Hand-picked invitees must be users of the caller's workspace. Call before creating anything. */
  private async assertInviteesInWorkspace(targetUserIds: string[] | undefined, user: AuthenticatedUser): Promise<void> {
    if (!targetUserIds?.length) return;
    const found = await listWorkspaceUserIds(targetUserIds, user.workspaceId!);
    if (found.length === new Set(targetUserIds).size) return;
    logger.warn(`[scheduleCall] refused | reason=invitee_not_in_workspace userId=${user.id}`);
    throw new ContractError(400, { success: false, error: 'Some invitees are not in this workspace' });
  }

  /**
   * Compute the participant add/remove delta for a call.
   * - If `targetUserIds` is provided, use it as the desired final set.
   * - Otherwise fetch the members of `newChannelId` as the desired final set.
   * The organizer (`organizerId`) is always kept in the set.
   * Returns { addUserIds, removeUserIds } relative to the call's current participants.
   */
  private async resolveParticipantDelta(
    callId: string,
    organizerId: string,
    targetUserIds: string[] | undefined,
    newChannelId: string,
    logPrefix: string,
  ): Promise<{ addUserIds: string[]; removeUserIds: string[] }> {
    let effectiveTargetUserIds: string[];
    if (targetUserIds !== undefined) {
      effectiveTargetUserIds = targetUserIds;
    } else {
      const newChannelParticipants = await repositories.channelParticipants.getChannelParticipants(newChannelId);
      effectiveTargetUserIds = newChannelParticipants.map((p) => p.userId);
      logger.info(`${logPrefix} channel changed — using ${effectiveTargetUserIds.length} participants from channel ${newChannelId}`);
    }

    const currentParticipants = await repositories.calls.findParticipants(callId);
    const currentUserIds = new Set(currentParticipants.map((p) => p.userId));
    // Always keep the organizer in the participant set
    const newUserIds = new Set([...effectiveTargetUserIds, organizerId]);

    const addUserIds = [...newUserIds].filter((id) => !currentUserIds.has(id));
    const removeUserIds = [...currentUserIds].filter((id) => !newUserIds.has(id));
    logger.info(`${logPrefix} participant delta | add=${JSON.stringify(addUserIds)} remove=${JSON.stringify(removeUserIds)}`);

    return { addUserIds, removeUserIds };
  }

  /**
   * Decide what `userId` may change on a scheduled call or a recurring series:
   *   - organizer                                     → every field
   *   - participant of a direct (DM/GROUP_DM) subject → may only change the invite list:
   *     add anyone, and remove only the people they themselves invited
   *   - anyone else                                   → nothing
   * On success returns the participants that must survive the edit: empty for the organizer,
   * and for a participant editor everyone they did NOT invite, so a missing id in their
   * `targetUserIds` can only ever drop their own invitees.
   *
   * `hasEditsBeyondParticipants` is computed by the caller, which is the only place that
   * knows its own request fields — a call has startsAt/endsAt, a series has the recurrence.
   */
  private async authorizeParticipantEdit(params: {
    subject: { id: string; kind: 'call' | 'series'; channelId: string | null; organizerId: string };
    userId: string;
    hasEditsBeyondParticipants: boolean;
    targetUserIds: string[] | undefined;
    /** Internal participants of the subject, each with the user who invited them. */
    loadParticipants: () => Promise<Array<{ userId: string; invitedBy: string }>>;
  }): Promise<
    { allowed: true; pinnedParticipantIds: string[] } | { allowed: false; status: number; error: string }
  > {
    const { subject, userId, hasEditsBeyondParticipants, targetUserIds, loadParticipants } = params;
    const noun = subject.kind === 'series' ? 'this series' : 'this call';

    if (subject.organizerId === userId) {
      return { allowed: true, pinnedParticipantIds: [] };
    }

    // Read the scope via getScopeType, not findById: the channel behind a large group call
    // is the organizer's self-DM, which this caller isn't a member of, so the per-user
    // channel ACL would hide it and every non-organizer edit would 403.
    const channelScopeType = subject.channelId
      ? await repositories.channels.getScopeType(subject.channelId)
      : null;
    const isDirectCall =
      channelScopeType === ChannelScopeType.DM || channelScopeType === ChannelScopeType.GROUP_DM;
    const participants = await loadParticipants();
    const isParticipant = participants.some((p) => p.userId === userId);

    // Subjects scoped to a real channel stay organizer-only: their invite list is the channel's.
    if (!isDirectCall || !isParticipant) {
      logger.warn(
        `[authorizeParticipantEdit] forbidden | ${subject.kind}=${subject.id} userId=${userId} channelScopeType=${channelScopeType} isParticipant=${isParticipant}`,
      );
      return { allowed: false, status: 403, error: `Only the organizer can edit ${noun}` };
    }

    if (hasEditsBeyondParticipants || targetUserIds === undefined) {
      return {
        allowed: false,
        status: 403,
        error: `Participants can only change who is invited to ${noun}`,
      };
    }

    return {
      allowed: true,
      pinnedParticipantIds: participants.filter((p) => p.invitedBy !== userId).map((p) => p.userId),
    };
  }

  private async resolveRecurringInternalParticipantUserIds(params: {
    targetUserIds: string[] | undefined;
    channelId: string;
    logPrefix: string;
  }): Promise<string[]> {
    const { targetUserIds, channelId, logPrefix } = params;

    if (targetUserIds !== undefined) {
      return targetUserIds;
    }

    const channelParticipants = await repositories.channelParticipants.getChannelParticipants(channelId);
    const participantUserIds = channelParticipants.map((p) => p.userId);
    logger.info(`${logPrefix} materializing ${participantUserIds.length} participants from channel ${channelId}`);
    return participantUserIds;
  }

  /**
   * A pinned summary template must be one the organizer can access: the detailed summary
   * later resolves it as the organizer, and falls back to LLM selection if it can't.
   */
  private async canPinSummaryTemplate(
    summaryTemplateId: string,
    workspaceId: string,
    organizerId: string,
  ): Promise<boolean> {
    const template = await summaryTemplateService.findAccessibleById(
      summaryTemplateId,
      workspaceId,
      organizerId,
    );
    return template !== null;
  }

  /** POST /api/calls/series: create a recurring call series. */
  async createSeries(
    user: AuthenticatedUser,
    body: RouteBody<typeof api.calls.series.create>,
    /** Facts of the sealed description (none when it is empty or absent). */
    descriptionFacts?: { rawLength: number },
    /** Facts of the UnreadableString title (none when it is empty). */
    titleFacts?: { textIsEmpty: boolean; textLength: number },
  ): Promise<RouteResponse<typeof api.calls.series.create>> {
    const userId = user.id;
    // The title's and description's limits, answered like the rest of a bad body (the route's 500).
    if (!titleFacts || titleFacts.textIsEmpty || titleFacts.textLength > 200 || (descriptionFacts?.rawLength ?? 0) > 1000) {
      throw new ContractError(500, { success: false, error: 'Failed to create recurring call series' });
    }
    try {
      const {
        title,
        description,
        channelId,
        targetUserIds,
        callUpdatesChannel: reqCallUpdatesChannel,
        timezone,
        recurrenceRule,
        startTime,
        endTime,
        startsOn,
        endsOn,
        externalInvitees,
        invitation,
        notifyParticipantsByEmail,
        summaryTemplateId,
        ringNotification,
      } = body;
      const normalizedExternalInvitees = normalizeEmailList(externalInvitees);

      if (summaryTemplateId && !(await this.canPinSummaryTemplate(summaryTemplateId, user.workspaceId!, userId))) {
        throw new ContractError(400, { success: false, error: 'Invalid summary template' });
      }

      await this.assertInviteesInWorkspace(targetUserIds, user);

      // Scope is fully decided by the frontend; the backend does NO scopeType inspection:
      //   - channelId present [+ targetUserIds subset] → channel-scoped call, keep channelId
      //   - no channelId (targetUserIds only)          → group call, create a GROUP_DM
      // `callUpdatesChannel` is an orthogonal broadcast override, stored whenever provided, so a
      // selective channel call can also post its updates to a different channel.
      let finalChannelId = channelId;
      const callUpdatesChannel: string | null = reqCallUpdatesChannel ?? null;
      if (channelId) {
        await this.assertInCallChannel(channelId, userId);
      }
      await this.assertInUpdatesChannel(callUpdatesChannel, userId, channelId);
      if (!channelId) {
        // No channel supplied → direct group call, create a GROUP_DM for the participants
        // (the organizer's self-DM for a guest-only series).
        finalChannelId = await repositories.channels.findOrCreateDMChannel(
          userId,
          targetUserIds ?? [],
          repositories.channelParticipants,
          user.workspaceId!,
        );
      }

      const seriesId = uuidv4();
      const dbClient = DatabaseClient.getInstance();

      // Resolve endsOn: explicit value > derived from COUNT/UNTIL > null (open-ended)
      const resolvedEndsOn: Date | null =
        endsOn ? new Date(endsOn) : deriveEndsOnFromRRule(recurrenceRule, new Date(startsOn));

      // #7 — Guard: if the RRULE/endsOn resolves to a date that is not after startsOn,
      // the rule produces no future occurrences — reject early.
      if (resolvedEndsOn && resolvedEndsOn.getTime() <= startsOn) {
        throw new ContractError(400, {
          success: false,
          error: 'The recurrence rule produces no future occurrences from startsOn (UNTIL/COUNT resolves to a past date)',
        });
      }

      const recurringParticipantUserIds = await this.resolveRecurringInternalParticipantUserIds({
        targetUserIds,
        channelId: finalChannelId!,
        logPrefix: '[createRecurringSeries]',
      });

      // Create series and pre-create all instances for the next 60 days
      // Only the first upcoming instance notifies participants (to avoid spam)
      let createdCallIds: string[] = [];
      ({ createdCallIds } = await createRecurringSeriesTx(dbClient, seriesId, title, description, { user } as Request, userId, finalChannelId, recurrenceRule, timezone, startTime, endTime, startsOn, resolvedEndsOn, callUpdatesChannel, recurringParticipantUserIds, normalizedExternalInvitees, createdCallIds, summaryTemplateId, ringNotification));

      logger.info(
        `Recurring series ${seriesId} created by ${userId} — ${createdCallIds.length} instances pre-created`,
      );

      const inviteCall =
        (normalizedExternalInvitees.length > 0 && invitation) || notifyParticipantsByEmail
          ? await repositories.scheduledCalls.findFirstUpcomingSeriesInstance({ seriesId })
          : null;

      if (normalizedExternalInvitees.length > 0 && invitation) {
        if (inviteCall?.startsAt && inviteCall.endsAt) {
          this.sendExternalInvitationInBackground({
            context: 'createRecurringSeries',
            delivery: 'standalone',
            invitationParams: {
              externalId: inviteCall.externalId,
              callTitle: inviteCall.title ?? title,
              startsAt: inviteCall.startsAt,
              endsAt: inviteCall.endsAt,
              organizerUserId: userId,
              externalInvitees: normalizedExternalInvitees,
              invitation,
            },
          });
        } else {
          logger.warn(
            `[createRecurringSeries] Skipping external invite email because no upcoming instance was found | seriesId=${seriesId} invitees=${normalizedExternalInvitees.join(', ')}`,
          );
        }
      }

      if (notifyParticipantsByEmail) {
        if (inviteCall?.startsAt && inviteCall.endsAt) {
          this.sendCallChangeEmailsInBackground('createRecurringSeries', {
            kind: 'created',
            externalId: inviteCall.externalId,
            callTitle: inviteCall.title ?? title,
            startsAt: inviteCall.startsAt,
            endsAt: inviteCall.endsAt,
            timezone,
            organizerUserId: userId,
            externalEmails: [],
            internalUserIds: recurringParticipantUserIds,
            bodyHtml: (invitation ?? defaultCallInvitation(timezone)).bodyHtml,
          });
        }
      }

      return { success: true as const, seriesId, channelId: finalChannelId! };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Failed to create recurring call series:', error);
      throw new ContractError(500, { success: false, error: 'Failed to create recurring call series' });
    }
  }

  /** POST /api/calls/schedule: schedule a call for a future time. */
  async schedule(
    user: AuthenticatedUser,
    body: RouteBody<typeof api.calls.schedule.create>,
    /** Facts of the UnreadableString title (none when it is empty). */
    titleFacts?: { textIsEmpty: boolean },
  ): Promise<RouteResponse<typeof api.calls.schedule.create>> {
    const userId = user.id;
    if (!titleFacts || titleFacts.textIsEmpty) {
      throw new ContractError(400, { success: false, error: 'Invalid schedule call request', details: [{ path: ['title'], message: 'Title is required' }] });
    }
    try {
      const {
        title,
        startsAt,
        endsAt,
        channelId,
        targetUserIds,
        callUpdatesChannel: reqCallUpdatesChannel,
        conversationId,
        externalInvitees,
        externalInviteDelivery,
        invitation,
        notifyParticipantsByEmail,
        summaryTemplateId,
        ringNotification,
      } = body;

      if (summaryTemplateId && !(await this.canPinSummaryTemplate(summaryTemplateId, user.workspaceId!, userId))) {
        throw new ContractError(400, { success: false, error: 'Invalid summary template' });
      }

      await this.assertInviteesInWorkspace(targetUserIds, user);

      // Scope is fully decided by the frontend; the backend does NO scopeType inspection
      // (see createRecurringSeries for the full rationale):
      //   - channelId present [+ targetUserIds subset] → channel-scoped call, keep channelId
      //   - no channelId (targetUserIds only)          → group call, create a GROUP_DM
      // `callUpdatesChannel` is an orthogonal broadcast override, stored whenever provided.
      let finalChannelId = channelId;
      const callUpdatesChannel: string | null = reqCallUpdatesChannel ?? null;

      if (channelId) {
        await this.assertInCallChannel(channelId, userId);
      }
      await this.assertInUpdatesChannel(callUpdatesChannel, userId, channelId);
      if (!channelId) {
        if (conversationId && !targetUserIds?.length) {
          throw new ContractError(400, { success: false, error: 'channelId is required for a thread-linked call' });
        }
        finalChannelId = await repositories.channels.findOrCreateDMChannel(
          userId,
          targetUserIds ?? [],
          repositories.channelParticipants,
          user.workspaceId!,
        );
      }
      if (conversationId) await this.assertThreadInChannel(conversationId, finalChannelId!);

      // Generate IDs
      const callId = uuidv4();
      const externalId = uuidv4();

      // Generate room link for scheduled call
      const roomLink = buildCallInviteUrl(externalId);

      const normalizedExternalInvitees = normalizeEmailList(externalInvitees);
      const hasExternals = !!(
        normalizedExternalInvitees.length > 0 && invitation
      );
      const hasConversation = !!conversationId;
      const sendAsConversationReply = hasExternals && externalInviteDelivery === 'conversation_reply';

      if (hasExternals) {
        logger.info(
          `[scheduleCall] External invitees detected | callId=${externalId} inviteeCount=${normalizedExternalInvitees.length} delivery=${externalInviteDelivery ?? 'standalone'} hasConversation=${hasConversation}`,
        );
      }

      const db = DatabaseClient.getInstance();
      const resolvedCallOrigin = conversationId ? CallOrigin.CONVERSATION : CallOrigin.CHANNEL;

      const { participantUserIds, pillConversationId } = await scheduleCallTx(db, callId, externalId, title, userId, finalChannelId, conversationId, roomLink, startsAt, endsAt, targetUserIds, callUpdatesChannel, normalizedExternalInvitees, resolvedCallOrigin, { user } as Request, summaryTemplateId, ringNotification);

      // Eager, so initial_message_md is populated before the response returns.
      if (pillConversationId) {
        try {
          await messageMetadataService.syncInitialMessageMd(pillConversationId);
        } catch (error) {
          logger.error(`Failed to sync initial_message_md for call pill ${externalId}:`, error);
        }
      }

      if (hasExternals) {
        this.sendExternalInvitationInBackground({
          context: 'scheduleCall',
          delivery: sendAsConversationReply ? 'conversation_reply' : 'standalone',
          ...(conversationId && { conversationId }),
          invitationParams: {
            externalId,
            callTitle: title,
            startsAt: new Date(startsAt),
            endsAt: new Date(endsAt),
            organizerUserId: userId,
            externalInvitees: normalizedExternalInvitees,
            invitation: invitation!,
          },
        });
      }

      if (notifyParticipantsByEmail) {
        this.sendCallChangeEmailsInBackground('scheduleCall', {
          kind: 'created',
          externalId,
          callTitle: title,
          startsAt: new Date(startsAt),
          endsAt: new Date(endsAt),
          organizerUserId: userId,
          externalEmails: [],
          internalUserIds: participantUserIds,
          bodyHtml: (invitation ?? defaultCallInvitation()).bodyHtml,
        });
      }

      queueCallVespaFeed(callId, { source: CallVespaFeedSource.ScheduleCallControllerCreateScheduledCall });

      // Put the call on the organizer's Google Calendar (and, as attendees, on
      // every participant's) so it is visible to people who never open Xyne.
      queueCallCalendarPush({ id: callId, externalId, workspaceId: user.workspaceId!, createdByUserId: userId }, 'scheduleCall');

      // Send immediate notifications + create activities for all participants (excluding organizer)
      try {
        await scheduledCallNotificationService.sendScheduledCallNotifications({
          callId,
          callExternalId: externalId,
          // The title is sealed: notifications use a generic name.
          title: 'Scheduled Call',
          startsAt: new Date(startsAt),
          endsAt: new Date(endsAt),
          channelId: finalChannelId!,
          organizerUserId: userId,
          participantUserIds,
        });
      } catch (error) {
        logger.error(`Failed to send immediate notifications for call ${externalId}:`, error);
      }

      // Schedule 10-minute reminder notification for all participants
      try {
        // The title is sealed: the reminder job and its notification carry a generic name.
        await scheduledCallNotificationService.scheduleCallReminder(
          callId,
          externalId,
          'Scheduled Call',
          new Date(startsAt),
          participantUserIds
        );
        logger.info(`Scheduled 10-minute reminder for call ${externalId} with ${participantUserIds.length} participants`);
      } catch (error) {
        // Log error but don't fail the call creation
        logger.error(`Failed to schedule reminder for call ${externalId}:`, error);
      }

      // Schedule auto-end job at endsAt time
      try {
        await scheduledCallNotificationService.scheduleCallAutoEnd(
          callId,
          externalId,
          new Date(endsAt)
        );
        logger.info(`Scheduled auto-end for call ${externalId} at ${new Date(endsAt).toISOString()}`);
      } catch (error) {
        // Log error but don't fail the call creation
        logger.error(`Failed to schedule auto-end for call ${externalId}:`, error);
      }

      logger.info(`Scheduled call created: ${externalId} for channel ${finalChannelId} by user ${userId}`);

      return { success: true as const, callId, externalId, channelId: finalChannelId! };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.error(`Failed to schedule call: ${message}`);
      throw new ContractError(500, { success: false, error: 'Failed to schedule call', message });
    }
  }

  /**
   * POST /api/calls/:callId/update
   * Update a single SCHEDULED call instance (title, time, participants).
   * The organizer can edit every field. A non-organizer participant of a direct
   * (DM/GROUP_DM-backed) call may only change the invite list — adding anyone, and
   * removing only the people they themselves added — and nothing else.
   * Only SCHEDULED calls may be edited.
   */
  async updateCall(
    user: AuthenticatedUser,
    externalId: string,
    body: RouteBody<typeof api.calls.call.update>,
    /** Facts of the UnreadableString title (none when it is empty or not sent). */
    titleFacts?: { textIsEmpty: boolean; textLength: number; textDigest: string },
  ): Promise<RouteResponse<typeof api.calls.call.update>> {
    const userId = user.id;
    if (body.title !== undefined && (!titleFacts || titleFacts.textIsEmpty)) {
      throw new ContractError(400, { success: false, error: 'Title is required' });
    }
    if ((titleFacts?.textLength ?? 0) > 200) {
      throw new ContractError(400, { success: false, error: 'Title must be at most 200 characters' });
    }
    try {
      const { title, startsAt, endsAt, targetUserIds, channelId: reqChannelId, callUpdatesChannel: reqCallUpdatesChannel, externalInvitees, summaryTemplateId, notifyParticipantsByEmail, ringNotification } = body;
      const normalizedExternalInvitees = externalInvitees !== undefined
        ? normalizeEmailList(externalInvitees)
        : undefined;

      logger.info(`[updateScheduledCall] request | externalId=${externalId} userId=${userId} reqChannelId=${reqChannelId} targetUserIds=${JSON.stringify(targetUserIds)} externalInvitees=${normalizedExternalInvitees?.length ?? 'unchanged'} startsAt=${startsAt} endsAt=${endsAt}`);

      const call = await repositories.calls.findByExternalId(externalId);
      if (!call) {
        logger.warn(`[updateScheduledCall] call not found | externalId=${externalId}`);
        throw new ContractError(404, { success: false, error: 'Call not found' });
      }

      logger.info(`[updateScheduledCall] call found | callId=${call.externalId} currentChannelId=${call.channelId} status=${call.status} organizer=${call.createdByUserId}`);

      const auth = await this.authorizeParticipantEdit({
        subject: {
          id: call.id,
          kind: 'call',
          channelId: call.channelId,
          organizerId: call.createdByUserId,
        },
        userId,
        hasEditsBeyondParticipants:
          title !== undefined ||
          startsAt !== undefined ||
          endsAt !== undefined ||
          reqChannelId !== undefined ||
          reqCallUpdatesChannel !== undefined ||
          normalizedExternalInvitees !== undefined ||
          summaryTemplateId !== undefined ||
          ringNotification !== undefined,
        targetUserIds,
        // findParticipants already excludes external invitees.
        loadParticipants: () => repositories.calls.findParticipants(call.id),
      });
      if (!auth.allowed) {
        throw new ContractError(auth.status, { success: false, error: auth.error });
      }
      await this.assertInviteesInWorkspace(targetUserIds, user);

      if (call.status !== CallStatus.SCHEDULED) {
        throw new ContractError(400, { success: false, error: 'Only SCHEDULED calls can be edited' });
      }

      if (
        summaryTemplateId &&
        !(await this.canPinSummaryTemplate(summaryTemplateId, user.workspaceId!, call.createdByUserId))
      ) {
        throw new ContractError(400, { success: false, error: 'Invalid summary template' });
      }

      // Channel/participant/broadcast changes are detected from which fields the frontend sent.
      // Resolution is the same as scheduleCall: channelId present → keep it; absent → GROUP_DM;
      // callUpdatesChannel is stored orthogonally. No scopeType inspection.
      const modeChanged = reqChannelId !== undefined || targetUserIds !== undefined || reqCallUpdatesChannel !== undefined;

      // The frontend omits the viewer from `targetUserIds`, so fold the actor back in, along
      // with the organizer and whatever the authorization pinned (see above).
      const desiredParticipantIds =
        targetUserIds !== undefined
          ? Array.from(
              new Set([
                ...targetUserIds,
                ...auth.pinnedParticipantIds,
                userId,
                call.createdByUserId,
              ]),
            )
          : undefined;

      let resolvedChannelId: string | undefined;
      let newCallUpdatesChannel: string | null | undefined; // undefined = don't touch

      if (modeChanged) {
        if (call.createdByUserId === userId) {
          await this.assertInUpdatesChannel(reqCallUpdatesChannel, userId, reqChannelId, call.callUpdatesChannel);
        }
        // Resolve the call's channel — frontend owns scope, backend does NO scopeType inspection.
        if (reqChannelId) {
          // Channel-scoped call: keep channelId. A selective subset (targetUserIds) is applied
          // via the participant delta below, not by switching channels.
          if (reqChannelId !== call.channelId) {
            await this.assertInCallChannel(reqChannelId, userId);
            await this.assertThreadCallNotMoved(call);
          }
          resolvedChannelId = reqChannelId;
        } else if (targetUserIds !== undefined) {
          await this.assertThreadCallNotMoved(call);
          logger.info(`[updateScheduledCall] group call: creating GROUP_DM for targetUserIds=${JSON.stringify(targetUserIds)}`);
          // Anchored on the organizer, not the actor: a participant editing the list must
          // not drag the call onto their own DM/self-DM.
          resolvedChannelId = await repositories.channels.findOrCreateDMChannel(
            call.createdByUserId,
            desiredParticipantIds!.filter((id) => id !== call.createdByUserId),
            repositories.channelParticipants,
            user.workspaceId!,
          );
        }
        // callUpdatesChannel is orthogonal: apply the organizer's requested value, clearing it
        // when they omit it. A participant editor may never send the field at all, so their
        // silence must leave the organizer's choice alone instead of reading as "clear it".
        newCallUpdatesChannel =
          call.createdByUserId === userId ? (reqCallUpdatesChannel ?? null) : undefined;
        logger.info(`[updateScheduledCall] resolvedChannelId=${resolvedChannelId} newCallUpdatesChannel=${newCallUpdatesChannel}`);
      } else {
        logger.info(`[updateScheduledCall] no channel/participant change — keeping existing channelId=${call.channelId}`);
      }

      // Compute participant delta when targetUserIds is provided, OR when the channel changes
      // without an explicit targetUserIds (in that case we use the new channel's members).
      let addUserIds: string[] | undefined;
      let removeUserIds: string[] | undefined;

      const channelChanged = resolvedChannelId !== undefined && resolvedChannelId !== call.channelId;

      if (targetUserIds !== undefined || channelChanged) {
        ({ addUserIds, removeUserIds } = await this.resolveParticipantDelta(
          call.id,
          userId,
          desiredParticipantIds,
          resolvedChannelId ?? call.channelId ?? '',
          '[updateScheduledCall]',
        ));
      }

      const emailOnEdit = notifyParticipantsByEmail === true && userId === call.createdByUserId;
      let newlyAddedExternalInvitees: string[] = [];
      const previousExternalInvitees =
        normalizedExternalInvitees !== undefined || emailOnEdit
          ? await repositories.calls.findExternalInviteeEmails(call.id)
          : [];
      if (normalizedExternalInvitees !== undefined) {
        const currentExternalInvitees = previousExternalInvitees;
        newlyAddedExternalInvitees = findNewEmails(normalizedExternalInvitees, currentExternalInvitees);
        logger.info(
          `[updateScheduledCall] external invitee delta | added=${JSON.stringify(newlyAddedExternalInvitees)} total=${JSON.stringify(normalizedExternalInvitees)}`,
        );
      }

      logger.info(`[updateScheduledCall] calling updateScheduledCall repo | callId=${call.externalId} resolvedChannelId=${resolvedChannelId}`);

      const updatedCall = await repositories.calls.updateScheduledCall({
        callId: call.id,
        title,
        startsAt: startsAt !== undefined ? new Date(startsAt) : undefined,
        endsAt: endsAt !== undefined ? new Date(endsAt) : undefined,
        channelId: resolvedChannelId,
        addUserIds,
        removeUserIds,
        invitedByUserId: userId,
        callUpdatesChannel: newCallUpdatesChannel,
        externalInvitees: normalizedExternalInvitees,
        summaryTemplateId,
        ringNotification,
      });

      logger.info(`[updateScheduledCall] repo update complete | callId=${call.externalId} resolvedChannelId=${resolvedChannelId}`);

      // The call changed channels: retire the old pill as "moved" and post a fresh one.
      if (channelChanged && resolvedChannelId) {
        try {
          const organizer = await repositories.users.findById(call.createdByUserId);
          await repositories.calls.moveScheduledCallPill({
            callId: call.id,
            callExternalId: call.externalId,
            // The title is sealed: the pill's metadata keeps the call id only.
            callTitle: null,
            newChannelId: resolvedChannelId,
            workspaceId: await repositories.channels.getWorkspaceId(resolvedChannelId),
            senderId: call.createdByUserId,
            senderName: organizer?.displayName || organizer?.name || 'Someone',
          });
        } catch (error) {
          logger.error(`Failed to move scheduled call pill for call ${call.externalId}:`, error);
        }
      }

      queueCallCalendarPush(call, 'updateScheduledCall');

      if (newlyAddedExternalInvitees.length > 0) {
        const inviteStartsAt = updatedCall.startsAt ?? call.startsAt;
        const inviteEndsAt = updatedCall.endsAt ?? call.endsAt;

        if (inviteStartsAt && inviteEndsAt) {
          this.sendExternalInvitationInBackground({
            context: 'updateScheduledCall',
            delivery: 'standalone',
            invitationParams: {
              externalId,
              callTitle: updatedCall.title ?? call.title ?? 'Scheduled Call',
              startsAt: inviteStartsAt,
              endsAt: inviteEndsAt,
              organizerUserId: userId,
              externalInvitees: newlyAddedExternalInvitees,
              invitation: defaultCallInvitation(updatedCall.timezone ?? call.timezone),
            },
          });
        } else {
          logger.warn(
            `[updateScheduledCall] Skipping external invite email for newly added invitees because call time is missing | callId=${call.externalId} invitees=${newlyAddedExternalInvitees.join(', ')}`,
          );
        }
      }

      // Fetch participants once for both rescheduling and update notifications
      const allParticipants = await repositories.calls.findParticipants(call.id);
      const participantIds = allParticipants.map((p) => p.userId);

      const emailStartsAt = updatedCall.startsAt ?? call.startsAt;
      const emailEndsAt = updatedCall.endsAt ?? call.endsAt;
      if (emailOnEdit && emailStartsAt && emailEndsAt) {
        const emailTimezone = resolveEmailTimezone(updatedCall.timezone ?? call.timezone);
        const changeLines: MailText[] = [];
        if (title !== undefined) {
          // The stored title is sealed: whether it changed is decided on digests, and the old
          // one goes into the mail as it is.
          const facts = await readRowFacts('Call', call, { title: { textDigest: derive.textDigest } }, call.workspaceId);
          if (facts.title?.textDigest !== titleFacts?.textDigest) {
            changeLines.push(concatMailText('Title: ', call.title ?? '', ' → ', title));
          }
        }
        if (
          call.startsAt &&
          call.endsAt &&
          (emailStartsAt.getTime() !== call.startsAt.getTime() ||
            emailEndsAt.getTime() !== call.endsAt.getTime())
        ) {
          changeLines.push(
            `Time: ${formatCallWindow(call.startsAt, call.endsAt, emailTimezone)} → ${formatCallWindow(emailStartsAt, emailEndsAt, emailTimezone)}`,
          );
        }
        const addedIds = new Set(addUserIds ?? []);
        this.emailCallEdit({
          context: 'updateScheduledCall',
          call: {
            externalId,
            callTitle: updatedCall.title ?? call.title ?? 'Scheduled Call',
            startsAt: emailStartsAt,
            endsAt: emailEndsAt,
            timezone: emailTimezone,
            organizerUserId: call.createdByUserId,
          },
          actorUserId: userId,
          changeLines,
          previousInternalUserIds: participantIds.filter((id) => !addedIds.has(id)),
          next: {
            externalEmails: normalizedExternalInvitees ?? previousExternalInvitees,
            internalUserIds: participantIds,
          },
          newlyAddedExternalEmails: newlyAddedExternalInvitees,
        });
      }

      // Reschedule Bull jobs if time changed
      if (startsAt !== undefined) {
        try {
          // The title is sealed: the reminder job and its notification carry a generic name.
          await scheduledCallNotificationService.rescheduleCallReminder(
            call.id,
            externalId,
            'Scheduled Call',
            new Date(startsAt),
            participantIds,
          );
        } catch (err) {
          logger.error(`Failed to reschedule reminder for call ${call.externalId}:`, err);
        }
      }

      if (endsAt !== undefined) {
        try {
          await scheduledCallNotificationService.rescheduleCallAutoEnd(
            call.id,
            externalId,
            new Date(endsAt),
          );
        } catch (err) {
          logger.error(`Failed to reschedule auto-end for call ${call.externalId}:`, err);
        }
      }

      // Notify participants of the update
      try {
        await scheduledCallNotificationService.sendCallUpdatedNotifications({
          callId: call.id,
          callExternalId: externalId,
          // The title is sealed: notifications use a generic name.
          title: 'Scheduled Call',
          startsAt: startsAt !== undefined ? new Date(startsAt) : new Date(call.startsAt!),
          endsAt: endsAt !== undefined ? new Date(endsAt) : new Date(call.endsAt!),
          channelId: call.channelId ?? '',
          organizerUserId: userId,
          participantUserIds: participantIds,
        });
      } catch (err) {
        logger.error(`Failed to send update notifications for call ${call.externalId}:`, err);
      }

      logger.info(`Call ${externalId} updated by organizer ${userId}`);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Failed to update scheduled call:', error);
      throw new ContractError(500, { success: false, error: 'Failed to update scheduled call' });
    }
  }

  /**
   * POST /api/calls/series/:seriesId/update
   * Update a recurring call series (title, recurrence rule, time, participants).
   * The organizer can edit every field. A non-organizer participant of a direct
   * (DM/GROUP_DM-backed) series may only change the invite list — adding anyone, and
   * removing only the people they themselves added. Updates the series record and cascades
   * title/time changes to ALL SCHEDULED instances in the series. If the recurrence rule or call times
   * change, all SCHEDULED instances are deleted and regenerated.
   *
   * Scope: All SCHEDULED instances in the series are affected by series edits.
   */
  async updateSeries(
    user: AuthenticatedUser,
    seriesId: string,
    body: RouteBody<typeof api.calls.series.update>,
    /** Facts of the UnreadableString title (none when it is empty or not sent). */
    titleFacts?: { textIsEmpty: boolean; textLength: number; textDigest: string },
  ): Promise<RouteResponse<typeof api.calls.series.update>> {
    const userId = user.id;
    if (body.title !== undefined && (!titleFacts || titleFacts.textIsEmpty)) {
      throw new ContractError(400, { success: false, error: 'Title is required' });
    }
    if ((titleFacts?.textLength ?? 0) > 200) {
      throw new ContractError(400, { success: false, error: 'Title must be at most 200 characters' });
    }
    try {
      const { title, recurrenceRule, startTime, endTime, endsOn, timezone, targetUserIds, channelId: reqChannelId, callUpdatesChannel: reqCallUpdatesChannel, externalInvitees, summaryTemplateId, notifyParticipantsByEmail, ringNotification } = body;
      const normalizedExternalInvitees = externalInvitees !== undefined
        ? normalizeEmailList(externalInvitees)
        : undefined;

      logger.info(`[updateRecurringSeries] request | seriesId=${seriesId} userId=${userId} reqChannelId=${reqChannelId} targetUserIds=${JSON.stringify(targetUserIds)} externalInvitees=${normalizedExternalInvitees?.length ?? 'unchanged'}`);

      const db = DatabaseClient.getInstance();
      const series = await repositories.recurringCallSeries.findById(seriesId);

      if (!series) {
        throw new ContractError(404, { success: false, error: 'Series not found' });
      }

      logger.info(`[updateRecurringSeries] series found | currentChannelId=${series.channelId} organizerId=${series.organizerId}`);

      const auth = await this.authorizeParticipantEdit({
        subject: {
          id: series.id,
          kind: 'series',
          channelId: series.channelId,
          organizerId: series.organizerId,
        },
        userId,
        hasEditsBeyondParticipants:
          title !== undefined ||
          recurrenceRule !== undefined ||
          startTime !== undefined ||
          endTime !== undefined ||
          endsOn !== undefined ||
          timezone !== undefined ||
          reqChannelId !== undefined ||
          reqCallUpdatesChannel !== undefined ||
          normalizedExternalInvitees !== undefined ||
          summaryTemplateId !== undefined ||
          ringNotification !== undefined,
        targetUserIds,
        loadParticipants: () =>
          repositories.recurringCallParticipants.findInternalParticipants(series.id),
      });
      if (!auth.allowed) {
        throw new ContractError(auth.status, { success: false, error: auth.error });
      }
      await this.assertInviteesInWorkspace(targetUserIds, user);

      // The frontend omits the viewer from `targetUserIds`, so fold the actor back in, along
      // with the organizer and whatever the authorization pinned (see above).
      const desiredParticipantIds =
        targetUserIds !== undefined
          ? Array.from(
              new Set([...targetUserIds, ...auth.pinnedParticipantIds, userId, series.organizerId]),
            )
          : undefined;

      if (series.status === 'CANCELLED') {
        throw new ContractError(400, { success: false, error: 'Cannot edit a cancelled series' });
      }

      if (
        summaryTemplateId &&
        !(await this.canPinSummaryTemplate(summaryTemplateId, user.workspaceId!, series.organizerId))
      ) {
        throw new ContractError(400, { success: false, error: 'Invalid summary template' });
      }

      // Channel/participant/broadcast changes are detected from which fields the frontend sent.
      // Resolution is the same as scheduleCall: channelId present → keep it; absent → GROUP_DM;
      // callUpdatesChannel is stored orthogonally. No scopeType inspection.
      const seriesModeChanged = reqChannelId !== undefined || targetUserIds !== undefined || reqCallUpdatesChannel !== undefined;

      const emailOnEdit = notifyParticipantsByEmail === true && userId === series.organizerId;
      let newlyAddedExternalInvitees: string[] = [];
      const previousExternalInvitees =
        normalizedExternalInvitees !== undefined || emailOnEdit
          ? await repositories.recurringCallParticipants.findExternalInviteeEmails(seriesId)
          : [];
      const previousInternalUserIds = emailOnEdit
        ? await repositories.recurringCallParticipants.findInternalParticipantUserIds(seriesId)
        : [];
      if (normalizedExternalInvitees !== undefined) {
        const currentExternalInvitees = previousExternalInvitees;
        newlyAddedExternalInvitees = findNewEmails(normalizedExternalInvitees, currentExternalInvitees);
        logger.info(
          `[updateRecurringSeries] external invitee delta | added=${JSON.stringify(newlyAddedExternalInvitees)} total=${JSON.stringify(normalizedExternalInvitees)}`,
        );
      }

      let resolvedChannelId: string | undefined;
      let newCallUpdatesChannel: string | null | undefined; // undefined = don't touch

      if (seriesModeChanged) {
        if (series.organizerId === userId) {
          await this.assertInUpdatesChannel(reqCallUpdatesChannel, userId, reqChannelId, series.callUpdatesChannel);
        }
        // Resolve the series' channel — frontend owns scope, backend does NO scopeType inspection.
        if (reqChannelId) {
          // Channel-scoped call: keep channelId. A selective subset (targetUserIds) is applied
          // via the per-instance participant delta below, not by switching channels.
          if (reqChannelId !== series.channelId) await this.assertInCallChannel(reqChannelId, userId);
          resolvedChannelId = reqChannelId;
        } else if (targetUserIds !== undefined) {
          logger.info(`[updateRecurringSeries] group call: creating GROUP_DM for targetUserIds=${JSON.stringify(targetUserIds)}`);
          // Anchored on the organizer, not the actor: a participant editing the list must
          // not drag the series onto their own DM/self-DM.
          resolvedChannelId = await repositories.channels.findOrCreateDMChannel(
            series.organizerId,
            desiredParticipantIds!.filter((id) => id !== series.organizerId),
            repositories.channelParticipants,
            user.workspaceId!,
          );
        }
        // callUpdatesChannel is orthogonal: apply the organizer's requested value, clearing it
        // when they omit it. A participant editor may never send the field at all, so their
        // silence must leave the organizer's choice alone instead of reading as "clear it".
        newCallUpdatesChannel =
          series.organizerId === userId ? (reqCallUpdatesChannel ?? null) : undefined;
        logger.info(`[updateRecurringSeries] resolvedChannelId=${resolvedChannelId} newCallUpdatesChannel=${newCallUpdatesChannel}`);
      } else {
        logger.info(`[updateRecurringSeries] no channelId change — keeping existing channelId=${series.channelId}`);
      }

      const shouldReplaceRecurringInternalParticipants =
        targetUserIds !== undefined || resolvedChannelId !== undefined;
      const recurringParticipantUserIds = shouldReplaceRecurringInternalParticipants
        ? await this.resolveRecurringInternalParticipantUserIds({
          targetUserIds: desiredParticipantIds,
          channelId: resolvedChannelId ?? series.channelId,
          logPrefix: '[updateRecurringSeries]',
        })
        : undefined;

      // Detect whether recurrence structure changes require instance regeneration.
      // Only recurrenceRule changes require delete+regenerate.
      const ruleChanged = recurrenceRule !== undefined && recurrenceRule !== series.recurrenceRule;
      const needsRegeneration = ruleChanged;

      // Build the series update payload
      const seriesUpdate: SeriesUpdate = { updatedAt: new Date() };
      if (title !== undefined) seriesUpdate.title = title;
      if (recurrenceRule !== undefined) seriesUpdate.recurrenceRule = recurrenceRule;
      if (startTime !== undefined) seriesUpdate.startTime = startTime;
      if (endTime !== undefined) seriesUpdate.endTime = endTime;
      if (timezone !== undefined) seriesUpdate.timezone = timezone;
      if (endsOn !== undefined) seriesUpdate.endsOn = new Date(endsOn);
      if (resolvedChannelId !== undefined) seriesUpdate.channelId = resolvedChannelId;
      if (newCallUpdatesChannel !== undefined) seriesUpdate.callUpdatesChannel = newCallUpdatesChannel;
      if (summaryTemplateId !== undefined) seriesUpdate.summaryTemplateId = summaryTemplateId;
      // NOTE: We intentionally do NOT update startsOn. The original series.startsOn is the
      // RRULE dtstart anchor and must remain unchanged. The frontend may send startsOn as the
      // instance date, but overwriting the series start would corrupt the recurrence calculation.

      logger.info(`[updateRecurringSeries] seriesUpdate fields=${Object.keys(seriesUpdate).join(',')}`);

      const updatedSeries = await updateRecurringSeriesTx(db, seriesId, seriesUpdate, recurringParticipantUserIds, series, userId, { user } as Request, normalizedExternalInvitees, ringNotification);

      logger.info(`[updateRecurringSeries] source transaction committed | newChannelId=${updatedSeries.channelId}`);

      if (needsRegeneration) {
        // Delete ALL SCHEDULED instances and recreate them with the new recurrence rule.
        // Use the ORIGINAL series.startsOn (not the updated one) so the RRULE generates
        // occurrences from the true series start date.
        const baseDate = new Date(series.startsOn);
        logger.info(`[updateRecurringSeries] needsRegeneration=true — regenerating all instances from ${baseDate.toISOString()}`);

        const seriesForRegeneration: typeof updatedSeries = {
          ...updatedSeries,
          // Override startsOn and recurrenceRule to their correct values for regeneration
          startsOn: series.startsOn,  // Use ORIGINAL startsOn, not the updated one
          recurrenceRule: recurrenceRule ?? updatedSeries.recurrenceRule,
        };
        // updatedSeries.callUpdatesChannel is already the correct value (series was just updated above).
        await recurringCallService.regenerateFutureInstances(
          seriesForRegeneration,
          baseDate,
        );
      } else {
        // No regeneration needed — cascade title, channelId, and/or time changes to ALL SCHEDULED instances
        // Update all SCHEDULED instances (not just future ones) to keep the series consistent
        const allScheduledInstances = await repositories.scheduledCalls.findScheduledInstances({
          seriesId,
          tx: db,
        });

        const instanceCascade: Record<string, unknown> = {};
        if (title !== undefined) instanceCascade.title = title;
        if (resolvedChannelId !== undefined) instanceCascade.channelId = resolvedChannelId;

        // Cascade startTime/endTime changes in-place by updating startsAt/endsAt on each instance.
        // We preserve the date portion and only change the time portion.
        const startTimeChanged = startTime !== undefined && startTime !== series.startTime;
        const endTimeChanged = endTime !== undefined && endTime !== series.endTime;
        const timeChanged = startTimeChanged || endTimeChanged;

        // Collect instances that need time updates for Bull job rescheduling
        const instancesNeedingTimeUpdate: { id: string; externalId: string; startsAt: Date; endsAt: Date }[] = [];

        if (timeChanged && allScheduledInstances.length > 0) {
          const newStartTime = startTime ?? series.startTime;
          const newEndTime = endTime ?? series.endTime;

          // Compute the delta in milliseconds between the old and new HH:mm strings.
          // Both are in the user's timezone, so subtracting them is timezone-agnostic.
          // Applying this delta to the existing UTC timestamps avoids the setHours() trap
          // of interpreting the time in server-local time (UTC in prod) instead of the
          // user's timezone.
          const [oldStartH, oldStartM] = series.startTime.split(':').map(Number);
          const [newStartH, newStartM] = newStartTime.split(':').map(Number);
          const startDeltaMs = ((newStartH! * 60 + newStartM!) - (oldStartH! * 60 + oldStartM!)) * 60_000;

          const [oldEndH, oldEndM] = series.endTime.split(':').map(Number);
          const [newEndH, newEndM] = newEndTime.split(':').map(Number);
          const endDeltaMs = ((newEndH! * 60 + newEndM!) - (oldEndH! * 60 + oldEndM!)) * 60_000;

          for (const instance of allScheduledInstances) {
            const existingStart = instance.startsAt!;
            const existingEnd = instance.endsAt!;
            const newStartsAt = new Date(existingStart.getTime() + startDeltaMs);
            const newEndsAt = new Date(existingEnd.getTime() + endDeltaMs);

            await repositories.scheduledCalls.updateScheduledInstanceTimes({
              callId: instance.id,
              startsAt: newStartsAt,
              endsAt: newEndsAt,
            });
            queueCallVespaFeed(instance.id, { source: CallVespaFeedSource.ScheduleCallControllerUpdateRecurringSeriesTimeChanged });

            instancesNeedingTimeUpdate.push({
              id: instance.id,
              externalId: instance.externalId,
              startsAt: newStartsAt,
              endsAt: newEndsAt,
            });

            logger.info(`[updateRecurringSeries] updated instance ${instance.externalId} time: ${existingStart.toISOString()} -> ${newStartsAt.toISOString()}`);
          }
        }

        // Cascade callUpdatesChannel when mode changed — safe to use updateMany on a plain column
        if (newCallUpdatesChannel !== undefined) instanceCascade.callUpdatesChannel = newCallUpdatesChannel;
        if (summaryTemplateId !== undefined) instanceCascade.summaryTemplateId = summaryTemplateId;

        if (Object.keys(instanceCascade).length > 0 && allScheduledInstances.length > 0) {
          logger.info(`[updateRecurringSeries] cascading fields=${Object.keys(instanceCascade).join(',')} to ${allScheduledInstances.length} instances`);
          await repositories.scheduledCalls.updateScheduledInstanceFields({
            callIds: allScheduledInstances.map((i) => i.id),
            title: title !== undefined ? title : undefined,
            channelId: resolvedChannelId,
            callUpdatesChannel: newCallUpdatesChannel,
            summaryTemplateId,
          });
          allScheduledInstances.forEach((instance) => queueCallVespaFeed(instance.id, {
            source: CallVespaFeedSource.ScheduleCallControllerUpdateRecurringSeriesCascade,
          }));
        }

        // Reschedule Bull jobs for instances with time changes
        if (instancesNeedingTimeUpdate.length > 0) {
          // The title is sealed: the reminder job and its notification carry a generic name.
          const callTitle = 'Scheduled Call';
          for (const instance of instancesNeedingTimeUpdate) {
            try {
              const participants = await repositories.calls.findParticipants(instance.id);
              const participantIds = participants.map((p) => p.userId);

              await scheduledCallNotificationService.rescheduleCallReminder(
                instance.id,
                instance.externalId,
                callTitle,
                instance.startsAt,
                participantIds,
              );
              await scheduledCallNotificationService.rescheduleCallAutoEnd(
                instance.id,
                instance.externalId,
                instance.endsAt,
              );
              logger.info(`[updateRecurringSeries] rescheduled Bull jobs for instance ${instance.externalId}`);
            } catch (err) {
              logger.error(`[updateRecurringSeries] failed to reschedule Bull jobs for instance ${instance.externalId}:`, err);
            }
          }
        }

        // Update participants on all scheduled instances from the series source table.
        if (recurringParticipantUserIds !== undefined) {
          const effectiveChannelIdForDelta = resolvedChannelId ?? series.channelId;
          for (const instance of allScheduledInstances) {
            const { addUserIds, removeUserIds } = await this.resolveParticipantDelta(
              instance.id,
              series.organizerId,
              recurringParticipantUserIds,
              effectiveChannelIdForDelta,
              `[updateRecurringSeries] instance=${instance.id}`,
            );
            if (addUserIds.length > 0 || removeUserIds.length > 0) {
              await repositories.calls.updateScheduledCall({
                callId: instance.id,
                addUserIds: addUserIds.length > 0 ? addUserIds : undefined,
                removeUserIds: removeUserIds.length > 0 ? removeUserIds : undefined,
                invitedByUserId: userId,
              });
            }
          }
        }

        if (normalizedExternalInvitees !== undefined && allScheduledInstances.length > 0) {
          logger.info(
            `[updateRecurringSeries] syncing external invitees to ${allScheduledInstances.length} scheduled instances`,
          );
          for (const instance of allScheduledInstances) {
            await repositories.calls.updateScheduledCall({
              callId: instance.id,
              externalInvitees: normalizedExternalInvitees,
            });
          }
        }

        // After the participant sync above, so invitees it just added are covered too.
        if (ringNotification !== undefined) {
          await repositories.calls.setInternalParticipantsRingNotification(
            allScheduledInstances.map((i) => i.id),
            ringNotification,
          );
        }

        // Title / time / participant edits cascaded above; mirror them out.
        // (The regeneration branch is covered by recurringCallService, which
        // pushes the new instances and withdraws the superseded ones.)
        queueCallCalendarPushMany(allScheduledInstances, 'updateRecurringSeries');
      }

      if (newlyAddedExternalInvitees.length > 0) {
        const inviteCall = await repositories.scheduledCalls.findFirstUpcomingSeriesInstance({ seriesId });
        if (inviteCall?.startsAt && inviteCall.endsAt) {
          this.sendExternalInvitationInBackground({
            context: 'updateRecurringSeries',
            delivery: 'standalone',
            invitationParams: {
              externalId: inviteCall.externalId,
              callTitle: inviteCall.title ?? title ?? series.title,
              startsAt: inviteCall.startsAt,
              endsAt: inviteCall.endsAt,
              organizerUserId: userId,
              externalInvitees: newlyAddedExternalInvitees,
              invitation: defaultCallInvitation(timezone ?? series.timezone),
            },
          });
        } else {
          logger.warn(
            `[updateRecurringSeries] Skipping external invite email because no upcoming instance was found | seriesId=${seriesId} invitees=${newlyAddedExternalInvitees.join(', ')}`,
          );
        }
      }

      // One email per change for the whole series, linked to its next upcoming occurrence.
      const emailInstance = emailOnEdit
        ? await repositories.scheduledCalls.findFirstUpcomingSeriesInstance({ seriesId })
        : null;
      if (emailInstance?.startsAt && emailInstance.endsAt) {
        const seriesTimezone = timezone ?? series.timezone;
        const changeLines: MailText[] = [];
        if (title !== undefined) {
          // The stored title is sealed: whether it changed is decided on digests.
          const facts = await readRowFacts('RecurringCallSeries', series, { title: { textDigest: derive.textDigest } }, series.workspaceId);
          if (facts.title?.textDigest !== titleFacts?.textDigest) {
            changeLines.push(concatMailText('Title: ', series.title, ' → ', title));
          }
        }
        const nextStartTime = startTime ?? series.startTime;
        const nextEndTime = endTime ?? series.endTime;
        if (
          nextStartTime !== series.startTime ||
          nextEndTime !== series.endTime ||
          seriesTimezone !== series.timezone
        ) {
          changeLines.push(
            `Time: ${series.startTime}–${series.endTime} (${series.timezone}) → ${nextStartTime}–${nextEndTime} (${seriesTimezone})`,
          );
        }
        if (ruleChanged) changeLines.push('The repeat schedule has changed.');
        this.emailCallEdit({
          context: 'updateRecurringSeries',
          call: {
            externalId: emailInstance.externalId,
            callTitle: emailInstance.title ?? title ?? series.title,
            startsAt: emailInstance.startsAt,
            endsAt: emailInstance.endsAt,
            timezone: seriesTimezone,
            organizerUserId: series.organizerId,
          },
          actorUserId: userId,
          changeLines,
          previousInternalUserIds,
          next: {
            externalEmails: normalizedExternalInvitees ?? previousExternalInvitees,
            internalUserIds: await repositories.recurringCallParticipants.findInternalParticipantUserIds(seriesId),
          },
          newlyAddedExternalEmails: newlyAddedExternalInvitees,
        });
      }

      // updatedSeries.startsOn is the UTC dtstart sent directly by the frontend;
      // use it as the notification start. endsAt is derived by adding the call duration.
      const effectiveStartTime = startTime ?? series.startTime;
      const effectiveEndTime = endTime ?? series.endTime;
      const notifyStartsAt = new Date(updatedSeries.startsOn);
      const notifyEndsAt = addHHMMDuration(notifyStartsAt, effectiveStartTime, effectiveEndTime);

      // Notify all participants of the series change
      try {
        const effectiveChannelId = resolvedChannelId ?? series.channelId;
        const storedParticipantIds =
          await repositories.recurringCallParticipants.findInternalParticipantUserIds(seriesId);
        const participantIds = storedParticipantIds.length > 0
          ? storedParticipantIds
          : (await repositories.channelParticipants.getChannelParticipants(effectiveChannelId))
            .map((p) => p.userId);

        await scheduledCallNotificationService.sendCallUpdatedNotifications({
          callId: seriesId,
          callExternalId: seriesId,
          // The title is sealed: notifications use a generic name.
          title: 'Scheduled Call',
          startsAt: notifyStartsAt,
          endsAt: notifyEndsAt,
          channelId: effectiveChannelId,
          organizerUserId: userId,
          participantUserIds: participantIds,
        });
      } catch (err) {
        logger.error(`Failed to send update notifications for series ${seriesId}:`, err);
      }

      logger.info(`[updateRecurringSeries] done | seriesId=${seriesId} resolvedChannelId=${resolvedChannelId}`);
      return { success: true as const, seriesId };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Failed to update recurring series:', error);
      throw new ContractError(500, { success: false, error: 'Failed to update recurring series' });
    }
  }

  /**
   * DELETE /api/calls/:callId
   * Cancel a single SCHEDULED call instance.
   * Marks the instance as CANCELLED (preserves record) and triggers buffer
   * replenishment so the 60-day buffer is maintained.
   */
  async cancelCall(
    user: AuthenticatedUser,
    externalId: string,
    query: RouteQuery<typeof api.calls.call.cancel>,
  ): Promise<RouteResponse<typeof api.calls.call.cancel>> {
    const userId = user.id;
    try {
      const call = await repositories.calls.findByExternalId(externalId);
      if (!call) {
        throw new ContractError(404, { success: false, error: 'Call not found' });
      }

      if (call.createdByUserId !== userId) {
        throw new ContractError(403, { success: false, error: 'Only the organizer can cancel a scheduled call' });
      }

      if (call.status !== CallStatus.SCHEDULED) {
        throw new ContractError(400, { success: false, error: 'Only SCHEDULED calls can be cancelled' });
      }

      await recurringCallService.cancelScheduledCall(call, 'cancelScheduledCall');

      if (query.notifyParticipantsByEmail === 'true' && call.startsAt && call.endsAt) {
        this.sendCallChangeEmailsInBackground('cancelScheduledCall', {
          kind: 'cancelled',
          externalId,
          callTitle: call.title ?? 'Scheduled Call',
          startsAt: call.startsAt,
          endsAt: call.endsAt,
          timezone: call.timezone,
          organizerUserId: call.createdByUserId,
          externalEmails: await repositories.calls.findExternalInviteeEmails(call.id),
          internalUserIds: (await repositories.calls.findParticipants(call.id)).map((p) => p.userId),
          changeLines: ['This call has been cancelled.'],
        });
      }

      logger.info(`Call ${externalId} cancelled by organizer ${userId}`);

      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Failed to cancel scheduled call:', error);
      throw new ContractError(500, { success: false, error: 'Failed to cancel scheduled call' });
    }
  }
}

export const scheduleCallController = new ScheduleCallController();
