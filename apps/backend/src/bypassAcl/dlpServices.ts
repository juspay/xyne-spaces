/**
 * System reads and writes of the DLP worker (PII tokenization). The worker runs with no request
 * and no user: it reads a row's stored text, sends it to be tokenized, and writes the tokenized
 * text back only if the row is still what it scanned. Every operation here is one named,
 * specific operation; none takes a callback.
 *
 * Never log a text read or written here: it is content, and after tokenization it holds tokens.
 */
import { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import type { DbTx } from '@/database/db';
import {
  listTextValueRowsByCreatedAt,
  listTextValueRowsUpdatedSince,
  readFormEntityValueText,
  writeTokenizedText,
} from '@/database/repositories/formEntityValueRepository';
import {
  DLP_ACTIVITY_TYPES,
  DLP_ACTIVITY_VALUE_KEYS,
  DLP_FORM_VALUE_ENTITY_TYPES,
  DLP_REGISTRY,
} from '@/services/dlp/entityRegistry';
import { stateHash, storedText } from '@/services/dlp/storedValue';
import { NEVER_REVEAL_ROLES } from '@/services/dlp/revealRules';
import { ACCESS_REQUEST_EXPIRY_DAYS, DlpScanStatus, revokedNow, type DlpEntityType, type DlpFoundCounts, type EntityRef, type ValueMode } from '@/services/dlp/types';
import { formEntityValueTextHash } from '@/utils/formEntityValueHash';
import { syncConversationSubTicketsMd, syncConversationTicketMdFromPrismaTicket } from '@/utils/ticketMd';
import { asService, asSystem, rawQuery, transaction } from './base';
import { lockTicketRow } from './rowLockServices';

// Also what services/dlp/enqueueHooks.ts checks, so the write-back does not enqueue a scan of itself.
const ACTOR = 'dlp-worker';

export type DlpAuthor = { authorType: 'USER' | 'EXTERNAL' | 'SYSTEM' | 'UNKNOWN'; authorRef: string | null };

// ── settings ────────────────────────────────────────────────────────────────────────────────

export interface DlpSettingsRow {
  mode: string;
  allowEmailDomains: string[];
  defaultCountry: string;
  redactCards: boolean;
}

/**
 * The workspace's DLP settings row, or null when it has none (DLP is then off). Read by the write
 * hooks, the worker and the outbound path, which run with no user. A failed read throws: the
 * caller must not take a default for it.
 */
export function readDlpWorkspaceSettings(workspaceId: string): Promise<DlpSettingsRow | null> {
  return asService(['DlpWorkspaceSettings'], 'dlp: read the settings of the workspace', ACTOR, workspaceId, async () => {
    return await db.dlpWorkspaceSettings.findUnique({ where: { workspaceId }, select: { mode: true, allowEmailDomains: true, defaultCountry: true, redactCards: true } });
  });
}

/** One scanned string of an entity. `key` names it inside a JSON column; null for a plain column. */
export interface DlpTextPart {
  key: string | null;
  text: string;
}

export interface DlpEntitySnapshot {
  /** The strings to scan. Empty when the column holds no text. */
  parts: DlpTextPart[];
  /** stateHash of the whole stored value, taken at read. */
  storedHash: string;
  /** Total size of the stored value in bytes. */
  bytes: number;
  /**
   * What the row belongs to, kept with every new token: its conversation, else its channel, else
   * the workspace. A value is restored only into a reply of the same conversation.
   */
  context: DlpContext;
  author: DlpAuthor;
  /** A form field's name: nearby words for the detectors. */
  contextText?: string;
  /** What to refresh after a write-back. */
  ticketId?: string;
  conversationId?: string;
}

export interface DlpContext {
  type: 'CONVERSATION' | 'CHANNEL' | 'BOARD' | 'WORKSPACE';
  id: string;
}
/** The narrowest thing a row belongs to. A ticket can have no channel: then its board is what it belongs to. */
const contextOf = (conversationId: string | null | undefined, channelId: string | null | undefined, workspaceId: string, boardId?: string | null): DlpContext =>
  conversationId
    ? { type: 'CONVERSATION', id: conversationId }
    : channelId
      ? { type: 'CHANNEL', id: channelId }
      : boardId
        ? { type: 'BOARD', id: boardId }
        : { type: 'WORKSPACE', id: workspaceId };

/** A ticket's own conversation and channel: the context of its form values and activity. */
const ticketContext = async (ticketId: string | null | undefined, workspaceId: string): Promise<DlpContext> => {
  const ticket = ticketId ? await db.ticket.findFirst({ where: { id: ticketId, workspaceId }, select: { conversationId: true, channelId: true, boardId: true } }) : null;
  return contextOf(ticket?.conversationId, ticket?.channelId, workspaceId, ticket?.boardId);
};

const single = (stored: string | null): Pick<DlpEntitySnapshot, 'parts' | 'storedHash' | 'bytes'> => {
  const text = stored ?? '';
  return { parts: text === '' ? [] : [{ key: null, text }], storedHash: stateHash(text), bytes: Buffer.byteLength(text, 'utf8') };
};

type ActivityValue = Record<string, unknown>;
const isObject = (value: unknown): value is ActivityValue => !!value && typeof value === 'object' && !Array.isArray(value);

/** The scanned strings of a ticket activity's `value` JSON; the hash is over the whole JSON as stored. */
const activityParts = (value: unknown): Pick<DlpEntitySnapshot, 'parts' | 'storedHash' | 'bytes'> => {
  const json = JSON.stringify(value ?? null);
  const parts: DlpTextPart[] = [];
  if (isObject(value)) {
    for (const key of DLP_ACTIVITY_VALUE_KEYS) {
      const text = value[key];
      if (typeof text === 'string' && text !== '') {
        parts.push({ key, text });
      }
    }
  }
  return { parts, storedHash: stateHash(json), bytes: Buffer.byteLength(json, 'utf8') };
};

/** The ticket a form value belongs to: the ticket itself, or a sub-ticket's parent. */
async function formValueTicketId(entityType: string, entityId: string, workspaceId: string): Promise<string | null> {
  if (entityType === 'TICKET') {
    return entityId;
  }
  if (entityType === 'SUB_TICKET') {
    const mapping = await db.ticketSubTicketMapping.findFirst({ where: { subTicketId: entityId, workspaceId }, select: { ticketId: true } });
    return mapping?.ticketId ?? null;
  }
  return null;
}

async function formFieldName(fieldId: string, workspaceId: string): Promise<string | undefined> {
  const field = await db.formFields.findFirst({
    where: { id: fieldId, workspaceId },
    select: { fieldName: true, globalField: { select: { fieldName: true } } },
  });
  const name = field?.globalField?.fieldName ?? field?.fieldName;
  if (name) {
    return name;
  }
  const global = await db.globalField.findFirst({ where: { id: fieldId, workspaceId }, select: { fieldName: true } });
  return global?.fieldName ?? undefined;
}

async function readSnapshot(ref: EntityRef): Promise<DlpEntitySnapshot | null> {
  const { entityId: id, workspaceId } = ref;
  switch (ref.entityType) {
    case 'message': {
      const row = await db.message.findFirst({
        where: { messageId: id, workspaceId },
        select: { content: true, senderId: true, msgType: true, conversationId: true },
      });
      if (!row) {
        return null;
      }
      const conversation = await db.conversation.findFirst({
        where: { conversationId: row.conversationId, workspaceId },
        select: { channelId: true },
      });
      // System and external senders are stored as 'user', 'system' or a display name.
      const sender =
        row.msgType === 'USER' ? await db.user.findFirst({ where: { id: row.senderId, workspaceId }, select: { id: true } }) : null;
      return {
        ...single(storedText(row.content)),
        context: contextOf(row.conversationId, conversation?.channelId, workspaceId),
        author: sender ? { authorType: 'USER', authorRef: sender.id } : { authorType: 'SYSTEM', authorRef: null },
        conversationId: row.conversationId,
      };
    }
    case 'ticket':
    case 'ticket_title': {
      const row = await db.ticket.findFirst({
        where: { id, workspaceId },
        select: { title: true, description: true, channelId: true, boardId: true, updatedBy: true, conversationId: true },
      });
      if (!row) {
        return null;
      }
      return {
        ...single(storedText(ref.entityType === 'ticket' ? row.description : row.title)),
        context: contextOf(row.conversationId, row.channelId, workspaceId, row.boardId),
        author: { authorType: 'USER', authorRef: row.updatedBy },
        ticketId: id,
        conversationId: row.conversationId,
      };
    }
    case 'email':
    case 'email_subject': {
      const row = await db.email.findFirst({
        where: { id, workspaceId },
        select: { body: true, subject: true, channelId: true, sentByUserId: true, from: true, conversationId: true },
      });
      if (!row) {
        return null;
      }
      return {
        ...single(storedText(ref.entityType === 'email' ? row.body : row.subject)),
        context: contextOf(row.conversationId, row.channelId, workspaceId),
        // For an external sender only a keyed fingerprint of the address is sent, never the address.
        author: row.sentByUserId
          ? { authorType: 'USER', authorRef: row.sentByUserId }
          : { authorType: 'EXTERNAL', authorRef: row.from ? `fp${formEntityValueTextHash(row.from)}` : null },
        conversationId: row.conversationId,
      };
    }
    case 'form_value': {
      const row = await readFormEntityValueText(db, id);
      if (!row || row.workspaceId !== workspaceId) {
        return null;
      }
      if (!(DLP_FORM_VALUE_ENTITY_TYPES as readonly string[]).includes(row.entityType)) {
        return null; // release entities: not customer data
      }
      const ticketId = await formValueTicketId(row.entityType, row.entityId, workspaceId);
      const contextText = await formFieldName(row.fieldId, workspaceId);
      const context = row.entityType === 'CHANNEL' ? contextOf(null, row.entityId, workspaceId) : await ticketContext(ticketId, workspaceId);
      return {
        ...single(storedText(row.textValue)),
        context,
        author: { authorType: 'UNKNOWN', authorRef: null },
        ...(contextText && { contextText }),
        ...(ticketId && { ticketId }),
      };
    }
    case 'ticket_activity': {
      const row = await db.ticketActivity.findFirst({
        where: { id, workspaceId },
        select: { activityType: true, value: true, ticketId: true, updatedBy: true },
      });
      if (!row || !(DLP_ACTIVITY_TYPES as readonly string[]).includes(row.activityType)) {
        return null;
      }
      const context = await ticketContext(row.ticketId, workspaceId);
      return {
        ...activityParts(row.value),
        context,
        author: { authorType: 'USER', authorRef: row.updatedBy },
        ticketId: row.ticketId,
      };
    }
  }
}

/**
 * The stored text of one scanned column, exactly as it sits in the database (storage ciphertext
 * in an encrypted workspace), with the origin scope and author the DLP service stores with each
 * new value. Null when the row is gone or is not a row DLP scans.
 */
export function readDlpEntity(ref: EntityRef): Promise<DlpEntitySnapshot | null> {
  return asService(
    [DLP_REGISTRY[ref.entityType].model, 'Conversation', 'Ticket', 'User', 'FormFields', 'GlobalField', 'TicketSubTicketMapping'],
    'dlp worker: read one stored column to scan it for PII; a background job has no request context',
    ACTOR,
    ref.workspaceId,
    () => readSnapshot(ref),
  );
}

/** Row lock (`FOR UPDATE`) for the compare-and-swap; returns 1 (locked) or 0 (no such row). */
async function lockRow(tx: DbTx, entityType: DlpEntityType, id: string): Promise<0 | 1> {
  const lockWhy = 'dlp worker: FOR UPDATE row lock so the tokenized write-back cannot overwrite a concurrent edit; returns 0/1 only';
  switch (entityType) {
    case 'ticket':
    case 'ticket_title':
      return lockTicketRow(tx, id);
    case 'message': {
      const rows = await rawQuery(['Message'], lockWhy, () => tx.$queryRaw<Array<{ locked: number }>>`SELECT 1 AS "locked" FROM "messages" WHERE "messageId" = ${id} FOR UPDATE`);
      return rows.length > 0 ? 1 : 0;
    }
    case 'email':
    case 'email_subject': {
      const rows = await rawQuery(['Email'], lockWhy, () => tx.$queryRaw<Array<{ locked: number }>>`SELECT 1 AS "locked" FROM "emails" WHERE "id" = ${id} FOR UPDATE`);
      return rows.length > 0 ? 1 : 0;
    }
    case 'form_value': {
      const rows = await rawQuery(['FormEntityValues'], lockWhy, () => tx.$queryRaw<Array<{ locked: number }>>`SELECT 1 AS "locked" FROM "form_entity_values" WHERE "id" = ${id} FOR UPDATE`);
      return rows.length > 0 ? 1 : 0;
    }
    case 'ticket_activity': {
      const rows = await rawQuery(['TicketActivity'], lockWhy, () => tx.$queryRaw<Array<{ locked: number }>>`SELECT 1 AS "locked" FROM "ticket_activities" WHERE "id" = ${id} FOR UPDATE`);
      return rows.length > 0 ? 1 : 0;
    }
  }
}

const WRITE_TABLES: Record<DlpEntityType, Prisma.ModelName[]> = {
  message: ['Message'],
  ticket: ['Ticket', 'TicketDescription'],
  ticket_title: ['Ticket'],
  email: ['Email'],
  email_subject: ['Email'],
  form_value: ['FormEntityValues'],
  ticket_activity: ['TicketActivity'],
};

/**
 * Compare-and-swap write-back: writes the tokenized text only if the stored value is still the
 * one that was scanned (`storedHash`). One transaction, with the row locked. Returns false when
 * the row is gone or was edited meanwhile; the edit's own job scans the new text.
 *
 * It changes nothing but the scanned column: not `edited`, not `updatedBy`, not `updatedAt`, and
 * it writes no activity row, so no automation or "edited" notification fires.
 * `fingerprint` (form values only): the textHash to store with the text; undefined leaves it.
 */
export function writeBackDlpEntityIfUnchanged(
  ref: EntityRef,
  storedHash: string,
  next: DlpTextPart[],
  fingerprint?: string,
): Promise<boolean> {
  const { entityId: id, workspaceId, entityType } = ref;
  const whole = next.find(part => part.key === null)?.text;
  return asService(WRITE_TABLES[entityType], 'dlp worker: tokenized write-back', ACTOR, workspaceId, async () =>
    await transaction(WRITE_TABLES[entityType], 'dlp worker: tokenized write-back', db, async tx => {
      if ((await lockRow(tx, entityType, id)) === 0) {
        return false;
      }
      switch (entityType) {
        case 'message': {
          const current = await tx.message.findFirst({ where: { messageId: id, workspaceId }, select: { content: true } });
          if (!current || whole === undefined || stateHash(storedText(current.content) ?? '') !== storedHash) {
            return false;
          }
          await tx.message.update({ where: { messageId: id }, data: { content: whole } });
          return true;
        }
        case 'ticket': {
          const current = await tx.ticket.findFirst({ where: { id, workspaceId }, select: { description: true, updatedAt: true } });
          if (!current || whole === undefined || stateHash(storedText(current.description) ?? '') !== storedHash) {
            return false;
          }
          await tx.ticket.update({ where: { id }, data: { description: whole, updatedAt: current.updatedAt } });
          // The description is kept in two tables; both get the same tokenized value.
          await tx.ticketDescription.updateMany({ where: { ticketId: id, workspaceId }, data: { description: whole } });
          return true;
        }
        case 'ticket_title': {
          const current = await tx.ticket.findFirst({ where: { id, workspaceId }, select: { title: true, updatedAt: true } });
          if (!current || whole === undefined || stateHash(storedText(current.title) ?? '') !== storedHash) {
            return false;
          }
          await tx.ticket.update({ where: { id }, data: { title: whole, updatedAt: current.updatedAt } });
          return true;
        }
        case 'email':
        case 'email_subject': {
          const column = entityType === 'email' ? 'body' : 'subject';
          const current = await tx.email.findFirst({ where: { id, workspaceId }, select: { body: true, subject: true, updatedAt: true } });
          if (!current || whole === undefined || stateHash(storedText(current[column]) ?? '') !== storedHash) {
            return false;
          }
          await tx.email.update({ where: { id }, data: { [column]: whole, updatedAt: current.updatedAt } });
          return true;
        }
        case 'form_value': {
          const current = await readFormEntityValueText(tx, id);
          if (!current || current.workspaceId !== workspaceId || whole === undefined || stateHash(storedText(current.textValue) ?? '') !== storedHash) {
            return false;
          }
          await writeTokenizedText(tx, id, whole, fingerprint, current.updatedAt);
          return true;
        }
        case 'ticket_activity': {
          const current = await tx.ticketActivity.findFirst({ where: { id, workspaceId }, select: { value: true } });
          if (!current || !isObject(current.value) || stateHash(JSON.stringify(current.value)) !== storedHash) {
            return false;
          }
          const value: ActivityValue = { ...current.value };
          for (const part of next) {
            if (part.key !== null && typeof value[part.key] === 'string') {
              value[part.key] = part.text;
            }
          }
          await tx.ticketActivity.update({ where: { id }, data: { value: value as Prisma.InputJsonObject } });
          return true;
        }
      }
    }),
  );
}

// ── dlp_field_state ─────────────────────────────────────────────────────────────────────────

export interface DlpFieldStateRow {
  status: string;
  contentHash: string | null;
  hasTokens: boolean;
  tokenCount: number;
  attempts: number;
  nextRetryAt: Date | null;
  scannedAt: Date | null;
}

const stateKey = (ref: EntityRef) => ({
  entityType_entityId_column: { entityType: ref.entityType, entityId: ref.entityId, column: DLP_REGISTRY[ref.entityType].column },
});

export function getDlpFieldState(ref: EntityRef): Promise<DlpFieldStateRow | null> {
  // `async` + `await`: a Prisma query runs when awaited, and it must run inside the scope.
  return asService(['DlpFieldState'], 'dlp worker: read the scan state of one column', ACTOR, ref.workspaceId, async () => {
    return await db.dlpFieldState.findUnique({
      where: stateKey(ref),
      select: { status: true, contentHash: true, hasTokens: true, tokenCount: true, attempts: true, nextRetryAt: true, scannedAt: true },
    });
  });
}

export interface DlpFieldStateChange {
  status: DlpScanStatus;
  mode?: ValueMode;
  contentHash?: string;
  hasTokens?: boolean;
  tokenCount?: number;
  found?: DlpFoundCounts;
  /** The DLP service's rule-set version the column was last scanned with. */
  ruleVersion?: string;
  /** An error code only, never a message that could carry content. Null clears it. */
  lastError?: string | null;
  nextRetryAt?: Date | null;
  /** Count this as one more scan attempt. */
  countAttempt?: boolean;
  /** Resets the attempt counter (a scan finished). */
  resetAttempts?: boolean;
  /** The scan finished now. */
  scanned?: boolean;
}

/** Records where one column's scan stands. `hasTokens` is kept unless the change sets it. */
export function setDlpFieldState(ref: EntityRef, change: DlpFieldStateChange): Promise<void> {
  const data = {
    status: change.status,
    ...(change.mode !== undefined && { mode: change.mode }),
    ...(change.contentHash !== undefined && { contentHash: change.contentHash }),
    ...(change.hasTokens !== undefined && { hasTokens: change.hasTokens }),
    ...(change.tokenCount !== undefined && { tokenCount: change.tokenCount }),
    ...(change.found !== undefined && { found: change.found as unknown as Prisma.InputJsonObject }),
    ...(change.ruleVersion !== undefined && { ruleVersion: change.ruleVersion }),
    ...(change.lastError !== undefined && { lastError: change.lastError }),
    ...(change.nextRetryAt !== undefined && { nextRetryAt: change.nextRetryAt }),
    ...(change.scanned && { scannedAt: new Date() }),
  };
  return asService(['DlpFieldState'], 'dlp worker: record the scan state of one column', ACTOR, ref.workspaceId, async () => {
    await db.dlpFieldState.upsert({
      where: stateKey(ref),
      create: {
        workspaceId: ref.workspaceId,
        entityType: ref.entityType,
        entityId: ref.entityId,
        column: DLP_REGISTRY[ref.entityType].column,
        ...data,
        attempts: change.countAttempt ? 1 : 0,
      },
      update: {
        ...data,
        ...(change.countAttempt && { attempts: { increment: 1 } }),
        ...(change.resetAttempts && { attempts: 0 }),
      },
    });
  });
}

/**
 * Records that a column was written and is waiting for its scan: its state row becomes PENDING
 * (made if there is none). Called right after a write, before its queue job is added (see
 * services/dlp/writeSink.ts), so the row is on record even when the job is lost; the sweeper
 * picks PENDING rows by age.
 */
export function markDlpPending(refs: readonly EntityRef[]): Promise<void> {
  if (refs.length === 0) {
    return Promise.resolve();
  }
  return asService(['DlpFieldState'], 'dlp write hook: a scanned column was written and waits for its scan', ACTOR, refs[0].workspaceId, async () => {
    for (const ref of refs) {
      await db.dlpFieldState.upsert({
        where: stateKey(ref),
        create: { workspaceId: ref.workspaceId, entityType: ref.entityType, entityId: ref.entityId, column: DLP_REGISTRY[ref.entityType].column, status: DlpScanStatus.PENDING },
        update: { status: DlpScanStatus.PENDING, lastError: null, nextRetryAt: null },
      });
    }
  });
}

/** The row is gone: its scan state goes too, so the sweeper does not keep picking it. */
export function deleteDlpFieldState(ref: EntityRef): Promise<void> {
  return asService(['DlpFieldState'], 'dlp worker: the scanned row no longer exists', ACTOR, ref.workspaceId, async () => {
    await db.dlpFieldState.deleteMany({ where: { workspaceId: ref.workspaceId, entityType: ref.entityType, entityId: ref.entityId, column: DLP_REGISTRY[ref.entityType].column } });
  });
}

// ── sweeper picks ───────────────────────────────────────────────────────────────────────────

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** The sweeper skips rows younger than this, so it does not race the live enqueue. */
const SWEEP_MIN_AGE_MS = 2 * MINUTE;
const SWEEP_WINDOW_MS = 24 * HOUR;
const STUCK_AFTER_MS = 10 * MINUTE;
const SWEEP_LIMIT = 500;
const SWEEP_PAGE = 1000;
const SWEEP_MAX_PAGES = 10;

type Candidate = { id: string; createdAt: Date };

/** Ids and creation times only, never content. Keyset order: (createdAt, id), ascending or (newestFirst) descending. */
async function recentRows(
  entityType: DlpEntityType,
  workspaceId: string,
  from: Date,
  to: Date,
  after: Candidate | null,
  take: number,
  newestFirst = false,
): Promise<Candidate[]> {
  const window = { gt: from, lt: to };
  const order = newestFirst ? ('desc' as const) : ('asc' as const);
  const keyset = <F extends string, I extends string>(dateField: F, idField: I) => {
    if (!after) {
      return { [dateField]: window };
    }
    return newestFirst
      ? { OR: [{ [dateField]: { lt: after.createdAt, gt: from } }, { [dateField]: after.createdAt, [idField]: { lt: after.id } }] }
      : { OR: [{ [dateField]: { gt: after.createdAt, lt: to } }, { [dateField]: after.createdAt, [idField]: { gt: after.id } }] };
  };
  switch (entityType) {
    case 'message': {
      const rows = await db.message.findMany({
        where: { workspaceId, isDeleted: false, ...keyset('createdAt', 'messageId') },
        orderBy: [{ createdAt: order }, { messageId: order }],
        take,
        select: { messageId: true, createdAt: true },
      });
      return rows.map(r => ({ id: r.messageId, createdAt: r.createdAt }));
    }
    case 'ticket':
    case 'ticket_title':
      return db.ticket.findMany({
        where: { workspaceId, ...keyset('createdAt', 'id') },
        orderBy: [{ createdAt: order }, { id: order }],
        take,
        select: { id: true, createdAt: true },
      });
    case 'email':
    case 'email_subject':
      return db.email.findMany({
        where: { workspaceId, ...keyset('createdAt', 'id') },
        orderBy: [{ createdAt: order }, { id: order }],
        take,
        select: { id: true, createdAt: true },
      });
    case 'form_value':
      return listTextValueRowsByCreatedAt(db, { workspaceId, entityTypes: DLP_FORM_VALUE_ENTITY_TYPES, from, to, after, take, newestFirst });
    case 'ticket_activity': {
      const rows = await db.ticketActivity.findMany({
        where: { workspaceId, activityType: { in: [...DLP_ACTIVITY_TYPES] }, ...keyset('timestamp', 'id') },
        orderBy: [{ timestamp: order }, { id: order }],
        take,
        select: { id: true, timestamp: true },
      });
      return rows.map(r => ({ id: r.id, createdAt: r.timestamp }));
    }
  }
}

async function withoutState(entityType: DlpEntityType, workspaceId: string, ids: string[]): Promise<Set<string>> {
  const have = await db.dlpFieldState.findMany({
    where: { workspaceId, entityType, column: DLP_REGISTRY[entityType].column, entityId: { in: ids } },
    select: { entityId: true },
  });
  const seen = new Set(have.map(row => row.entityId));
  return new Set(ids.filter(id => !seen.has(id)));
}

export interface DlpRowPage {
  /** Row ids to enqueue. */
  ids: string[];
  /** Where the next page starts; null when the range is exhausted. */
  cursor: { createdAt: string; id: string } | null;
}

/**
 * One page of rows of a registry table in a creation-time range, oldest first (or, with
 * `newestFirst`, newest first), that have no scan
 * state (or, with `rescanBefore`, were last scanned before that time). Used by the sweeper (rows a
 * create path did not enqueue) and by the backfill script. Returns ids only.
 */
export function listDlpRowsToScan(
  entityType: DlpEntityType,
  workspaceId: string,
  range: { from: Date; to: Date; after?: { createdAt: string; id: string } | null; pageSize?: number; rescanBefore?: Date; newestFirst?: boolean },
): Promise<DlpRowPage> {
  return asService(
    [DLP_REGISTRY[entityType].model, 'DlpFieldState'],
    'dlp sweeper / backfill: list row ids that have not been scanned; ids only, no content',
    ACTOR,
    workspaceId,
    async () => {
      const after = range.after ? { id: range.after.id, createdAt: new Date(range.after.createdAt) } : null;
      const rows = await recentRows(entityType, workspaceId, range.from, range.to, after, range.pageSize ?? SWEEP_PAGE, range.newestFirst);
      if (rows.length === 0) {
        return { ids: [], cursor: null };
      }
      const ids = rows.map(row => row.id);
      const pick = await withoutState(entityType, workspaceId, ids);
      if (range.rescanBefore) {
        const stale = await db.dlpFieldState.findMany({
          where: {
            workspaceId,
            entityType,
            column: DLP_REGISTRY[entityType].column,
            entityId: { in: ids },
            status: { in: [DlpScanStatus.CLEAN, DlpScanStatus.TOKENIZED, DlpScanStatus.AUDITED] },
            scannedAt: { lt: range.rescanBefore },
          },
          select: { entityId: true },
        });
        stale.forEach(row => pick.add(row.entityId));
      }
      const last = rows[rows.length - 1];
      return {
        ids: ids.filter(id => pick.has(id)),
        cursor: rows.length < (range.pageSize ?? SWEEP_PAGE) ? null : { createdAt: last.createdAt.toISOString(), id: last.id },
      };
    },
  );
}

/**
 * Sweeper: rows with no scan state, read on from where the last run stopped (dlp_sweep_cursors),
 * oldest first, up to 2 minutes ago. There is no time window and no row ceiling: a run reads a
 * bounded number of pages and saves how far it got, and the next run continues from there, so a
 * busy workspace is caught up over several runs and nothing is skipped. The first run of a
 * workspace starts 24 hours back; older rows are the backfill's.
 *
 * With the write hooks recording PENDING, the rows found here are those written past the hooks
 * (createMany without ids, raw SQL).
 */
export async function listUnscannedDlpRows(entityType: DlpEntityType, workspaceId: string, now = new Date()): Promise<string[]> {
  const to = new Date(now.getTime() - SWEEP_MIN_AGE_MS);
  const saved = await asService(['DlpSweepCursor'], 'dlp sweeper: where the last run stopped', ACTOR, workspaceId, async () => {
    return await db.dlpSweepCursor.findUnique({ where: { workspaceId_entityType: { workspaceId, entityType } }, select: { verifiedUpTo: true, afterId: true } });
  });
  const from = saved?.verifiedUpTo ?? new Date(now.getTime() - SWEEP_WINDOW_MS);
  if (from >= to) {
    return [];
  }
  const found: string[] = [];
  let after: DlpRowPage['cursor'] = saved?.afterId ? { createdAt: saved.verifiedUpTo.toISOString(), id: saved.afterId } : null;
  // `from` is exclusive in the pager: step back a millisecond so a row created exactly at the saved time is read.
  const range = { from: new Date(from.getTime() - 1), to };
  let reached: { verifiedUpTo: Date; afterId: string | null } = { verifiedUpTo: from, afterId: saved?.afterId ?? null };
  for (let page = 0; page < SWEEP_MAX_PAGES; page++) {
    const result: DlpRowPage = await listDlpRowsToScan(entityType, workspaceId, { ...range, after });
    found.push(...result.ids);
    after = result.cursor;
    if (!after) {
      reached = { verifiedUpTo: to, afterId: null };
      break;
    }
    reached = { verifiedUpTo: new Date(after.createdAt), afterId: after.id };
  }
  await asService(['DlpSweepCursor'], 'dlp sweeper: save how far this run got', ACTOR, workspaceId, async () => {
    await db.dlpSweepCursor.upsert({
      where: { workspaceId_entityType: { workspaceId, entityType } },
      create: { workspaceId, entityType, ...reached },
      update: reached,
    });
  });
  return found;
}

/** How far behind the sweeper's check for unscanned rows is, in seconds: the oldest cursor of the workspace. 0 before its first run. */
export function dlpSweepLagSeconds(workspaceId: string, now = new Date()): Promise<number> {
  return asService(['DlpSweepCursor'], 'dlp status: how far behind the sweeper is', ACTOR, workspaceId, async () => {
    const oldest = await db.dlpSweepCursor.findFirst({ where: { workspaceId }, orderBy: { verifiedUpTo: 'asc' }, select: { verifiedUpTo: true } });
    return oldest ? Math.max(0, Math.floor((now.getTime() - oldest.verifiedUpTo.getTime()) / 1000)) : 0;
  });
}

export interface DlpStateRef {
  entityType: DlpEntityType;
  entityId: string;
  attempts: number;
}

/**
 * Sweeper: state rows to retry, oldest first. Failed rows whose retry time has come; PENDING rows
 * older than 2 minutes (the write hook recorded them and their job did not run: lost, or never
 * added); and rows stuck in SCANNING for more than 10 minutes (the worker died). No time window:
 * a PENDING row is picked however old it is.
 */
export function listDlpStatesToRetry(workspaceId: string, now = new Date()): Promise<{ failed: DlpStateRef[]; stuck: DlpStateRef[] }> {
  return asService(['DlpFieldState'], 'dlp sweeper: list failed and stuck scan states', ACTOR, workspaceId, async () => {
    const select = { entityType: true, entityId: true, attempts: true } as const;
    const [failed, stuck] = await Promise.all([
      db.dlpFieldState.findMany({ where: { workspaceId, status: DlpScanStatus.FAILED, nextRetryAt: { lte: now } }, orderBy: { nextRetryAt: 'asc' }, take: SWEEP_LIMIT, select }),
      db.dlpFieldState.findMany({
        where: {
          workspaceId,
          OR: [
            { status: DlpScanStatus.PENDING, updatedAt: { lt: new Date(now.getTime() - SWEEP_MIN_AGE_MS) } },
            { status: DlpScanStatus.SCANNING, updatedAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) } },
          ],
        },
        orderBy: { updatedAt: 'asc' },
        take: SWEEP_LIMIT,
        select,
      }),
    ]);
    return { failed: failed as DlpStateRef[], stuck: stuck as DlpStateRef[] };
  });
}

