import type { Request, Response, NextFunction } from "express";
import { verifySessionToken, type SessionTokenPayload } from "../lib/session-tokens.js";
import { enterAs } from "../acl/principal.js";
import { runPrincipal } from "../acl/identity.js";
import { runEnded } from "../lib/run-ended.js";

import { createLogger } from "../logger.js";
const log = createLogger("require-session-token");

declare global {
  namespace Express {
    interface Request {
      session?: { userId: string; sessionId: string; agentSlug?: string; spacesAppId?: string; sessionConversationId?: string; pushProfile?: string; readOnlyJob?: true; callee?: true; runIssuedAt?: number };
    }
  }
}

export function requireSessionToken(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.toLowerCase().startsWith("bearer ")) {
    res.status(401).json({ success: false, error: "Bearer token required" });
    return;
  }
  const raw = header.slice("bearer ".length).trim();

  const result = verifySessionToken(raw);
  if (typeof result === "string") {
    log.warn(`[session-token] reject: ${result} path=${req.path}`);
    res.status(401).json({ success: false, error: "Invalid or expired session token" });
    return;
  }

  const urlSessionId = (req.params as { sessionId?: string }).sessionId;
  if (urlSessionId && urlSessionId !== result.sid) {
    log.warn(`[session-token] sid mismatch token=${result.sid} url=${urlSessionId}`);
    res.status(403).json({ success: false, error: "Session token does not match URL session id" });
    return;
  }

  const session: SessionTokenPayload = result;
  req.session = {
    userId: session.uid,
    sessionId: session.sid,
    ...(session.aslug ? { agentSlug: session.aslug } : {}),
    ...(session.appid ? { spacesAppId: session.appid } : {}),
    ...(session.callee ? { callee: session.callee } : {}),
    ...(session.push ? { pushProfile: session.push } : {}),
  };
  Promise.all([runEnded(session), runPrincipal(session)]).then(([ended, principal]) => {
    if (ended) {
      log.warn(`[session-token] reject: run-ended path=${req.path}`);
      res.status(401).json({ success: false, error: "Invalid or expired session token" });
      return;
    }
    enterAs(req, principal, next);
  }, next);
}
