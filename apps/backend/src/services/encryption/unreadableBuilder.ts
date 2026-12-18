import { isCiphertextValue } from '@xyne/shared';
import { runComposeTemplate } from '@xyne/transform';
import { keywordMatchesTemplate, textContainsTemplate, type ComposeInputs, type ComposeResult, type ComposeTemplate } from '@xyne/spec';
import { UnreadableString, openForEncryptionService } from '@xyne/spec';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { getEncryptionProvider } from './provider';
import type { ComposeItemResult } from './types';
import { activeMutatorName, recordComposeError, recordComposed, type MetricSource } from '@/zero/zeroMetrics';
import { recordApiComposeError, recordApiComposed } from '@/services/otel/apiMetrics';

/** Entity type of the keys stored values are encrypted under. */
const WORKSPACE_ENTITY_TYPE = 'WORKSPACE';

/** One value to compose: a template, its inputs as the caller holds them, and the stored value it would replace. */
export type ComposeRequest<T extends ComposeTemplate = ComposeTemplate> = {
  template: T;
  inputs: ComposeInputs<T>;
  /** The value stored now, if any: an equal result comes back `unchanged`, so the write can be skipped. */
  current?: UnreadableString | null;
};

/**
 * Builds a value the server stores but cannot build itself, because it holds its parts only
 * encrypted (see COMPOSE_TEMPLATES). The caller passes the parts as it holds them, the
 * unreadable ones as `UnreadableString`, and gets the result back as an `UnreadableString`
 * (ciphertext under `workspaceId`'s key, to store as it is), or `unchanged`. It never reads the
 * text.
 *
 * With client encryption on, the encryption service decrypts the parts, runs the template and
 * encrypts the result. With it off, the parts are plaintext and the template runs here, on the
 * values held (the result is encrypted at rest on write); a part that is ciphertext then is an
 * error, as in tx.read.
 */
export async function composeSafe<T extends ComposeTemplate>(
  request: ComposeRequest<T>,
  options: { workspaceId: string },
): Promise<ComposeResult> {
  const [result] = await composeBatch([request as ComposeRequest], options);
  return result;
}

/** `composeSafe` for many values, in one encryption-service call; one result per request, in order. */
export async function composeBatch(
  requests: readonly ComposeRequest[],
  options: { workspaceId: string },
): Promise<ComposeResult[]> {
  if (requests.length === 0) return [];
  const items = requests.map(({ template, inputs, current }) => ({
    template: template.name,
    inputs: heldInputs(template, inputs as Record<string, unknown>),
    current: current ? openForEncryptionService(current) : null,
  }));
  const source: MetricSource = config.enc.apiClientEncryptionEnabled ? 'enc-rust' : 'local';

  let results: ComposeItemResult[];
  try {
    results =
      source === 'enc-rust'
        ? await getEncryptionProvider().compose({ items, entityId: options.workspaceId, entityType: WORKSPACE_ENTITY_TYPE })
        : await Promise.all(items.map(composeLocally));
  } catch (error) {
    // Counted with the mutator inside one, with the route (or background) otherwise.
    const recordError = activeMutatorName() ? recordComposeError : recordApiComposeError;
    for (const template of new Set(items.map(item => item.template))) recordError({ template, source });
    throw error;
  }

  const byTemplate = new Map<string, boolean[]>();
  items.forEach((item, index) => {
    const list = byTemplate.get(item.template) ?? [];
    list.push(results[index].unchanged);
    byTemplate.set(item.template, list);
  });
  const record = activeMutatorName() ? recordComposed : recordApiComposed;
  for (const [template, unchanged] of byTemplate) record({ template, source, unchanged });

  return results.map(result => (result.unchanged ? result : { unchanged: false, value: UnreadableString.make(result.value) }));
}

/**
 * Values for a search document, built by the indexing templates in one encryption-service call: with client
 * encryption on, the encryption service's ciphertext, which the Vespa gateway opens; with it off, the plaintext the
 * template built here. One value per request, in order, still sealed: the search document opens each one through
 * textForIndex (vespa/indexText.ts), so the indexer passes them on without reading them.
 */
export async function composeIndexValues(
  requests: readonly Omit<ComposeRequest, 'current'>[],
  options: { workspaceId: string },
): Promise<UnreadableString[]> {
  const results = await composeBatch(requests, options);
  return results.map(result => {
    // Without a `current` to compare with, a result is never `unchanged`.
    if (result.unchanged) throw new Error('composeIndexValues: a result came back unchanged');
    return result.value;
  });
}

/**
 * Which of each user's notification keywords a sealed message contains; users with no match are
 * absent. As composeSafe builds a value without reading its parts, this matches without reading
 * the message; with client encryption off the `keywordMatches` template runs here.
 */
export async function matchKeywordsSafe(
  content: UnreadableString,
  keywordsByUser: ReadonlyMap<string, readonly string[]>,
  options: { workspaceId: string },
): Promise<Map<string, string[]>> {
  if (keywordsByUser.size === 0) return new Map();
  const inputs = heldInputs(keywordMatchesTemplate, {
    content,
    keywordsByUser: Object.fromEntries([...keywordsByUser].map(([userId, keywords]) => [userId, [...keywords]])),
  }) as { content: string; keywordsByUser: Record<string, string[]> };
  if (config.enc.apiClientEncryptionEnabled) {
    const matches = await getEncryptionProvider().matchKeywords({ entityId: options.workspaceId, entityType: WORKSPACE_ENTITY_TYPE, ...inputs });
    return new Map(Object.entries(matches));
  }
  const built = await composeLocally({ template: keywordMatchesTemplate.name, inputs, current: null });
  return new Map(Object.entries(built.unchanged ? {} : (JSON.parse(built.value) as Record<string, string[]>)));
}

