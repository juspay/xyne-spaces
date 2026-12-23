// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  isPiiTokenSpan,
  liftTextPiiTokens,
  markdownPiiTokens,
  repairPiiHighlights,
  textPiiTokensToSpans,
} from './piiHtml';

const RAW = `dlp1.PHONE.ticket_title.tkt_1.${'a'.repeat(22)}.${'b'.repeat(43)}`;
const TEXT = `⟦${RAW}⟧`;
const SPAN = `<span data-dlp-token="${RAW}" data-dlp-type="PHONE">[PHONE]</span>`;

describe('repairPiiHighlights', () => {
  it('removes highlight marks from inside a text token and a span attribute', () => {
    const broken = `<hi>Refund</hi> ⟦dlp1.<hi>PHONE</hi>.ticket_title.tkt_1.${'a'.repeat(22)}.${'b'.repeat(43)}⟧ <span data-dlp-token="${RAW}" data-dlp-type="<hi>PHONE</hi>">[<hi>PHONE</hi>]</span>`;
    const fixed = repairPiiHighlights(broken);
    expect(fixed).toContain(TEXT);
    expect(fixed).toContain('data-dlp-type="PHONE"');
    expect(fixed).toContain('<hi>Refund</hi>');
  });
  it('leaves text without a token alone', () => {
    expect(repairPiiHighlights('<hi>phone</hi> call')).toBe('<hi>phone</hi> call');
  });
});

describe('liftTextPiiTokens', () => {
  it('turns a text token and a card marker into spans and keeps the text around them', () => {
    const doc = new DOMParser().parseFromString(
      `<p>Call ${TEXT} or pay by ⟦dlp1-redacted.CARD.1234⟧ now</p>`,
      'text/html',
    );
    liftTextPiiTokens(doc.body);
    expect(doc.body.querySelector('span[data-dlp-token]')?.getAttribute('data-dlp-token')).toBe(
      RAW,
    );
    expect(doc.body.querySelector('span[data-dlp-redacted]')?.getAttribute('data-dlp-last4')).toBe(
      '1234',
    );
    expect(doc.body.textContent).toBe('Call [PHONE] or pay by [CARD ending 1234] now');
    expect(doc.body.innerHTML).not.toContain('⟦');
  });
});

describe('textPiiTokensToSpans', () => {
  it('writes the span form', () => {
    expect(textPiiTokensToSpans(`Call ${TEXT}`)).toBe(`Call ${SPAN}`);
    expect(textPiiTokensToSpans('plain')).toBe('plain');
  });
});

describe('markdownPiiTokens', () => {
  it('makes a chip span outside code and a placeholder inside code', () => {
    const out = markdownPiiTokens(
      `Call ${TEXT}\n\n\`\`\`\nphone = ${TEXT}\nspan = ${SPAN}\n\`\`\`\nand \`${TEXT}\` inline`,
    );
    const [before, fence, after] = out.split('```');
    expect(before).toContain(`data-dlp-token="${RAW}"`);
    expect(fence).toBe('\nphone = [PHONE]\nspan = [PHONE]\n');
    expect(after).toBe('\nand `[PHONE]` inline');
    expect(out).not.toContain('⟦');
  });
  it('covers a code block that is still open at the end of the text', () => {
    expect(markdownPiiTokens(`\`\`\`\n${TEXT}`)).toBe('```\n[PHONE]');
  });
});

describe('isPiiTokenSpan', () => {
  const span = (html: string): Element =>
    new DOMParser().parseFromString(html, 'text/html').body.firstElementChild as Element;
  it('accepts a real token and refuses any other attribute value', () => {
    expect(isPiiTokenSpan(span(SPAN))).toBe(true);
    expect(isPiiTokenSpan(span('<span data-dlp-token="x">any text</span>'))).toBe(false);
  });
});
