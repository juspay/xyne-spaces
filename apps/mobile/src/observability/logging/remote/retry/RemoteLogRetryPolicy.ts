import { HttpRequestError } from '../http/HttpClient';
import { RemoteLogDeliveryError } from '../RemoteLogDeliveryError';
import { HttpRequestTimeoutError } from '../http/HttpRequestTimeoutError';

export type RemoteLogRetryPolicy = Readonly<{
  maximumAttempts: number;
  initialDelayMs: number;
  maximumDelayMs: number;
}>;

export const DEFAULT_REMOTE_LOG_RETRY_POLICY: RemoteLogRetryPolicy = {
  maximumAttempts: 3,
  initialDelayMs: 1_000,
  maximumDelayMs: 30_000,
};

const RETRYABLE_HTTP_STATUS_CODES: ReadonlySet<number> = new Set([
  408, 425, 429, 500, 502, 503, 504,
]);

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

export function validateRemoteLogRetryPolicy(policy: RemoteLogRetryPolicy): void {
  if (!isPositiveInteger(policy.maximumAttempts)) {
    throw new RangeError('Maximum retry attempts must be a positive integer.');
  }

  if (!isPositiveInteger(policy.initialDelayMs)) {
    throw new RangeError('Initial retry delay must be a positive integer.');
  }

  if (!isPositiveInteger(policy.maximumDelayMs)) {
    throw new RangeError('Maximum retry delay must be a positive integer.');
  }

  if (policy.initialDelayMs > policy.maximumDelayMs) {
    throw new RangeError('Initial retry delay must not exceed maximum retry delay.');
  }
}

export function isRetryableRemoteLogError(error: unknown): boolean {
  if (error instanceof HttpRequestError || error instanceof HttpRequestTimeoutError) {
    return true;
  }

  if (error instanceof RemoteLogDeliveryError) {
    return RETRYABLE_HTTP_STATUS_CODES.has(error.statusCode);
  }

  return false;
}

export function isSignInRefusal(error: unknown): boolean {
  return error instanceof RemoteLogDeliveryError && error.statusCode === 401;
}

/** The server will never take this batch. A 401 is left out: signing in again can fix it. */
export function isPermanentRefusal(error: unknown): boolean {
  return (
    error instanceof RemoteLogDeliveryError &&
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    !isSignInRefusal(error) &&
    !isRetryableRemoteLogError(error)
  );
}

const MAXIMUM_SKIPPED_SENDS = 30;

/**
 * Spaces out the automatic sends while the server answers 401: it takes nothing until the member
 * signs in again. Each refusal skips more turns of the flush timer, up to about five minutes.
 */
export class SignInRefusalPause {
  private refusalCount = 0;
  private turnsToSkip = 0;

  get isActive(): boolean {
    return this.turnsToSkip > 0;
  }

  /** One turn of the flush timer passed. */
  passTurn(): void {
    if (this.turnsToSkip > 0) this.turnsToSkip -= 1;
  }

  noteFailure(error: unknown): void {
    if (!isSignInRefusal(error)) return;
    this.refusalCount += 1;
    this.turnsToSkip = Math.min(2 ** this.refusalCount - 1, MAXIMUM_SKIPPED_SENDS);
  }

  /** A batch was taken, or someone signed in. */
  end(): void {
    this.refusalCount = 0;
    this.turnsToSkip = 0;
  }
}

export function calculateRetryDelayMs(
  failedAttemptNumber: number,
  policy: RemoteLogRetryPolicy,
  randomValue: number = Math.random(),
): number {
  validateRemoteLogRetryPolicy(policy);

  if (!isPositiveInteger(failedAttemptNumber)) {
    throw new RangeError('Failed attempt number must be a positive integer.');
  }

  if (!Number.isFinite(randomValue) || randomValue < 0 || randomValue > 1) {
    throw new RangeError('Random value must be between 0 and 1.');
  }

  const exponentialDelay = policy.initialDelayMs * Math.pow(2, failedAttemptNumber - 1);

  const cappedDelay = Math.min(exponentialDelay, policy.maximumDelayMs);

  return Math.floor(randomValue * cappedDelay);
}
