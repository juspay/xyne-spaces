// The DLP orchestrator: scans one stored column for PII and writes tokens back (the worker),
// and fetches the values of tokens the backend has already authorized (reveal).
//
// It never holds plain text of an encrypted workspace: the stored value (storage ciphertext) is
// converted by the encryption service to the DLP service's transit key, and what comes back is
// converted to storage ciphertext again. In an unencrypted workspace the text goes to the DLP
// service as it is.
//
// Rules: never log a stored value, a payload, a response's content or a token string. Log entity
// ids, counts, modes and error codes. Never set `edited` and never dispatch a side-effect
// handler from here: that is what keeps automations and "message edited" notifications quiet.
import { UnreadableString } from '@xyne/spec';
import { config } from '@/config/env';
import {
  getDlpFieldState,
  listDlpTicketEmailIds,
  readDlpEntity,
  refreshDlpTicketCopies,
  setDlpFieldState,
  writeBackDlpEntityIfUnchanged,
  type DlpEntitySnapshot,
  type DlpTextPart,
} from '@/bypassAcl/dlpServices';
import { vespaQueue } from '@/queues/vespaQueue';
import { getEncryptionProvider } from '@/services/encryption';
import { mailSchema, messageSchema, ticketSchema } from '@/vespa/src/types';
import { dlpClient, DlpServiceError, type DlpTokenizeResponse } from './dlpClient';
import { dlpConfigOf, type DlpWorkspaceConfig } from './dlpConfig';
import { dlpMetrics } from './dlpMetrics';
import { DLP_REGISTRY } from './entityRegistry';
import { modeOf, stateHash } from './storedValue';
import { DlpScanStatus, type DlpEntityType, type DlpFoundCounts, type DlpScanReason, type EntityRef, type ValueMode } from './types';

const DEK_CIPHERTEXT = /^ENC:v\d+\|(?!tk-)[^|]+\|/;
const TRANSIT_CIPHERTEXT = /^ENC:v1\|tk-/;

const dlpProxy = () => ({ role: 'dlp', version: config.dlp.transitKeyVersion }) as const;

const NOT_COMMITTED_WINDOW_MS = 20_000;

/** The row of a fresh live job is not readable yet; the queue retries. Not a failure of the scan. */
export class DlpRowNotVisibleError extends Error {
  readonly code = 'row_not_visible';
  constructor() {
    super('DLP: row not visible yet');
    this.name = 'DlpRowNotVisibleError';
  }
}

/** A failure of the encryption-service leg; `code` is safe to log and store. */
export class DlpTransitError extends Error {
  constructor(readonly code: 'enc_to_transit_failed' | 'enc_to_dek_failed') {
    super(`DLP transit error: ${code}`);
    this.name = 'DlpTransitError';
  }
}

/** Storage ciphertext → ciphertext for the DLP service's transit key. */
async function toDlpTransit(dek: string, workspaceId: string): Promise<string> {
  let content: unknown;
  try {
    ({ content } = (await getEncryptionProvider().transformResponse({ content: dek }, { proxyClient: dlpProxy() }, workspaceId)).body);
  } catch {
    throw new DlpTransitError('enc_to_transit_failed');
  }
  if (typeof content !== 'string' || !TRANSIT_CIPHERTEXT.test(content)) {
    throw new DlpTransitError('enc_to_transit_failed');
  }
  return content;
}

/** Ciphertext from the DLP service → storage ciphertext of the workspace. */
async function toDek<T extends { content: string } | { values: string[] }>(
  operation: 'dlp.tokenizeResult' | 'dlp.revealResult',
  path: string,
  body: T,
  workspaceId: string,
): Promise<T> {
  // A variable, not a literal: the public and private TransformRequestInput differ in `environment`.
  const input = {
    proxyClient: dlpProxy(),
    method: 'POST',
    path,
    operation,
    body,
    environment: config.env === 'production' ? 'production' : 'development',
    entityId: workspaceId,
    entityType: 'WORKSPACE',
  };
  let out: unknown;
  try {
    out = (await getEncryptionProvider().transformRequest(input)).body;
  } catch {
    throw new DlpTransitError('enc_to_dek_failed');
  }
  const strings = 'content' in body ? [(out as { content?: unknown })?.content] : ((out as { values?: unknown[] })?.values ?? []);
  if (!Array.isArray(strings) || strings.some(value => typeof value !== 'string' || !DEK_CIPHERTEXT.test(value))) {
    throw new DlpTransitError('enc_to_dek_failed');
  }
  return out as T;
}

