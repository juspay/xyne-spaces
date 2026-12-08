
import { type RecurringCallParticipant } from '@prisma/client';
import type { CallRingNotification } from '@xyne/shared';
import { DatabaseClient } from '../client';
import type { DbTx } from '@/database/db';
import { v4 as uuidv4 } from 'uuid';
import { InvitationResponse } from '@xyne/shared';
import { MeetingStatus } from '@xyne/shared';
import { normalizeEmailList } from '@/utils/email';

export function normalizeUserIds(userIds: string[] | undefined, organizerId: string): string[] {
  const normalized = [...new Set((userIds ?? []).map(id => id.trim()).filter(Boolean))];
  return normalized.includes(organizerId) ? normalized : [organizerId, ...normalized];
}

export class RecurringCallParticipantRepository {
  client(tx?: DbTx) {
    return tx ?? DatabaseClient.getInstance();
  }

  /**
   * Replace the series' internal participants with `userIds` (the organizer is always kept).
   * `invitedByUserId` is the editor and is stamped only on rows that did not exist before —
   * a participant who added someone must stay credited so they can remove them later, and
   * everyone else's original inviter must survive an edit by someone other than the organizer.
   * `ringNotification` likewise survives the rewrite: when omitted, existing rows keep theirs
   * and new rows take the organizer's, so an edit that doesn't touch it never resets it.
   */
  async replaceInternalParticipants(params: {
    recurringSeriesId: string;
    organizerId: string;
    invitedByUserId?: string;
    userIds: string[];
    workspaceId: string;
    ringNotification?: CallRingNotification | null;
    tx?: DbTx;
  }): Promise<void> {
      const { recurringSeriesId, organizerId, invitedByUserId, userIds, workspaceId, ringNotification, tx } = params;
      const client = this.client(tx);
      const participantUserIds = normalizeUserIds(userIds, organizerId);
      const now = new Date();

      const existingParticipants = await this.findInternalParticipants(recurringSeriesId, tx);
      const existingInviters = new Map(existingParticipants.map(p => [p.userId, p.invitedBy]));
      const existingRingNotifications = new Map(existingParticipants.map(p => [p.userId, p.ringNotification]));
      const ringNotificationFor = (userId: string): string | null =>
        ringNotification !== undefined ? ringNotification :
        (existingRingNotifications.has(userId)
          ? existingRingNotifications.get(userId)!
          : existingRingNotifications.get(organizerId) ?? null);

      await client.recurringCallParticipant.deleteMany({
        where: {
          recurringSeriesId,
          isExternal: false,
        },
      });


      await client.recurringCallParticipant.createMany({
        data: participantUserIds.map(userId => ({
          id: uuidv4(),
          recurringSeriesId,
          workspaceId,
          userId,
          invitedBy: existingInviters.get(userId) ?? invitedByUserId ?? organizerId,
          invitedAt: now,
          response: InvitationResponse.INVITED,
          meetingStatus: userId === organizerId ? MeetingStatus.ACCEPTED : MeetingStatus.PENDING,
          respondedAt: userId === organizerId ? now : null,
          isExternal: false,
          ringNotification: ringNotificationFor(userId),
        })),
        skipDuplicates: true,
      });
    }

