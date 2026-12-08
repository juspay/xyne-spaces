import { Prisma } from '@prisma/client';
import type { EncryptedTableConfig } from '@xyne/shared';
import { UNREADABLE_COLUMNS } from '@/zero/unreadableColumns';

type Scalars<M extends Prisma.ModelName> = Prisma.TypeMap['model'][M]['payload']['scalars'];

/** The plain-text columns of model `M` (`String` / `String?`; enums are not plain text). */
export type StringField<M extends Prisma.ModelName> = {
  [K in keyof Scalars<M>]-?: string extends Scalars<M>[K] ? (Scalars<M>[K] extends string | null ? K : never) : never;
}[keyof Scalars<M>] &
  string;

/**
 * Per Prisma model, the columns whose value the backend carries but does not read: the unreadableLayer
 * (unreadableLayer.ts) returns them from `db` as `UnreadableString` and stores the value an
 * `UnreadableString` holds when one is written. Every column not listed is plain text.
 *
 * Any model can be listed, whatever its Postgres schema (public, workflow, non_zero). A model or
 * column name that does not exist, or a column that is not a `String`, is a compile error.
 *
 * Two lists must stay inside this one (sealedColumnsProblems checks both):
 * - UNREADABLE_COLUMNS (zero/unreadableColumns.ts), the Zero mutators' list;
 * - the encryption service's encrypted_field_configs (what it encrypts at rest).
 */
export const SEALED_COLUMNS = {
  Call: ['title', 'aiSummary'],
  Canvas: ['title'],
  CanvasComment: ['body'],
  CanvasCommentThread: ['anchorText'],
  Channel: ['callSummaryPrompt'],
  ChannelUserStatus: ['customRecapPrompt'],
  COE: ['action'],
  Collection: ['description'],
  Conversation: ['initial_message_md', 'parent_message_md', 'replies_md', 'ticket_md'],
  Dashboard: ['description'],
  // Claw's set-meta stores it as workspace-key ciphertext (POST /dashboard/claw/set-meta).
  DynamicDashboard: ['description'],
  // The recap's JSON, built from the summariser's reply by compose (recapSummary).
  Recap: ['summary'],
  // A nudge's title and description (model text). Its `actions` JSON still holds the model's
  // suggestions in plain form: sealed whole once the nudge mutator and engine read it as facts.
  SurfaceNudge: ['title', 'description'],
  DelayedMessage: ['content'],
  DraftMessage: ['content'],
  EmailChannelPreference: ['classificationPrompt', 'priorityClassificationPrompt'],
  EmailDraft: ['subject', 'draftContent'],
  EmailSignature: ['content'],
  Impact: ['impact'],
  Link: ['description'],
  Message: ['content', 'link_preview_md'],
  MessageArtifact: ['messagePreview'],
  MessageAttachment: ['originalFilename'],
  RCA: ['title', 'summary', 'rootCause'],
  Role: ['description'],
  ScheduledMessage: ['title', 'messageContent'],
  SdlcTrack: ['description'],
  SubTicket: ['title', 'description'],
  Ticket: ['description'],
  TicketDescription: ['description'],
  User: ['statusContent'],
  UserPresence: ['statusContent'],
  Workspace: ['description'],
} as const satisfies { readonly [M in Prisma.ModelName]?: readonly StringField<M>[] };

/**
 * Columns sealed on some rows only, by a value of the same row. TicketActivity.value is plain JSON
 * (status, stage, assignee changes, ...) except on DESCRIPTION rows, where it is the whole
 * `{ field, oldValue, newValue }` built by compose and encrypted once (the description is
 * sealed). Read: that row's `value` comes back as an UnreadableString; write: a box is stored as
 * the value it holds.
 */
export const SEALED_ON_ROW = {
  TicketActivity: { column: 'value', when: { activityType: 'DESCRIPTION' } },
} as const satisfies { readonly [M in Prisma.ModelName]?: { column: string; when: Readonly<Record<string, string>> } };

export type SealedModel = keyof typeof SEALED_COLUMNS;
export type SealedColumn<M extends SealedModel> = (typeof SEALED_COLUMNS)[M][number];

const NO_COLUMNS: ReadonlySet<string> = new Set();

/** Built once: model name → its sealed columns. */
const SEALED_BY_MODEL: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(SEALED_COLUMNS).map(([model, columns]) => [model, new Set<string>(columns)]),
);

/** The sealed columns of a Prisma model at runtime; empty for a model with none. */
export function sealedColumnsOf(model: string): ReadonlySet<string> {
  return SEALED_BY_MODEL.get(model) ?? NO_COLUMNS;
}

/** The columns a write of `model` may carry a box in: the sealed ones and the per-row sealed one. */
export function boxableColumnsOf(model: string): ReadonlySet<string> {
  const onRow = (SEALED_ON_ROW as Partial<Record<string, { column: string }>>)[model];
  if (!onRow) return sealedColumnsOf(model);
  return new Set([...sealedColumnsOf(model), onRow.column]);
}

const MODEL_BY_TABLE: ReadonlyMap<string, string> = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [model.dbName ?? model.name, model.name]),
);

/**
 * Where SEALED_COLUMNS misses a column another list says is unreadable: every column of
 * UNREADABLE_COLUMNS (Zero) and of `encryptedFields` (the encryption service's
 * encrypted_field_configs, by table name) must be in it. Empty when they agree.
 */
export function sealedColumnsProblems(encryptedFields: Record<string, Pick<EncryptedTableConfig, 'fields'>> = {}): string[] {
  const problems: string[] = [];
  const check = (source: string, table: string, columns: readonly string[]) => {
    const model = MODEL_BY_TABLE.get(table);
    if (!model) {
      problems.push(`${source}: table ${table} has no Prisma model`);
      return;
    }
    const sealed = sealedColumnsOf(model);
    for (const column of columns) {
      if (!sealed.has(column)) problems.push(`${source}: ${table}.${column} is not in SEALED_COLUMNS.${model}`);
    }
  };
  for (const [table, columns] of Object.entries(UNREADABLE_COLUMNS)) check('UNREADABLE_COLUMNS', table, columns);
  for (const [table, config] of Object.entries(encryptedFields)) check('encrypted_field_configs', table, config.fields);
  return problems;
}
