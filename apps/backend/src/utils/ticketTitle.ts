/**
 * A ticket's TITLE is an UnreadableString (UNREADABLE_PRISMA_COLUMNS: Ticket.title), like its
 * description: the backend carries it and never reads it. What it decides on instead:
 *
 * - `Ticket.titleHash`: the title's keyed hash (fact `subjectHash`: the title without Re: / Fwd:
 *   prefixes, keyed textHash). Every title write sets it (ticketTitleHash), so equal titles find
 *   each other without reading either.
 * - A TITLE activity carries no text: `{ field: 'title' }` (the log shows "updated the title").
 *   Whether the title changed is decided on the two titles' digests (sameUnreadableText).
 */
import { UnreadableString, derive, joinTextTemplate } from '@xyne/spec';
import { readFacts } from '@/database/readFacts';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { asUnreadable, sameUnreadableText } from './descriptionActivity';

/** A title as a caller has it: sealed (read through db, or from a contract) or request text. */
type Title = UnreadableString | string | null | undefined;

/** The keyed hash of each title (fact `subjectHash`) for Ticket.titleHash, in order; null for a blank or missing title. */
export async function ticketTitleHashes(titles: readonly Title[], workspaceId: string): Promise<(string | null)[]> {
  const facts = await readFacts(
    'Ticket',
    titles.map(title => ({ title: asUnreadable(title) })),
    { title: { subjectHash: derive.subjectHash } },
    workspaceId,
  );
  return facts.map(fact => fact.title?.subjectHash ?? null);
}

/** The keyed hash of a title (fact `subjectHash`) for Ticket.titleHash; null when it is blank. */
export async function ticketTitleHash(title: Title, workspaceId: string): Promise<string | null> {
  if (title === null || title === undefined) return null;
  const [hash] = await ticketTitleHashes([title], workspaceId);
  return hash;
}

/**
 * `{ title, titleHash }` to write for a new title: the title as given (the database layer seals a
 * plain string) and its hash. Spread into a ticket create / update's data.
 */
export async function ticketTitleWrite<T extends UnreadableString | string>(
  title: T,
  workspaceId: string,
): Promise<{ title: T; titleHash: string | null }> {
  return { title, titleHash: await ticketTitleHash(title, workspaceId) };
}

/** The TITLE activity value for a change from `previous` to `next`, or null when the title is the same (equal digests). */
export async function titleActivityValue(previous: Title, next: Title, workspaceId: string): Promise<{ field: 'title' } | null> {
  if (await sameUnreadableText(asUnreadable(previous), asUnreadable(next), workspaceId)) return null;
  return { field: 'title' };
}

/**
 * Sealed text with a ticket's title in it: `before`, the title (trimmed), `after`; `fallback`
 * (e.g. its xyneId) stands in for an empty title. For a sealed column (a message's content) or an
 * LLM prompt part. Built by compose: a box is always truthy, so `title || xyneId` cannot decide it.
 */
export async function composeWithTicketTitle(
  parts: { before?: string; title: Title; fallback: string; after?: string },
  workspaceId: string,
): Promise<UnreadableString> {
  const result = await composeSafe(
    {
      template: joinTextTemplate,
      inputs: {
        parts: [
          ...(parts.before ? [parts.before] : []),
          { sealed: asUnreadable(parts.title), steps: ['trim' as const], fallback: parts.fallback },
          ...(parts.after ? [parts.after] : []),
        ],
      },
    },
    { workspaceId },
  );
  if (result.unchanged) throw new Error('composeWithTicketTitle: a result came back unchanged');
  return result.value;
}

/** A ticket's title, or `fallback` (e.g. its xyneId) when it is empty, as sealed text (composeWithTicketTitle). */
export async function ticketTitleOr(title: Title, fallback: string, workspaceId: string): Promise<UnreadableString> {
  return composeWithTicketTitle({ title, fallback }, workspaceId);
}