  async clearInternalParticipants(params: {
    recurringSeriesId: string;
    tx?: DbTx;
  }): Promise<void> {
    const { recurringSeriesId, tx } = params;
    await this.client(tx).recurringCallParticipant.deleteMany({
      where: {
        recurringSeriesId,
        isExternal: false,
      },
    });
  }

  
  async replaceExternalInvitees(params: {
    recurringSeriesId: string;
    organizerId: string;
    externalInvitees: string[];
    workspaceId: string;
    tx?: DbTx;
  }): Promise<void> {
      const { recurringSeriesId, organizerId, externalInvitees, workspaceId, tx } = params;
      const client = this.client(tx);
      const normalizedExternalInvitees = normalizeEmailList(externalInvitees);

      if (normalizedExternalInvitees.length === 0) {
        await client.recurringCallParticipant.deleteMany({
          where: {
            recurringSeriesId,
            isExternal: true,
          },
        });
        return;
      }

      await client.recurringCallParticipant.deleteMany({
        where: {
          recurringSeriesId,
          isExternal: true,
          OR: [
            { email: null },
            { email: { notIn: normalizedExternalInvitees } },
          ],
        },
      });


      await client.recurringCallParticipant.createMany({
        data: normalizedExternalInvitees.map(email => {
          const participantId = uuidv4();
          return {
            id: participantId,
            recurringSeriesId,
            workspaceId,
            userId: participantId,
            invitedBy: organizerId,
            invitedAt: new Date(),
            response: InvitationResponse.INVITED,
            meetingStatus: MeetingStatus.PENDING,
            displayName: email,
            email,
            isExternal: true,
          };
        }),
        skipDuplicates: true,
      });
    }

  async findExternalInviteeEmails(
    recurringSeriesId: string,
    tx?: DbTx,
  ): Promise<string[]> {
    const participants = await this.client(tx).recurringCallParticipant.findMany({
      where: {
        recurringSeriesId,
        isExternal: true,
        email: { not: null },
      },
      select: {
        email: true,
      },
      orderBy: {
        invitedAt: 'asc',
      },
    });

    return participants
      .map(p => p.email)
      .filter((email): email is string => Boolean(email));
  }

  /** Internal participants with the user who invited each of them. */
  async findInternalParticipants(
    recurringSeriesId: string,
    tx?: DbTx,
  ): Promise<Array<{ userId: string; invitedBy: string; ringNotification: string | null }>> {
    return this.client(tx).recurringCallParticipant.findMany({
      where: {
        recurringSeriesId,
        isExternal: false,
      },
      select: {
        userId: true,
        invitedBy: true,
        ringNotification: true,
      },
      orderBy: {
        invitedAt: 'asc',
      },
    });
  }

  async findInternalParticipantUserIds(
    recurringSeriesId: string,
    tx?: DbTx,
  ): Promise<string[]> {
    const participants = await this.client(tx).recurringCallParticipant.findMany({
      where: {
        recurringSeriesId,
        isExternal: false,
      },
      select: {
        userId: true,
      },
      orderBy: {
        invitedAt: 'asc',
      },
    });

    return participants.map(p => p.userId);
  }

  /**
   * Everything a generated occurrence needs to mirror the series' invite list, including
   * each participant's inviter — without it every new instance would credit the organizer
   * for everyone, and a participant editor could no longer remove people they added.
   */
  async findInstanceSeed(
    recurringSeriesId: string,
    tx?: DbTx,
  ): Promise<{
    targetUserIds?: string[];
    participantInviters: Record<string, string>;
    participantRingNotifications: Record<string, CallRingNotification | null>;
    externalInvitees: string[];
  }> {
    const internalParticipants = await this.findInternalParticipants(recurringSeriesId, tx);
    const externalInvitees = await this.findExternalInviteeEmails(recurringSeriesId, tx);

    return {
      targetUserIds: internalParticipants.length > 0
        ? internalParticipants.map(p => p.userId)
        : undefined,
      participantInviters: Object.fromEntries(
        internalParticipants.map(p => [p.userId, p.invitedBy]),
      ),
      participantRingNotifications: Object.fromEntries(
        internalParticipants.map(p => [p.userId, p.ringNotification as CallRingNotification | null]),
      ),
      externalInvitees,
    };
  }

  async findBySeriesId(
    recurringSeriesId: string,
    tx?: DbTx,
  ): Promise<RecurringCallParticipant[]> {
    return this.client(tx).recurringCallParticipant.findMany({
      where: { recurringSeriesId },
      orderBy: { invitedAt: 'asc' },
    });
  }
}
