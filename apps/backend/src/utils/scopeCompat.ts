/**
 * SCOPE-COMPAT. Scope tokens are sent wherever one can be had, and not yet required anywhere: work that
 * reaches a consumer without a usable token runs as it did before tokens. Every such rule goes through
 * `scopeCompat`, and every call site is marked `SCOPE-COMPAT`:
 *
 *   call-without-token        an internal call is sent with no token (none to forward, none signable here)
 *   call-other-workspace      a call names another workspace than its job's token or its context: sent with none
 *   job-queued-without-token  a job is queued with no token (no workspace context, or a worker outside any job)
 *   job-without-token         a job runs with no token (queued before tokens, or as above): unscoped
 *   job-token-rejected        a job's token does not verify, has expired, or cannot be verified here: unscoped
 *   job-other-workspace       a job opens a DB scope for another workspace than its token's, or an item or search
 *                             the orchestrator was sent names another workspace than its token's
 *   forwarded-token-rejected  an internal call's forwarded token does not verify: not adopted
 *
 * With SCOPE_TOKEN_ENFORCE on, each of these refuses instead (the error its call site names). To make tokens
 * mandatory for good: turn the flag on everywhere, then delete this file, the flag and the marked fallbacks.
 */
import { metrics } from '@opentelemetry/api';
import type { Counter } from '@opentelemetry/api';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

export type ScopeGuard =
  | 'call-without-token'
  | 'call-other-workspace'
  | 'job-queued-without-token'
  | 'job-without-token'
  | 'job-token-rejected'
  | 'job-other-workspace'
  | 'forwarded-token-rejected';

let counter: Counter | null = null;
const fallbacks = () =>
  (counter ??= metrics.getMeter(config.otel.serviceName).createCounter('scope_token_fallbacks', {
    description: 'Work that went on without a usable scope token, by guard and where (SCOPE_TOKEN_ENFORCE off)',
    unit: '1',
  }));

/** Each guard is logged once per place per process; the counter has every occurrence. */
const logged = new Set<string>();

/**
 * Notes that `guard` let work go on at `where` (a queue, a route, a call's target) without a usable scope
 * token. With SCOPE_TOKEN_ENFORCE on, throws `refusal()` instead.
 */
export function scopeCompat(guard: ScopeGuard, where: string, refusal: () => Error): void {
  if (config.internal.scopeTokenEnforce) throw refusal();
  fallbacks().add(1, { guard, where });
  const key = `${guard}\n${where}`;
  if (logged.has(key)) return;
  logged.add(key);
  logger.warn('[SCOPE] going on without a usable scope token', { guard, where, reason: refusal().message });
}
