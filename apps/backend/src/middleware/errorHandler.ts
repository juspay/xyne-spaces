import { Request, Response, NextFunction } from 'express';
import { logger } from '@/utils/logger';
import { redactSensitiveUrl } from '@/utils/redact';
import { ApiResponse } from '@/types/express';
import type { ZodError } from 'zod';
import { DependencyError, DependencyGateError } from '@/services/dependencies/types';

export class AppError extends Error {
  public statusCode: number;
  public isOperational: boolean;

  constructor(message: string, statusCode: number = 500) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

/** A 400 naming the first bad field, e.g. "markdown: Required", instead of zod's JSON dump. */
export function zodErrorToAppError(error: ZodError, fallback = 'Invalid request'): AppError {
  const issue = error.issues[0];
  const location = issue?.path.length ? `${issue.path.join('.')}: ` : '';
  return new AppError(`${location}${issue?.message ?? fallback}`, 400);
}

export const errorHandler = (
  err: Error | AppError,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  let error = err;
  const originalStack = err.stack;

  // Dependency refusals (a gated stage move, a cycle, a missing edge) keep their own status and
  // machine-readable code so API clients can tell "needs a reason" from "refused".
  const dependencyError = err instanceof DependencyError ? err : null;
  if (dependencyError) {
    error = new AppError(dependencyError.message, dependencyError.status);
  }

  if (!(error instanceof AppError)) {
    const isJsonParseError =
      err instanceof SyntaxError &&
      typeof (err as { status?: unknown }).status === 'number' &&
      (err as { status?: number }).status === 400 &&
      'body' in (err as object);

    const statusCode = isJsonParseError ? 400 : 500;
    const message = err.message || 'Internal Server Error';
    error = new AppError(message, statusCode);
  }
  const appError = error as AppError;
  logger.error({
    message: appError.message,
    statusCode: appError.statusCode,
    error: err,
    stack: originalStack,
    wrapperStack: err instanceof AppError ? undefined : appError.stack,
    url: redactSensitiveUrl(req.url),
    method: req.method,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
  });

  const response: ApiResponse & { code?: string; dependencyGate?: unknown } = {
    success: false,
    error: appError.message,
    timestamp: new Date().toISOString(),
    ...(dependencyError ? { code: dependencyError.code } : {}),
    ...(dependencyError instanceof DependencyGateError ? { dependencyGate: dependencyError.details } : {}),
  };

  res.status(appError.statusCode).json(response);
};

export const notFoundHandler = (req: Request, res: Response): void => {
  const response: ApiResponse = {
    success: false,
    error: `Route ${redactSensitiveUrl(req.originalUrl)} not found`,
    timestamp: new Date().toISOString(),
  };

  res.status(404).json(response);
};
