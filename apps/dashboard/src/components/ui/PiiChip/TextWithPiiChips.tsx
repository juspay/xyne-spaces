import { Fragment, useMemo } from 'react';
import type { ReactElement } from 'react';
import { PiiCardNote, PiiChip } from './PiiChip';
import { mayHoldPiiText, splitPiiText } from './piiText';

export interface TextWithPiiChipsProps {
  text: string | null | undefined;
  /** False where a value must not be shown in place; the chips then only name the type. */
  revealable?: boolean;
}

/**
 * Plain text (a ticket title, an email subject, a form field value) with a chip for each hidden
 * value in it. Text with no token is returned as it is, so this is safe around any text.
 * For a `title` attribute or a tooltip use `stripDlpTokens(text)` from `@xyne/shared`.
 */
export function TextWithPiiChips({ text, revealable }: TextWithPiiChipsProps): ReactElement {
  const parts = useMemo(() => (mayHoldPiiText(text) ? splitPiiText(text) : null), [text]);
  if (!parts) {
    return <>{text ?? ''}</>;
  }
  return (
    <>
      {parts.map((part, index) => (
        // The parts of one text never reorder, so the index is a stable key.
        // eslint-disable-next-line react/no-array-index-key
        <Fragment key={index}>
          {part.kind === 'text' ? (
            part.text
          ) : part.kind === 'token' ? (
            <PiiChip token={part.token} {...(revealable !== undefined && { revealable })} />
          ) : (
            <PiiCardNote last4={part.last4} />
          )}
        </Fragment>
      ))}
    </>
  );
}