/** A stored value larger than this (1 MB) is not scanned: its state becomes SKIPPED, too_large. */
const DLP_MAX_CONTENT_BYTES = 1024 * 1024;
const REFEED_DELAY_MS = 60_000;

const sum = (counts: Array<{ count: number }>): number => counts.reduce((total, item) => total + item.count, 0);
const merge = (into: Map<string, number>, counts: Array<{ type: string; count: number }>): void => {
  for (const { type, count } of counts) {
    into.set(type, (into.get(type) ?? 0) + count);
  }
};
const list = (counts: Map<string, number>): Array<{ type: string; count: number }> =>
  [...counts].filter(([, count]) => count > 0).map(([type, count]) => ({ type, count }));

interface PartResult {
  key: string | null;
  mode: ValueMode;
  response: DlpTokenizeResponse;
}

async function tokenizePart(ref: EntityRef, snapshot: DlpEntitySnapshot, part: DlpTextPart, cfg: DlpWorkspaceConfig): Promise<PartResult> {
  const entry = DLP_REGISTRY[ref.entityType];
  const mode = modeOf(part.text);
  const started = Date.now();
  let status = 'ok';
  try {
    const response = await dlpClient.tokenize({
      workspaceId: ref.workspaceId,
      origin: { entityType: ref.entityType, entityId: ref.entityId, ...snapshot.author, context: snapshot.context },
      format: entry.format,
      mode: mode === 'dek' ? 'transit' : 'raw',
      content: mode === 'dek' ? await toDlpTransit(part.text, ref.workspaceId) : part.text,
      dryRun: cfg.mode === 'audit',
      options: {
        types: cfg.types,
        defaultCountry: cfg.defaultCountry,
        redactCards: cfg.redactCards,
        allowEmailDomains: cfg.allowEmailDomains,
        ...(snapshot.contextText && { contextText: snapshot.contextText }),
        ...(entry.fingerprint && { fingerprint: true }),
      },
    });
    return { key: part.key, mode, response };
  } catch (error) {
    status = error instanceof DlpServiceError ? error.code : 'error';
    throw error;
  } finally {
    dlpMetrics.serviceRequest('/v1/tokenize', status, Date.now() - started);
  }
}

/** The search document each scanned column is part of. A form value and an activity row have none of their own. */
type SearchSchema = typeof messageSchema | typeof ticketSchema | typeof mailSchema;
const SEARCH_SCHEMA: Partial<Record<DlpEntityType, SearchSchema>> = {
  message: messageSchema,
  ticket: ticketSchema,
  ticket_title: ticketSchema,
  email: mailSchema,
  email_subject: mailSchema,
};

/**
 * Queues a search feed for the row right after its tokenized text is stored, so the index stops
 * holding the original text. The Vespa worker reads the row and ingests it as it is: the stored
 * text holds tokens, so tokens are what gets indexed, and a hidden value is no longer searchable.
 * A form value is part of its ticket's document and of that ticket's email documents.
 */
async function reindex(ref: EntityRef, snapshot: DlpEntitySnapshot): Promise<void> {
  // Fed twice: now, and once more a minute later. A feed queued by the write itself may have read
  // the row before the tokenized text was stored and be ingested after this one; the second feed
  // puts the tokenized text back on top.
  const feed = async (schema: SearchSchema, docId: string): Promise<void> => {
    await vespaQueue.addJob({ schema, jobType: 'feed', docId, workspaceId: ref.workspaceId });
    await vespaQueue.addJob({ schema, jobType: 'feed', docId, workspaceId: ref.workspaceId }, { delayMs: REFEED_DELAY_MS });
  };
  const schema = SEARCH_SCHEMA[ref.entityType];
  if (schema) {
    await feed(schema, ref.entityId);
  }
  if (ref.entityType === 'form_value' && snapshot.ticketId) {
    await feed(ticketSchema, snapshot.ticketId);
    for (const emailId of await listDlpTicketEmailIds(snapshot.ticketId, ref.workspaceId)) {
      await feed(mailSchema, emailId);
    }
  }
}

/**
 * Refreshes what was built from the row's old text: the copies of a ticket's title and
 * description, and the search index. Called after the tokenized text is stored and BEFORE the
 * scan is marked finished, and it throws: the queue then retries the job, the retry finds the
 * text already tokenized and comes back here (see scanEntity). So a failed refresh is never left
 * behind a finished state.
 */
