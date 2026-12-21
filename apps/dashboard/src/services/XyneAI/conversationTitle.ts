/**
 * A chat's title in a list. Claw may store a generated title as a reference marker this browser
 * opens; beside it comes the chat's first message (itself text or a marker) to show until the
 * title is written. A renamed or older title is plain text and is shown as it is.
 */
import { privateRefOf } from '../../../../../packages/xyne-claw-shared/browser/transit';
import type { ConversationHistory } from '../../components/Chat/XyneAISidebar/utils/XyneAITypes';
import type { ListMarkerReader, ListMarkerRow } from '../claw/listMarkers';
import { wholeMarkerId } from '../claw/markerText';

/** What a chat without a title shows. */
export const UNTITLED_CHAT = 'New Chat';
/** How much of a chat's first message stands in for its title. */
export const TITLE_FALLBACK_CHARS = 80;

/** A listed title that is a marker: what to open for it, for which agent. */
export interface SealedTitle {
  /** The agent whose references these are. */
  slug: string;
  /** The title's reference; none when the marker is not one a title may be. */
  titleId?: string;
  /** The first message's reference, when it is a marker. */
  fallbackId?: string;
  /** The first message, when it is plain text. */
  fallbackText?: string;
}

/**
 * The sealed title of a listed chat, when its `title` is a marker; none for a plain title. Only
 * a private reference is taken as a title: any other marker is not opened, and the chat shows
 * its first message instead.
 */
export function sealedTitleOf(row: {
  title: string;
  titleAgentSlug?: string | null | undefined;
  titleFallback?: string | null | undefined;
  agentSlug: string;
}): SealedTitle | undefined {
  if (!wholeMarkerId(row.title)) return undefined;
  const titleId = privateRefOf(row.title);
  const fallbackId = wholeMarkerId(row.titleFallback);
  const fallbackText = fallbackId ? undefined : row.titleFallback?.trim();
  return {
    slug: row.titleAgentSlug || row.agentSlug,
    ...(titleId ? { titleId } : {}),
    ...(fallbackId ? { fallbackId } : {}),
    ...(fallbackText ? { fallbackText } : {}),
  };
}

/** What to open for a sealed title: the title and the first message together. */
export function sealedTitleRow(sealed: SealedTitle, conversationId: string): ListMarkerRow {
  return {
    slug: sealed.slug,
    conversationId,
    ids: [sealed.titleId, sealed.fallbackId].filter((id): id is string => id !== undefined),
    // A title is written a little after its chat starts; the first message is there at once.
    ...(sealed.titleId ? { retryIds: [sealed.titleId] } : {}),
  };
}

const oneLine = (text: string | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

/**
 * The title to show for a sealed title: the opened title, else the start of the chat's first
 * message, else `UNTITLED_CHAT`.
 */
export function sealedTitleText(sealed: SealedTitle, read: Pick<ListMarkerReader, 'text'>): string {
  const title = oneLine(sealed.titleId ? read.text(sealed.titleId) : undefined);
  if (title) return title;
  const fallback = oneLine(sealed.fallbackId ? read.text(sealed.fallbackId) : sealed.fallbackText);
  return fallback ? fallback.slice(0, TITLE_FALLBACK_CHARS) : UNTITLED_CHAT;
}

/**
 * The chats whose title this browser opened that match `query`, from list pages loaded without
 * a search. The server's title search reads plain titles only; these rows join its results.
 */
export function openedTitleMatches(
  loaded: readonly ConversationHistory[],
  query: string,
  opened: Pick<ListMarkerReader, 'text'>,
): ConversationHistory[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return loaded.filter(
    row =>
      row.sealedTitle?.titleId !== undefined &&
      (opened.text(row.sealedTitle.titleId) ?? '').toLowerCase().includes(q),
  );
}
