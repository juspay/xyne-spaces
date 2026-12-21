import { TwirpError } from 'livekit-server-sdk';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption/provider';
import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';

/** The livekit-server-sdk default, in seconds. */
const DEFAULT_TIMEOUT_SECONDS = 10;
/** Sealing the request and opening the answer, on top of LiveKit's own time. */
const GATEWAY_OVERHEAD_SECONDS = 5;

/** The transport inside each livekit-server-sdk client (its `Rpc`, which the package does not export). */
interface LiveKitRpc {
  request(service: string, method: string, data: unknown, headers: Record<string, string>, timeout?: number): Promise<unknown>;
}

/**
 * The LiveKit server API (rooms, agent dispatch, recording) through the egress gateway. Used when the
 * gateway is on and can reach LiveKit: it delivers to public https hosts only, so a local ws://
 * LiveKit stays direct.
 */
function usesGateway(livekitUrl: string): boolean {
  return isEgressGatewayOn() && config.enc.apiClientEncryptionEnabled && /^(wss|https):/i.test(livekitUrl);
}

class GatewayRpc implements LiveKitRpc {
  private readonly origin: string;

  constructor(livekitUrl: string) {
    this.origin = livekitUrl.replace(/^ws/i, 'http').replace(/\/+$/, '');
  }

  async request(service: string, method: string, data: unknown, headers: Record<string, string>, timeout = DEFAULT_TIMEOUT_SECONDS): Promise<unknown> {
    const url = `${this.origin}/twirp/livekit.${service}/${method}`;
    const requestHeaders = { 'Content-Type': 'application/json', ...headers };
    const answer = await sendExternal({
      operation: `livekit.${service}.${method}`,
      direct: { url, headers: requestHeaders },
      // As one text: the SDK needs the answer as LiveKit wrote it, map keys and empty values included.
      target: { type: 'request', url, method: 'POST', headers: requestHeaders, timeoutSecs: Math.ceil(timeout), replyAsText: true },
      body: data,
      timeoutMs: (timeout + GATEWAY_OVERHEAD_SECONDS) * 1000,
    });
    const { body } = await getEncryptionProvider().decryptRequest(
      { body: answer.body },
      { proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion } },
    );
    const text = typeof body === 'string' ? body : '';
    if (answer.status < 200 || answer.status >= 300) throw toTwirpError(answer.status, text);
    return JSON.parse(text);
  }
}

/** The error the SDK throws for the same answer: callers read its `status` and `code` (isLiveKitNotFoundError). */
function toTwirpError(status: number, text: string): TwirpError {
  let error: { msg?: string; code?: string; meta?: Record<string, string> } = {};
  try {
    error = (JSON.parse(text) as typeof error | null) ?? {};
  } catch {
    // Not a LiveKit answer (the load balancer's, say): only its status is kept.
  }
  return new TwirpError('TwirpError', error.msg ?? `LiveKit answered ${status}`, status, error.code, error.meta);
}

/**
 * A livekit-server-sdk client (RoomServiceClient, AgentDispatchClient, EgressClient) for our LiveKit,
 * with its calls sent through the egress gateway when LiveKit is reached that way.
 */
export function createLiveKitClient<T extends object>(Client: new (host: string, apiKey: string, secret: string) => T): T {
  const { url, apiKey, apiSecret } = config.livekit;
  const client = new Client(url, apiKey, apiSecret);
  if (!usesGateway(url)) return client;
  // The SDK takes no transport of its own, so its private one is replaced.
  if (!('rpc' in client)) throw new Error('livekit-server-sdk client has no rpc transport to replace');
  (client as { rpc: LiveKitRpc }).rpc = new GatewayRpc(url);
  return client;
}
