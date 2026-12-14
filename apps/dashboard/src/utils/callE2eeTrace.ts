import { logger, Event } from './logger';

type TraceStatus = 'ok' | 'failed' | 'skipped';
type TraceFields = Record<string, string | number | boolean | undefined>;

const formatValue = (value: string | number | boolean): string => {
  const text = String(value);
  return /[\s"]/.test(text) ? JSON.stringify(text) : text;
};

const RESERVED_FIELDS = new Set(['message', 'callId', 'step', 'status', 'component']);

/**
 * One checkpoint of a call's end-to-end encryption trace, from the browser. The message is the
 * same line the backend, agent and encryption service write
 * (`[<callId>] call_e2ee_trace step=… status=… component=dashboard k=v …`), so one text search
 * finds every component; the same values are also sent as structured fields.
 */
export function traceCallE2ee(
  callId: string,
  step: string,
  status: TraceStatus,
  fields: TraceFields = {},
): void {
  const id = /^[A-Za-z0-9_-]{1,128}$/.test(callId) ? callId : 'unknown';
  const defined = Object.entries(fields).filter(
    (entry): entry is [string, string | number | boolean] =>
      entry[1] !== undefined && !RESERVED_FIELDS.has(entry[0]),
  );
  const pairs = defined.map(([key, value]) => ` ${key}=${formatValue(value)}`).join('');
  const message = `[${id}] call_e2ee_trace step=${step} status=${status} component=dashboard${pairs}`;
  const payload = {
    ...Object.fromEntries(defined),
    message,
    callId: id,
    step,
    status,
    component: 'dashboard',
  };
  if (status === 'failed') logger.error(Event.CALL_E2EE_TRACE, payload);
  else logger.info(Event.CALL_E2EE_TRACE, payload);
}