/**
 * Which of `needles` an UnreadableString text matches (`mode`: contains by default, equals or
 * startsWith; case-insensitive unless `caseSensitive`),
 * in their order: the email automation filters' check, made without reading the text. With client
 * encryption off the `textContains` template runs here.
 */
export async function matchTextSafe(
  text: UnreadableString,
  needles: readonly string[],
  options: { workspaceId: string; caseSensitive?: boolean; mode?: 'contains' | 'equals' | 'startsWith' },
): Promise<string[]> {
  if (needles.length === 0) return [];
  const inputs = heldInputs(textContainsTemplate, {
    text,
    needles: [...needles],
    caseSensitive: options.caseSensitive === true,
    ...(options.mode && { mode: options.mode }),
  }) as { text: string; needles: string[]; caseSensitive: boolean; mode?: 'contains' | 'equals' | 'startsWith' };
  if (config.enc.apiClientEncryptionEnabled) {
    return getEncryptionProvider().matchText({ entityId: options.workspaceId, entityType: WORKSPACE_ENTITY_TYPE, ...inputs });
  }
  const built = await composeLocally({ template: textContainsTemplate.name, inputs, current: null });
  return built.unchanged ? [] : (JSON.parse(built.value) as string[]);
}

/**
 * A notification's preview as the client of one workspace login reads it: encrypted for the
 * transit key that login registered. With client encryption off the preview is the text itself
 * and goes out as it is. Throws when it cannot be encrypted for that login; the caller then
 * sends the notification without a preview.
 */
export async function previewForLogin(preview: UnreadableString, workspaceAccessId: string): Promise<UnreadableString> {
  if (!config.enc.apiClientEncryptionEnabled) return preview;
  return UnreadableString.make(await getEncryptionProvider().notificationPreviewForLogin(workspaceAccessId, openForEncryptionService(preview)));
}

/**
 * previewForLogin for a delivery that goes on without the preview: undefined when the
 * notification has none, the device has no login in its workspace, or the preview cannot be
 * encrypted for that login. Never throws. Socket events and mobile pushes both deliver through this.
 */
export async function previewForWorkspaceLogin(
  preview: UnreadableString | undefined,
  workspaceLoginId: string | undefined,
  delivery: { channel: 'socket' | 'mobile_push'; notificationId?: string },
): Promise<UnreadableString | undefined> {
  if (!preview || !workspaceLoginId) return undefined;
  try {
    return await previewForLogin(preview, workspaceLoginId);
  } catch (error) {
    logger.warn('[NotificationPreview] Preview not encrypted for the login; delivering the notification without it', {
      ...delivery,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * `inputs` as they go to the encryption service: each of the template's unreadable fields as
 * the value it holds (stored ciphertext, or plaintext), the rest as they are. An
 * `UnreadableString` in any other field is refused: it would go out as "<redacted>".
 */
function heldInputs(template: ComposeTemplate, inputs: Record<string, unknown>): Record<string, unknown> {
  const wire: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(inputs)) {
    const held = heldValue(value);
    if (held.hadBox && !template.unreadableFields.includes(field)) {
      throw new Error(`compose ${template.name}: ${field} is not an unreadable input of the template`);
    }
    wire[field] = held.value;
  }
  return wire;
}

/** `value` with every UnreadableString in it (at any depth: a list of attachment names) as the value it holds. */
function heldValue(value: unknown): { value: unknown; hadBox: boolean } {
  if (value instanceof UnreadableString) return { value: openForEncryptionService(value), hadBox: true };
  if (Array.isArray(value)) {
    const items = value.map(heldValue);
    return { value: items.map((item) => item.value), hadBox: items.some((item) => item.hadBox) };
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const entries = Object.entries(value).map(([key, item]) => [key, heldValue(item)] as const);
    return {
      value: Object.fromEntries(entries.map(([key, item]) => [key, item.value])),
      hadBox: entries.some(([, item]) => item.hadBox),
    };
  }
  return { value, hadBox: false };
}

/** Whether a wire input holds ciphertext anywhere inside. */
function holdsCiphertext(value: unknown): boolean {
  if (isCiphertextValue(value)) return true;
  if (Array.isArray(value)) return value.some(holdsCiphertext);
  if (value && typeof value === 'object') return Object.values(value).some(holdsCiphertext);
  return false;
}

/** The template run here, on plaintext parts (client encryption off). */
async function composeLocally(item: { template: string; inputs: Record<string, unknown>; current: string | null }): Promise<ComposeItemResult> {
  for (const [field, value] of Object.entries(item.inputs)) {
    if (holdsCiphertext(value)) {
      throw new Error(`compose ${item.template}: ${field} is ciphertext and client encryption is off`);
    }
  }
  const value = await runComposeTemplate(item.template, item.inputs);
  return item.current === value ? { unchanged: true } : { unchanged: false, value };
}
