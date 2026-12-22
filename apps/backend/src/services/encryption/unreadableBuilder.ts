import { isCiphertextValue } from '@xyne/shared';
import { runComposeTemplate } from '@xyne/transform';
import { canvasMarkdownEditTemplate, keywordMatchesTemplate, textContainsTemplate, type ComposeInputs, type ComposeResult, type ComposeTemplate, type TextMatchMode } from '@xyne/spec';
import { UnreadableString, openForEncryptionService } from '@xyne/spec';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { getEncryptionProvider } from './provider';
import type { ComposeItemResult, FileChunksResult } from './types';
import { applyDlpToBody, dlpEgressOptions, type DlpEgressCounts, type DlpEgressOptions, type DlpRestore } from '@/services/dlp/egress';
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
  /**
   * Seal the built value into this call's transcript object instead (sealedTranscriptDocument):
   * the result is a `transcript` to store as it is (see ComposedTranscript).
   */
  container?: { callId: string };
};

/**
 * A call transcript as compose built it, to store as it is (never read here). With client
 * encryption on: the sealed object (`transcriptions/<call>.sealed`, its wrapped key and counts
 * go in its metadata). Off: the entries as JSONL (`transcriptions/<call>.jsonl`), as the
 * open-source transcription agent stores them.
 */
export type ComposedTranscript =
  | { sealed: true; object: Buffer; wrappedKey: string; stats: Record<string, number | null> }
  | { sealed: false; object: Buffer };

/** composeBatch's result for one request: a value, `unchanged`, or (with `container`) a transcript. */
export type ComposeBatchResult = ComposeResult | { unchanged: false; transcript: ComposedTranscript } | { unchanged: false; gatewayValue: GatewaySealedValue };

/**
 * A value the encryption service sealed to the Vespa gateway: text built for the search index with the real values
 * in place of DLP tokens. Its own type, so it cannot be taken for workspace ciphertext (an UnreadableString): it must
 * never be stored, re-sealed or sent anywhere but the gateway, which is the only one that can open it.
 */
export class GatewaySealedValue {
  constructor(
    /** Transit ciphertext for the Vespa gateway (`ENC:v1|tk-…`). */
    readonly forGateway: string,
  ) {}
}

/**
 * For a value built to leave the system (a mail): DLP tokens in its inputs are rewritten before
 * the template runs, while the text is still plain. Placeholders, unless `restore` is given (a
 * reply to the customer). The counts of every item are added to `totals`.
 */
export type ComposeEgress = { restore?: DlpRestore; totals?: DlpEgressCounts };

/**
 * What composeIndexValues answers with `restoreForIndex`: one value per request, each sealed to the Vespa gateway
 * with the real text in place of DLP tokens, and `degraded`.
 *
 * `degraded: true` means the DLP service could not be reached for at least one value, which was then built with
 * placeholders (`[PHONE]`) instead. Index the document anyway, so a DLP outage never stops indexing, and feed it
 * again later: until then its hidden values are not searchable. It is part of the answer, not an option, so a caller
 * cannot index placeholder text without knowing.
 */
export type RestoredIndexValues = { values: GatewaySealedValue[]; degraded: boolean };

/** The compose option and the gateway key a restore for the index is asked with. */
function indexRestore(workspaceId: string) {
  const version = config.vespa.gatewayTransitKeyVersion;
  if (!version) {
    throw new Error('VESPA_GATEWAY_TRANSIT_KEY_VERSION is not set, so real values cannot be built for the search index');
  }
  return {
    dlp: { workspaceId, mode: 'restore' as const, purpose: 'index' as const },
    proxyClient: { role: 'vespa-gateway' as const, version },
  };
}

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
  request: ComposeRequest<T> & { container?: undefined },
  options: { workspaceId: string; egress?: ComposeEgress },
): Promise<ComposeResult>;
/** With `container`: the transcript to store (or `unchanged`, never for a transcript). */
export async function composeSafe<T extends ComposeTemplate>(
  request: ComposeRequest<T> & { container: { callId: string } },
  options: { workspaceId: string },
): Promise<ComposeBatchResult>;
export async function composeSafe<T extends ComposeTemplate>(
  request: ComposeRequest<T>,
  options: { workspaceId: string; egress?: ComposeEgress },
): Promise<ComposeBatchResult> {
  const [result] = await composeBatch([request as ComposeRequest], options);
  return result;
}

