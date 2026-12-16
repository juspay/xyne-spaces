import { metrics } from '@opentelemetry/api';
import type { Counter, Histogram } from '@opentelemetry/api';
import { config } from '@/config/env';

/**
 * Calls to the encryption service's transform-request, apart from the unreadable mutator / API
 * metrics: every API and mutator goes through it, so these count how they fare, by name.
 *
 *   enc_transform_request_calls      the call itself: outcome ok / error, code (the service's
 *                                     verdict, `unreachable` when it gave none)
 *   enc_transform_request_duration   its time, by outcome
 *   enc_transform_request_refused    refused by the backend: stage `before` (never called) or
 *                                     `after` (the service's answer does not match the contract)
 *   enc_transform_request_skipped    did not go through it (reason: client_encryption_off,
 *                                     db_encryption_off, transit_proxy_off, no_transit_key (the
 *                                     caller has no key), or skip_transform: the API's manifest
 *                                     rule says skipTransform)
 *
 * `kind` is api / mutator / gateway_answer; `name` the API's route name (`tickets.update`), the
 * mutator's name, or the gateway answer's operation.
 */
export type TransformRequestKind = 'api' | 'mutator' | 'gateway_answer';

type Labels = { kind: TransformRequestKind; name: string };

const meter = () => metrics.getMeter(config.otel.serviceName);

let calls: Counter | null = null;
let duration: Histogram | null = null;
let refused: Counter | null = null;
let skipped: Counter | null = null;

const callsCounter = () =>
  (calls ??= meter().createCounter('enc_transform_request_calls', {
    description: 'transform-request calls to the encryption service, by kind, name, outcome and code',
    unit: '1',
  }));
const durationHistogram = () =>
  (duration ??= meter().createHistogram('enc_transform_request_duration', {
    description: 'Time of a transform-request call to the encryption service, by kind, name and outcome',
    unit: 'ms',
    advice: { explicitBucketBoundaries: [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000] },
  }));
const refusedCounter = () =>
  (refused ??= meter().createCounter('enc_transform_request_refused', {
    description: 'Requests the backend refused before (stage before) or after (stage after) transform-request, by code',
    unit: '1',
  }));
const skippedCounter = () =>
  (skipped ??= meter().createCounter('enc_transform_request_skipped', {
    description: 'Requests that did not go through transform-request, by reason',
    unit: '1',
  }));

/** The service's verdict code on a failed call, `unreachable` when it sent none (network, 5xx without a body). */
function codeOf(error: unknown): string {
  const code = (error as { body?: { code?: unknown } } | null)?.body?.code;
  return typeof code === 'string' ? code : 'unreachable';
}

/** Runs one transform-request call and records its outcome and time. */
export async function measureEncTransform<T>(labels: Labels, call: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    const result = await call();
    callsCounter().add(1, { ...labels, outcome: 'ok', code: 'ok' });
    durationHistogram().record(performance.now() - started, { ...labels, outcome: 'ok' });
    return result;
  } catch (error) {
    callsCounter().add(1, { ...labels, outcome: 'error', code: codeOf(error) });
    durationHistogram().record(performance.now() - started, { ...labels, outcome: 'error' });
    throw error;
  }
}

export function recordEncTransformRefused(labels: Labels & { stage: 'before' | 'after'; code: string }): void {
  refusedCounter().add(1, labels);
}

export type TransformSkipReason = 'client_encryption_off' | 'db_encryption_off' | 'transit_proxy_off' | 'skip_transform' | 'no_transit_key';

export function recordEncTransformSkipped(labels: Labels & { reason: TransformSkipReason }): void {
  skippedCounter().add(1, labels);
}
