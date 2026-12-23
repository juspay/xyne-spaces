import { describe, expect, it } from 'vitest';
import { applyEditableTextChange, toEditableText } from './piiEditableText';
import { splitPiiText } from './piiText';

const token = (type: string, seed: string): string =>
  `⟦dlp1.${type}.ticket_title.tkt_1.${seed.repeat(22)}.${seed.repeat(43)}⟧`;
const PHONE = token('PHONE', 'a');
const EMAIL = token('EMAIL', 'b');
const CARD = '⟦dlp1-redacted.CARD.1234⟧';

describe('splitPiiText', () => {
  it('returns text, tokens and card markers in order', () => {
    expect(splitPiiText(`Call ${PHONE} or ${CARD}.`).map(part => part.kind)).toEqual([
      'text',
      'token',
      'text',
      'card',
      'text',
    ]);
  });
  it('leaves ordinary text whole', () => {
    expect(splitPiiText('Refund [PHONE] please')).toEqual([
      { kind: 'text', text: 'Refund [PHONE] please' },
    ]);
  });
});

describe('editable text', () => {
  const stored = `Refund for ${PHONE} and ${EMAIL}`;

  it('shows placeholders', () => {
    expect(toEditableText(stored)).toBe('Refund for [PHONE] and [EMAIL]');
    expect(toEditableText(`Paid by ${CARD}`)).toBe('Paid by [CARD ending 1234]');
    expect(toEditableText('plain')).toBe('plain');
  });

  it('keeps tokens when text around them changes', () => {
    expect(applyEditableTextChange(stored, 'Refund done for [PHONE] and [EMAIL]')).toBe(
      `Refund done for ${PHONE} and ${EMAIL}`,
    );
    expect(applyEditableTextChange(stored, 'Refund for [PHONE] and [EMAIL]!')).toBe(
      `Refund for ${PHONE} and ${EMAIL}!`,
    );
    expect(applyEditableTextChange(stored, 'Refund for [PHONE] or [EMAIL]')).toBe(
      `Refund for ${PHONE} or ${EMAIL}`,
    );
  });

  it('removes a token whole when part of it is deleted', () => {
    expect(applyEditableTextChange(stored, 'Refund for [PHON] and [EMAIL]')).toBe(
      `Refund for  and ${EMAIL}`,
    );
    expect(applyEditableTextChange(stored, 'Refund for [PHONE] and [EMAIL')).toBe(
      `Refund for ${PHONE} and `,
    );
  });

  it('removes only the tokens inside a replaced selection', () => {
    expect(applyEditableTextChange(stored, 'Refund for x[EMAIL]')).toBe(`Refund for x${EMAIL}`);
    expect(applyEditableTextChange(stored, 'new title')).toBe('new title');
    expect(applyEditableTextChange(stored, '')).toBe('');
  });

  it('keeps a token when the same character is typed or deleted next to it', () => {
    expect(applyEditableTextChange(`a${PHONE}`, 'a[[PHONE]')).toBe(`a[${PHONE}`);
    expect(applyEditableTextChange(`[${PHONE}`, '[PHONE]')).toBe(PHONE);
    expect(applyEditableTextChange(`${PHONE}]`, '[PHONE]')).toBe(PHONE);
  });

  it('keeps two equal tokens apart', () => {
    expect(applyEditableTextChange(`${PHONE} ${PHONE}`, '[PHONE] x [PHONE]')).toBe(
      `${PHONE} x ${PHONE}`,
    );
    expect(applyEditableTextChange(`${PHONE} ${PHONE}`, '[PHONE] ')).toBe(`${PHONE} `);
  });

  it('treats typed placeholder text as text', () => {
    expect(applyEditableTextChange(`${PHONE}`, '[PHONE] [PHONE]')).toBe(`${PHONE} [PHONE]`);
  });

  it('handles the HTML form in a description', () => {
    const raw = PHONE.slice(1, -1);
    const span = `<span data-dlp-token="${raw}" data-dlp-type="PHONE">[PHONE]</span>`;
    const card = '<span data-dlp-redacted="CARD" data-dlp-last4="1234">[CARD ending 1234]</span>';
    const html = `Call ${span} about ${card} today`;
    expect(toEditableText(html)).toBe('Call [PHONE] about [CARD ending 1234] today');
    expect(applyEditableTextChange(html, 'Call [PHONE] about [CARD ending 1234] now')).toBe(
      `Call ${span} about ${card} now`,
    );
    expect(applyEditableTextChange(html, 'Call [PHONE] about  today')).toBe(
      `Call ${span} about  today`,
    );
  });
});
