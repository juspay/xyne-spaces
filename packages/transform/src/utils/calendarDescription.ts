// The managed "Join Xyne Call" block in a Google Calendar event's description (Xyne Call Link
// Auto-Injection). Built here because the description is sealed: the backend asks compose
// (calendarManagedDescription) to upsert the block, and never reads the description itself.

export const MANAGED_DESCRIPTION_START = '<!-- xyne-call:start -->';
export const MANAGED_DESCRIPTION_END = '<!-- xyne-call:end -->';

/** Escapes a URL for safe use inside an HTML attribute in the event description. */
export function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildManagedBlock(roomLink: string): string {
  // Google Calendar's description field renders a small safe subset of HTML
  // (bold, links, line breaks) in both Web and mobile clients, so this shows
  // as a clean clickable "Join Xyne Call" link instead of a raw pasted URL.
  const href = escapeHtmlAttribute(roomLink);
  return `${MANAGED_DESCRIPTION_START}\n<b>𝓧  <a href="${href}">Join Xyne Call</a></b>\n${MANAGED_DESCRIPTION_END}`;
}

/**
 * Idempotently upsert the managed block inside an event description,
 * preserving all other content. Replaces an existing block in place, or
 * appends a new one if none exists yet.
 */
export function upsertManagedDescription(existingDescription: string | undefined | null, roomLink: string): string {
  const block = buildManagedBlock(roomLink);
  const description = existingDescription ?? '';
  const startIdx = description.indexOf(MANAGED_DESCRIPTION_START);
  const endIdx = description.indexOf(MANAGED_DESCRIPTION_END);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = description.slice(0, startIdx);
    const after = description.slice(endIdx + MANAGED_DESCRIPTION_END.length);
    return `${before}${block}${after}`;
  }

  if (description.trim().length === 0) return block;
  return `${description}\n\n${block}`;
}
