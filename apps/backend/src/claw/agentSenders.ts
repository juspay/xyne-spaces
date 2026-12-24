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

const FAILED_LOOKUP_TTL_MS = 30_000;
const failedLookups = new Map<string, number>();

function rememberFailedLookup(key: string): void {
  failedLookups.delete(key);
  failedLookups.set(key, Date.now());
  if (failedLookups.size > CACHE_MAX_ENTRIES) {
    const oldest = failedLookups.keys().next().value;
    if (oldest !== undefined) failedLookups.delete(oldest);
  }
}

function failedRecently(key: string): boolean {
  const failedAt = failedLookups.get(key);
  if (failedAt === undefined) return false;
  if (Date.now() - failedAt < FAILED_LOOKUP_TTL_MS) return true;
  failedLookups.delete(key);
  return false;
}

export async function isClawAgentAppWithin(sender: Sender, timeoutMs: number): Promise<boolean> {
  if (!mayBeClawAgentApp(sender)) return false;
  const key = `${sender.workspaceId}|${sender.id}`;
  if (failedRecently(key)) return false;
  const lookup = appBotIsClawAgent.get(key).then(
    (isAgent) => isAgent === true,
    (error: unknown) => {
      rememberFailedLookup(key);
      throw error;
    }
  );
  void lookup.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([lookup, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
