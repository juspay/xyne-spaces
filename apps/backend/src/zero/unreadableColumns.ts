import type { ColumnKind, ColumnValue, Schema, UnreadableKind } from '@xyne/shared';

type Tables = Schema['tables'];
type ColumnOf<T extends keyof Tables> = Extract<keyof Tables[T]['columns'], string>;

/**
 * Per Zero table, the columns a mutator defined with defineContractMutator reads as
 * `Unreadable`, each with the kind of value it holds: it can carry them, it cannot read them.
 * A table or column name that is not in the Zero schema, or a kind that is not the column's
 * (`json` for a `json<Shape>()` column, `string` for a `string()` one), is a compile error here,
 * and so is a `json()` column that does not declare its shape.
 * Every other column passes through.
 */
export const UNREADABLE_COLUMNS = {
  canvas_comment_threads: { anchorText: 'string' },
  canvas_comments: { body: 'string' },
  canvases: { title: 'string' },
  channel_user_status: { customRecapPrompt: 'string' },
  channels: { callSummaryPrompt: 'string' },
  coes: { action: 'string' },
  collections: { description: 'string' },
  conversations: { initial_message_md: 'string', parent_message_md: 'string', replies_md: 'string' },
  dashboards: { description: 'string' },
  delayed_messages: { content: 'string' },
  draft_messages: { content: 'string' },
  email_drafts: { subject: 'string', draftContent: 'string' },
  email_channel_preferences: { classificationPrompt: 'string', priorityClassificationPrompt: 'string' },
  email_signatures: { content: 'string' },
  form_entity_values: { textValue: 'string' },
  impacts: { impact: 'string' },
  links: { description: 'string' },
  message_artifacts: { messagePreview: 'string' },
  message_attachments: { originalFilename: 'string' },
  messages: { content: 'string', link_preview_md: 'string' },
  rcas: { title: 'string', summary: 'string', rootCause: 'string' },
  roles: { description: 'string' },
  sdlc_tracks: { description: 'string' },
  sub_tickets: { title: 'string', description: 'string' },
  ticket_descriptions: { description: 'string' },
  tickets: { description: 'string' },
  user_presence: { statusContent: 'string' },
  users: { statusContent: 'string' },
  workspaces: { description: 'string' },
} as const satisfies { readonly [T in keyof Tables]?: { readonly [C in ColumnOf<T>]?: ColumnKind<T, C> } };

type Columns = typeof UNREADABLE_COLUMNS;

/** The unreadable columns of table `T`; `never` for a table with none. */
export type UnreadableColumn<T> = T extends keyof Columns ? Extract<keyof Columns[T], string> : never;

/** The kind of value unreadable column `C` of table `T` holds. */
export type UnreadableColumnKind<T, C> = T extends keyof Columns
  ? C extends keyof Columns[T]
    ? Extract<Columns[T][C], UnreadableKind>
    : never
  : never;

/** The type of value unreadable column `C` of table `T` holds, from the Zero schema. */
export type UnreadableColumnValue<T, C> = T extends keyof Columns & keyof Tables
  ? C extends keyof Columns[T] & keyof Tables[T]['columns']
    ? ColumnValue<T, C>
    : never
  : never;

/** The kind of each unreadable column of a table at runtime; empty for a table with none. */
export function unreadableColumnKinds(table: string): Readonly<Record<string, UnreadableKind>> {
  return (UNREADABLE_COLUMNS as Partial<Record<string, Readonly<Record<string, UnreadableKind>>>>)[table] ?? {};
}

/** The unreadable columns of a table at runtime; empty for a table with none. */
export function unreadableColumnsOf(table: string): readonly string[] {
  return Object.keys(unreadableColumnKinds(table));
}
