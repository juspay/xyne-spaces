/**
 * A workflow run's saved data, encrypted at rest: a step row's `data` and the run state's `context`
 * (both JSON kept as text). The tables are shared with the automations engine, so this is done here,
 * where workflows v2 writes them (adapters/persistence.ts), and not for the whole table.
 *
 * Every text in the JSON is encrypted but the text under a key that holds no content
 * (@xyne/spec mapUnreadableTextByKey): ids, timestamps, the engine's own words, names of things
 * outside. Which keys those are is the client manifest's RUN_JSON rule `workflowRun`
 * (encryption manifest.json), served with the request rules: the one place the list is written,
 * changed only by a new manifest version. Nothing here adds to it. Text below a payload key (an
 * HTTP body) is all encrypted: its keys are someone else's, and an object there with a key that is
 * not a name (an email, a sentence, an id) is encrypted whole (`wholeObjectText`), since a key is
 * never encrypted on its own.
 *
 * Nothing is opened here. The worker reads the data back as stored, with the ciphertext inside: it
 * carries such a value to a step, which hands it to the encryption service (sealedInput.ts). Text
 * that is ciphertext already stays as it is.
 */
import { isCiphertextValue } from '@xyne/shared';
import { type StoredJsonKeyRule, mapUnreadableTextByKey } from '@xyne/spec';
import { getEncryptionProvider } from '@/services/encryption/provider';
import type { RunJsonRule } from '@/services/encryption/types';
import { logger } from '@/utils/logger';
import { WORKFLOWS_SCOPE } from '../constants';
import {
  URL_CLOSE,
  URL_OPEN,
  holdsEmbeddedSealed,
  joinSealedTexts,
  markSealed,
  urlPieceCiphertext,
} from './embeddedSealed';
import { encryptWorkspaceTexts, withoutCiphertext, workflowTransitRequired } from './workflowTransit';

/** Where the rule is in the client manifests: tag and RUN_JSON rule name. */
const RULE_TAG = 'default';
const RULE_NAME = 'workflowRun';

/** The keys the registered steps declare as enums only (`checkRunJsonSteps`): checked against the rule, never added to it. */
let stepEnumKeys: readonly string[] = [];
let served: RunJsonRule | undefined;
let rule: StoredJsonKeyRule | undefined;
let addressPlainKeys: ReadonlySet<string> = new Set();
let reported = '';

function toKeyRule(from: RunJsonRule): StoredJsonKeyRule {
  return {
    plainKeys: new Set(from.plaintextKeys),
    plainKeyEndings: from.plaintextEndings,
    sealedUnder: new Set(from.sealedUnder),
    plainKeysUnder: new Map(
      Object.entries(from.plaintextUnder).map(([under, keys]) => [under, new Set(keys)])
    ),
  };
}

/** A step enum the rule does not keep plain is stored encrypted, and a step reading it back fails: said once per rule. */
function reportUncoveredEnums(keyRule: StoredJsonKeyRule): void {
  const missing = stepEnumKeys.filter(
    (key) =>
      !keyRule.plainKeys.has(key) &&
      !keyRule.plainKeyEndings.some((ending) => key.length > ending.length && key.endsWith(ending))
  );
  const said = missing.join(',');
  if (said === reported) return;
  reported = said;
  if (missing.length > 0)
    logger.error(
      `[workflows] step enum keys the manifest's ${RULE_NAME} rule does not keep plain (stored encrypted; add them to manifest.json): ${said}`
    );
}

/** The rule in force: the active manifest's `workflowRun` rule. Without one, run data is not stored. */
export async function runJsonRule(): Promise<StoredJsonKeyRule> {
  const current = (await getEncryptionProvider().getRequestRules())
    ?.get(RULE_TAG)
    ?.runJson.get(RULE_NAME);
  if (!current)
    throw new Error(
      `workflow run data: the client manifest (tag ${RULE_TAG}) has no RUN_JSON rule ${RULE_NAME}`
    );
  if (current !== served || !rule) {
    served = current;
    rule = toKeyRule(current);
    addressPlainKeys = new Set(current.addressPlainKeys);
    reportUncoveredEnums(rule);
  }
  return rule;
}

type Schema = { _def?: Record<string, unknown> } | undefined;
const typeOf = (schema: Schema): string => String(schema?._def?.typeName ?? '');