/**
 * Sweeper: scanned rows that were edited after their last scan through a path that did not
 * enqueue. Tables with `updatedAt` (tickets, emails, form values) compare it with scannedAt;
 * messages have none, so recently created messages marked `edited` are returned when
 * `includeMessages` is set (once an hour) and the worker's unchanged check drops the rest.
 */
export function listDlpMissedEdits(workspaceId: string, includeMessages: boolean, now = new Date()): Promise<Array<{ entityType: DlpEntityType; entityId: string }>> {
  return asService(
    ['DlpFieldState', 'Ticket', 'Email', 'FormEntityValues', 'Message'],
    'dlp sweeper: find scanned rows edited after their last scan; ids only',
    ACTOR,
    workspaceId,
    async () => {
      const since = new Date(now.getTime() - SWEEP_WINDOW_MS);
      const out: Array<{ entityType: DlpEntityType; entityId: string }> = [];
      const scanned = { in: [DlpScanStatus.CLEAN, DlpScanStatus.TOKENIZED] };
      const states = (entityTypes: DlpEntityType[], ids: string[]) =>
        db.dlpFieldState.findMany({
          where: { workspaceId, entityType: { in: entityTypes }, entityId: { in: ids }, status: scanned },
          select: { entityType: true, entityId: true, scannedAt: true },
        });
      const check = async (entityTypes: DlpEntityType[], rows: Array<{ id: string; updatedAt: Date }>) => {
        if (rows.length === 0) {
          return;
        }
        const edited = new Map(rows.map(row => [row.id, row.updatedAt]));
        for (const state of await states(entityTypes, [...edited.keys()])) {
          const updatedAt = edited.get(state.entityId);
          if (updatedAt && state.scannedAt && updatedAt > state.scannedAt) {
            out.push({ entityType: state.entityType as DlpEntityType, entityId: state.entityId });
          }
        }
      };
      const recent = { workspaceId, updatedAt: { gt: since } };
      const order = { orderBy: { updatedAt: 'desc' as const }, take: SWEEP_PAGE, select: { id: true, updatedAt: true } };
      await check(['ticket', 'ticket_title'], await db.ticket.findMany({ where: recent, ...order }));
      await check(['email', 'email_subject'], await db.email.findMany({ where: recent, ...order }));
      await check(
        ['form_value'],
        await listTextValueRowsUpdatedSince(db, { workspaceId, entityTypes: DLP_FORM_VALUE_ENTITY_TYPES, since, take: SWEEP_PAGE }),
      );
      if (includeMessages) {
        const messages = await db.message.findMany({
          where: { workspaceId, edited: true, isDeleted: false, createdAt: { gt: since } },
          orderBy: { createdAt: 'desc' },
          take: SWEEP_PAGE,
          select: { messageId: true },
        });
        if (messages.length > 0) {
          const scannedMessages = await states(['message'], messages.map(m => m.messageId));
          out.push(...scannedMessages.map(state => ({ entityType: 'message' as const, entityId: state.entityId })));
        }
      }
      return out;
    },
  );
}

