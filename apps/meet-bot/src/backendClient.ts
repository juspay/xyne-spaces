import { type CallKeyAnswer, type TransitKey, oneTimeKey, openCallKey } from "./callKey.js";
import type { Speaker } from "./meetPage.js";
import type { LivekitCredentials, SessionBackend, StatusEvent } from "./session.js";

const ATTEMPTS = 3;
const TIMEOUT_MS = 20_000;

export class BackendError extends Error {
  override readonly name = "BackendError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The callback endpoints of one session (backend: internal-api/meet-bot). */
export function sessionCallbackUrl(backendUrl: string, sessionId: string): string {
  return `${backendUrl.replace(/\/+$/, "")}/internal/meet-bot/sessions/${encodeURIComponent(sessionId)}`;
}

/**
 * Talks to the backend about one session. Authenticated twice: the bot's API key
 * (it is the bot) and the session's own callback token (it may act on this session
 * only). The backend URL comes from the bot's config, never from a request, so
 * neither secret can be sent anywhere else.
 */
export function backendClient(
  config: { backendUrl: string; apiKey: string; transit: TransitKey | null },
  session: { sessionId: string; callbackToken: string },
  fetchImpl: typeof fetch = fetch,
): SessionBackend {
  const base = sessionCallbackUrl(config.backendUrl, session.sessionId);

  async function post<T>(path: string, body: unknown): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let response: Response | null = null;
      try {
        response = await fetchImpl(`${base}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-meet-bot-key": config.apiKey,
            authorization: `Bearer ${session.callbackToken}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        // Network error or timeout: worth another try.
        if (attempt >= ATTEMPTS) throw error;
      }
      if (response) {
        const parsed = (await response.json().catch(() => ({}))) as T & { error?: string };
        if (response.ok) return parsed;
        // 4xx won't get better on retry.
        if (response.status < 500 || attempt >= ATTEMPTS) {
          throw new BackendError(response.status, `${path} refused (HTTP ${response.status}${parsed.error ? `: ${parsed.error}` : ""})`);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }

  return {
    async reportStatus(event: StatusEvent): Promise<void> {
      await post("/status", event);
    },
    async livekitCredentials(speaker?: Speaker): Promise<LivekitCredentials> {
      // A fresh one-time key per request: a derived call key comes back sealed to it.
      const oneTime = oneTimeKey();
      const body = await post<Partial<Omit<LivekitCredentials, "callKey">> & CallKeyAnswer>("/livekit", {
        ...(speaker && { speaker }),
        publicKey: oneTime.publicKey,
        ...(config.transit && { transitKeyVersion: config.transit.version }),
      });
      if (!body.livekitUrl || !body.token) throw new BackendError(502, "/livekit returned no credentials");
      // The room is named after the session; a key for any other room is refused.
      const callKey = openCallKey(body, session.sessionId, oneTime.privateKey, config.transit);
      return { livekitUrl: body.livekitUrl, token: body.token, callKey };
    },
  };
}
