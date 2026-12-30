// DLP tokens: the inline stand-in for one PII value (DLP spec section 4).
//
// Two stored forms carry the same token string:
//   HTML columns:  <span data-dlp-token="dlp1.…" data-dlp-type="PAN">[PAN]</span>
//   text columns:  ⟦dlp1.…⟧
// A removed card number has its own marker, which holds the last four digits and no token:
//   <span data-dlp-redacted="CARD" data-dlp-last4="1234">[CARD ending 1234]</span>  /  ⟦dlp1-redacted.CARD.1234⟧
//
// This file parses and builds both forms, and rewrites them for outbound text. It lives in
// @xyne/transform because the transformer and textHash() need it and this package imports only
// @xyne/spec; @xyne/shared re-exports it as `dlp/token`.
//
// Never log a token string: its `rand` part is key material. The id to log is the `mac` part.

export const DLP_TOKEN_VERSION = 'dlp1';
export const DLP_PII_TYPES = ['PAN', 'AADHAAR', 'PHONE', 'EMAIL', 'UPI'] as const;
export type DlpPiiType = (typeof DLP_PII_TYPES)[number];
/**
 * The kinds of row a token can come from. A token names the row it was created in (its origin):
 * the right to see its value is decided on that row, wherever the token is later seen or copied.
 */
export const DLP_ORIGIN_TYPES = ['message', 'ticket', 'ticket_title', 'email', 'email_subject', 'form_value', 'ticket_activity'] as const;
export type DlpOriginType = (typeof DLP_ORIGIN_TYPES)[number];
export const DLP_REDACTED_TYPE = 'CARD';

export const DLP_TEXT_OPEN = '⟦'; // ⟦
export const DLP_TEXT_CLOSE = '⟧'; // ⟧

const TOKEN_BODY = 'dlp1\\.([A-Z_]{2,16})\\.(message|ticket|ticket_title|email|email_subject|form_value|ticket_activity)\\.([A-Za-z0-9_-]{1,64})\\.([A-Za-z0-9_-]{22})\\.([A-Za-z0-9_-]{43})';

/** A whole token string. */
export const DLP_TOKEN_REGEX = new RegExp(`^${TOKEN_BODY}$`);
/** The text form of a removed card number; group 1 is the last four digits. */
export const DLP_REDACTED_TEXT_REGEX = /⟦dlp1-redacted\.CARD\.([0-9]{4})⟧/;

const TEXT_TOKEN_GLOBAL = new RegExp(`${DLP_TEXT_OPEN}(${TOKEN_BODY})${DLP_TEXT_CLOSE}`, 'g');
const TEXT_REDACTED_GLOBAL = new RegExp(DLP_REDACTED_TEXT_REGEX.source, 'g');
// An opening <span> that carries data-dlp-token or data-dlp-redacted. Bounded so a long tag cannot stall it.
const SPAN_OPEN_GLOBAL = /<span\b([^<>]{0,2048}?\bdata-dlp-(?:token|redacted)\s*=[^<>]{0,2048})>/gi;
const SPAN_TAG_GLOBAL = /<(\/?)span\b[^<>]*>/gi;

export interface ParsedDlpToken {
  token: string;
  type: string;
  /** The row the token was created in. */
  originType: DlpOriginType;
  originId: string;
  rand: string;
  /** Also the token id used in logs, audit rows and metrics. */
  mac: string;
}

export function parseDlpToken(token: string): ParsedDlpToken | null {
  if (typeof token !== 'string' || token.length > 256) {
    return null;
  }
  const m = DLP_TOKEN_REGEX.exec(token);
  if (!m) {
    return null;
  }
  return { token, type: m[1], originType: m[2] as DlpOriginType, originId: m[3], rand: m[4], mac: m[5] };
}

export function buildDlpToken(parts: { type: string; originType: DlpOriginType; originId: string; rand: string; mac: string }): string {
  const token = `${DLP_TOKEN_VERSION}.${parts.type}.${parts.originType}.${parts.originId}.${parts.rand}.${parts.mac}`;
  if (!DLP_TOKEN_REGEX.test(token)) {
    throw new Error('buildDlpToken: parts do not form a valid token');
  }
  return token;
}

/** The token id (`mac` part) of a token string, or '' when it does not parse. */
export const dlpTokenId = (token: string): string => parseDlpToken(token)?.mac ?? '';

export const dlpPlaceholder = (type: string): string => `[${type}]`;
export const dlpCardPlaceholder = (last4: string | null | undefined): string =>
  last4 && /^[0-9]{4}$/.test(last4) ? `[CARD ending ${last4}]` : '[CARD]';

const requireToken = (token: string): ParsedDlpToken => {
  const parsed = parseDlpToken(token);
  if (!parsed) {
    throw new Error('not a DLP token');
  }
  return parsed;
};
const requireLast4 = (last4: string): string => {
  if (!/^[0-9]{4}$/.test(last4)) {
    throw new Error('last4 must be four digits');
  }
  return last4;
};

