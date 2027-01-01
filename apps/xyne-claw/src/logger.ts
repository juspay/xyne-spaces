/**
 * Structured JSON logging for xyne-claw — delegates to the shared logger in
 * xyne-claw-shared so the whole claw stack emits one identical JSON shape.
 * `service` comes from SERVICE_NAME ("xyne-claw", defaulted in main.ts).
 * `createLogger` is the unchecked one until the calls here are moved to the package's own createLogger.
 */
export {
  logger,
  loggerContext,
  createUncheckedLogger as createLogger,
  createTraceId,
  withLogContext,
  setLogContext,
} from "xyne-claw-shared";
export type { LogContext, Logger } from "xyne-claw-shared";
