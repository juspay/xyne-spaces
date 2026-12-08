/**
 * A sender's approval for the Claw agent runs their message starts: the dashboard's device
 * signature (packages/xyne-claw-shared/browser/device.ts, a `run` op for the message's
 * conversation), sent with the message's send mutator. Held here, apart from the synced message
 * (every member of the channel would see it there), until the mention reaches the agent
 * (claw/events.ts). It is the user's, checked by Claw's data plane, not by Spaces.
 */

import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';

/** The signature itself expires in 5 minutes. */
const TTL_SECONDS = 300;
const keyFor = (messageId: string): string => `claw:run-approval:${messageId}`;

/** Keep `signature` for `messageId`, sent by `senderId`. Best effort: without it the agent says it couldn't start. */
export async function keepRunApproval(messageId: string, senderId: string, signature: string): Promise<void> {
  try {
    await redisService.set(keyFor(messageId), JSON.stringify({ senderId, signature }), TTL_SECONDS);
  } catch (err) {
    logger.warn('[ClawAgents] run approval not kept', { messageId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The approval kept for `messageId`, if `senderId` sent it. */
export async function runApprovalFor(messageId: string, senderId: string): Promise<string | undefined> {
  try {
    const raw = await redisService.get(keyFor(messageId));
    const kept = raw ? (JSON.parse(raw) as { senderId?: unknown; signature?: unknown }) : null;
    return kept?.senderId === senderId && typeof kept.signature === 'string' ? kept.signature : undefined;
  } catch {
    return undefined;
  }
}
