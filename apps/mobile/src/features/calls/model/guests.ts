/**
 * Guests: people outside the workspace, invited to a scheduled call by email.
 *
 * `splitGuestEntries` and `extractEmail` are the web app's (dashboard
 * `utils/participantUtils.ts`), copied as they are, so a pasted list splits
 * the same way in both apps.
 */

/** The web app's check for a guest's address. */
const GUEST_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The body of the email guests get; the backend adds the call's details under it. As the web app sends it. */
export const GUEST_INVITATION_BODY_HTML = "<p>You've been invited to a call. Details below.</p>";

/** "Jane <JANE@x.com>" → "jane@x.com". */
export function extractEmail(input: string): string {
  const trimmed = input.trim();
  const angleMatch = /<([^>]+)>/.exec(trimmed);
  return angleMatch && angleMatch[1] ? angleMatch[1].trim().toLowerCase() : trimmed.toLowerCase();
}

/**
 * Split a typed or pasted guest list into entries, each a plain address or "Name <email>".
 * Bare words right before an address are read as its display name, so
 * "Jane Doe jane@x.com" stays one entry and "Alice <a@x.com> Bob <b@y.com>" is two.
 */
export function splitGuestEntries(input: string): string[] {
  return input
    .split(/[,;\n]+/)
    .flatMap(part => attachDisplayNames(part.match(/<[^>]*>|[^\s<]+/g) ?? []));
}

/** Folds the words leading up to each address (bare or `<addr>`) into it as `Name <addr>`. */
function attachDisplayNames(tokens: string[]): string[] {
  const entries: string[] = [];
  let name: string[] = [];
  for (const token of tokens) {
    if (!token.includes('@')) {
      name.push(token);
      continue;
    }
    const address = token.replace(/^<|>$/g, '');
    entries.push(name.length > 0 ? `${name.join(' ')} <${address}>` : address);
    name = [];
  }
  return [...entries, ...name];
}

/**
 * Reads typed guests into addresses to add, and the entries that aren't
 * addresses, to leave in the field. Ones already added are skipped.
 */
export function parseGuests(
  input: string,
  existing: readonly string[],
): { added: string[]; invalid: string[] } {
  const added: string[] = [];
  const invalid: string[] = [];
  for (const entry of splitGuestEntries(input)) {
    const email = extractEmail(entry);
    if (!email) continue;
    if (!GUEST_EMAIL.test(email)) {
      invalid.push(entry.trim());
    } else if (!existing.includes(email) && !added.includes(email)) {
      added.push(email);
    }
  }
  return { added, invalid };
}
