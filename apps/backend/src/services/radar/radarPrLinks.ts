import { DatabaseClient } from '@/database/client';
import { normalisePrUrl } from '@xyne/transform';
import { logger } from '@/utils/logger';
import type { RadarScope } from '@/services/radar/radarScope';

const prisma = DatabaseClient.getInstance();
const TAG = '[RADAR-PR-LINKS]';

/**
 * True when an item is plainly about a DIFFERENT pull request, so a merge of
 * this one must never settle it. A link anywhere (title or summary) decides it;
 * a number only counts in the title, because the summary is model-written prose
 * that may mention an earlier PR in passing ("follow-up to PR #2600").
 * An item naming no PR at all is not "another PR" — that is for the model.
 *
 * Title and summary are sealed: their PR links and numbers come as facts
 * (prRefUrls, prRefNumbers).
 */
export function namesAnotherPr(
  refs: { urls: readonly string[]; titleNumbers: readonly number[] },
  prUrl: string | null,
  prNumber: number,
): boolean {
  if (refs.urls.length > 0) return !(prUrl && refs.urls.includes(prUrl));
  return refs.titleNumbers.length > 0 && !refs.titleNumbers.includes(prNumber);
}

interface WindowMessage {
  messageId: string;
  conversationId: string;
  /** The message's links (the allUrls fact: its content is sealed). */
  urls: readonly string[];
  createdAt: Date;
  workspaceId: string;
}

/** The distinct PRs among a message's links, canonicalised. */
function prUrlsOf(urls: readonly string[]): string[] {
  return [...new Set(urls.map(normalisePrUrl).filter((url): url is string => url !== null))];
}

/**
 * Remembers which Radar scope each PR link was posted in, so a merge can find
 * the threads to judge with one indexed lookup instead of searching chat.
 *
 * Called on every window the worker reads, before the gate, so a link is
 * recorded even in a pass the parser skips. Best-effort: it never throws, and
 * a replayed window is absorbed by the (messageId, prUrl) unique key.
 */
export async function recordPrLinks(scope: RadarScope, window: WindowMessage[]): Promise<void> {
  try {
    const rows = window.flatMap(m =>
      prUrlsOf(m.urls).map(prUrl => ({
        workspaceId: m.workspaceId,
        prUrl,
        scopeKey: scope.key,
        channelId: scope.channelId,
        conversationId: m.conversationId,
        messageId: m.messageId,
        postedAt: m.createdAt,
      })),
    );
    if (rows.length === 0) return;
    await prisma.radarPrLink.createMany({ data: rows, skipDuplicates: true });
  } catch (error) {
    logger.warn(`${TAG} recording PR links failed`, {
      scope: scope.key,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
