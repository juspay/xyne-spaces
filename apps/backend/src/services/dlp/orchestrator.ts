// The DLP orchestrator: scans one stored column for PII and writes tokens back (the worker),
// and fetches the values of tokens the backend has already authorized (reveal).
//
// It never holds plain text and never talks to the DLP service. It hands the row's stored
// ciphertext to the encryption service in ONE call; the encryption service opens it, asks the DLP
// service, and answers with ciphertext again. DLP needs encryption: a value that is stored plain
// is not scanned (SKIPPED, not_encrypted).
//
// Rules: never log a stored value, a payload, a response's content or a token string. Log entity
// ids, counts, modes and error codes. Never set `edited` and never dispatch a side-effect
// handler from here: that is what keeps automations and "message edited" notifications quiet.
import {
  deleteDlpFieldState,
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
import type { DlpTokenizeRowResult } from '@/services/encryption/types';
import { mailSchema, messageSchema, ticketSchema } from '@/vespa/src/types';
import { dlpSettingsOf, type DlpWorkspaceSettings } from './dlpConfig';
import { DLP_KEY_DESTROYED, DlpServiceError, dlpErrorOf } from './dlpErrors';
import { dlpMetrics } from './dlpMetrics';
import { DLP_REGISTRY } from './entityRegistry';
import { modeOf, stateHash } from './storedValue';
import { DlpScanStatus, type DlpEntityType, type DlpFoundCounts, type DlpScanReason, type EntityRef } from './types';

const NOT_COMMITTED_WINDOW_MS = 20_000;

/** The row of a fresh live job is not readable yet; the queue retries. Not a failure of the scan. */
export class DlpRowNotVisibleError extends Error {
  readonly code = 'row_not_visible';
  constructor() {
    super('DLP: row not visible yet');
    this.name = 'DlpRowNotVisibleError';
  }
}

const REFEED_DELAY_MS = 60_000;

const sum = (counts: Array<{ count: number }>): number => counts.reduce((total, item) => total + item.count, 0);

/** Texts per dlpDetect call, and the longest text it takes (the encryption service's limits). */
const DETECT_BATCH = 50;
const DETECT_MAX_BYTES = 4096;

/**
 * The one call of a scan: the row's stored strings go to the encryption service, which opens
 * them, has the DLP service tokenize them and seals the changed ones again under the workspace
 * key. Throws DlpServiceError.
 */
async function tokenizeRow(ref: EntityRef, snapshot: DlpEntitySnapshot, settings: DlpWorkspaceSettings): Promise<DlpTokenizeRowResult> {
  const entry = DLP_REGISTRY[ref.entityType];
  const started = Date.now();
  let status = 'ok';
  try {
    return await getEncryptionProvider().dlpTokenizeRow({
      workspaceId: ref.workspaceId,
      origin: { entityType: ref.entityType, entityId: ref.entityId, ...snapshot.author, context: snapshot.context },
      format: entry.format,
      mode: settings.mode === 'audit' ? 'audit' : 'enforce',
      fields: snapshot.parts.map(part => ({ key: part.key, value: part.text })),
      allowEmailDomains: settings.allowEmailDomains,
      defaultCountry: settings.defaultCountry,
      redactCards: settings.redactCards,
      ...(snapshot.contextText && { contextText: snapshot.contextText }),
      ...(entry.fingerprint && { fingerprint: true }),
    });
  } catch (error) {
    const failure = dlpErrorOf(error);
    status = failure.code;
    throw failure;
  } finally {
    dlpMetrics.serviceRequest('tokenize-row', status, Date.now() - started);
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
  const cfg = await dlpSettingsOf(ref.workspaceId);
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
    // Deleted, not a row DLP scans, or a write that was rolled back: nothing is left to scan, so
    // its record goes too and the sweeper does not pick it again.
    await deleteDlpFieldState(ref);
    dlpMetrics.scanJob(ref.entityType, 'gone');
    return null;
  }
  if (snapshot.parts.length === 0) {
    await setDlpFieldState(ref, { status: DlpScanStatus.CLEAN, contentHash: snapshot.storedHash, hasTokens: false, tokenCount: 0, lastError: null, scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, 'clean');
    return DlpScanStatus.CLEAN;
  }
  const skip = async (why: 'too_large' | 'not_encrypted'): Promise<DlpScanStatus> => {
    // The hash of a plain value is not stored: a hash of a short plain text could be reversed.
    const contentHash = why === 'not_encrypted' ? undefined : snapshot.storedHash;
    await setDlpFieldState(ref, { status: DlpScanStatus.SKIPPED, ...(contentHash && { contentHash }), lastError: why, scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, 'skipped');
    return DlpScanStatus.SKIPPED;
  };
  // DLP works on stored ciphertext only: a value that is stored plain is left as it is.
  if (snapshot.parts.some(part => modeOf(part.text) !== 'dek')) {
    return skip('not_encrypted');
  }

  const previous = await getDlpFieldState(ref);
  const scannedBefore = previous?.status === DlpScanStatus.CLEAN || previous?.status === DlpScanStatus.TOKENIZED;
  if (scannedBefore && previous.contentHash === snapshot.storedHash && reason !== 'backfill-rescan') {
    dlpMetrics.scanJob(ref.entityType, 'unchanged');
    return null; // nothing changed since the last scan: no encryption-service or DLP call
  }
  await setDlpFieldState(ref, { status: DlpScanStatus.SCANNING, contentHash: snapshot.storedHash, countAttempt: true });

  const started = Date.now();
  const result = await tokenizeRow(ref, snapshot, cfg);
  const mode = 'dek' as const;
  dlpMetrics.scanDuration(ref.entityType, mode, Date.now() - started);
  // The size limit is on the plain text, so only the encryption service can apply it.
  if (result.skipped) {
    return skip(result.skipped);
  }
  const { ruleVersion } = result;

  const found: DlpFoundCounts = {
    found: result.found.filter(item => item.count > 0),
    suspected: result.suspected.filter(item => item.count > 0),
    redacted: result.redacted.filter(item => item.count > 0),
    ...(result.partial && { partial: true as const }),
  };
  const { existingTokens } = result;
  const changed = result.fields.some(field => field.changed);

  // A form value whose text already holds a token and was edited around it: nothing new to
  // tokenize, but the fingerprint of the original value changed, and only this scan can compute
  // it. Store it with the same compare-and-swap, leaving the text as it is.
  const refreshedHash = DLP_REGISTRY[ref.entityType].fingerprint && existingTokens > 0 ? result.fingerprint : undefined;
  if (cfg.mode === 'enforce' && !changed && typeof refreshedHash === 'string') {
    const kept = await writeBackDlpEntityIfUnchanged(ref, snapshot.storedHash, snapshot.parts, refreshedHash);
    if (!kept) {
      await setDlpFieldState(ref, { status: DlpScanStatus.PENDING, lastError: null });
      dlpMetrics.scanJob(ref.entityType, 'cas_conflict');
      return DlpScanStatus.PENDING;
    }
    await refreshCopies(ref, snapshot);
    await setDlpFieldState(ref, { status: DlpScanStatus.TOKENIZED, mode, found, ruleVersion, hasTokens: true, tokenCount: existingTokens, lastError: null, scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, 'tokenized');
    return DlpScanStatus.TOKENIZED;
  }

  if (cfg.mode === 'audit' || !changed) {
    // A text that already holds tokens and whose last scan did not finish: an earlier attempt
    // stored the tokenized text and failed before its copies and search feed were refreshed.
    if (cfg.mode === 'enforce' && existingTokens > 0 && !scannedBefore) {
      await refreshCopies(ref, snapshot);
    }
    // Nothing new to tokenize. A text that already holds tokens stays TOKENIZED: a second scan of
    // a tokenized row must not make it count as clean.
    const status = cfg.mode === 'audit' ? DlpScanStatus.AUDITED : existingTokens > 0 ? DlpScanStatus.TOKENIZED : DlpScanStatus.CLEAN;
    await setDlpFieldState(ref, { status, mode, found, ruleVersion, hasTokens: existingTokens > 0, tokenCount: existingTokens, lastError: null, scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, cfg.mode === 'audit' ? 'audited' : status === DlpScanStatus.TOKENIZED ? 'tokenized' : 'clean');
    return status;
  }

  // The text to write: each changed field's tokenized text, already sealed under the workspace
  // key by the encryption service; an unchanged field as it was read.
  if (result.fields.length !== snapshot.parts.length) {
    throw new DlpServiceError('bad_answer');
  }
  const next: DlpTextPart[] = snapshot.parts.map((original, at) => {
    const field = result.fields[at];
    if (!field.changed || field.value === undefined) {
      return original;
    }
    if (modeOf(field.value) !== 'dek') {
      throw new DlpServiceError('bad_answer');
    }
    return { key: original.key, text: field.value };
  });
  // A null fingerprint means a token in the text could not be resolved: textHash is left as it is.
  const fingerprint = DLP_REGISTRY[ref.entityType].fingerprint ? (result.fingerprint ?? undefined) : undefined;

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
    ruleVersion,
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
  const code = error instanceof DlpServiceError ? error.code : 'worker_error';
  // A destroyed workspace key never comes back: the row is skipped, not retried for ever.
  if (code === DLP_KEY_DESTROYED) {
    await setDlpFieldState(ref, { status: DlpScanStatus.SKIPPED, lastError: 'workspace_key_destroyed', nextRetryAt: null, scanned: true, resetAttempts: true });
    dlpMetrics.scanJob(ref.entityType, 'skipped');
    return;
  }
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
  /** `value` is sealed to the revealing login's session key: the backend cannot open it. */
  | { token: string; piiType: string; value: string }
  | { token: string; error: 'not_present' | 'unknown_token' };

/**
 * The values of `tokens` in the entity's stored text. Called only after the backend has
 * authorized every token and written the audit row. The encryption service opens the row, asks
 * the DLP service (which still refuses a token that is not genuine or is not in the text), and
 * seals each value to the session key of the login `authToken` belongs to. The backend holds no
 * value. Throws DlpServiceError.
 */
export async function revealTokens(ref: EntityRef, tokens: string[], authToken: string): Promise<RevealedToken[]> {
  const snapshot = await readDlpEntity(ref);
  const fields = (snapshot?.parts ?? []).map(part => part.text).filter(text => modeOf(text) === 'dek');
  if (fields.length === 0 || tokens.length === 0) {
    return tokens.map(token => ({ token, error: 'not_present' as const }));
  }
  const started = Date.now();
  let status = 'ok';
  try {
    const { results } = await getEncryptionProvider().dlpReveal({
      workspaceId: ref.workspaceId,
      authToken,
      format: DLP_REGISTRY[ref.entityType].format,
      fields,
      tokens,
    });
    const byToken = new Map(results.map(result => [result.token, result]));
    return tokens.map(token => byToken.get(token) ?? { token, error: 'not_present' as const });
  } catch (error) {
    const failure = dlpErrorOf(error);
    status = failure.code;
    throw failure;
  } finally {
    dlpMetrics.serviceRequest('reveal', status, Date.now() - started);
  }
}

/**
 * Whether each of `texts` (plain text a person typed) holds personal data: a dry-run detection
 * through the encryption service. Nothing is stored and no token is made. Throws DlpServiceError.
 */
async function detect(workspaceId: string, texts: string[], contextText: string | undefined): Promise<boolean[]> {
  const { allowEmailDomains, defaultCountry, redactCards } = await dlpSettingsOf(workspaceId);
  const found: boolean[] = [];
  for (let at = 0; at < texts.length; at += DETECT_BATCH) {
    const batch = texts.slice(at, at + DETECT_BATCH);
    // A text over the limit is not sent: it counts as holding personal data, the safe answer.
    const sendable = batch.map(text => Buffer.byteLength(text, 'utf8') <= DETECT_MAX_BYTES);
    const started = Date.now();
    let status = 'ok';
    try {
      const answer = await getEncryptionProvider().dlpDetect({
        workspaceId,
        texts: batch.filter((_, index) => sendable[index]),
        allowEmailDomains,
        defaultCountry,
        redactCards,
        ...(contextText && { contextText }),
      });
      let next = 0;
      for (const ok of sendable) {
        found.push(ok ? answer.found[next++] === true : true);
      }
    } catch (error) {
      const failure = dlpErrorOf(error);
      status = failure.code;
      throw failure;
    } finally {
      dlpMetrics.serviceRequest('detect', status, Date.now() - started);
    }
  }
  return found;
}

/**
 * Whether a short text a person typed (the reason of an access request) holds personal data.
 * Runs whatever the workspace's mode. Throws DlpServiceError when it cannot be checked: the
 * caller must not guess.
 */
export async function textHoldsPii(workspaceId: string, text: string): Promise<boolean> {
  return (await detect(workspaceId, [text], undefined))[0] === true;
}

/**
 * Whether DLP would hide each of `texts` if it were saved in a text field named `fieldName`.
 * False for every text when DLP is not enforcing in the workspace. When it cannot be checked, the
 * text counts as hidden: the caller then filters by fingerprint and keeps the typed text out of
 * saved views.
 */
export async function wouldHideTexts(workspaceId: string, field: { name: string | undefined }, texts: string[]): Promise<boolean[]> {
  if ((await dlpSettingsOf(workspaceId)).mode !== 'enforce') {
    return texts.map(() => false);
  }
  try {
    return await detect(workspaceId, texts, field.name);
  } catch {
    return texts.map(() => true);
  }
}
