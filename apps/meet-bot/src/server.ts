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
 *
 * Nothing else: a session says how it is by itself, and is told to leave in the answer (session.ts).
 * So any replica can take a meeting, and none is ever looked for.
 */
export function createBotServer(config: Pick<Config, "apiKey" | "maxConcurrentSessions">, createSession: SessionFactory): BotServer {
  const sessions = new Map<string, RunningSession>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const route = `${req.method} ${req.url}`;
    if (route === "GET /health") {
      send(res, 200, { ok: true, activeSessions: sessions.size, maxSessions: config.maxConcurrentSessions });
      return;
    }
    if (!keyMatches(req.headers["x-meet-bot-key"], config.apiKey)) throw new HttpError(401, "Unauthorized");

    if (route === "POST /sessions") {
      const body = await readJson(req);
      const sessionId = requireString(body, "sessionId");
      if (!SESSION_ID.test(sessionId)) throw new HttpError(400, "sessionId is malformed");
      const meeting = parseMeetingUrl(requireString(body, "meetingUrl"));
      if (!meeting) throw new HttpError(400, "meetingUrl must be a Google Meet link");
      const callbackToken = requireString(body, "callbackToken");

      if (sessions.has(sessionId)) throw new HttpError(409, "Session already running");
      if (sessions.size >= config.maxConcurrentSessions) throw new HttpError(503, "Bot is at capacity");

      const session = createSession({ sessionId, meetingUrl: meeting.url }, callbackToken);
      sessions.set(sessionId, session);
      log.info("session_started", { sessionId, meetingCode: meeting.code });
      void session
        .run()
        .catch((error: unknown) => log.error("session_crashed", { sessionId, error: String(error) }))
        .finally(() => sessions.delete(sessionId));
      send(res, 202, { sessionId, status: session.status });
      return;
    }

    throw new HttpError(404, "Not found");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500;
      // Never the path: it is whatever the caller sent. The message is one of this file's own.
      if (status === 500) log.error("request_failed", { method: req.method, error: String(error) });
      else log.warn("request_refused", { method: req.method, status, error: error instanceof HttpError ? error.message : undefined });
      if (res.headersSent) res.destroy();
      else send(res, status, { error: error instanceof HttpError ? error.message : "Internal error" });
    });
  });
  return Object.assign(server, {
    async stopSessions(timeoutMs: number): Promise<void> {
      for (const session of sessions.values()) session.cancel();
      const deadline = Date.now() + timeoutMs;
      while (sessions.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 250));
    },
  });
}
