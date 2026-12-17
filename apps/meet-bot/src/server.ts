import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Config } from "./config.js";
import { log } from "./log.js";
import { parseMeetingUrl } from "./meetingUrl.js";
import type { SessionRequest, SessionStatus } from "./session.js";

/** The part of MeetSession the server needs; lets tests swap in a fake. */
export interface RunningSession {
  readonly request: SessionRequest;
  readonly status: SessionStatus;
  readonly isActive: boolean;
  run(): Promise<void>;
  cancel(): void;
}

/** Makes the session for a request; `callbackToken` authenticates its callbacks. */
export type SessionFactory = (request: SessionRequest, callbackToken: string) => RunningSession;

const MAX_BODY_BYTES = 16 * 1024;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** Finished sessions stay visible to GET /sessions/:id this long. */
const FINISHED_TTL_MS = 10 * 60_000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function keyMatches(given: string | string[] | undefined, expected: string): boolean {
  if (!expected || typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Body too large");
    chunks.push(chunk as Buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body must be a JSON object");
  }
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `${field} is required`);
  return value.trim();
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export type BotServer = Server & {
  /** Asks every running session to leave its meeting, waiting up to `timeoutMs`. */
  stopSessions(timeoutMs: number): Promise<void>;
};

/**
 * The bot's API, called by the backend only (x-meet-bot-key):
 *   GET    /health          liveness and capacity (no key)
 *   POST   /sessions        { sessionId, meetingUrl, callbackToken } → 202
 *   GET    /sessions/:id    current status
 *   DELETE /sessions/:id    leave the meeting
 */
export function createBotServer(config: Pick<Config, "apiKey" | "maxConcurrentSessions">, createSession: SessionFactory): BotServer {
  const sessions = new Map<string, { session: RunningSession; finishedAt: number | null }>();
  const activeCount = () => [...sessions.values()].filter(({ session }) => session.isActive).length;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") {
      send(res, 200, { ok: true, activeSessions: activeCount(), maxSessions: config.maxConcurrentSessions });
      return;
    }
    if (!keyMatches(req.headers["x-meet-bot-key"], config.apiKey)) throw new HttpError(401, "Unauthorized");

    if (req.method === "POST" && url.pathname === "/sessions") {
      const body = await readJson(req);
      const sessionId = requireString(body, "sessionId");
      if (!SESSION_ID.test(sessionId)) throw new HttpError(400, "sessionId is malformed");
      const meeting = parseMeetingUrl(requireString(body, "meetingUrl"));
      if (!meeting) throw new HttpError(400, "meetingUrl must be a Google Meet link");
      const callbackToken = requireString(body, "callbackToken");

      if (sessions.get(sessionId)?.session.isActive) throw new HttpError(409, "Session already running");
      if (activeCount() >= config.maxConcurrentSessions) throw new HttpError(503, "Bot is at capacity");

      const session = createSession({ sessionId, meetingUrl: meeting.url }, callbackToken);
      const entry = { session, finishedAt: null as number | null };
      sessions.set(sessionId, entry);
      log.info("session_started", { sessionId, meetingCode: meeting.code });
      void session
        .run()
        .catch((error: unknown) => log.error("session_crashed", { sessionId, error: String(error) }))
        .finally(() => {
          entry.finishedAt = Date.now();
        });
      send(res, 202, { sessionId, status: session.status });
      return;
    }

    const match = url.pathname.match(/^\/sessions\/([^/]+)$/);
    if (match?.[1]) {
      const entry = sessions.get(decodeURIComponent(match[1]));
      if (!entry) throw new HttpError(404, "Session not found");
      if (req.method === "GET") {
        send(res, 200, { sessionId: entry.session.request.sessionId, status: entry.session.status });
        return;
      }
      if (req.method === "DELETE") {
        log.info("session_cancel_requested", { sessionId: entry.session.request.sessionId, status: entry.session.status });
        entry.session.cancel();
        send(res, 202, { sessionId: entry.session.request.sessionId, status: entry.session.status });
        return;
      }
    }
    throw new HttpError(404, "Not found");
  }

  const sweep = setInterval(() => {
    const cutoff = Date.now() - FINISHED_TTL_MS;
    for (const [id, { finishedAt }] of sessions) if (finishedAt !== null && finishedAt < cutoff) sessions.delete(id);
  }, 60_000);
  sweep.unref();

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500;
      // The path only (no query); the message is one of this file's own, never request data.
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (status === 500) log.error("request_failed", { method: req.method, path, error: String(error) });
      else log.warn("request_refused", { method: req.method, path, status, error: error instanceof HttpError ? error.message : undefined });
      send(res, status, { error: error instanceof HttpError ? error.message : "Internal error" });
    });
  });
  server.on("close", () => clearInterval(sweep));
  return Object.assign(server, {
    async stopSessions(timeoutMs: number): Promise<void> {
      for (const { session } of sessions.values()) session.cancel();
      const deadline = Date.now() + timeoutMs;
      while (activeCount() > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 250));
    },
  });
}