/** Counts per status and the age of the oldest waiting row, for GET /dlp/status and alerts. */
export function dlpStatusCounts(workspaceId: string, now = new Date()): Promise<{ counts: Record<string, number>; oldestPendingSeconds: number }> {
  return asService(['DlpFieldState'], 'dlp status: counts per scan status for the workspace', ACTOR, workspaceId, async () => {
    const [groups, oldest] = await Promise.all([
      db.dlpFieldState.groupBy({ by: ['status'], where: { workspaceId }, _count: { _all: true } }),
      db.dlpFieldState.findFirst({
        where: { workspaceId, status: { in: [DlpScanStatus.PENDING, DlpScanStatus.SCANNING] } },
        orderBy: { updatedAt: 'asc' },
        select: { updatedAt: true },
      }),
    ]);
    const counts: Record<string, number> = Object.fromEntries(Object.values(DlpScanStatus).map(status => [status, 0]));
    for (const group of groups) {
      counts[group.status] = group._count._all;
    }
    return { counts, oldestPendingSeconds: oldest ? Math.max(0, Math.floor((now.getTime() - oldest.updatedAt.getTime()) / 1000)) : 0 };
  });
}

/** Rows per entity type and scan status, for the backfill script's final report. Counts only. */
export function dlpStatusCountsByEntity(workspaceId: string): Promise<Array<{ entityType: string; status: string; count: number }>> {
  return asService(['DlpFieldState'], 'dlp backfill: counts per entity type and scan status', ACTOR, workspaceId, async () => {
    const groups = await db.dlpFieldState.groupBy({ by: ['entityType', 'status'], where: { workspaceId }, _count: { _all: true } });
    return groups.map(group => ({ entityType: group.entityType, status: group.status, count: group._count._all }));
  });
}

