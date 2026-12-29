import { stateMachineActor, type User } from '@/src/machines/stateMachine';

import { stripHtmlTags } from './htmlText';
import { decodeMentionId, labelUserMentions } from './mentionHtmlToMarkdown';

let directoryUsers: readonly User[] = [];
let directoryNames = new Map<string, string>();

/** The person's name in the loaded user directory. */
export const directoryUserName = (userId: string): string | undefined => {
  const { users } = stateMachineActor.getSnapshot().context;
  if (users !== directoryUsers) {
    directoryUsers = users;
    directoryNames = new Map(users.map(user => [user.id, user.displayName || user.name]));
  }
  return directoryNames.get(userId);
};

export const labelUserMentionsFromDirectory = (markdown: string): string =>
  labelUserMentions(markdown, directoryUserName);

/**
 * The directory names of the people a stored message mentions, to notice when one changes. A link's
 * address can have backslashes or tags inside it. The text is read both as a plain message and as a
 * stored one, where a line break is written `\n`.
 */
export const mentionedDirectoryNames = (content: string | null | undefined): string => {
  const plain = (content ?? '').replace(/\\/g, '');
  const stored = (content ?? '').replace(/\\(?:\\|([nr]))?/g, (_match, lineBreak) =>
    lineBreak ? ' ' : '',
  );
  return Array.from(
    [plain, stripHtmlTags(plain), stored, stripHtmlTags(stored)]
      .join(' ')
      .matchAll(/(?:data-user-id=["']|xyne:\/\/user\/)([^"')\s<>&]*)/g),
    match => directoryUserName(decodeMentionId(match[1] ?? '')) ?? '',
  ).join('|');
};
