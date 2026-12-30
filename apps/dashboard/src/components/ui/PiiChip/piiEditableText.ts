// Editing text that holds hidden values (a ticket title, a form field value, a ticket
// description) in an ordinary text input or textarea. Both stored forms are handled: the
// `⟦dlp1.…⟧` text form and the `<span data-dlp-token>` HTML form.
//
// The input shows each token as its placeholder (`[PHONE]`). A token is atomic: the user can
// delete it as a whole, or type around it, but cannot change part of it. After each change the
// stored text is rebuilt from the previous stored text and the input's new text, so a token the
// user did not touch goes back to the server unchanged and its value stays recoverable.
import {
  DLP_REDACTED_TEXT_REGEX,
  dlpCardPlaceholder,
  dlpPlaceholder,
  findDlpTokens,
} from '@xyne/shared';
import { cardLabel, piiTypeLabel } from './piiText';

interface Piece {
  /** A chip's name (`Phone`, `Card ending 1234`); empty for ordinary text. */
  label: string;
  /** What the input shows for this piece. */
  shown: string;
  /** What is stored for it. */
  stored: string;
  atomic: boolean;
  /** Offset of `shown` in the input's text. */
  start: number;
}

// A removed card number in its HTML form; group 1 is the opening tag's inside.
const REDACTED_SPAN = /<span\b([^<>]{0,2048}\bdata-dlp-redacted\b[^<>]{0,2048})>[^<]*<\/span>/g;

