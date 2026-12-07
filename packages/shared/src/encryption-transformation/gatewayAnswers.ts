/**
 * Facts from answers that come back through the egress gateway, which encrypts every string of an
 * answer for the backend's lane. The backend lifts the encrypted values it needs out of the answer
 * and the encryption service runs these on their plaintext, so the backend gets the values its
 * logic reads (an id, a link, an error code, an AI reply read as the backend read it).
 */

/**
 * One token: an id (a Graph message id, an `<…@…>` internet message id), an error code, a choice
 * key. Printable ASCII without whitespace, at most 512 characters: never a sentence.
 */
const TOKEN = /^[\x21-\x7E]{1,512}$/;

/** The text as one token (trimmed), or null when it is anything else. */
export function extractToken(text: string): string | null {
  const value = text.trim();
  return TOKEN.test(value) ? value : null;
}

const MAX_URL_LENGTH = 4096;

/** The text as one https URL (trimmed), or null when it is anything else. */
export function extractHttpsUrl(text: string): string | null {
  const value = text.trim();
  if (value.length === 0 || value.length > MAX_URL_LENGTH || /\s/.test(value)) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/**
 * An AI reply's JSON object, read the way the email classification reads it
 * (emailClassificationService.parseClassificationOutput): `<think>` blocks and markdown code
 * fences stripped, the `{…}` span parsed. `{}` when there is none or it does not parse.
 */
export function parseJsonReplyObject(content: string): Record<string, unknown> {
  const cleaned = content
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return {};

  try {
    return JSON.parse(jsonMatch[0]) as Record<string, unknown>;
  } catch {
    return {};
  }
}