/** `composeSafe` for many values, in one encryption-service call; one result per request, in order. */
export async function composeBatch(
  requests: readonly (ComposeRequest & { container?: undefined })[],
  options: { workspaceId: string; egress?: ComposeEgress },
): Promise<ComposeResult[]>;
export async function composeBatch(
  requests: readonly ComposeRequest[],
  options: { workspaceId: string; restoreForIndex?: { totals: DlpEgressCounts } },
): Promise<ComposeBatchResult[]>;
export async function composeBatch(
  requests: readonly ComposeRequest[],
  options: { workspaceId: string; egress?: ComposeEgress; restoreForIndex?: { totals: DlpEgressCounts } },
): Promise<ComposeBatchResult[]> {
  if (requests.length === 0) return [];
  const source: MetricSource = config.enc.enableDbEncryption ? 'enc-rust' : 'local';
  // Restore for the search index exists only with client encryption on: the encryption service builds the value and
  // seals it to the Vespa gateway.
  if (options.restoreForIndex && source !== 'enc-rust') {
    throw new Error('restoreForIndex needs client encryption: with it off there is no sealed path to build real values for the search index');
  }
  const forIndex = options.restoreForIndex ? indexRestore(options.workspaceId) : undefined;
  const dlp = forIndex?.dlp ?? (options.egress && dlpEgressOptions(options.workspaceId, options.egress.restore));
  const items = requests.map(({ template, inputs, current, container }) => ({
    template: template.name,
    inputs: heldInputs(template, inputs as Record<string, unknown>),
    current: current ? openForEncryptionService(current) : null,
    ...(container && { container: { kind: 'transcript' as const, callId: container.callId } }),
    ...(dlp && { dlp }),
  }));

  let results: Array<ComposeItemResult | { unchanged: false; localTranscript: Buffer }>;
  try {
    results =
      source === 'enc-rust'
        ? await getEncryptionProvider().compose({
            items,
            entityId: options.workspaceId,
            entityType: WORKSPACE_ENTITY_TYPE,
            ...(forIndex && { proxyClient: forIndex.proxyClient }),
          })
        : await Promise.all(items.map(composeLocally));
  } catch (error) {
    // Counted with the mutator inside one, with the route (or background) otherwise.
    const recordError = activeMutatorName() ? recordComposeError : recordApiComposeError;
    for (const template of new Set(items.map(item => item.template))) recordError({ template, source });
    throw error;
  }

  const totals = options.restoreForIndex?.totals ?? options.egress?.totals;
  if (totals) {
    for (const result of results) {
      const counts = 'dlp' in result ? result.dlp : null;
      if (!counts) continue;
      totals.restored += counts.restored;
      totals.placeholders += counts.placeholders;
      totals.degraded ||= counts.degraded;
    }
  }

  const byTemplate = new Map<string, boolean[]>();
  items.forEach((item, index) => {
    const list = byTemplate.get(item.template) ?? [];
    list.push(results[index].unchanged);
    byTemplate.set(item.template, list);
  });
  const record = activeMutatorName() ? recordComposed : recordApiComposed;
  for (const [template, unchanged] of byTemplate) record({ template, source, unchanged });

  return results.map(result => {
    if (result.unchanged) return result;
    // Asked for the index: only a value the encryption service marked as sealed to the gateway is accepted, and it
    // keeps its own type. Anything else here would be workspace ciphertext or plaintext passed off as it.
    if (forIndex) {
      if (!('value' in result) || result.sealedFor !== 'vespa-gateway') {
        throw new Error('compose: a value asked for the search index did not come back sealed to the Vespa gateway');
      }
      return { unchanged: false, gatewayValue: new GatewaySealedValue(result.value) };
    }
    if ('localTranscript' in result) return { unchanged: false, transcript: { sealed: false, object: result.localTranscript } };
    if ('container' in result) {
      const { sealed, wrappedKey, stats } = result.container;
      return { unchanged: false, transcript: { sealed: true, object: Buffer.from(sealed, 'base64'), wrappedKey, stats } };
    }
    // A workflow expression's number, true/false or nothing comes back readable beside its sealed
    // text, and a list or an object in its shape (ComposeResult).
    const plain: unknown = 'plain' in result ? result.plain : undefined;
    const value = UnreadableString.make(result.value);
    if (typeof plain === 'number' || typeof plain === 'boolean' || plain === null || plain === '') return { unchanged: false, value, plain };
    if ('json' in result && result.json !== null && typeof result.json === 'object') return { unchanged: false, value, json: result.json };
    return { unchanged: false, value };
  });
}

