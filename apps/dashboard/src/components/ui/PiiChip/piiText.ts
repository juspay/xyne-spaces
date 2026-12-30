// Plain text that may hold DLP tokens (`⟦dlp1.…⟧`) or removed-card markers, split into the
// pieces a renderer shows: ordinary text, a chip per token, a note per removed card number.
import { DLP_REDACTED_TEXT_REGEX, findDlpTokens } from '@xyne/shared';

export type PiiTextPart =
  | { kind: 'text'; text: string }
  | { kind: 'token'; token: string; type: string }
  | { kind: 'card'; last4: string };

const PII_TYPE_LABELS: Record<string, string> = {
  PAN: 'PAN',
  AADHAAR: 'Aadhaar',
  PHONE: 'Phone',
  EMAIL: 'Email',
  UPI: 'UPI ID',
  ALL: 'All types',
};

/** The name shown for a PII type: `Phone` for `PHONE`. An unknown type shows as it is. */
export const piiTypeLabel = (type: string): string => PII_TYPE_LABELS[type] ?? type;

export const cardLabel = (last4: string | null | undefined): string =>
  last4 && /^[0-9]{4}$/.test(last4) ? `Card ending ${last4}` : 'Card number removed';

/** Cheap check before any parsing: both stored text forms start with this bracket. */
export const mayHoldPiiText = (text: string | null | undefined): text is string =>
  typeof text === 'string' && text.includes('⟦dlp1');

export function splitPiiText(text: string): PiiTextPart[] {
  if (!mayHoldPiiText(text)) {
    return text ? [{ kind: 'text', text }] : [];
  }
  const found: Array<{ start: number; end: number; part: PiiTextPart }> = findDlpTokens(text)
    .filter(occurrence => occurrence.form === 'text')
    .map(occurrence => ({
      start: occurrence.start,
      end: occurrence.end,
      part: { kind: 'token', token: occurrence.token, type: occurrence.parsed.type },
    }));
  const cards = new RegExp(DLP_REDACTED_TEXT_REGEX.source, 'g');
  for (let match = cards.exec(text); match; match = cards.exec(text)) {
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      part: { kind: 'card', last4: match[1] ?? '' },
    });
  }
  found.sort((a, b) => a.start - b.start);

  const parts: PiiTextPart[] = [];
  let at = 0;
  for (const { start, end, part } of found) {
    if (start > at) {
      parts.push({ kind: 'text', text: text.slice(at, start) });
    }
    parts.push(part);
    at = end;
  }
  if (at < text.length) {
    parts.push({ kind: 'text', text: text.slice(at) });
  }
  return parts;
}