/** What is directly under a key, through optional, nullable, arrays and unions: whether it is an enum only, and the objects below. */
function leavesOf(
  schema: Schema,
  seen: Set<unknown>,
  out: { enums: boolean; other: boolean; objects: Schema[] }
): void {
  if (!schema?._def || seen.has(schema)) return;
  seen.add(schema);
  const def = schema._def;
  switch (typeOf(schema)) {
    case 'ZodEnum':
    case 'ZodNativeEnum':
      out.enums = true;
      return;
    case 'ZodLiteral':
      if (typeof def.value === 'string') out.enums = true;
      return;
    case 'ZodString':
    case 'ZodUnknown':
    case 'ZodAny':
    case 'ZodRecord':
      out.other = true;
      return;
    case 'ZodObject':
      out.objects.push(schema);
      return;
    case 'ZodOptional':
    case 'ZodNullable':
    case 'ZodDefault':
    case 'ZodCatch':
    case 'ZodReadonly':
      return leavesOf(def.innerType as Schema, seen, out);
    case 'ZodBranded':
    case 'ZodArray':
      return leavesOf(def.type as Schema, seen, out);
    case 'ZodEffects':
      return leavesOf(def.schema as Schema, seen, out);
    case 'ZodLazy':
      return leavesOf((def.getter as () => Schema)(), seen, out);
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion':
      for (const option of (def.options instanceof Map
        ? [...def.options.values()]
        : (def.options as Schema[])) ?? [])
        leavesOf(option, seen, out);
      return;
    case 'ZodIntersection':
      leavesOf(def.left as Schema, seen, out);
      return leavesOf(def.right as Schema, seen, out);
    case 'ZodPipeline':
      return leavesOf(def.in as Schema, seen, out);
    default:
  }
}

/** A recursive schema (a step holding steps, through z.lazy) makes a new object each time it is read: stop at this depth. */
const MAX_DEPTH = 12;

/** The keys of `schema` that hold an enum, and those that hold free text (under any object of it). */
function collectKeys(
  schema: Schema,
  enums: Set<string>,
  free: Set<string>,
  seen: Set<unknown>,
  depth = 0
): void {
  if (depth > MAX_DEPTH) return;
  const top = { enums: false, other: false, objects: [] as Schema[] };
  leavesOf(schema, new Set(), top);
  for (const object of top.objects) {
    if (seen.has(object)) continue;
    seen.add(object);
    for (const [key, field] of Object.entries(
      (object as { shape: Record<string, Schema> }).shape
    )) {
      const under = { enums: false, other: false, objects: [] as Schema[] };
      leavesOf(field, new Set(), under);
      if (under.other) free.add(key);
      else if (under.enums) enums.add(key);
      for (const nested of under.objects) collectKeys(nested, enums, free, seen, depth + 1);
    }
  }
}

/**
 * The registered steps' schemas, read once at start (runtime.ts): a key that is an enum in every
 * step that has it (never free text) should be in the manifest's rule. It is not added to it: a key
 * missing there is reported (`reportUncoveredEnums`) when the rule is read.
 */
export function checkRunJsonSteps(
  steps: ReadonlyArray<{ configSchema?: unknown; outputSchema?: unknown }>
): void {
  const enums = new Set<string>();
  const free = new Set<string>();
  const seen = new Set<unknown>();
  for (const step of steps) {
    collectKeys(step.configSchema as Schema, enums, free, seen);
    collectKeys(step.outputSchema as Schema, enums, free, seen);
  }
  stepEnumKeys = [...enums].filter((key) => !free.has(key)).sort();
  reported = '';
  if (rule) reportUncoveredEnums(rule);
}

/** Whether every text in `value` is ciphertext or empty, and there is at least one ciphertext. */
function allTextSealed(value: unknown): boolean {
  let sealed = 0;
  const walk = (node: unknown): boolean => {
    if (typeof node === 'string') return node === '' || (isCiphertextValue(node) && ++sealed > 0);
    if (Array.isArray(node)) return node.every(walk);
    if (node && typeof node === 'object') return Object.values(node).every(walk);
    return true;
  };
  return walk(value) && sealed > 0;
}

/**
 * JSON text whose every text is ciphertext already: a reply that came through the gateway, kept
 * as text (an HTTP step's `bodyText`). It stays as it is: encrypting it again would hide stored
 * ciphertext inside ciphertext, which no reader of the run could open (framework/answerEncryption.ts
 * converts the values in such a text for the caller).
 */
function isSealedJsonText(text: string): boolean {
  if ((text[0] !== '{' && text[0] !== '[') || !text.includes('ENC:v')) return false;
  try {
    return allTextSealed(JSON.parse(text));
  } catch {
    return false;
  }
}

/** A sealed piece of a URL, between the percent-encoded marks (embeddedSealed.ts URL_OPEN, URL_CLOSE), or nothing. */
function isSealedUrlPiece(piece: string): boolean {
  if (piece === '') return true;
  const upper = piece.toUpperCase();
  if (
    !upper.startsWith(URL_OPEN) ||
    !upper.endsWith(URL_CLOSE) ||
    piece.length <= URL_OPEN.length + URL_CLOSE.length
  )
    return false;
  return urlPieceCiphertext(piece.slice(URL_OPEN.length, -URL_CLOSE.length)) !== null;
}