/**
 * Values for a search document, built by the indexing templates in one encryption-service call: with client
 * encryption on, the encryption service's ciphertext, which the Vespa gateway opens; with it off, the plaintext the
 * template built here. One value per request, in order, still sealed: the search document opens each one through
 * textForIndex (vespa/indexText.ts), so the indexer passes them on without reading them.
 */
export async function composeIndexValues(requests: readonly Omit<ComposeRequest, 'current'>[], options: { workspaceId: string }): Promise<UnreadableString[]>;
/**
 * With `restoreForIndex`: the same values with the real text in place of DLP tokens, each sealed to the Vespa gateway,
 * and whether any had to be built with placeholders (see RestoredIndexValues). Client encryption on only: with it off
 * the call throws.
 */
export async function composeIndexValues(
  requests: readonly Omit<ComposeRequest, 'current'>[],
  options: { workspaceId: string; restoreForIndex: true },
): Promise<RestoredIndexValues>;
export async function composeIndexValues(
  requests: readonly Omit<ComposeRequest, 'current'>[],
  options: { workspaceId: string; restoreForIndex?: true },
): Promise<UnreadableString[] | RestoredIndexValues> {
  if (options.restoreForIndex) {
    const totals: DlpEgressCounts = { restored: 0, placeholders: 0, degraded: false };
    const sealed = await composeBatch(requests, { workspaceId: options.workspaceId, restoreForIndex: { totals } });
    const values = sealed.map(result => {
      if (result.unchanged || !('gatewayValue' in result)) throw new Error('composeIndexValues: a result did not come back sealed to the Vespa gateway');
      return result.gatewayValue;
    });
    return { values, degraded: totals.degraded };
  }
  const results = await composeBatch(requests, { workspaceId: options.workspaceId });
  return results.map(result => {
    // Without a `current` to compare with, a result is never `unchanged`.
    if (result.unchanged) throw new Error('composeIndexValues: a result came back unchanged');
    if (!('value' in result)) throw new Error('composeIndexValues: a result came back as a transcript');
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
  if (config.enc.enableDbEncryption) {
    const matches = await getEncryptionProvider().matchKeywords({ entityId: options.workspaceId, entityType: WORKSPACE_ENTITY_TYPE, ...inputs });
    return new Map(Object.entries(matches));
  }
  const built = await composeLocally({ template: keywordMatchesTemplate.name, inputs, current: null });
  return new Map(Object.entries('value' in built ? (JSON.parse(built.value) as Record<string, string[]>) : {}));
}

/**
 * Which of `needles` an UnreadableString text matches (`mode`, TEXT_MATCH_MODES: contains by
 * default; case-insensitive unless `caseSensitive`),
 * in their order: the email automation filters' check, made without reading the text. With client
 * encryption off the `textContains` template runs here.
 */
export async function matchTextSafe(
  text: UnreadableString,
  needles: readonly string[],
  options: { workspaceId: string; caseSensitive?: boolean; mode?: TextMatchMode },
): Promise<string[]> {
  if (needles.length === 0) return [];
  const inputs = heldInputs(textContainsTemplate, {
    text,
    needles: [...needles],
    caseSensitive: options.caseSensitive === true,
    ...(options.mode && { mode: options.mode }),
  }) as { text: string; needles: string[]; caseSensitive: boolean; mode?: TextMatchMode };
  if (config.enc.enableDbEncryption) {
    return getEncryptionProvider().matchText({ entityId: options.workspaceId, entityType: WORKSPACE_ENTITY_TYPE, ...inputs });
  }
  const built = await composeLocally({ template: textContainsTemplate.name, inputs, current: null });
  return 'value' in built ? (JSON.parse(built.value) as string[]) : [];
}

/**
 * A notification's preview as the client of one workspace login reads it: encrypted for the
 * transit key that login registered. With client encryption off the preview is the text itself
 * and goes out as it is. Throws when it cannot be encrypted for that login; the caller then
 * sends the notification without a preview.
 */
export async function previewForLogin(preview: UnreadableString, workspaceAccessId: string): Promise<UnreadableString> {
  if (!config.enc.enableDbEncryption) return preview;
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
async function composeLocally(item: {
  template: string;
  inputs: Record<string, unknown>;
  current: string | null;
  container?: { kind: 'transcript'; callId: string };
  dlp?: DlpEgressOptions;
}): Promise<ComposeItemResult | { unchanged: false; localTranscript: Buffer }> {
  for (const [field, value] of Object.entries(item.inputs)) {
    if (holdsCiphertext(value)) {
      throw new Error(`compose ${item.template}: ${field} is ciphertext and client encryption is off`);
    }
  }
  // The transformer does this for an encrypted workspace; here the inputs are already plain.
  const egress = item.dlp ? await applyDlpToBody(item.inputs, item.dlp, `compose:${item.template}`) : null;
  const value = await runComposeTemplate(item.template, egress ? egress.body : item.inputs);
  if (item.container) {
    // Client encryption off (the open-source build): the entries as JSONL, as its transcription
    // agent stores a transcript.
    const { entries } = JSON.parse(value) as { entries: unknown[] };
    return { unchanged: false, localTranscript: Buffer.from(entries.map(entry => JSON.stringify(entry)).join('\n') + (entries.length ? '\n' : ''), 'utf8') };
  }
  const dlp = egress && { restored: egress.restored, placeholders: egress.placeholders, degraded: egress.degraded };
  return { ...(item.current === value ? { unchanged: true as const } : { unchanged: false as const, value }), ...(dlp && { dlp }) };
}

/**
 * A file the backend holds only as one sealed value (an inline image of a desk email, from compose
 * `gmailMessageText` part `attachmentData`) as the workspace's storage container: the encryption
 * service opens the value, cuts it into `chunkSize` chunks and seals them under the storage key. The
 * backend gets the container's header and chunks, never the bytes.
 */
export async function sealedFileChunks(value: UnreadableString, workspaceId: string, chunkSize: number): Promise<FileChunksResult> {
  // heldValue: the one helper here that hands a box's value to the encryption service.
  return getEncryptionProvider().sealFileChunks({ workspaceId, chunkSize, sourceValue: heldValue(value).value as string });
}

/** A keyed canvas after an edit in sealed `markdown`: its new sealed content, and the encrypted update of its live `doc`. */
export function composeCanvasMarkdownEdit(input: { workspaceId: string; canvasId: string; markdown: UnreadableString; doc: string }) {
  const { markdown, doc, ...canvas } = input;
  return getEncryptionProvider().composeCanvas({
    ...canvas,
    template: 'canvasMarkdownEdit',
    returnType: 'both',
    inputs: heldInputs(canvasMarkdownEditTemplate, { markdown, doc }) as { markdown: string; doc: string },
  });
}
