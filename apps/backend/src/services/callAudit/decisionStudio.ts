import { setTimeout as sleep } from 'node:timers/promises';
import pLimit from 'p-limit';
import type { z } from 'zod';
import { config } from '@/config/env';
import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { releaseDoclingSchedulerPermit, tryAcquireDoclingSchedulerPermit } from '@/services/ingestion/docling/runtime/submitPermits';
import { ModelError, withRetries } from './retry';

/**
 * Voice Decision Studio, a model that hears calls. `ask` answers questions about a recording,
 * `audit_call` checks a whole call against rules.
 */
type Route = 'ask' | 'audit_call';

/** Requests at once, over all workers: with more it times out. */
const AT_ONCE = 2;
const PERMIT_POLL_MS = 500;

/** Why it can't be used now, or null when it can. */
export function studioUnavailable(): string | null {
  if (!config.decisionStudio.url || !config.decisionStudio.apiKey) return 'DECISION_STUDIO_URL and DECISION_STUDIO_API_KEY are not set';
  // Through the gateway the words it heard come back encrypted, so they can't be used yet.
  if (isEgressGatewayOn()) return 'It does not work with encryption on yet';
  return null;
}

// Only this many wait for a permit in this process; the others wait for them, in order.
const inLine = pLimit(AT_ONCE);

async function withPermit<T>(timeoutMs: number, fn: () => Promise<T>): Promise<T> {
  // A permit frees itself when its worker dies.
  const ask = () => tryAcquireDoclingSchedulerPermit({ kind: 'call-audit:decision-studio', capacity: AT_ONCE, ttlMs: timeoutMs + 10_000, owner: 'call-audit' });
  let permit = await ask();
  while (!permit) {
    await sleep(PERMIT_POLL_MS);
    permit = await ask();
  }
  try {
    return await fn();
  } finally {
    await releaseDoclingSchedulerPermit(permit);
  }
}

/** `body` is made once the request has its place, so the audio of many is not in memory at the same time. */
export function postToStudio<S extends z.ZodType>(route: Route, body: () => unknown, answerSchema: S, timeoutMs: number): Promise<z.output<S>> {
  const { url, apiKey } = config.decisionStudio;
  const send = async (): Promise<z.output<S>> => {
    const { status, body: answer } = await sendExternal({
      operation: `call_audit.decision_studio.${route}`,
      direct: { url: `${url.replace(/\/+$/, '')}/${route}`, method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` } },
      body: body(),
      timeoutMs,
    }).catch(() => {
      throw new ModelError('Decision Studio', 0);
    });
    if (status >= 300) throw new ModelError('Decision Studio', status);
    const read = answerSchema.safeParse(answer);
    if (!read.success) throw new Error("Decision Studio's answer can't be read");
    return read.data;
  };
  // All its tries before the next in line, so a service that is down is noticed at the first request.
  return inLine(() => withRetries(() => withPermit(timeoutMs, send)));
}
