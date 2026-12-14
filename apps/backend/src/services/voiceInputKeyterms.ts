import { logger } from '@/utils/logger';
import { ChannelScopeType } from '@xyne/shared';
import { listWorkspaceBotNames } from '@/bypassAcl/voiceInputServices';
import { getUserIdentityData, identityRequest } from '@/bypassAcl/userServices';
import { db } from '@/database/client';
import { runInRequestContext } from '@/database/tenant/context';

const TAG = '[VoiceInputStream]';

export type VoiceInputUser = { userId: string; workspaceId: string };

const MAX_KEYTERMS = 50;
const MAX_KEYTERM_LENGTH = 20;
const MIN_NAME_WORD_LENGTH = 3;
const BOT_NAMES_TTL_MS = 60 * 60 * 1000;
const BOT_NAMES_MAX_WORKSPACES = 100;
const COLD_LOOKUP_WAIT_MS = 300;
const RECENT_DM_PARTNERS = 20;
const PERSONAL_NAMES_TTL_MS = 10 * 60 * 1000;
const PERSONAL_NAMES_MAX_USERS = 500;

// Mirrors _HOT_WORDS in python-agent/transcribe_audio_handler.py, plus newer Xyne products.
const PRODUCT_KEYTERMS = [
  'Xyne',
  'Xyne Claw',
  'Xyne Desk',
  'Xyne Scribe',
  'Xyne Search',
  'Xyne Calls',
  'Juspay Euler',
  'Namma Cloud',
  'Xyne Chats',
  'Xyne Tickets',
  'Juspay Hyperswitch',
  'Xyne Support',
  'Namma Yatri',
  'Xyne Spaces',
  'Juspay',
  'Xyne Code',
  'Xyne Training',
  'Namma Bengaluru',
  'Xyne Automatic',
  'Xyne AI',
  'Xyne Assistant',
  'Namma Shuttle',
  'Xyne Agent',
  'Xyne Bot',
  'Juspay Technologies',
  'Namma Switch',
];

type NamesEntry = { names: string[]; expiresAt: number };

// Never block a voice session on names: cached ones (even expired) are served at once and
// refreshed in the background; a cold cache waits briefly, then moves on without names.
function createNamesCache(
  label: string,
  ttlMs: number,
  maxEntries: number,
  load: (user: VoiceInputUser) => Promise<string[]>
): (key: string, user: VoiceInputUser) => Promise<string[]> {
  const entries = new Map<string, NamesEntry>();
  const refreshing = new Map<string, Promise<string[]>>();

  const refresh = (key: string, user: VoiceInputUser): Promise<string[]> => {
    const running = refreshing.get(key);
    if (running) return running;
    const promise = load(user)
      .then((names) => {
        if (!entries.has(key) && entries.size >= maxEntries) {
          const oldest = entries.keys().next().value;
          if (oldest !== undefined) entries.delete(oldest);
        }
        entries.set(key, { names, expiresAt: Date.now() + ttlMs });
        return names;
      })
      .catch((err) => {
        logger.warn(`${TAG} Failed to load ${label} for keyterms:`, err);
        return entries.get(key)?.names ?? [];
      })
      .finally(() => refreshing.delete(key));
    refreshing.set(key, promise);
    return promise;
  };

  return async (key, user) => {
    const entry = entries.get(key);
    if (entry && entry.expiresAt > Date.now()) return entry.names;
    const pending = refresh(key, user);
    if (entry) return entry.names;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<string[]>((resolve) => {
      timer = setTimeout(() => resolve([]), COLD_LOOKUP_WAIT_MS);
    });
    return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
  };
}

/**
 * The user's own name and their recent DM partners' names, read as that user so their per-table
 * ACLs apply. Empty when they can no longer act in the workspace.
 */
async function listPersonalNames(user: VoiceInputUser, recentDmPartners: number): Promise<string[]> {
  const identity = await getUserIdentityData(user.userId, user.workspaceId);
  if (!identity) {
    logger.warn(`${TAG} Skipping personal names: user can no longer act in the workspace`, user);
    return [];
  }
  return runInRequestContext(identityRequest(identity), async () => {
    const [self, dms] = await Promise.all([
      db.user.findUnique({ where: { id: user.userId }, select: { name: true } }),
      db.channel.findMany({
        where: {
          scopeType: ChannelScopeType.DM,
          participants: { some: { userId: user.userId } },
        },
        orderBy: { lastActivityAt: 'desc' },
        take: recentDmPartners,
        select: {
          participants: {
            where: { userId: { not: user.userId } },
            select: { user: { select: { name: true } } },
          },
        },
      }),
    ]);
    return [self?.name, ...dms.flatMap((d) => d.participants.map((p) => p.user.name))]
      .map((name) => (name || '').trim())
      .filter(Boolean);
  });
}

// The explicit workspaceId keeps the filter right even if the tenant scope is ever dropped.
const getBotNames = createNamesCache(
  'bot names',
  BOT_NAMES_TTL_MS,
  BOT_NAMES_MAX_WORKSPACES,
  (user) => listWorkspaceBotNames(user)
);

const getPersonalNames = createNamesCache(
  'personal names',
  PERSONAL_NAMES_TTL_MS,
  PERSONAL_NAMES_MAX_USERS,
  (user) => listPersonalNames(user, RECENT_DM_PARTNERS)
);

// Names are often stored as handles ("vinit.khandal", "priya_s@acme.com"); a keyterm is
// copied into the transcript verbatim, so bias towards the spoken form ("Vinit Khandal").
function spokenName(name: string): string {
  return name
    .replace(/@.*$/, '')
    .split(/[\s._]+/)
    .filter(Boolean)
    .map((word) => (word === word.toLowerCase() ? word[0]!.toUpperCase() + word.slice(1) : word))
    .join(' ');
}

function nameTerms(rawName: string): string[] {
  const name = spokenName(rawName);
  return name.length <= MAX_KEYTERM_LENGTH
    ? [name]
    : name.split(' ').filter((word) => word.length >= MIN_NAME_WORD_LENGTH);
}

// Most important first (the cap drops the tail): personal names, product terms, bot names.
export async function buildKeyterms(user: VoiceInputUser): Promise<string[]> {
  const [personalNames, botNames] = await Promise.all([
    getPersonalNames(`${user.workspaceId}:${user.userId}`, user),
    getBotNames(user.workspaceId, user),
  ]);

  const seen = new Set<string>();
  const terms: string[] = [];
  for (const term of [...personalNames.flatMap(nameTerms), ...PRODUCT_KEYTERMS, ...botNames]) {
    const key = term.toLowerCase();
    if (term.length > MAX_KEYTERM_LENGTH || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms.slice(0, MAX_KEYTERMS);
}
