import { createCache } from '@xyne/cache';
import { UserType } from '@xyne/shared';
import { findAppIdOfBotUser } from '@/bypassAcl/workspace/claw';
import { isSpacesAppClawAgent } from '@/services/clawAgentService';

type Sender = { id: string; userType: string; workspaceId: string };

const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX_ENTRIES = 5_000;

const appBotIsClawAgent = createCache<string, boolean>({
  max: CACHE_MAX_ENTRIES,
  ttlMs: CACHE_TTL_MS,
  fetch: async (key) => {
    const [workspaceId, botUserId] = key.split('|');
    const appId = await findAppIdOfBotUser(botUserId, workspaceId);
    return appId ? isSpacesAppClawAgent(appId) : false;
  },
});

export function isAgentUser(sender: Pick<Sender, 'userType'>): boolean {
  return sender.userType === UserType.AGENT;
}

export function mayBeClawAgentApp(sender: Pick<Sender, 'userType'>): boolean {
  return sender.userType === UserType.APP;
}

export async function isClawAgentApp(sender: Sender): Promise<boolean> {
  if (!mayBeClawAgentApp(sender)) return false;
  return (await appBotIsClawAgent.get(`${sender.workspaceId}|${sender.id}`)) === true;
}
