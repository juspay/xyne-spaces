import { config } from '@/config/env';
import { getEncryptionProvider, type SttProviderName } from '@/services/encryption';
import { logger } from '@/utils/logger';

/**
 * STT tickets: the encryption service seals a provider's entry for the STT gateway, and callers
 * send the ticket where the provider key used to go. Never log a ticket.
 */

const PROVIDERS = ['google', 'deepgram', 'neurolink', 'azure', 'elevenlabs', 'chutes'] as const satisfies readonly SttProviderName[];

/** A whole call; the gateway cuts streams at expiry. */
const CALL_TICKET_TTL_SECS = 4 * 60 * 60;
/** One dictation. */
const SHORT_TICKET_TTL_SECS = 10 * 60;
/** A recording job: covers the backend's 45-minute wait for it. */
export const RECORDING_JOB_TICKET_TTL_SECS = 60 * 60;

/** The agent's fallbacks when a call's chosen STT can't run (multi_user_transcriber.py). */
const CALL_FALLBACK_PROVIDERS = ['azure', 'chutes'];
/** What the agent's REST jobs may use; the agent picks one. */
const REST_PROVIDERS: readonly SttProviderName[] = ['google', 'deepgram', 'azure'];
/** Recording jobs only ever run Google (recording_transcriber.py). */
export const RECORDING_PROVIDERS: readonly SttProviderName[] = ['google'];

export const STT_TICKETS_HEADER = 'X-Xyne-Stt-Tickets';

export type SttTicketScope = { type: 'call' | 'user' | 'job'; id: string };

/** Tickets only when the egress proxy (and so its STT gateway) is deployed. */
export function sttGatewayConfigured(): boolean {
  return !!config.internal.transitProxyEgressUrl && !!config.internal.transitProxyEgressKeyVersion;
}

function isProvider(name: string): name is SttProviderName {
  return (PROVIDERS as readonly string[]).includes(name);
}

async function issueSttTicket(
  provider: SttProviderName,
  scope: SttTicketScope,
  options: { host?: string; ttlSecs?: number } = {}
): Promise<string> {
  const { ticket } = await getEncryptionProvider().issueSttTicket({
    proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
    provider,
    // The encryption service takes 1-128 of letters, digits, `-`, `_`, `.`, `:`.
    scope: { type: scope.type, id: scope.id.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 128) || 'unknown' },
    ...(options.host && { host: options.host }),
    ttlSecs: options.ttlSecs ?? SHORT_TICKET_TTL_SECS,
  });
  return ticket;
}

/** `{ provider: ticket }`; a provider the encryption service doesn't have is skipped. */
async function issueMany(
  providers: Iterable<string>,
  scope: SttTicketScope,
  ttlSecs: number,
  hostFor: (provider: SttProviderName) => string | undefined = () => undefined
): Promise<Record<string, string>> {
  const wanted = [...new Set([...providers].map(p => p.toLowerCase()))].filter(isProvider);
  const issued = await Promise.all(
    wanted.map(async provider => {
      try {
        return [provider, await issueSttTicket(provider, scope, { host: hostFor(provider), ttlSecs })] as const;
      } catch (error) {
        const code = (error as { body?: { code?: unknown } })?.body?.code;
        if (code !== 'ENC_STT_PROVIDER_UNKNOWN') {
          const message = error instanceof Error ? error.message : String(error);
          logger.error(`stt_ticket_failed | provider=${provider}, scope=${scope.type}`, { error: message });
        }
        return null;
      }
    })
  );
  return Object.fromEntries(issued.filter((e): e is readonly [SttProviderName, string] => e !== null));
}

/** What replaces the agent's own STT for a call, from its room metadata (callSttRouting.ts). */
export type CallSttChoice = { sttModel?: unknown; sttShadowModel?: unknown; neurolinkUrl?: unknown };

/** Tickets for a call: the agent's STT_MODEL (sent with /session), any NeuroLink or eval STT, and the agent's fallbacks. */
export async function issueCallSttTickets(
  callId: string,
  choice: CallSttChoice,
  agentModel?: string
): Promise<Record<string, string> | null> {
  if (!sttGatewayConfigured()) return null;
  const chosen = [choice.sttModel, choice.sttShadowModel, agentModel].filter((p): p is string => typeof p === 'string' && !!p);
  let neurolinkHost: string | undefined;
  try {
    neurolinkHost = typeof choice.neurolinkUrl === 'string' ? new URL(choice.neurolinkUrl).hostname.toLowerCase() : undefined;
  } catch {
    neurolinkHost = undefined;
  }
  return issueMany(
    [...chosen, ...CALL_FALLBACK_PROVIDERS],
    { type: 'call', id: callId },
    CALL_TICKET_TTL_SECS,
    p => (p === 'neurolink' ? neurolinkHost : undefined)
  );
}

/** The header for an agent REST job: base64 JSON `{ provider: ticket }`. */
export async function restSttTicketsHeader(
  scope: SttTicketScope,
  ttlSecs: number = SHORT_TICKET_TTL_SECS,
  providers: readonly SttProviderName[] = REST_PROVIDERS
): Promise<Record<string, string>> {
  if (!sttGatewayConfigured()) return {};
  const tickets = await issueMany(providers, scope, ttlSecs);
  if (Object.keys(tickets).length === 0) return {};
  return { [STT_TICKETS_HEADER]: Buffer.from(JSON.stringify(tickets), 'utf8').toString('base64') };
}
