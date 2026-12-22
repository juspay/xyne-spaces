import { mintUsageScope } from "./session-tokens.js";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";

export { errMsg };

const log = createLogger("http");

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const badRequest = (message = "Bad request", code?: string): HttpError => new HttpError(400, message, code);
export const unauthorized = (message = "Unauthorized", code?: string): HttpError => new HttpError(401, message, code);
export const forbidden = (message = "Forbidden", code?: string): HttpError => new HttpError(403, message, code);
export const notFound = (message = "Not found", code?: string): HttpError => new HttpError(404, message, code);
export const conflict = (message = "Conflict", code?: string): HttpError => new HttpError(409, message, code);

export function ok<T>(res: Response, data?: T, extra?: Record<string, unknown>): void {
  res.json({
    success: true,
    ...(data !== undefined ? { data } : {}),
    ...(extra ?? {}),
  });
}

export function asyncHandler<Req extends Request = Request>(
  fn: (req: Req, res: Response, next?: NextFunction) => unknown | Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as Req, res, next)).catch(next);
  };
}

export function errorMiddleware(err: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({
      success: false,
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.extra ?? {}),
    });
    return;
  }
  log.error(`[unhandled] ${req.method} ${req.originalUrl}: ${errMsg(err)}`, err instanceof Error ? err.stack : undefined);
  res.status(500).json({ success: false, error: "Internal server error" });
}

export interface UsageScope {
  /** A run the call is for: its row gives the org. */
  runId?: string | undefined;
  userId?: string | undefined;
  agentSlug?: string | undefined;
  conversationId?: string | undefined;
  orgId?: string | undefined;
}

/**
 * Headers xyne-claw reads to attribute LLM calls made inside its S2S helper endpoints. Usage is
 * stored by the signed x-usage-scope alone (lib/llm-usage.ts); the rest are labels.
 */
export function usageHeaders(scope: UsageScope): Record<string, string> {
  const out: Record<string, string> = {};
  if (scope.runId || scope.userId || scope.orgId) out["x-usage-scope"] = mintUsageScope(scope);
  if (scope.runId) out["x-usage-run-id"] = scope.runId;
  if (scope.userId) out["x-usage-user-id"] = scope.userId;
  if (scope.agentSlug) out["x-usage-agent-slug"] = scope.agentSlug;
  if (scope.conversationId) out["x-usage-conversation-id"] = scope.conversationId;
  if (scope.orgId) out["x-usage-org-id"] = scope.orgId;
  return out;
}
