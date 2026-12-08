import { DeskType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { addChannelsDeskChannel, listChannelsDeskChannels, removeChannelsDeskChannel } from '@/channelsDesk/admin';
import { channelsDeskAppOf } from '@/channelsDesk/desk';
import { isDeskOwnerOrChannelAdmin } from '@/utils/channelMembership';
import { logger } from '../utils/logger';
import { ContractError, controller } from '@/framework/api';

/** /api/channels-desks/:channelId: a Channels desk's linked app and its channels, for desk settings. */
export class ChannelsDeskController {
  /** Desk settings are for the desk owner or a channel admin, as for desk metrics and reports. */
  private async canManageDesk(req: { params: { channelId: string }; user?: { id: string } }): Promise<void> {
    const deskId = req.params.channelId;
    const preference = await db.emailChannelPreference.findUnique({
      where: { channelId: deskId },
      select: { ownerUserId: true, deskType: true },
    });
    if (!preference || preference.deskType !== DeskType.CHANNELS) {
      throw new ContractError(404, { error: 'Channels desk not found.' });
    }
    if (!(await isDeskOwnerOrChannelAdmin(deskId, req.user!.id, preference.ownerUserId))) {
      throw new ContractError(403, { error: 'Only the desk owner or a channel admin can do this.' });
    }
  }

  get = controller(api.channelsDesks.get, async (input) => {
    try {
      await this.canManageDesk(input);
      return { app: await channelsDeskAppOf(input.params.channelId) };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[channels-desk] Failed to load desk settings', { channelId: input.params.channelId, error });
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  /** The app's channels on this desk, and the ones that can be added. */
  listChannels = controller(api.channelsDesks.channels, async (input) => {
    try {
      await this.canManageDesk(input);
      return await listChannelsDeskChannels(input.params.channelId);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[channels-desk] Failed to list channels', { channelId: input.params.channelId, error });
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  addChannel = controller(api.channelsDesks.addChannel, async (input) => {
    try {
      await this.canManageDesk(input);
      const sourceChannelId = typeof input.body?.channelId === 'string' ? input.body.channelId : '';
      if (!sourceChannelId) {
        throw new ContractError(400, { error: 'channelId is required' });
      }
      const desk = { id: input.params.channelId, workspaceId: input.user!.workspaceId };
      if ((await addChannelsDeskChannel(desk, sourceChannelId)) !== 'added') {
        throw new ContractError(409, { error: "This channel can't be added: it isn't one of the app's channels, or it's already on a desk." });
      }
      return { success: true };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[channels-desk] Failed to add channel', { channelId: input.params.channelId, error });
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  removeChannel = controller(api.channelsDesks.removeChannel, async (input) => {
    try {
      await this.canManageDesk(input);
      if (!(await removeChannelsDeskChannel(input.params.channelId, input.params.sourceChannelId))) {
        throw new ContractError(404, { error: 'This channel is not on this desk.' });
      }
      return { success: true };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[channels-desk] Failed to remove channel', { channelId: input.params.channelId, error });
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });
}

export const channelsDeskController = new ChannelsDeskController();