export function buildDlpTokenSpan(token: string): string {
  const { type } = requireToken(token);
  return `<span data-dlp-token="${token}" data-dlp-type="${type}">${dlpPlaceholder(type)}</span>`;
}
export function buildDlpTextToken(token: string): string {
  requireToken(token);
  return `${DLP_TEXT_OPEN}${token}${DLP_TEXT_CLOSE}`;
}
export function buildDlpRedactedSpan(last4: string): string {
  requireLast4(last4);
  return `<span data-dlp-redacted="${DLP_REDACTED_TYPE}" data-dlp-last4="${last4}">${dlpCardPlaceholder(last4)}</span>`;
}
export function buildDlpRedactedText(last4: string): string {
  return `${DLP_TEXT_OPEN}dlp1-redacted.${DLP_REDACTED_TYPE}.${requireLast4(last4)}${DLP_TEXT_CLOSE}`;
}

export interface DlpTokenOccurrence {
  form: 'html' | 'text';
  /** Range of the whole span element or the whole ⟦…⟧ run in the text. */
  start: number;
  end: number;
  token: string;
  parsed: ParsedDlpToken;
}
interface RedactedOccurrence {
  form: 'html' | 'text';
  start: number;
  end: number;
  last4: string | null;
}
type Occurrence = ({ kind: 'token' } & DlpTokenOccurrence) | ({ kind: 'redacted' } & RedactedOccurrence);

const attr = (tagInner: string, name: string): string | null => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, 'i').exec(tagInner);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
};

/**
 * For every opening <span …> tag: the index just past the </span> that closes it, keyed by the
 * index where the opening tag ends. A span that is never closed has no entry. One pass over the
 * text with a stack, so the cost is the same however many spans are left unclosed.
 */
const spanCloses = (text: string): Map<number, number> => {
  const closes = new Map<number, number>();
  const open: number[] = [];
  const re = new RegExp(SPAN_TAG_GLOBAL.source, 'gi');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const tagEnd = m.index + m[0].length;
    if (m[1] !== '/') {
      open.push(tagEnd);
    } else if (open.length > 0) {
      closes.set(open.pop() as number, tagEnd);
    }
  }
  return closes;
};

/** Every token and card marker in `text`, in order, never overlapping. Linear in the text's length. */
function scan(text: string): Occurrence[] {
  if (typeof text !== 'string' || !text.includes('dlp')) {
    return [];
  }
  // Span-form occurrences, in order and never overlapping (a span inside a token span is skipped).
  const spans: Occurrence[] = [];
  let closes: Map<number, number> | null = null;
  const open = new RegExp(SPAN_OPEN_GLOBAL.source, 'gi');
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const openEnd = m.index + m[0].length;
    closes ??= spanCloses(text);
    // An unclosed span: take only the opening tag, so the rest of the text is left alone.
    const end = closes.get(openEnd) ?? openEnd;
    const inner = m[1];
    const tokenAttr = attr(inner, 'data-dlp-token');
    const parsed = tokenAttr === null ? null : parseDlpToken(tokenAttr);
    if (parsed) {
      spans.push({ kind: 'token', form: 'html', start: m.index, end, token: parsed.token, parsed });
    } else if (attr(inner, 'data-dlp-redacted') === DLP_REDACTED_TYPE) {
      const last4 = attr(inner, 'data-dlp-last4');
      spans.push({ kind: 'redacted', form: 'html', start: m.index, end, last4: last4 && /^[0-9]{4}$/.test(last4) ? last4 : null });
    } else {
      continue; // malformed token attribute: not a token, left as it is
    }
    open.lastIndex = end;
  }

  // Text-form occurrences, each list in order. One inside a span-form occurrence is part of it.
  const texts: Occurrence[] = [];
  const textTokens = new RegExp(TEXT_TOKEN_GLOBAL.source, 'g');
  for (let m = textTokens.exec(text); m; m = textTokens.exec(text)) {
    const parsed = parseDlpToken(m[1]);
    if (parsed) {
      texts.push({ kind: 'token', form: 'text', start: m.index, end: m.index + m[0].length, token: parsed.token, parsed });
    }
  }
  const redacted: Occurrence[] = [];
  const textRedacted = new RegExp(TEXT_REDACTED_GLOBAL.source, 'g');
  for (let m = textRedacted.exec(text); m; m = textRedacted.exec(text)) {
    redacted.push({ kind: 'redacted', form: 'text', start: m.index, end: m.index + m[0].length, last4: m[1] });
  }

  // Merge the three ordered lists by start, dropping a text-form occurrence that starts inside a
  // span-form one. `covered` is the end of the last span-form occurrence taken so far.
  const found: Occurrence[] = [];
  let s = 0;
  let t = 0;
  let r = 0;
  let covered = 0;
  for (;;) {
    const nextSpan = spans[s];
    const nextText = texts[t];
    const nextRedacted = redacted[r];
    const start = Math.min(nextSpan?.start ?? Infinity, nextText?.start ?? Infinity, nextRedacted?.start ?? Infinity);
    if (start === Infinity) {
      break;
    }
    if (nextSpan && nextSpan.start === start) {
      found.push(nextSpan);
      covered = nextSpan.end;
      s += 1;
    } else if (nextText && nextText.start === start) {
      if (start >= covered) found.push(nextText);
      t += 1;
    } else if (nextRedacted) {
      if (start >= covered) found.push(nextRedacted);
      r += 1;
    }
  }
  return found;
}

