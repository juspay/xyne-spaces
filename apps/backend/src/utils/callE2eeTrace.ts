import { AsyncLocalStorage } from 'async_hooks';
import type { ObjectInfo, StorageService } from '@xyne/storage';
import { logger } from '@/utils/logger';

/**
 * One checkpoint of a call's end-to-end encryption trace.
 *
 * Every service (backend, transcription agent, dashboard, encryption service, transit proxies)
 * writes the same line at each point where call data is locked, unlocked or handed over:
 *
 *   [<callId>] call_e2ee_trace step=<step> status=<status> component=<component> k=v ...
 *
 * Search the logs for `call_e2ee_trace` and the call's externalId (its LiveKit room name) to
 * follow one call from start to summary. A missing step, `status=failed` or `locked=false`
 * marks where the call stops being encrypted; `boundary=plaintext` marks a place where
 * plaintext is expected (a trusted endpoint or a third party).
 *
 * Never pass key material or content: only booleans, versions, counts, ids and ciphertext
 * prefixes (see `ciphertextPrefix`).
 */

export type CallE2eeTraceStatus = 'ok' | 'failed' | 'skipped';

export type CallE2eeTraceFields = Record<string, string | number | boolean | null | undefined>;

export const formatValue = (value: string | number | boolean | null): string => {
  const text = String(value);
  return /[\s"]/.test(text) ? JSON.stringify(text) : text;
};

/**
 * The call id as it may appear in a trace line: the same rule the encryption service and the
 * transit proxies apply to `x-xyne-trace-call-id`, so a value from a request can't break or fake a
 * line, and an id that passes here shows up the same in every component. Else `unknown`.
 */
export function safeTraceCallId(value: string | null | undefined): string {
  return value && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : 'unknown';
}

/** A step name (`area.event`) as it may appear in a trace line, else `invalid_step`. */
export function safeTraceStep(value: string): string {
  return /^[A-Za-z0-9_.]{1,64}$/.test(value) ? value : 'invalid_step';
}

const RESERVED_FIELDS = new Set(['event', 'callId', 'step', 'status', 'component']);

export function traceCallE2ee(
  callId: string | null | undefined,
  step: string,
  status: CallE2eeTraceStatus,
  fields: CallE2eeTraceFields = {},
): void {
  const id = safeTraceCallId(callId);
  const safeStep = safeTraceStep(step);
  // Reserved names are the line's own: a caller field can't repeat or override them.
  const defined = Object.entries(fields).filter(
    (entry): entry is [string, string | number | boolean | null] => entry[1] !== undefined && !RESERVED_FIELDS.has(entry[0]),
  );
  const pairs = defined.map(([key, value]) => `${key}=${formatValue(value)}`).join(' ');
  const message = `[${id}] call_e2ee_trace step=${safeStep} status=${status} component=backend${pairs ? ` ${pairs}` : ''}`;
  const meta = { ...Object.fromEntries(defined), event: 'call_e2ee_trace', callId: id, step: safeStep, status, component: 'backend' };
  if (status === 'failed') logger.warn(message, meta);
  else logger.info(message, meta);
}

/** Workspace-DEK or transit ciphertext prefix (`ENC:v1|<keyId>|`) of a stored value, or NOT_CIPHERTEXT. */
export function ciphertextPrefix(value: string | null | undefined): string {
  if (!value) return 'EMPTY';
  return /^ENC:v\d+\|[^|]+\|/.exec(value)?.[0] ?? 'NOT_CIPHERTEXT';
}

/** Whether a ciphertext prefix (see ciphertextPrefix) is workspace-DEK ciphertext, not transit or plaintext. */
export function isDekCiphertext(prefix: string): boolean {
  return prefix.startsWith('ENC:') && !prefix.includes('|tk-');
}

/**
 * Trace fields for values written to the database: `locked` when every one is DEK ciphertext, and
 * each value's prefix as `prefix_<field>` (never the value itself).
 */
export function storedPrefixFields(data: Record<string, string | null | undefined>): CallE2eeTraceFields {
  const prefixes = Object.entries(data).map(([field, value]) => [`prefix_${field}`, ciphertextPrefix(value)] as const);
  return { ...Object.fromEntries(prefixes), locked: prefixes.every(([, prefix]) => isDekCiphertext(prefix)) };
}

/** Whether a value is transit ciphertext for one recipient (`ENC:v1|tk-N|…`). */
export function isTransitCiphertext(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith('ENC:v1|tk-');
}

/**
 * How a stored object is encrypted, read from its metadata only (never its bytes):
 * `container` (enc-v 2, workspace storage container), `csek` (enc-v 1 or a GCS customer key),
 * `plaintext`, or `missing`. Must match SafeStorageService's metadata keys.
 */
export function storedEncryptionOf(info: ObjectInfo | null): 'container' | 'csek' | 'plaintext' | 'missing' {
  if (!info) return 'missing';
  const version = info.metadata?.['enc-v'];
  if (version === '2') return 'container';
  if (version === '1' || info.keySha256) return 'csek';
  return 'plaintext';
}

/**
 * Traces whether the object at `path` is stored encrypted, by its metadata. Tracing never
 * fails the caller: a metadata read error is traced as `storedAs=unknown`.
 */
export async function traceStoredObject(
  callId: string,
  step: string,
  storage: Pick<StorageService, 'headObject'>,
  path: string,
  fields: CallE2eeTraceFields = {},
): Promise<void> {
  try {
    const storedAs = storedEncryptionOf(await storage.headObject(path));
    const locked = storedAs === 'container' || storedAs === 'csek';
    traceCallE2ee(callId, step, storedAs === 'missing' ? 'failed' : 'ok', { ...fields, path, storedAs, locked });
  } catch (error) {
    traceCallE2ee(callId, step, 'failed', {
      ...fields,
      path,
      storedAs: 'unknown',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const traceScope = new AsyncLocalStorage<string>();

/**
 * Runs `fn` with `callId` as the call its encryption-service requests are for: the provider sends
 * it as `x-xyne-trace-call-id`, so the encryption service's own lines (and its call_e2ee_trace
 * checkpoints) carry the call's id. A label only: it changes nothing about the request.
 */
export function withCallE2eeTrace<T>(callId: string, fn: () => T): T {
  return traceScope.run(callId, fn);
}

/** The call the current encryption-service request is for, if any (see withCallE2eeTrace). */
export function currentTraceCallId(): string | undefined {
  return traceScope.getStore();
}
