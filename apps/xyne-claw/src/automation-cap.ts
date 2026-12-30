import { isReadOnlyJob } from "xyne-claw-shared";

const DEFER_BASE_MS = 5_000;
const DEFER_JITTER_MS = 5_000;

const DEFAULT_RUN_QUEUE_CONCURRENCY = 40;
const DEFAULT_AUTOMATION_SHARE = 0.75;

/** How many runs this pod takes from the queue at once. */
export function runQueueConcurrency(): number {
  const parsed = Math.floor(Number(process.env["RUN_QUEUE_CONCURRENCY"]));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RUN_QUEUE_CONCURRENCY;
}

/** Automations at once on this pod; 0 is no cap. Unset, three quarters, so people's runs keep the rest. */
function readLimit(): number {
  const raw = process.env["RUN_QUEUE_AUTOMATION_CONCURRENCY"]?.trim();
  const parsed = raw ? Number(raw) : NaN;
  if (Number.isInteger(parsed) && parsed >= 0) return parsed;
  return Math.max(1, Math.floor(runQueueConcurrency() * DEFAULT_AUTOMATION_SHARE));
}

const limit = readLimit();
let active = 0;

export function automationConcurrencyLimit(): number {
  return limit;
}

export function activeAutomationRuns(): number {
  return active;
}

export function isAutomationPayload(payload: { eventType?: string; conversationId?: string }): boolean {
  return isReadOnlyJob(payload.eventType, payload.conversationId);
}

export function tryAcquireAutomationSlot(): boolean {
  if (limit > 0 && active >= limit) return false;
  active++;
  return true;
}

export function releaseAutomationSlot(): void {
  if (active > 0) active--;
}

export function automationDeferMs(): number {
  return DEFER_BASE_MS + Math.floor(Math.random() * DEFER_JITTER_MS);
}
