// The rules of the chip editor (PiiTextEditor) and of the edits that use it, as plain functions.
import { toEditableText } from './piiEditableText';

/** How an edit ended. Null while it is still open. */
export type EditClose = 'cancel' | 'submit' | null;

/**
 * Whether losing focus saves. Never after Escape, which must throw the edit away, and not after
 * Enter, which has saved already: closing the editor takes focus from it, and that blur is not
 * the user leaving the field.
 */
export const blurSaves = (closedBy: EditClose): boolean => closedBy === null;

/** Text pasted into a one-line field: every run of line breaks becomes one space. */
export const singleLineText = (text: string): string => text.replace(/[ \t]*[\r\n]+[ \t]*/g, ' ');

/**
 * The clipboard type that carries hidden values between chip editors of this app: the stored
 * text of what was copied, tokens included. Nothing outside the app reads it.
 */
export const PII_CLIPBOARD_MIME = 'application/x-xyne-pii-text';

/**
 * What a copy or cut of `stored` (the stored text of the selection) puts on the clipboard: the
 * stored text under the private type, so a paste into a chip editor brings the chips back, and
 * the placeholders (`[PHONE]`) as plain text for everything else.
 */
export const piiClipboardPayload = (stored: string): Record<string, string> => ({
  [PII_CLIPBOARD_MIME]: stored,
  'text/plain': toEditableText(stored),
});

/**
 * The stored text a paste inserts. The private type wins when present (it holds the tokens);
 * otherwise the plain text. In a one-line field line breaks become spaces either way.
 */
export const pastedStoredText = (
  read: (type: string) => string,
  multiline: boolean,
): { stored: string; fromChips: boolean } => {
  const carried = read(PII_CLIPBOARD_MIME);
  const stored = carried || read('text/plain');
  return { stored: multiline ? stored : singleLineText(stored), fromChips: carried !== '' };
};

/** Cancel in the email desk's "Confirm Title Change": the field goes back to the stored title at once. */
export const cancelledTitleChange = (
  storedTitle: string | null | undefined,
): { titleValue: string; editing: false; pendingTitle: null } => ({
  titleValue: storedTitle ?? '',
  editing: false,
  pendingTitle: null,
});
