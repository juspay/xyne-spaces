import type { Request, Response } from 'express';
import { BaseTicketType, isReleaseTicket, type PublishReleaseReportResponse } from '@xyne/shared';
import { db } from '@/database/client';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { ContractError, sendCoreAnswer } from '@/framework/api';
import { ReleaseReportService } from '@/services/releaseReports/releaseReportService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

export class ReleaseReportController {
  private readonly releaseReportService = new ReleaseReportService();
  private readonly channelParticipantRepository = new ChannelParticipantRepository();

  publish = async (req: Request, res: Response): Promise<void> => {
    await sendCoreAnswer(res, () => this.publishFor(req.user, req.params.ticketId));
  };

  /**
   * Publishes the ticket's release report (POST /tickets/:ticketId/release-report/publish, and the
   * typed POST /tickets/claw/:ticketId/release-report/publish). Refusals are thrown ContractErrors.
   */
  async publishFor(user: AuthenticatedUser | undefined, ticketId: string): Promise<PublishReleaseReportResponse> {
    const userId = user?.id;
    const workspaceId = user?.workspaceId;

    if (!userId || !workspaceId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    try {
      const [ticket, publisher] = await Promise.all([
        db.ticket.findUnique({
          where: { id: ticketId },
          include: {
            channel: { select: { visibility: true } },
          },
        }),
        db.user.findUnique({ where: { id: userId } }),
      ]);

      if (!ticket) {
        throw new ContractError(404, { success: false, error: 'Release ticket not found' });
      }
      if (!publisher || ticket.workspaceId !== workspaceId) {
        throw new ContractError(403, { success: false, error: 'Access denied' });
      }
      if (!isReleaseTicket(ticket.ticketType as BaseTicketType)) {
        throw new ContractError(400, {
          success: false,
          error: 'Only Release and Hotfix tickets can publish release reports',
        });
      }
      if (!ticket.conversationId || !ticket.channelId) {
        throw new ContractError(400, {
          success: false,
          error: 'The release ticket does not have an existing conversation',
        });
      }
      if (ticket.channel?.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(
          ticket.channelId,
          userId
        );
        if (!isParticipant) {
          throw new ContractError(403, {
            success: false,
            error: 'You do not have access to the release ticket conversation',
          });
        }
      }

      return await this.releaseReportService.publish({
        ticketId,
        publisher,
      });
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[ReleaseReportController] Failed to publish release report', error);
      throw new ContractError(500, {
        success: false,
        partialFailure: false,
        error: error instanceof Error ? error.message : 'Failed to publish release report',
      });
    }
  }
}
