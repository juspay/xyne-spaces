/* eslint-disable @typescript-eslint/naming-convention -- backend column names */
import {
  MessageType,
  addReactionToData,
  createForwardedMessageXml,
  parseForwardedMessageXml,
  parseInitialMessageMd,
  parseReactionsMd,
  removeReactionFromData,
  serializeInitialMessageMd,
  serializeReactionsMd,
  type InitialMessageSummary,
} from '@xyne/shared';

import { isThreadScope, type Copy, type Raw } from './patchStored';

export const setField = (row: Raw, key: string, value: unknown): Raw => ({ ...row, [key]: value });

/** Applies `fn` to the row's initial_message_md; the row itself when it has none. */
export const withSummary = (
  row: Raw,
  fn: (summary: InitialMessageSummary) => InitialMessageSummary,
): Raw => {
  const md = row['initial_message_md'];
  const summary = typeof md === 'string' ? parseInitialMessageMd(md) : null;
  if (!summary) return row;
  const next = serializeInitialMessageMd(fn(summary));
  return next === null || next === md ? row : setField(row, 'initial_message_md', next);
};

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

const isChatType = (type: unknown): boolean =>
  type === undefined || type === MessageType.USER || type === MessageType.FORWARDED;

const reactionsAfter = (
  md: string | null,
  emoji: string,
  userId: string,
  action: 'add' | 'remove',
): string | null => {
  const data = parseReactionsMd(md);
  return serializeReactionsMd(
    action === 'add'
      ? addReactionToData(data, emoji, userId)
      : removeReactionFromData(data, emoji, userId),
  );
};

/** The `react` mutator's result: the thread message's reactions_md, and the md a channel row embeds. */
export const reactionEdit =
  (emoji: string, userId: string, action: 'add' | 'remove') =>
  ({ scope, data }: Copy): Raw => {
    const row =
      isThreadScope(scope) && isChatType(data['msgType'])
        ? setField(
            data,
            'reactions_md',
            reactionsAfter(str(data['reactions_md']), emoji, userId, action),
          )
        : data;
    return withSummary(row, s => ({
      ...s,
      reactions_md: reactionsAfter(s.reactions_md ?? null, emoji, userId, action),
    }));
  };

const editedContent = (stored: string, forwarded: boolean, content: string): string | null => {
  if (!forwarded) return content === '' ? null : content;
  const parsed = parseForwardedMessageXml(stored);
  return parsed ? createForwardedMessageXml({ ...parsed, optionalText: content || null }) : null;
};

/** The `update` mutator's result; a forwarded message keeps its card and edits the note. */
export const messageEdit =
  (content: string) =>
  ({ scope, data }: Copy): Raw => {
    const thread = isThreadScope(scope);
    const summary = parseInitialMessageMd(str(data['initial_message_md']));
    const stored = (thread ? str(data['content']) : summary?.content) ?? '';
    const type = thread ? data['msgType'] : summary?.msgType;
    const next = editedContent(stored, type === MessageType.FORWARDED, content);
    if (next === null) return data;
    const row = thread ? { ...data, content: next, edited: true } : data;
    return withSummary(row, s => ({ ...s, content: next, edited: true }));
  };

/** What the server keeps of a soft-deleted message. */
const TOMBSTONE = {
  isDeleted: true,
  content: '',
  hasAttachment: false,
  edited: false,
  link_preview_md: '',
} as const;

const noAttachments = (row: Raw): Raw => {
  let next = row;
  for (const key of ['initialMessageAttachments', 'attachments']) {
    if (Array.isArray(next[key])) next = setField(next, key, []);
  }
  return next;
};

export const tombstone = ({ scope, data }: Copy): Raw =>
  withSummary(noAttachments(isThreadScope(scope) ? { ...data, ...TOMBSTONE } : data), s => ({
    ...s,
    ...TOMBSTONE,
  }));

/** Sets `pinned`, or flips it when no state is given. */
export const pinToggle =
  (pinned?: boolean) =>
  ({ data }: Copy): Raw =>
    setField(data, 'pinned', pinned ?? data['pinned'] !== true);
