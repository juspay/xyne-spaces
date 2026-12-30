import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { testContext } from '@/tests/shared/runtime/test-context';

// Shared by step files. Step files must not import each other: importing one into another binds
// its step methods to a second instance, so its `this.<helper>` calls fail at runtime.

function resolvePathValue(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((currentValue, segment) => {
    if (!currentValue || typeof currentValue !== 'object') {
      return undefined;
    }

    return (currentValue as Record<string, unknown>)[segment];
  }, source);
}

export function resolveStoredText(text: unknown): string {
  return String(text).replace(/user:([^.,\s]+)(?:\.([^,\s]+(?:\.[^,\s]+)*))/g, (_, key, field) => {
    const user = testContext.storedUsers.get(key);
    if (!user) {
      throw new Error(`No stored user found for alias "${key}".`);
    }

    if (!field) {
      throw new Error(`Missing stored user field for alias "${key}".`);
    }

    const value = resolvePathValue(user, field);
    if (value === undefined) {
      throw new Error(`Invalid stored user field "${field}" for alias "${key}".`);
    }

    return String(value);
  });
}

// Parses step args written as `key=value, key=value` into a request body. Values resolve
// `user:<alias>.<path>` stored text; `$uuid` and `$now` generate an id and a timestamp;
// `true`/`false` become booleans; `[a|b]` becomes an array of resolved values.
// `$uuid:<name>` generates an id and remembers it; `$id:<name>` reuses it in a later step.
export function parseStepArgs(args: string): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (args.trim() === '') return body;
  for (const pair of args.split(/,\s+/)) {
    const separator = pair.indexOf('=');
    assert.ok(separator > 0, `Expected "key=value" in step args, got "${pair}".`);
    const key = pair.slice(0, separator).trim();
    const raw = pair.slice(separator + 1).trim();
    body[key] =
      raw.startsWith('[') && raw.endsWith(']')
        ? raw
            .slice(1, -1)
            .split('|')
            .filter((item) => item.length > 0)
            .map(parseStepArgValue)
        : parseStepArgValue(raw);
  }
  return body;
}

function parseStepArgValue(raw: string): unknown {
  if (raw === '$uuid') return randomUUID();
  if (raw.startsWith('$uuid:')) {
    const id = randomUUID();
    testContext.namedIds.set(raw.slice('$uuid:'.length), id);
    return id;
  }
  if (raw.startsWith('$id:')) {
    const id = testContext.namedIds.get(raw.slice('$id:'.length));
    assert.ok(
      id,
      `No id was generated as "${raw.replace('$id:', '$uuid:')}" earlier in the scenario.`
    );
    return id;
  }
  if (raw === '$now') return Date.now();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return resolveStoredText(raw);
}
