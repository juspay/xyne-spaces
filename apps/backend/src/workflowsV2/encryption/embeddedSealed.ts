/**
 * Sealed values inside longer text.
 *
 * A workflow definition is plain, a run's values are sealed. When the author's text holds a ref
 * (`"Done {{trigger.note}}"`), the engine writes the value into the text, and a sealed value
 * would end up glued to plain text: one string that is neither readable nor one ciphertext, with
 * no sure end to the ciphertext (base64 runs into the letters after it).
 *
 * So the engine is given this resolver (ExecutorOptions.variableResolver): it puts each sealed
 * value into the text between two marks no text holds, and everything else as the SDK does.
 * Where the text is used or stored (sealedInput.ts, storedRunJson.ts, sealedEvaluation.ts),
 * `joinSealed` has the encryption service build the whole text (compose template `workflowText`)
 * and answers with one ciphertext. Nothing here opens a value.
 */
import {
  VariableResolver,
  isPureRef,
  resolvePath,
  tokenize,
  type WorkflowContext,
} from '@xyne/workflow-sdk';
import { UnreadableString, workflowTextTemplate } from '@xyne/spec';
import { composeBatch } from '@/services/encryption/unreadableBuilder';
import { isStorageCiphertext, storedOf } from './workflowTransit';

/** Private-use characters: around a sealed value inside text, and nowhere else. */
const OPEN = '\uE000';
const CLOSE = '\uE001';
/** Storage ciphertext as it sits inside longer text: `ENC:v1|<dekId>|<base64>`, never transit (`tk-…`). */
export const STORED_CIPHERTEXT_PATTERN = 'ENC:v1\\|(?!tk-)[^|\\s\\uE000\\uE001]+\\|[A-Za-z0-9+/=]+';
const EMBEDDED = new RegExp(`${OPEN}(${STORED_CIPHERTEXT_PATTERN})${CLOSE}`, 'g');
/** EMBEDDED for a test: a global pattern keeps its position between calls. */
const HOLDS_EMBEDDED = new RegExp(EMBEDDED.source);
/** The marks as they sit in a URL: percent-encoded (UTF-8), the sealed value between them encoded too. */
export const URL_OPEN = encodeURIComponent(OPEN);
export const URL_CLOSE = encodeURIComponent(CLOSE);

export class EmbeddedSealedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmbeddedSealedError';
  }
}

/** A sealed value marked, so it can sit inside longer text and still be told apart (joinSealed). */
export const markSealed = (ciphertext: string): string => `${OPEN}${ciphertext}${CLOSE}`;

/** A value as the SDK writes it into text (stringifyForTemplate), with each sealed value in it marked. */
export function textOf(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return isStorageCiphertext(value) ? markSealed(value) : value;
  if (typeof value === 'object' && !(value instanceof Date)) {
    try {
      return JSON.stringify(value, (_key, inner: unknown) =>
        isStorageCiphertext(inner) ? markSealed(inner) : inner
      );
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** The SDK's resolver, but a sealed value written into text is marked, so the text can be joined later. */
export class SealedVariableResolver extends VariableResolver {
  override resolveString(value: string, context: WorkflowContext): unknown {
    if (!value.includes('{{') || isPureRef(value)) return super.resolveString(value, context);
    let result = '';
    for (const token of tokenize(value)) {
      result += token.kind === 'literal' ? token.text : textOf(resolvePath(context, token.path));
    }
    return result;
  }
}

/** Whether `value` is text with a marked sealed value in it. */
export function holdsEmbeddedSealed(value: unknown): value is string {
  return typeof value === 'string' && value.includes(OPEN) && HOLDS_EMBEDDED.test(value);
}

/** Whether `value` is sealed text, as a whole value or marked inside other text, or holds some at any depth. */
export function holdsSealed(value: unknown): boolean {
  if (typeof value === 'string') return isStorageCiphertext(value) || holdsEmbeddedSealed(value);
  if (value instanceof UnreadableString) return true;
  if (Array.isArray(value)) return value.some(holdsSealed);
  if (value && typeof value === 'object') return Object.values(value).some(holdsSealed);
  return false;
}

/** The sealed value a piece of a URL holds once percent-decoded (a query value, or what sits between the URL marks); null when it is not one. */
export function urlPieceCiphertext(encoded: string): string | null {
  try {
    const text = decodeURIComponent(encoded);
    return isStorageCiphertext(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * `text` with each sealed value in it (the whole text when it is one, each marked value
 * otherwise) replaced by `swap`'s answer; null when it holds none.
 */
export function swapSealedIn(text: string, swap: (ciphertext: string) => string): string | null {
  return isStorageCiphertext(text) ? swap(text) : swapMarked(text, swap);
}

function swapMarked(text: string, swap: (ciphertext: string) => string): string | null {
  return holdsEmbeddedSealed(text)
    ? text.replace(EMBEDDED, (_match, ciphertext: string) => swap(ciphertext))
    : null;
}

type Part = { sealed: boolean; text: string };

function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  let last = 0;
  for (const match of text.matchAll(EMBEDDED)) {
    if (match.index > last) parts.push({ sealed: false, text: text.slice(last, match.index) });
    parts.push({ sealed: true, text: match[1] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ sealed: false, text: text.slice(last) });
  return parts;
}

/**
 * Each text of `texts` as one ciphertext: its plain parts and its marked sealed values, joined by
 * the encryption service in one call. A text with no marked value comes back as it is.
 */
export async function joinSealedTexts(
  texts: readonly string[],
  workspaceId: string
): Promise<string[]> {
  const out = [...texts];
  const requests: { at: number; request: Parameters<typeof composeBatch>[0][number] }[] = [];
  texts.forEach((text, at) => {
    if (!holdsEmbeddedSealed(text)) return;
    const parts = partsOf(text);
    if (parts.length === 1) {
      out[at] = parts[0].text;
      return;
    }
    // Every part is a value, so no part is ever read as a placeholder.
    requests.push({
      at,
      request: {
        template: workflowTextTemplate,
        inputs: {
          template: UnreadableString.make(parts.map((_part, i) => `{{p${i}}}`).join('')),
          values: parts.map((part, i) => ({
            name: `p${i}`,
            value: part.sealed ? UnreadableString.make(part.text) : part.text,
          })),
        },
      },
    });
  });
  const results = await composeBatch(
    requests.map(({ request }) => request),
    { workspaceId }
  );
  results.forEach((result, i) => {
    // A marked value is ciphertext, so the text built from it is ciphertext too.
    const stored = result.unchanged || !('value' in result) ? null : storedOf(result.value);
    if (stored === null)
      throw new EmbeddedSealedError('the encryption service built no sealed text');
    out[requests[i].at] = stored;
  });
  return out;
}

/** `text` as one ciphertext when it holds marked sealed values; as it is otherwise. */
export async function joinSealed(text: string, workspaceId: string): Promise<string> {
  const [joined] = await joinSealedTexts([text], workspaceId);
  return joined;
}