/** Workspace ids, for the sweeper; it then keeps those whose dlp.mode is not off. */
export async function listDlpWorkspaceIds(): Promise<string[]> {
  const rows = await asSystem(['Workspace'], 'dlp sweeper: list workspaces; Workspace has no workspaceId to scope by', async () => {
    return await db.workspace.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
  });
  return rows.map(row => row.id);
}

// ── copies of tokenized text ────────────────────────────────────────────────────────────────

/** The emails of a ticket's conversation: their search documents carry the ticket's form values. Ids only. */
export function listDlpTicketEmailIds(ticketId: string, workspaceId: string): Promise<string[]> {
  return asService(['Ticket', 'Email'], 'dlp worker: list the email ids of a ticket, to re-feed their search documents', ACTOR, workspaceId, async () => {
    const ticket = await db.ticket.findFirst({ where: { id: ticketId, workspaceId }, select: { conversationId: true } });
    if (!ticket?.conversationId) {
      return [];
    }
    const emails = await db.email.findMany({ where: { conversationId: ticket.conversationId, workspaceId }, select: { id: true } });
    return emails.map(email => email.id);
  });
}

/**
 * After a ticket's title or description was tokenized: rebuild the copies of that text kept on
 * conversations (`ticket_md`, and for a title the parents' `sub_tickets_md`). A direct write
 * triggers none of the usual side effects, so the worker asks for them here.
 * (A message's copies, `initial_message_md` and `parent_message_md`, are rebuilt by the
 * message metadata middleware on the write itself.)
 */
