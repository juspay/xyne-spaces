import { describe, expect, it } from 'vitest';
import { editablePieces } from './piiEditableText';
import {
  PII_CLIPBOARD_MIME,
  blurSaves,
  cancelledTitleChange,
  pastedStoredText,
  piiClipboardPayload,
  singleLineText,
} from './piiEditorRules';

const PHONE = `⟦dlp1.PHONE.ticket_title.tkt_1.${'a'.repeat(22)}.${'b'.repeat(43)}⟧`;
const reader =
  (data: Record<string, string>) =>
  (type: string): string =>
    data[type] ?? '';

describe('B1: Escape never saves', () => {
  it('a blur saves only while the edit is still open', () => {
    expect(blurSaves(null)).toBe(true);
    expect(blurSaves('cancel')).toBe(false);
    expect(blurSaves('submit')).toBe(false);
  });
});

describe('B2: cut and paste of a chip keeps the token', () => {
  const stored = `Call ${PHONE} today`;
  it('puts the stored text under the private type and the placeholder as plain text', () => {
    const payload = piiClipboardPayload(stored);
    expect(payload[PII_CLIPBOARD_MIME]).toBe(stored);
    expect(payload['text/plain']).toBe('Call [PHONE] today');
    expect(payload['text/plain']).not.toContain('dlp1');
  });
  it('a paste restores the chip from the private type', () => {
    const { stored: pasted, fromChips } = pastedStoredText(
      reader(piiClipboardPayload(stored)),
      false,
    );
    expect(fromChips).toBe(true);
    expect(pasted).toBe(stored);
    expect(editablePieces(pasted).map(piece => piece.kind)).toEqual(['text', 'chip', 'text']);
  });
  it('plain text from elsewhere stays text, also when it looks like a placeholder', () => {
    const { stored: pasted, fromChips } = pastedStoredText(
      reader({ 'text/plain': 'Call [PHONE]' }),
      false,
    );
    expect(fromChips).toBe(false);
    expect(editablePieces(pasted)).toEqual([{ kind: 'text', text: 'Call [PHONE]' }]);
  });
});

describe('B3: a paste into a one-line field', () => {
  it('turns each run of line breaks into one space', () => {
    expect(singleLineText('first line\nsecond\r\n\r\n  third')).toBe('first line second third');
    expect(singleLineText('no breaks')).toBe('no breaks');
    expect(pastedStoredText(reader({ 'text/plain': 'a\nb' }), false).stored).toBe('a b');
  });
  it('keeps line breaks in a field with several lines', () => {
    expect(pastedStoredText(reader({ 'text/plain': 'a\nb' }), true).stored).toBe('a\nb');
  });
});

describe('B4: Cancel in "Confirm Title Change"', () => {
  it('puts the stored title back and ends the edit', () => {
    expect(cancelledTitleChange('Stored title')).toEqual({
      titleValue: 'Stored title',
      editing: false,
      pendingTitle: null,
    });
    expect(cancelledTitleChange(null).titleValue).toBe('');
  });
});
