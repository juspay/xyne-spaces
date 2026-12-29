import crypto from 'node:crypto';
import { redirect } from '@/framework/api';
import { redisService } from '@/services/redisService';
import { getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';

/**
 * Connecting an outside account is finished only by the person who started it.
 *
 * The provider's callback carries no session (the Spaces cookie is SameSite=Strict, and the desktop
 * app consents in the system browser), so a consent link sent to someone else would connect their
 * account for the sender. The callback therefore does nothing at first: it keeps the code and sends
 * the browser to /connect-finish. There the signed-in user approves it, and only if they are the one
 * who started. The app then opens the same callback again, which now goes through. An approval is
 * for one `state` and `code` pair, so only the holder of the code can ask for it.
 */
const TICKET_PREFIX = 'connect:ticket:';
const APPROVED_PREFIX = 'connect:approved:';
const TTL_SECONDS = 10 * 60;

type Ticket = { userId: string; approvedKey: string; path: string };

const approvedKey = (state: string, code: string): string =>
  `${APPROVED_PREFIX}${crypto.createHash('sha256').update(`${state}\0${code}`).digest('base64url')}`;

/**
 * For a callback: null to carry on (approved, or nothing to protect: no starter, an error from the
 * provider or a missing code, which the callback answers itself), else the redirect to approve it.
 *
 * `callbackPath` is the callback's own path under /api; `starter` is read from the OAuth state.
 */
export async function holdForStarter(
  input: UrlRequest & { readonly query: { readonly code?: unknown; readonly state?: unknown; readonly error?: unknown } },
  callbackPath: string,
  starter: { userId?: string | null; workspaceId?: string | null },
) {
  const { code, state, error } = input.query;
  if (!starter.userId || error || typeof code !== 'string' || !code || typeof state !== 'string' || !state) return null;

  const key = approvedKey(state, code);
  if ((await redisService.getClient().del(key)) > 0) return null;

  const id = crypto.randomBytes(32).toString('base64url');
  const ticket: Ticket = {
    userId: starter.userId,
    approvedKey: key,
    path: `${callbackPath}?${new URLSearchParams({ code, state })}`,
  };
  await redisService.set(`${TICKET_PREFIX}${id}`, JSON.stringify(ticket), TTL_SECONDS);
  const params = new URLSearchParams({ id, ...(starter.workspaceId ? { workspaceId: starter.workspaceId } : {}) });
  return redirect(`${getFrontendUrl(input)}/connect-finish?${params}`);
}

export type ConnectApproval = { ok: true; path: string } | { ok: false; reason: 'expired' | 'other_user' };

/** The signed-in user's approval of a held callback. Single use, whoever asks. */
export async function approveConnect(id: string, userId: string): Promise<ConnectApproval> {
  const key = `${TICKET_PREFIX}${id}`;
  const raw = await redisService.get(key);
  if (!raw || (await redisService.getClient().del(key)) === 0) return { ok: false, reason: 'expired' };
  const ticket = JSON.parse(raw) as Ticket;
  if (ticket.userId !== userId) return { ok: false, reason: 'other_user' };
  await redisService.set(ticket.approvedKey, '1', TTL_SECONDS);
  return { ok: true, path: ticket.path };
}