export function refreshDlpTicketCopies(ticketId: string, workspaceId: string, titleChanged: boolean): Promise<void> {
  return asService(
    ['Ticket', 'Conversation', 'SubTicket', 'TicketSubTicketMapping'],
    'dlp worker: rebuild conversation copies of a tokenized ticket title or description',
    ACTOR,
    workspaceId,
    async () => {
      const ticket = await db.ticket.findFirst({ where: { id: ticketId, workspaceId } });
      if (!ticket) {
        return;
      }
      await syncConversationTicketMdFromPrismaTicket(db, ticket);
      if (!titleChanged) {
        return;
      }
      const asSubTicket = await db.subTicket.findMany({ where: { mappedTicketId: ticketId, workspaceId }, select: { id: true } });
      if (asSubTicket.length === 0) {
        return;
      }
      const parents = await db.ticketSubTicketMapping.findMany({
        where: { subTicketId: { in: asSubTicket.map(row => row.id) }, workspaceId },
        select: { ticketId: true },
      });
      for (const parentId of new Set(parents.map(row => row.ticketId))) {
        await syncConversationSubTicketsMd(db, parentId);
      }
    },
  );
}

// ── reveal grants ───────────────────────────────────────────────────────────────────────────

/**
 * Whether a user group holds an active reveal grant. Read by the user-group ACL: only a
 * user-groups admin may change the members of such a group.
 */