/** Every token and card marker of `stored`, in both stored forms, with what the input shows. */
const atomsOf = (
  stored: string,
): Array<{ start: number; end: number; shown: string; label: string }> => {
  const atoms = findDlpTokens(stored).map(found => ({
    start: found.start,
    end: found.end,
    shown: dlpPlaceholder(found.parsed.type),
    label: piiTypeLabel(found.parsed.type),
  }));
  const cards = new RegExp(DLP_REDACTED_TEXT_REGEX.source, 'g');
  for (let match = cards.exec(stored); match; match = cards.exec(stored)) {
    atoms.push({
      start: match.index,
      end: match.index + match[0].length,
      shown: dlpCardPlaceholder(match[1]),
      label: cardLabel(match[1]),
    });
  }
  const spans = new RegExp(REDACTED_SPAN.source, 'g');
  for (let match = spans.exec(stored); match; match = spans.exec(stored)) {
    const last4 = /data-dlp-last4\s*=\s*["']?([0-9]{4})/.exec(match[1] ?? '')?.[1];
    atoms.push({
      start: match.index,
      end: match.index + match[0].length,
      shown: dlpCardPlaceholder(last4),
      label: cardLabel(last4),
    });
  }
  return atoms.sort((x, y) => x.start - y.start);
};

const piecesOf = (stored: string): Piece[] => {
  const pieces: Piece[] = [];
  let shownAt = 0;
  let storedAt = 0;
  const push = (shown: string, raw: string, atomic: boolean, label = ''): void => {
    pieces.push({ label, shown, stored: raw, atomic, start: shownAt });
    shownAt += shown.length;
  };
  for (const atom of atomsOf(stored)) {
    if (atom.start < storedAt) {
      continue; // inside the previous one
    }
    if (atom.start > storedAt) {
      const text = stored.slice(storedAt, atom.start);
      push(text, text, false);
    }
    push(atom.shown, stored.slice(atom.start, atom.end), true, atom.label);
    storedAt = atom.end;
  }
  if (storedAt < stored.length) {
    const text = stored.slice(storedAt);
    push(text, text, false);
  }
  return pieces;
};

/** Cheap check before any parsing, for both stored forms. */
const mayHoldPii = (text: string | null | undefined): text is string =>
  typeof text === 'string' && (text.includes('⟦dlp1') || text.includes('data-dlp-'));

/** The text an input shows for `stored`: every token and card marker as its placeholder. */
export function toEditableText(stored: string | null | undefined): string {
  if (!mayHoldPii(stored)) {
    return stored ?? '';
  }
  return piecesOf(stored)
    .map(piece => piece.shown)
    .join('');
}

const commonPrefix = (a: string, b: string, limit: number): number => {
  let n = 0;
  while (n < limit && a[n] === b[n]) {
    n += 1;
  }
  return n;
};
const commonSuffix = (a: string, b: string, limit: number): number => {
  let n = 0;
  while (n < limit && a[a.length - 1 - n] === b[b.length - 1 - n]) {
    n += 1;
  }
  return n;
};

/** Atomic pieces that a change of the shown range [from, to) would cut into or remove. */
const hit = (pieces: Piece[], from: number, to: number): number =>
  pieces.filter(piece => {
    if (!piece.atomic) {
      return false;
    }
    const end = piece.start + piece.shown.length;
    // An empty range is an insertion: it only hits a piece it lands strictly inside.
    return from === to ? from > piece.start && from < end : from < end && to > piece.start;
  }).length;

/**
 * The stored text after the input's text changed to `nextShown`. Tokens outside the changed
 * range are kept as they are; a token the change touches is removed whole.
 */
export function applyEditableTextChange(stored: string, nextShown: string): string {
  if (!mayHoldPii(stored)) {
    return nextShown;
  }
  const pieces = piecesOf(stored);
  const prevShown = pieces.map(piece => piece.shown).join('');
  if (prevShown === nextShown) {
    return stored;
  }
  const shortest = Math.min(prevShown.length, nextShown.length);
  // Where the change sits is ambiguous when the text repeats around it (`[` typed before
  // `[PHONE]`). Of the two extreme readings, take the one that harms fewer tokens.
  const prefixFirst = commonPrefix(prevShown, nextShown, shortest);
  const a = {
    prefix: prefixFirst,
    suffix: commonSuffix(prevShown, nextShown, shortest - prefixFirst),
  };
  const suffixFirst = commonSuffix(prevShown, nextShown, shortest);
  const b = {
    prefix: commonPrefix(prevShown, nextShown, shortest - suffixFirst),
    suffix: suffixFirst,
  };
  const harm = (r: { prefix: number; suffix: number }): number =>
    hit(pieces, r.prefix, prevShown.length - r.suffix);
  const { prefix, suffix } = harm(b) < harm(a) ? b : a;
  const from = prefix;
  const to = prevShown.length - suffix;
  const inserted = nextShown.slice(prefix, nextShown.length - suffix);

  let out = '';
  let placed = false;
  const place = (): void => {
    if (!placed) {
      out += inserted;
      placed = true;
    }
  };
  for (const piece of pieces) {
    const end = piece.start + piece.shown.length;
    if (piece.atomic) {
      const touched =
        from === to ? from > piece.start && from < end : from < end && to > piece.start;
      if (piece.start >= to && !touched) {
        place();
      }
      if (!touched) {
        out += piece.stored;
      }
      continue;
    }
    if (end <= from) {
      out += piece.stored;
    } else if (piece.start >= to) {
      place();
      out += piece.stored;
    } else {
      out += piece.stored.slice(0, Math.max(0, from - piece.start));
      place();
      out += piece.stored.slice(Math.max(0, to - piece.start));
    }
  }
  place();
  return out;
}

/** One part of stored text for a chip-aware editor: ordinary text, or one whole hidden value. */
export type EditablePiece =
  | { kind: 'text'; text: string }
  | { kind: 'chip'; raw: string; label: string };

/**
 * Stored text cut into ordinary text and hidden values, for an editor that draws each hidden value
 * as a chip. `raw` is the exact stored run (`⟦…⟧` or the whole span): joining every `text` and
 * `raw` in order gives the stored text back unchanged.
 */
export function editablePieces(stored: string | null | undefined): EditablePiece[] {
  if (!stored) {
    return [];
  }
  if (!mayHoldPii(stored)) {
    return [{ kind: 'text', text: stored }];
  }
  return piecesOf(stored).map(piece =>
    piece.atomic
      ? { kind: 'chip', raw: piece.stored, label: piece.label }
      : { kind: 'text', text: piece.stored },
  );
}
