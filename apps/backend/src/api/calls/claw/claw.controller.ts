import { api } from '@xyne/shared';
import { callController } from '@/controllers/callController';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';

// ─── Calls for Claw (/calls/claw/...) ───────────────────────────────────────────
// The transcript is CallController.loadTranscript, shared with the dashboard's text-file download.

/**
 * GET /calls/claw/:callId/download-transcript: the transcript as `{ transcript }`. It is stored
 * encrypted, so through the transit proxy `transcript` is sealed and re-encrypted for the proxy.
 */
export const clawCallTranscript = controller(
  api.calls.claw.transcript,
  { encryptAnswer: { seal: [['transcript']] } },
  async ({ params, user }) => {
    const { callId } = params;
    if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
    try {
      const loaded = await callController.loadTranscript(user.id, callId);
      if (!loaded.ok) throw new ContractError(loaded.status, loaded.body);
      return { transcript: loaded.buffer.toString('utf-8') };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`[${callId}] download_transcript_failed | user_id=${user.id}, error=${error}`);
      throw new ContractError(500, { success: false, error: 'Failed to download transcript' });
    }
  },
);