/** A URL address that may stay plain: a host name or IP and a port (workflow_form.rs is_plain_address). */
const PLAIN_ADDRESS = /^[A-Za-z0-9.:[\]-]+$/;
/** A query name that may stay plain: unreserved characters and `[]` (workflow_form.rs is_plain_query_name). */
const PLAIN_QUERY_NAME = /^[A-Za-z0-9._~[\]-]+$/;

/**
 * A URL as the step input split leaves it (the encryption service's workflow_form.rs seal_url):
 * `https://host[:port]` plain, then every path segment and query value a sealed piece, the
 * query's names and the separators plain. Kept as it is under the manifest's addressPlainKeys:
 * sealed whole, the HTTP step could not tell where to send it.
 */
function isSplitUrl(text: string): boolean {
  if (!text.startsWith('https://') || text.includes('#')) return false;
  const rest = text.slice('https://'.length);
  const addressEnd = rest.indexOf('/');
  const address = addressEnd === -1 ? '' : rest.slice(0, addressEnd);
  if (!PLAIN_ADDRESS.test(address)) return false;
  const [path = '', query, ...more] = rest.slice(addressEnd).split('?');
  if (more.length > 0 || !path.split('/').every(isSealedUrlPiece)) return false;
  return (
    query === undefined ||
    query.split('&').every((item) => {
      const at = item.indexOf('=');
      if (at === -1) return isSealedUrlPiece(item);
      return PLAIN_QUERY_NAME.test(item.slice(0, at)) && isSealedUrlPiece(item.slice(at + 1));
    })
  );
}

const toSeal = (text: string, key?: string): boolean =>
  text.length > 0 &&
  !isCiphertextValue(text) &&
  !isSealedJsonText(text) &&
  !(key !== undefined && addressPlainKeys.has(key) && isSplitUrl(text));

/**
 * An outside object keyed by written text, as the one text it is stored as: its JSON, each value
 * already sealed marked (embeddedSealed.ts), so the encryption service joins them into one
 * ciphertext rather than sealing ciphertext again.
 */
const wholeObjectText = (object: Record<string, unknown>): string =>
  JSON.stringify(object, (_key, inner: unknown) =>
    typeof inner === 'string' && isCiphertextValue(inner) ? markSealed(inner) : inner
  );

/** Whether run data is stored encrypted: whenever stored data is (DB encryption on). */
export function runDataEncrypted(): boolean {
  return workflowTransitRequired();
}

/**
 * `json` (a step row's `data` or the run state's `context`) as it is stored: its text encrypted
 * under the workspace's key, but the plain keys'. Null, empty and unchanged values come back as
 * they are. The text is encrypted by `encryptWorkspaceTexts`: over the worker's own lane there,
 * through `encryptBatch` in any other process.
 */
export async function sealRunJson<T extends string | null | undefined>(
  json: T,
  workspaceId: string
): Promise<T | string> {
  if (!json || !runDataEncrypted()) return json;
  const keyRule = await runJsonRule();
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('workflow run data to store is not JSON');
  }
  const texts: string[] = [];
  mapUnreadableTextByKey(
    keyRule,
    value,
    (text, key) => {
      if (toSeal(text, key)) texts.push(text);
      return text;
    },
    wholeObjectText
  );
  if (texts.length === 0) return json;
  // Plain text is encrypted; text the engine put sealed values into (embeddedSealed.ts) is joined
  // into one ciphertext by the encryption service, which is the only one to read its parts.
  const plain = texts.filter((text) => !holdsEmbeddedSealed(text));
  const [sealed, joined] = await Promise.all([
    encryptWorkspaceTexts(plain, workspaceId),
    joinSealedTexts(texts.filter(holdsEmbeddedSealed), workspaceId),
  ]);
  if (sealed.length !== plain.length)
    throw new Error(
      `workflow run data: ${plain.length} texts to encrypt, ${sealed.length} ciphertexts`
    );
  let [sealedAt, joinedAt] = [0, 0];
  return JSON.stringify(
    mapUnreadableTextByKey(
      keyRule,
      value,
      (text, key) =>
        !toSeal(text, key)
          ? text
          : holdsEmbeddedSealed(text)
            ? joined[joinedAt++]
            : sealed[sealedAt++],
      wholeObjectText
    )
  );
}

type StepMethods = { type?: unknown; execute?: unknown; onResume?: unknown };
type StepContext = { runtime?: { attributes?: unknown; executionId?: unknown } };