async function refreshCopies(ref: EntityRef, snapshot: DlpEntitySnapshot): Promise<void> {
  if ((ref.entityType === 'ticket' || ref.entityType === 'ticket_title') && snapshot.ticketId) {
    await refreshDlpTicketCopies(snapshot.ticketId, ref.workspaceId, ref.entityType === 'ticket_title');
  }
  await reindex(ref, snapshot);
}

/**
 * Scans one entity. Returns the state it ended in, or null when there was nothing to do (mode
 * off, row gone, or unchanged since the last scan). Throws on a failure the queue should retry.
 */
export async function scanEntity(ref: EntityRef, reason: DlpScanReason, enqueuedAt?: number): Promise<DlpScanStatus | null> {
  const cfg = await dlpConfigOf(ref.workspaceId);
  if (cfg.mode === 'off') {
    return null;
  }
  const snapshot = await readDlpEntity(ref);
  if (!snapshot) {
    // A live job is added inside the writer's transaction; a row it cannot see yet may simply
    // not be committed. Retry for a short while, then treat it as deleted.
    if (enqueuedAt !== undefined && (reason === 'create' || reason === 'update') && Date.now() - enqueuedAt < NOT_COMMITTED_WINDOW_MS) {
      throw new DlpRowNotVisibleError();
    }
    dlpMetrics.scanJob(ref.entityType, 'gone');
    return null; // deleted, or not a row DLP scans
  }
  if (snapshot.parts.length === 0) {
    await setDlpFieldState(ref, { status: DlpScanStatus.CLEAN, contentHash: snapshot.storedHash, hasTokens: false, tokenCount: 0, lastError: null, scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, 'clean');
    return DlpScanStatus.CLEAN;
  }
  if (snapshot.bytes > DLP_MAX_CONTENT_BYTES) {
    await setDlpFieldState(ref, { status: DlpScanStatus.SKIPPED, contentHash: snapshot.storedHash, lastError: 'too_large', scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, 'skipped');
    return DlpScanStatus.SKIPPED;
  }

  const previous = await getDlpFieldState(ref);
  const scannedBefore = previous?.status === DlpScanStatus.CLEAN || previous?.status === DlpScanStatus.TOKENIZED;
  if (scannedBefore && previous.contentHash === snapshot.storedHash && reason !== 'backfill-rescan') {
    dlpMetrics.scanJob(ref.entityType, 'unchanged');
    return null; // nothing changed since the last scan: no encryption-service or DLP call
  }
  await setDlpFieldState(ref, { status: DlpScanStatus.SCANNING, contentHash: snapshot.storedHash, countAttempt: true });

  const started = Date.now();
  const results: PartResult[] = [];
  for (const part of snapshot.parts) {
    results.push(await tokenizePart(ref, snapshot, part, cfg));
  }
  const mode: ValueMode = results.some(result => result.mode === 'dek') ? 'dek' : 'raw';
  dlpMetrics.scanDuration(ref.entityType, mode, Date.now() - started);

  const foundByType = new Map<string, number>();
  const suspectedByType = new Map<string, number>();
  const redactedByType = new Map<string, number>();
  for (const { response } of results) {
    merge(foundByType, response.found);
    merge(suspectedByType, response.suspected);
    merge(redactedByType, response.redacted);
  }
  const found: DlpFoundCounts = {
    found: list(foundByType),
    suspected: list(suspectedByType),
    redacted: list(redactedByType),
    ...(results.some(result => result.response.partial) && { partial: true as const }),
  };
  const existingTokens = results.reduce((total, { response }) => total + response.existingTokens, 0);
  const changed = results.some(result => result.response.changed);

  // A form value whose text already holds a token and was edited around it: nothing new to
  // tokenize, but the fingerprint of the original value changed, and only this scan can compute
  // it. Store it with the same compare-and-swap, leaving the text as it is.
  const refreshedHash = DLP_REGISTRY[ref.entityType].fingerprint && existingTokens > 0 ? results[0]?.response.fingerprint : undefined;
  if (cfg.mode === 'enforce' && !changed && typeof refreshedHash === 'string') {
    const kept = await writeBackDlpEntityIfUnchanged(ref, snapshot.storedHash, snapshot.parts, refreshedHash);
    if (!kept) {
      await setDlpFieldState(ref, { status: DlpScanStatus.PENDING, lastError: null });
      dlpMetrics.scanJob(ref.entityType, 'cas_conflict');
      return DlpScanStatus.PENDING;
    }
    await refreshCopies(ref, snapshot);
    await setDlpFieldState(ref, { status: DlpScanStatus.TOKENIZED, mode, found, hasTokens: true, tokenCount: existingTokens, lastError: null, scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, 'tokenized');
    return DlpScanStatus.TOKENIZED;
  }

  if (cfg.mode === 'audit' || !changed) {
    // A text that already holds tokens and whose last scan did not finish: an earlier attempt
    // stored the tokenized text and failed before its copies and search feed were refreshed.
    if (cfg.mode === 'enforce' && existingTokens > 0 && !scannedBefore) {
      await refreshCopies(ref, snapshot);
    }
    const status = cfg.mode === 'audit' ? DlpScanStatus.AUDITED : DlpScanStatus.CLEAN;
    await setDlpFieldState(ref, { status, mode, found, hasTokens: existingTokens > 0, tokenCount: existingTokens, lastError: null, scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, cfg.mode === 'audit' ? 'audited' : 'clean');
    return status;
  }

  // The text to write: each changed part's tokenized text, back in the form it was read in.
  const next: DlpTextPart[] = [];
  for (const result of results) {
    const original = snapshot.parts.find(part => part.key === result.key) as DlpTextPart;
    if (!result.response.changed || result.response.content === undefined) {
      next.push(original);
      continue;
    }
    const text =
      result.mode === 'dek'
        ? (await toDek('dlp.tokenizeResult', '/internal/dlp/tokenize-result', { content: result.response.content }, ref.workspaceId)).content
        : result.response.content;
    next.push({ key: result.key, text });
  }
  // A null fingerprint means a token in the text could not be resolved: textHash is left as it is.
  const fingerprint = DLP_REGISTRY[ref.entityType].fingerprint ? (results[0]?.response.fingerprint ?? undefined) : undefined;

  const swapped = await writeBackDlpEntityIfUnchanged(ref, snapshot.storedHash, next, fingerprint);
  if (!swapped) {
    // The row was edited (or deleted) during the scan; the edit's own job scans the new text.
    await setDlpFieldState(ref, { status: DlpScanStatus.PENDING, lastError: null });
    dlpMetrics.scanJob(ref.entityType, 'cas_conflict');
    return DlpScanStatus.PENDING;
  }
  const tokenCount = existingTokens + sum(found.found);
  // What the column holds now, so the next unchanged enqueue is skipped. An encrypted workspace
  // may re-encrypt a RAW write; the hash then differs and the row is simply scanned once more.
  const storedNow = ref.entityType === 'ticket_activity' ? null : (next[0]?.text ?? '');
  await refreshCopies(ref, snapshot);
  await setDlpFieldState(ref, {
    status: DlpScanStatus.TOKENIZED,
    mode,
    found,
    tokenCount,
    hasTokens: tokenCount > 0,
    ...(storedNow !== null && { contentHash: stateHash(storedNow) }),
    lastError: null,
    scanned: true,
    resetAttempts: true,
  });
  for (const { type, count } of found.found) {
    dlpMetrics.tokensCreated(type, count);
  }
  dlpMetrics.scanJob(ref.entityType, 'tokenized');
  return DlpScanStatus.TOKENIZED;
}

/** Marks a scan as failed for good (the queue's attempts are spent); the sweeper retries it later. */
export async function markScanFailed(ref: EntityRef, error: unknown): Promise<void> {
  if (error instanceof DlpRowNotVisibleError) {
    return; // no state row: the sweeper finds the row if it does exist
  }
  const code = error instanceof DlpServiceError || error instanceof DlpTransitError ? error.code : 'worker_error';
  const previous = await getDlpFieldState(ref);
  // 1 h, 2 h, 4 h … capped at 24 h, so a row that can never be scanned does not loop every hour.
  const retries = Math.max(0, Math.floor((previous?.attempts ?? 0) / 6) - 1);
  const delayHours = Math.min(24, 2 ** Math.min(retries, 5));
  await setDlpFieldState(ref, {
    status: DlpScanStatus.FAILED,
    lastError: code,
    nextRetryAt: new Date(Date.now() + delayHours * 60 * 60 * 1000),
  });
  dlpMetrics.scanJob(ref.entityType, 'failed');
}

export type RevealedToken =
  | { token: string; piiType: string; value: UnreadableString }
  | { token: string; error: 'not_present' | 'unknown_token' };

/**
 * The values of `tokens` in the entity's stored text. Called only after the backend has
 * authorized every token. The DLP service still refuses a token that is not genuine or is not in
 * the text. In an encrypted workspace a value comes back as storage ciphertext inside the box,
 * and the answer step re-encrypts it to the caller's session key; the backend never holds it.
 */
export async function revealTokens(ref: EntityRef, tokens: string[]): Promise<RevealedToken[]> {
  const snapshot = await readDlpEntity(ref);
  const pending = new Set(tokens);
  const out = new Map<string, RevealedToken>();
  for (const part of snapshot?.parts ?? []) {
    if (pending.size === 0) {
      break;
    }
    const mode = modeOf(part.text);
    const { results } = await dlpClient.revealValues({
      workspaceId: ref.workspaceId,
      mode: mode === 'dek' ? 'transit' : 'raw',
      format: DLP_REGISTRY[ref.entityType].format,
      content: mode === 'dek' ? await toDlpTransit(part.text, ref.workspaceId) : part.text,
      tokens: [...pending],
    });
    const revealed = results.filter((r): r is Extract<typeof r, { value: string }> => 'value' in r);
    const values =
      mode === 'dek' && revealed.length > 0
        ? (await toDek('dlp.revealResult', '/internal/dlp/reveal-result', { values: revealed.map(r => r.value) }, ref.workspaceId)).values
        : revealed.map(r => r.value);
    revealed.forEach((r, i) => {
      out.set(r.token, { token: r.token, piiType: r.piiType, value: UnreadableString.make(values[i]) });
      pending.delete(r.token);
    });
    for (const r of results) {
      // A token that is not present here may be in another part; a later value replaces this.
      if ('error' in r && !out.has(r.token)) {
        out.set(r.token, { token: r.token, error: r.error });
      }
    }
  }
  return tokens.map(token => {
    const result = out.get(token);
    return result ?? { token, error: 'not_present' as const };
  });
}

/**
 * Whether a short text a person typed (the reason of an access request) holds personal data: a
 * dry-run detection, nothing is stored and no token is made. Runs whatever the workspace's mode.
 * Throws DlpServiceError when the DLP service cannot answer: the caller must not guess.
 */
export async function textHoldsPii(workspaceId: string, userId: string, text: string): Promise<boolean> {
  const cfg = await dlpConfigOf(workspaceId);
  const started = Date.now();
  let status = 'ok';
  try {
    const response = await dlpClient.tokenize({
      workspaceId,
      origin: { entityType: 'message', entityId: 'access-request-reason', authorType: 'USER', authorRef: userId, context: { type: 'WORKSPACE', id: workspaceId } },
      format: 'text',
      mode: 'raw',
      content: text,
      dryRun: true,
      options: { types: cfg.types, defaultCountry: cfg.defaultCountry, redactCards: true, allowEmailDomains: cfg.allowEmailDomains },
    });
    return sum(response.found) + sum(response.redacted ?? []) > 0;
  } catch (error) {
    status = error instanceof DlpServiceError ? error.code : 'error';
    throw error;
  } finally {
    dlpMetrics.serviceRequest('/v1/tokenize', status, Date.now() - started);
  }
}

/**
 * Whether DLP would hide each of `texts` if it were saved in a text field named `fieldName`: a
 * dry-run detection, nothing is stored and no token is made. False for every text when DLP is
 * not enforcing in the workspace. When the DLP service cannot answer, the text counts as hidden:
 * the caller then filters by fingerprint and keeps the typed text out of saved views.
 */
export async function wouldHideTexts(
  workspaceId: string,
  userId: string,
  field: { id: string; name: string | undefined },
  texts: string[],
): Promise<boolean[]> {
  const cfg = await dlpConfigOf(workspaceId);
  if (cfg.mode !== 'enforce') {
    return texts.map(() => false);
  }
  const detect = async (text: string): Promise<boolean> => {
    const started = Date.now();
    let status = 'ok';
    try {
      const response = await dlpClient.tokenize({
        workspaceId,
        origin: { entityType: 'form_value', entityId: field.id, authorType: 'USER', authorRef: userId, context: { type: 'WORKSPACE', id: workspaceId } },
        format: 'text',
        mode: 'raw',
        content: text,
        dryRun: true,
        options: {
          types: cfg.types,
          defaultCountry: cfg.defaultCountry,
          redactCards: cfg.redactCards,
          allowEmailDomains: cfg.allowEmailDomains,
          ...(field.name && { contextText: field.name }),
        },
      });
      return sum(response.found) > 0;
    } catch (error) {
      status = error instanceof DlpServiceError ? error.code : 'error';
      return true;
    } finally {
      dlpMetrics.serviceRequest('/v1/tokenize', status, Date.now() - started);
    }
  };
  const hidden: boolean[] = [];
  for (let at = 0; at < texts.length; at += 10) {
    hidden.push(...(await Promise.all(texts.slice(at, at + 10).map(detect))));
  }
  return hidden;
}
