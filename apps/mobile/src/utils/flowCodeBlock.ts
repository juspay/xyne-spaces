/** Code with its custom emoji markers left as text: they are drawn as emojis wherever they stand. */
export const exactCode = (text: string): string =>
  text.replace(/x(?=emoji:)|!(?=\[:)|file:(?=\/\/)/g, '$&\u200b');

/** `text` as a Markdown code block, with a fence longer than any inside it. */
export const toCodeBlockMarkdown = (text: string): string => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${exactCode(text)}\n${fence}`;
};

const HIDDEN =
  /[\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb]|\udb40[\udc00-\udfff]/g;

/** `text` with characters that don't show written out as `\u{...}` (xyne-claw-shared's visibleText). */
export const visibleText = (text: string): string =>
  text.replace(HIDDEN, char => `\\u{${char.codePointAt(0)?.toString(16) ?? ''}}`);