/**
 * Seals a step's output when the step finishes, not only when the run is next saved.
 *
 * A run starts from its saved state, so what the trigger brought is already sealed. A step's
 * output is not: the engine keeps it as the step returned it until the next save, so until then
 * the worker would hold its text, and a later step would see readable text before a pause and
 * ciphertext after one. So each registered step's `execute` and `onResume` are wrapped once at
 * start-up: the output goes through `sealRunJson`, the same rule a save applies, and the engine
 * keeps the sealed form. (A control-flow step returns nothing of its own: its result is built by
 * the engine from its children's outputs, which are sealed here.)
 *
 * The step's work is done by the time its output is sealed (a message posted, a call made), so a
 * sealing failure never fails the step: that would make the engine run it again and repeat the
 * work. Sealing is retried; if it still fails, the step keeps its output (the run's next save
 * seals it) and the run is stopped (`stopUnsealedRun`): no later step may read the readable output
 * and send it on. The run is marked cancelled with the reason, which the engine checks before each
 * top-level step; a later step of it inside a branch, in this worker, fails before it does anything.
 */
/** Pauses between attempts to seal a step's output. */
const SEAL_OUTPUT_RETRY_MS = [200, 1000, 3000];

/** Runs stopped here because a step's output could not be sealed, kept for an hour. */
const unsealedRuns = new Set<string>();
const UNSEALED_RUN_KEPT_MS = 60 * 60 * 1000;
export const UNSEALED_RUN_REASON =
  "a step's output could not be encrypted, so the run was stopped before any later step could use it";

/** Stops `executionId` after a step's output could not be sealed. A failure to stop is logged: the in-process stop still holds. */
async function stopUnsealedRun(executionId: string, workspaceId: string): Promise<void> {
  unsealedRuns.add(executionId);
  setTimeout(() => unsealedRuns.delete(executionId), UNSEALED_RUN_KEPT_MS).unref?.();
  try {
    // Loaded here, not at the top: this module is imported by code (sealedCredential.ts, settings)
    // that otherwise never opens the database. As updateExecutionStatus (adapters/persistence.ts).
    const { db } = await import('@/database/client');
    const updated = await db.workflowExecution.updateMany({
      where: { id: executionId, ...WORKFLOWS_SCOPE },
      data: { status: 'CANCELLED' },
    });
    if (updated.count === 0) return;
    await db.workflowExecutionState.updateMany({
      where: { workflowExecutionId: executionId },
      data: { endReason: UNSEALED_RUN_REASON },
    });
  } catch (error) {
    logger.error('[workflows] could not mark a run stopped after its step output was not sealed', {
      executionId,
      workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** `json` sealed, trying again on failure; null when every attempt failed. */
async function sealOutputWithRetry(
  json: string,
  workspaceId: string,
  stepType: string
): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sealRunJson(json, workspaceId);
    } catch (error) {
      if (attempt >= SEAL_OUTPUT_RETRY_MS.length) {
        // The reason only: never the output.
        logger.error(
          "[workflows] could not seal a step's output; the run is stopped, its next save seals it",
          { stepType, workspaceId, error: error instanceof Error ? error.message : String(error) }
        );
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, SEAL_OUTPUT_RETRY_MS[attempt]));
    }
  }
}

export function sealStepOutputs(steps: ReadonlyArray<object>): void {
  if (!runDataEncrypted()) return;
  for (const step of steps as ReadonlyArray<StepMethods>) {
    for (const method of ['execute', 'onResume'] as const) {
      const original = step[method];
      if (typeof original !== 'function') continue;
      step[method] = async function (this: unknown, ...args: unknown[]): Promise<unknown> {
        // The step context is the last argument of both methods.
        const runtime = (args[args.length - 1] as StepContext | undefined)?.runtime;
        const executionId = typeof runtime?.executionId === 'string' ? runtime.executionId : null;
        if (executionId && unsealedRuns.has(executionId)) throw new Error(UNSEALED_RUN_REASON);
        const output: unknown = await (original.apply(this, args) as Promise<unknown>).catch((err: unknown) => {
          // An answer that didn't fit is quoted in the reason.
          if (err instanceof Error) err.message = withoutCiphertext(err.message);
          throw err;
        });
        if (!output || typeof output !== 'object') return output;
        const attributes = runtime?.attributes as { workspaceId?: unknown } | undefined;
        if (typeof attributes?.workspaceId !== 'string' || !attributes.workspaceId) {
          throw new Error(
            `[${String(step.type)}] workflow has no workspace to seal the step's output under`
          );
        }
        const json = JSON.stringify(output);
        const sealed = await sealOutputWithRetry(json, attributes.workspaceId, String(step.type));
        if (sealed === null) {
          if (executionId) await stopUnsealedRun(executionId, attributes.workspaceId);
          return output;
        }
        return sealed === json ? output : (JSON.parse(sealed) as unknown);
      };
    }
  }
}