/** Every token in `text`, in both forms, in order. Card markers are not tokens and are not returned. */
export function findDlpTokens(text: string): DlpTokenOccurrence[] {
  return scan(text).flatMap(o => (o.kind === 'token' ? [{ form: o.form, start: o.start, end: o.end, token: o.token, parsed: o.parsed }] : []));
}

/** True when `text` holds at least one token (either form). A card marker alone does not count. */
export function containsDlpToken(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.includes('dlp1.') && scan(text).some(o => o.kind === 'token');
}

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export interface DlpRewriteResult {
  text: string;
  /** Tokens replaced by their real value. */
  restored: number;
  /** Tokens and card markers replaced by a placeholder. */
  placeholders: number;
}

/** Where a rewritten text lands: decides how a restored value is escaped. */
export type DlpDestination = 'html' | 'text';

// Any tag-like thing: the text is HTML, and a value put into it must be escaped.
const LOOKS_LIKE_HTML = /<\/?[a-zA-Z][^<>]{0,2048}>/;

// What the structured pass leaves behind. A token body in a shape the scan does not read: inside
// JSON-escaped or HTML-escaped markup, or bare with no brackets. Bounded like TOKEN_BODY.
const LEFTOVER_TOKEN_GLOBAL = new RegExp(`${DLP_TEXT_OPEN}?${TOKEN_BODY}${DLP_TEXT_CLOSE}?`, 'g');
const LEFTOVER_REDACTED_GLOBAL = /⟦?dlp1-redacted\.CARD\.([0-9]{4})⟧?/g;
// A token cut short at the end of the text (a preview, a title limit), with the ellipsis a cut
// may have added: `⟦dlp1.PHONE.message.ab…`. Nothing after it but that ellipsis and blanks.
const CUT_TOKEN_AT_END = /⟦?dlp1(?:[.-][A-Za-z0-9_.-]{0,200})?(?=(?:…|\.{3})?\s*$)/;
/** What a cut token becomes: its type is not always there to name. */
export const DLP_CUT_PLACEHOLDER = '[hidden]';

/**
 * The last pass over a piece of text the structured pass did not touch: no token body and no cut
 * token may be left in it. Returns the text and how many it replaced.
 */
function sweepLeftovers(text: string, isEnd: boolean): { text: string; replaced: number } {
  if (!text.includes('dlp1')) {
    return { text, replaced: 0 };
  }
  let replaced = 0;
  let out = text.replace(new RegExp(LEFTOVER_TOKEN_GLOBAL.source, 'g'), (_whole, type: string) => {
    replaced += 1;
    return dlpPlaceholder(type);
  });
  out = out.replace(new RegExp(LEFTOVER_REDACTED_GLOBAL.source, 'g'), (_whole, last4: string) => {
    replaced += 1;
    return dlpCardPlaceholder(last4);
  });
  if (isEnd) {
    out = out.replace(CUT_TOKEN_AT_END, () => {
      replaced += 1;
      return DLP_CUT_PLACEHOLDER;
    });
  }
  return { text: out, replaced };
}

/**
 * Restore mode with counts. A token with a value becomes the value; anything else its placeholder.
 * After the tokens the scan reads (span form, text form), a last pass replaces any token body
 * still in the text and a token cut short at its end, so no shape of a token is left.
 *
 * `destination` says where the text lands, and a restored value is escaped for it: HTML-escaped
 * in `html`, as it is in `text`. Without it the text decides: anything with a tag in it is HTML.
 * The form of the token (span or brackets) does not decide: a bracket token can sit in HTML.
 */
