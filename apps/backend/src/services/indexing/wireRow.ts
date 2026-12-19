import { UnreadableString, openForEgress } from '@xyne/spec';

/*
 * A fetched row as JSON, for the worker to send to the orchestrator and the orchestrator to read back as it was:
 * Dates, bigints, buffers and sealed values are tagged. A sealed value (UnreadableString) goes as the box holds it,
 * door 5: under client encryption that is the workspace-key ciphertext the row was read as, which only the encryption
 * service opens. No other value is read or changed.
 */

type WireKind = 'date' | 'bigint' | 'buffer' | 'sealed';
type Tagged = { $wire: WireKind; value: string };

function tagged($wire: WireKind, value: string): Tagged {
  return { $wire, value };
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Sets by descriptor: a key named `__proto__` (JSON.parse makes one) must not reach the prototype setter. */
function setField(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function isTagged(value: Record<string, unknown>): value is Tagged {
  const keys = Object.keys(value);
  return keys.length === 2 && typeof value.$wire === 'string' && typeof value.value === 'string';
}

export function encodeRow(value: unknown): unknown {
  if (value instanceof UnreadableString) {
    return tagged('sealed', openForEgress(value));
  }
  if (value instanceof Date) {
    return tagged('date', value.toISOString());
  }
  if (typeof value === 'bigint') {
    return tagged('bigint', value.toString());
  }
  if (Buffer.isBuffer(value)) {
    return tagged('buffer', value.toString('base64'));
  }
  if (Array.isArray(value)) {
    return value.map(encodeRow);
  }
  if (value && typeof value === 'object' && isPlainObject(value)) {
    const encoded: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      setField(encoded, key, encodeRow(item));
    }
    return encoded;
  }
  return value;
}

export function decodeRow(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(decodeRow);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const object = value as Record<string, unknown>;
  if (isTagged(object)) {
    if (object.$wire === 'sealed') {
      return UnreadableString.make(object.value);
    }
    if (object.$wire === 'date') {
      return new Date(object.value);
    }
    if (object.$wire === 'bigint') {
      return BigInt(object.value);
    }
    return Buffer.from(object.value, 'base64');
  }
  const decoded: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(object)) {
    setField(decoded, key, decodeRow(item));
  }
  return decoded;
}
