import { log } from "./log.js";
import type { SessionBackend, StatusEvent } from "./session.js";

const ATTEMPTS = 3;
/**
 * A 403 right after the session starts is usually the backend not knowing the session
 * yet: the backend that started it is not always the one that answers, and the other
 * one sees the session a second or so later (database replication). So a 403 gets a
 * few more tries, about 10 s in all; any other 4xx is final.
 */
const FORBIDDEN_ATTEMPTS = 5;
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
 * Talks to the backend about one session. Authenticated twice: the bot's own key
 * (it is the bot) and the session's own callback token (it may act on this session
 * only). The backend URL comes from the bot's config, never from a request, so
 * neither secret can be sent anywhere else.
 */
export function backendClient(
  config: { backendUrl: string; callbackKey: string },
  session: { sessionId: string; callbackToken: string },
  fetchImpl: typeof fetch = fetch,
): SessionBackend {
  const base = sessionCallbackUrl(config.backendUrl, session.sessionId);

  async function post<T>(path: string, body: unknown): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let response: Response | null = null;
      const started = Date.now();
      try {
        response = await fetchImpl(`${base}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-meet-bot-key": config.callbackKey,
            authorization: `Bearer ${session.callbackToken}`,
          },
          body: JSON.stringify(body),
          // A redirect would take both secrets along.
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        // Network error or timeout: worth another try.
        log.warn("backend_call_failed", { sessionId: session.sessionId, path, attempt, ms: Date.now() - started, error: String(error) });
        if (attempt >= ATTEMPTS) throw error;
      }
      if (response) {
        const parsed = (await response.json().catch(() => ({}))) as T & { error?: string };
        // Path, status and timing only: never the request or response body.
        const call = { sessionId: session.sessionId, path, status: response.status, attempt, ms: Date.now() - started };
        if (response.ok) {
          // The session reports every few seconds: only what happens once is worth a line.
          if (path !== "/status") log.info("backend_call", call);
          return parsed;
        }
        const retryable = response.status >= 500 ? attempt < ATTEMPTS : response.status === 403 && attempt < FORBIDDEN_ATTEMPTS;
        log.warn("backend_call", { ...call, error: parsed.error, retrying: retryable });
        if (!retryable) {
          throw new BackendError(response.status, `${path} refused (HTTP ${response.status}${parsed.error ? `: ${parsed.error}` : ""})`);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }

  return {
    async reportStatus(event: StatusEvent): Promise<{ leave: boolean }> {
      const { leave } = await post<{ leave?: boolean }>("/status", event);
      return { leave: leave === true };
    },
    async meetTicket(): Promise<string> {
      const { ticket } = await post<{ ticket?: string }>("/relay", {});
      if (!ticket) throw new BackendError(502, "/relay returned no ticket");
      return ticket;
    },
  };
}
