import { api } from '@xyne/spec';
import type { z } from 'zod';
import { DatabaseClient } from '@/database/client';
import { ContractError } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { deskThreadCanvasService } from '@/services/deskThreadCanvasService';
import { ClawAgentNotAvailableError } from '@/services/clawAgentService';
import { assertChannelMembershipOf } from '@/utils/channelMembership';

const prisma = DatabaseClient.getInstance();

// The body is the routes' contract (POST /tickets/:ticketId/canvas and its Claw twin).
const CreateDeskThreadCanvasSchema = api.tickets.claw.canvasFromThread.body;

export class DeskThreadCanvasController {
  /**
   * The canvas from the ticket's thread, with the checked body: the agent is dispatched and the new
   * canvas answered at once; it fills in when the agent's callback lands (the typed
   * POST /tickets/:ticketId/canvas and POST /tickets/claw/:ticketId/canvas). Refusals are thrown
   * ContractErrors.
   */
  async createFromThread(
    user: AuthenticatedUser | undefined,
    ticketId: string,
    body: z.infer<typeof CreateDeskThreadCanvasSchema>,
    cookie: string | undefined,
  ): Promise<{ canvasId: string }> {
    try {
      if (!user?.id || !user.workspaceId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }
      const { id: userId, workspaceId } = user;

      const ticket = await prisma.ticket.findFirst({
        where: { id: ticketId, workspaceId, isArchived: false },
      });
      if (!ticket) {
        throw new ContractError(404, { error: 'Ticket not found' });
      }
      // The app-level ACL is route-scoped: without this, any workspace member
      // could synthesize a private desk channel's thread into a canvas they own.
      const access = await assertChannelMembershipOf(user, ticket.channelId);
      if (!access.ok) {
        throw new ContractError(access.status, { error: access.error });
      }

      const { scope, includeMerged } = body;
      return await deskThreadCanvasService.dispatch({
        ticket,
        user: {
          id: userId,
          name: user.name ?? user.displayName ?? null,
          email: user.email,
          workspaceId,
        },
        scope,
        includeMerged,
        cookie,
      });
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof ClawAgentNotAvailableError) {
        throw new ContractError(409, { error: `Canvas generation agent isn't available in this workspace` });
      }
      logger.error('[DeskThreadCanvas] dispatch failed:', error);
      // Usually claw being unreachable — say so instead of making the user
      // read the server log.
      throw new ContractError(500, {
        error:
          error instanceof Error
            ? `Couldn't start canvas generation: ${error.message}`
            : 'Failed to create canvas from thread',
      });
    }
  }
}