export function rewriteDlpTokens(text: string, values?: ReadonlyMap<string, string>, destination?: DlpDestination): DlpRewriteResult {
  const found = scan(text);
  if (found.length === 0) {
    const swept = sweepLeftovers(text, true);
    return { text: swept.text, restored: 0, placeholders: swept.replaced };
  }
  const asHtml = (destination ?? (LOOKS_LIKE_HTML.test(text) ? 'html' : 'text')) === 'html';
  let out = '';
  let at = 0;
  let restored = 0;
  let placeholders = 0;
  const gap = (piece: string, isEnd: boolean): void => {
    const swept = sweepLeftovers(piece, isEnd);
    out += swept.text;
    placeholders += swept.replaced;
  };
  for (const o of found) {
    gap(text.slice(at, o.start), false);
    at = o.end;
    if (o.kind === 'redacted') {
      out += dlpCardPlaceholder(o.last4);
      placeholders += 1;
      continue;
    }
    const value = values?.get(o.token);
    if (value === undefined) {
      out += dlpPlaceholder(o.parsed.type);
      placeholders += 1;
    } else {
      out += asHtml ? escapeHtml(value) : value;
      restored += 1;
    }
  }
  gap(text.slice(at), true);
  return { text: out, restored, placeholders };
}

/**
 * Placeholder mode: every token becomes `[TYPE]` and every card marker `[CARD ending 1234]`,
 * whatever shape it is in. A caller that also shortens the text strips first and cuts after:
 * a cut can split a token, and only its tail is then caught.
 */
export function stripDlpTokens(text: string): string {
  return rewriteDlpTokens(text).text;
}

// ── outbound (DLP spec sections 11.3 and 11.5) ──────────────────────────────────────────────

export type DlpEgressMode = 'placeholder' | 'restore';
/** Asks the DLP service for the values of `tokens`; a token it does not return keeps its placeholder. */
export type DlpDetokenize = (tokens: string[]) => Promise<ReadonlyMap<string, string>>;
export interface DlpEgressResult {
  results: DlpRewriteResult[];
  /** Restore was asked for but the values could not be fetched: every token went out as a placeholder. */
  degraded: boolean;
}
/** Tokens per detokenize call. */
export const DLP_DETOKENIZE_CHUNK = 200;

/**
 * Texts as they leave the system. `placeholder`: every token becomes `[TYPE]`. `restore`: the
 * unique tokens of all texts are looked up through `detokenize` (in chunks), and a token with a
 * value becomes the value. When the lookup fails nothing is thrown: the texts go out with
 * placeholders and `degraded` is true, so a send is never blocked. The lookup is the caller's;
 * this function does no I/O of its own.
 */
export async function rewriteDlpForEgress(
  texts: readonly string[],
  mode: DlpEgressMode,
  detokenize?: DlpDetokenize,
  destination?: DlpDestination,
): Promise<DlpEgressResult> {
  const tokens = mode === 'restore' ? [...new Set(texts.flatMap(text => findDlpTokens(text).map(found => found.token)))] : [];
  const values = new Map<string, string>();
  let degraded = false;
  if (tokens.length > 0) {
    if (!detokenize) {
      degraded = true;
    } else {
      try {
        for (let at = 0; at < tokens.length; at += DLP_DETOKENIZE_CHUNK) {
          for (const [token, value] of await detokenize(tokens.slice(at, at + DLP_DETOKENIZE_CHUNK))) {
            values.set(token, value);
          }
        }
      } catch {
        values.clear();
        degraded = true;
      }
    }
  }
  return { results: texts.map(text => rewriteDlpTokens(text, values, destination)), degraded };
}

/** Every string inside a JSON-like value (objects and arrays, any depth), in a fixed order. */
export function collectStringLeaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(item => collectStringLeaves(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => collectStringLeaves(item, out));
  return out;
}

/** `value` with its string leaves replaced by `next`, taken in the order collectStringLeaves gives. */
export function replaceStringLeaves<T>(value: T, next: readonly string[]): T {
  let at = 0;
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return next[at++];
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item)]));
    return node;
  };
  return walk(value) as T;
}

/** rewriteDlpForEgress over every string inside a JSON-like value; the totals are summed. */
export async function rewriteDlpInValue<T>(
  value: T,
  mode: DlpEgressMode,
  detokenize?: DlpDetokenize,
): Promise<{ value: T; restored: number; placeholders: number; degraded: boolean }> {
  const leaves = collectStringLeaves(value);
  if (!leaves.some(leaf => leaf.includes('dlp1'))) {
    return { value, restored: 0, placeholders: 0, degraded: false };
  }
  const { results, degraded } = await rewriteDlpForEgress(leaves, mode, detokenize);
  return {
    value: replaceStringLeaves(value, results.map(result => result.text)),
    restored: results.reduce((sum, result) => sum + result.restored, 0),
    placeholders: results.reduce((sum, result) => sum + result.placeholders, 0),
    degraded,
  };
}

/** Placeholder mode over every string inside a JSON-like value; the value itself when it holds no token. */
export function stripDlpInValue<T>(value: T): T {
  const leaves = collectStringLeaves(value);
  return leaves.some(leaf => leaf.includes('dlp1')) ? replaceStringLeaves(value, leaves.map(stripDlpTokens)) : value;
}
