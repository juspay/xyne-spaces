import { config } from '@/config/env';
import { getEncryptionProvider, type SttProviderName } from '@/services/encryption';
import { logger } from '@/utils/logger';

/**
 * STT tickets for the STT gateway (the egress transit proxy's STT port).
 *
 * No STT key lives in the backend or the transcription agent. Whoever calls a speech-to-text
 * provider calls the gateway instead, in the provider's own protocol, and sends a ticket where
 * the key used to go. The encryption service seals the ticket (the provider's hosts and
 * credential from its `STT_PROVIDERS`, or "use your own Workload Identity" for Google, plus the
 * scope and expiry) to the gateway's pinned key: to the backend and the agent it is an opaque
 * string, and only the gateway opens it.
 *
 * Never log a ticket: it lets whoever holds it use the provider until it expires.
 */

const PROVIDERS: ReadonlySet<string> = new Set<SttProviderName>([
  'google',
  'deepgram',
  'neurolink',
  'azure',
  'elevenlabs',
  'chutes',
]);

/** A call's tickets last as long as a call may (the agent reconnects to its provider every few minutes). */
const CALL_TICKET_TTL_SECS = 12 * 60 * 60;
/** One dictation (a REST request or an input-box stream). */
const SHORT_TICKET_TTL_SECS = 15 * 60;
/**
 * A recording job: the agent's BatchRecognize polls its operation through the gateway for as long
 * as the backend waits for the job (TranscriptionAgentClient's 45 minutes), so a little longer.
 */
export const RECORDING_JOB_TICKET_TTL_SECS = 60 * 60;

export const STT_TICKETS_HEADER = 'X-Xyne-Stt-Tickets';

export type SttTicketScope = { type: 'call' | 'user' | 'job'; id: string };

/** A scope id as the encryption service takes it: 1-128 of letters, digits, `-`, `_`, `.`, `:`. */
export function sttScopeId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 128) || 'unknown';
}

/** The STT gateway is set up: its URL and the egress proxy's pinned key version are configured. */
export function sttGatewayConfigured(): boolean {
  return !!config.sttGateway.url && !!config.internal.transitProxyEgressKeyVersion;
}

function isProvider(name: string): name is SttProviderName {
  return PROVIDERS.has(name);
}

export async function issueSttTicket(
  provider: SttProviderName,
  scope: SttTicketScope,
  options: { host?: string; ttlSecs?: number } = {}
): Promise<string> {
  const { ticket } = await getEncryptionProvider().issueSttTicket({
    proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
    provider,
    scope,
    ...(options.host && { host: options.host }),
    ttlSecs: options.ttlSecs ?? SHORT_TICKET_TTL_SECS,
  });
  return ticket;
}

/** `{ provider: ticket }` for each provider; one that fails is logged and left out. */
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
        logger.error(`stt_ticket_failed | provider=${provider}, scope=${scope.type}`, {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    })
  );
  return Object.fromEntries(issued.filter((e): e is readonly [SttProviderName, string] => e !== null));
}

/** The STT a call runs, as its LiveKit room metadata carries it (callSttRouting.ts). */
export type CallSttChoice = { sttModel?: unknown; sttShadowModel?: unknown; neurolinkUrl?: unknown };

/**
 * Tickets for the providers a call uses: its visible STT and its parallel eval STT, NeuroLink's
 * bound to the workspace's NeuroLink host when the room names one.
 */
export async function issueCallSttTickets(callId: string, choice: CallSttChoice): Promise<Record<string, string>> {
  if (!sttGatewayConfigured()) return {};
  const providers = [choice.sttModel, choice.sttShadowModel].filter((p): p is string => typeof p === 'string' && !!p);
  if (providers.length === 0) providers.push('google');
  let neurolinkHost: string | undefined;
  if (typeof choice.neurolinkUrl === 'string' && choice.neurolinkUrl) {
    try {
      neurolinkHost = new URL(choice.neurolinkUrl).hostname.toLowerCase();
    } catch {
      neurolinkHost = undefined;
    }
  }
  return issueMany(providers, { type: 'call', id: callId }, CALL_TICKET_TTL_SECS, p =>
    p === 'neurolink' ? neurolinkHost : undefined
  );
}

/**
 * The header a REST job to the transcription agent carries (`/transcribe-audio`,
 * `/transcribe-recording`): base64 JSON `{ provider: ticket }` for STT_GATEWAY_REST_PROVIDERS.
 * Empty when the gateway is not configured.
 */
export async function restSttTicketsHeader(
  scope: SttTicketScope,
  ttlSecs: number = SHORT_TICKET_TTL_SECS
): Promise<Record<string, string>> {
  if (!sttGatewayConfigured()) return {};
  const tickets = await issueMany(config.sttGateway.restProviders, { ...scope, id: sttScopeId(scope.id) }, ttlSecs);
  if (Object.keys(tickets).length === 0) return {};
  return { [STT_TICKETS_HEADER]: Buffer.from(JSON.stringify(tickets), 'utf8').toString('base64') };
}
