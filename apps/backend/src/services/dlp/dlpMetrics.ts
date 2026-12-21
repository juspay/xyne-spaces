// OpenTelemetry metrics of the DLP worker and reveal path (DLP spec section 13).
// Labels are types, modes and outcomes only: never an id that names a value, never content.
import { metrics } from '@opentelemetry/api';
import type { Counter, Histogram } from '@opentelemetry/api';
import { config } from '@/config/env';

let instruments: {
  scanJobs: Counter;
  scanDuration: Histogram;
  scanLag: Histogram;
  tokensCreated: Counter;
  revealAttempts: Counter;
  serviceDuration: Histogram;
  egress: Counter;
  grantsRevoked: Counter;
} | null = null;

function get(): NonNullable<typeof instruments> {
  if (!instruments) {
    const meter = metrics.getMeter(config.otel.serviceName);
    instruments = {
      scanJobs: meter.createCounter('dlp_scan_jobs_total', { description: 'DLP scan jobs by outcome' }),
      scanDuration: meter.createHistogram('dlp_scan_duration_ms', { description: 'Time to scan one entity', unit: 'ms' }),
      scanLag: meter.createHistogram('dlp_scan_lag_ms', { description: 'Time from enqueue to the start of the scan', unit: 'ms' }),
      tokensCreated: meter.createCounter('dlp_tokens_created_total', { description: 'Tokens created, by PII type' }),
      revealAttempts: meter.createCounter('dlp_reveal_total', { description: 'Reveal attempts by decision and basis' }),
      serviceDuration: meter.createHistogram('dlp_service_request_duration_ms', { description: 'DLP service call time', unit: 'ms' }),
      egress: meter.createCounter('dlp_egress_total', { description: 'Outbound texts handled, by mode and outcome' }),
      grantsRevoked: meter.createCounter('dlp_grants_revoked_total', { description: 'Reveal grants revoked, by reason' }),
    };
  }
  return instruments;
}

export type DlpScanOutcome = 'clean' | 'tokenized' | 'audited' | 'skipped' | 'cas_conflict' | 'failed' | 'unchanged' | 'gone';

export const dlpMetrics = {
  scanJob: (entityType: string, outcome: DlpScanOutcome): void => get().scanJobs.add(1, { entity_type: entityType, outcome }),
  scanDuration: (entityType: string, mode: string, ms: number): void => get().scanDuration.record(ms, { entity_type: entityType, mode }),
  scanLag: (entityType: string, ms: number): void => get().scanLag.record(Math.max(0, ms), { entity_type: entityType }),
  tokensCreated: (piiType: string, count: number): void => get().tokensCreated.add(count, { pii_type: piiType }),
  revealAttempt: (decision: string, basis: string): void => get().revealAttempts.add(1, { decision, basis }),
  serviceRequest: (route: string, status: string, ms: number): void => get().serviceDuration.record(ms, { route, status }),
  egress: (mode: string, targetType: string, outcome: string): void => get().egress.add(1, { mode, target_type: targetType, outcome }),
  grantsRevoked: (reason: string, count: number): void => get().grantsRevoked.add(count, { reason }),
};