export function userGroupHoldsRevealGrant(userGroupId: string, workspaceId: string, now = new Date()): Promise<boolean> {
  return asService(['PiiRevealGrant'], 'user-group ACL: does the group hold an active reveal grant', ACTOR, workspaceId, async () => {
    const grant = await db.piiRevealGrant.findFirst({
      where: { workspaceId, userGroupId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { id: true },
    });
    return grant !== null;
  });
}

/** Hourly: revokes the active grants whose end date has passed (reason EXPIRED). */
export function expireDlpGrants(workspaceId: string, now = new Date()): Promise<number> {
  return asService(['PiiRevealGrant'], 'dlp sweeper: revoke reveal grants past their end date', ACTOR, workspaceId, async () => {
    const { count } = await db.piiRevealGrant.updateMany({
      where: { workspaceId, revokedAt: null, expiresAt: { lte: now } },
      data: revokedNow('system', 'EXPIRED', now),
    });
    return count;
  });
}

/**
 * Hourly: cancels the access requests left pending for ACCESS_REQUEST_EXPIRY_DAYS (note EXPIRED)
 * and frees their `pendingKey`, so the person can ask again.
 */
export function expireDlpAccessRequests(workspaceId: string, now = new Date()): Promise<number> {
  return asService(['PiiAccessRequest'], 'dlp sweeper: cancel access requests left pending too long', ACTOR, workspaceId, async () => {
    const before = new Date(now.getTime() - ACCESS_REQUEST_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
    const { count } = await db.piiAccessRequest.updateMany({
      where: { workspaceId, status: 'PENDING', createdAt: { lt: before } },
      data: { status: 'CANCELLED', decidedBy: 'system', decidedAt: now, decisionNote: 'EXPIRED', pendingKey: null },
    });
    return count;
  });
}

/**
 * Sweeper safety net: revokes the active grants tied to a channel (CHANNEL and CONVERSATION
 * grants) of users who can no longer open that channel: the channel is gone, or it is private or
 * a DM and the user is not a participant. Catches a channel removal whose own revoke was lost.
 * A grant in a public channel is left: the user can still open the channel.
 */
export function revokeDlpGrantsOfRemovedChannelMembers(workspaceId: string): Promise<number> {
  return asService(['PiiRevealGrant', 'Channel', 'ChannelParticipant'], 'dlp sweeper: revoke reveal grants of users removed from the channel', ACTOR, workspaceId, async () => {
    const grants = await db.piiRevealGrant.findMany({
      where: { workspaceId, revokedAt: null, userId: { not: null }, channelId: { not: null } },
      select: { id: true, userId: true, channelId: true },
    });
    if (grants.length === 0) {
      return 0;
    }
    const channelIds = [...new Set(grants.map(grant => grant.channelId as string))];
    const userIds = [...new Set(grants.map(grant => grant.userId as string))];
    const [channels, participants] = await Promise.all([
      db.channel.findMany({ where: { workspaceId, id: { in: channelIds } }, select: { id: true, visibility: true, scopeType: true } }),
      db.channelParticipant.findMany({ where: { workspaceId, channelId: { in: channelIds }, userId: { in: userIds } }, select: { channelId: true, userId: true } }),
    ]);
    const open = new Set(channels.filter(channel => channel.visibility === 'PUBLIC' && channel.scopeType !== 'DM' && channel.scopeType !== 'GROUP_DM').map(channel => channel.id));
    const member = new Set(participants.map(row => `${row.channelId}:${row.userId}`));
    const lost = grants.filter(grant => !open.has(grant.channelId as string) && !member.has(`${grant.channelId}:${grant.userId}`)).map(grant => grant.id);
    if (lost.length === 0) {
      return 0;
    }
    const { count } = await db.piiRevealGrant.updateMany({
      where: { workspaceId, revokedAt: null, id: { in: lost } },
      data: revokedNow('system', 'REMOVED_FROM_CHANNEL'),
    });
    return count;
  });
}

/**
 * Sweeper safety net: revokes the active reveal grants of users who may no longer reveal at all:
 * deactivated, left, or of a role that never reveals. Catches a removal or role-change path that
 * does not call revokeGrantsOnRemoval.
 */
export function revokeDlpGrantsOfInactiveUsers(workspaceId: string): Promise<number> {
  return asService(['PiiRevealGrant', 'User'], 'dlp sweeper: revoke reveal grants of users who are no longer active', ACTOR, workspaceId, async () => {
    const grants = await db.piiRevealGrant.findMany({
      where: { workspaceId, revokedAt: null, userId: { not: null } },
      select: { userId: true },
      distinct: ['userId'],
    });
    const userIds = grants.map(grant => grant.userId).filter((id): id is string => id !== null);
    if (userIds.length === 0) {
      return 0;
    }
    // The same rule as step 0 of the reveal rules (mayRevealAtAll): active, not left, and not a role that never reveals.
    const active = await db.user.findMany({
      where: { workspaceId, id: { in: userIds }, status: 'ACTIVE', leftAt: null, role: { notIn: [...NEVER_REVEAL_ROLES] as never[] } },
      select: { id: true },
    });
    const activeIds = new Set(active.map(user => user.id));
    const gone = userIds.filter(id => !activeIds.has(id));
    if (gone.length === 0) {
      return 0;
    }
    const { count } = await db.piiRevealGrant.updateMany({
      where: { workspaceId, revokedAt: null, userId: { in: gone } },
      data: revokedNow('system', 'REMOVED_FROM_WORKSPACE'),
    });
    return count;
  });
}
