/**
 * Reader for claw's live conversation stream
 * (`GET /xyne-ai/v2/conversations/:convId/live`), shared by every surface that
 * watches a run it is not driving.
 *
 * This was extracted from `XyneAIStreamManager.attachLiveViewer`, which was the
 * only consumer until artifact apps needed to watch agent runs too. It is worth
 * having in one place because the details are not obvious and getting any of
 * them wrong fails quietly:
 *
 *  - the framing is named-event SSE (`event:` + one or more `data:` lines,
 *    flushed on a blank line), unlike the driving `/xyne-ai` stream, which is
 *    unnamed `data:`-only and parsed by the stream worker;
 *  - `: ping` heartbeats keep the connection alive through istio and must be
 *    skipped, not parsed;
 *  - a silent EOF is normal (proxy timeouts, pod rotation) and must be retried,
 *    because the server replays a Postgres snapshot on reconnect and heals the
 *    missed window — Redis pub/sub itself has no replay;
 *  - the retry budget resets whenever an event actually arrives, so a long,
 *    healthy run is never cut off by an early reconnect;
 *  - a `live-disabled` event or a 404 means there is no live stream for this
 *    viewer at all: reconnecting can't change that, so the loop stops and says so.
 *
 * `fetch` rather than axios because the browser needs a readable response body,
 * and rather than `EventSource` so this works identically everywhere without
 * depending on that API.
 *
 * Claw transit runs (packages/xyne-claw-shared/browser/transit.ts): `ENC:s1` chunks are
 * decrypted and the cards' markers opened here, in order, before `onEvent`. Only a tab of the
 * browser that started the run holds its key; elsewhere the chunks stay unreadable and the
 * answer arrives when the transcript is fetched (and opened) at `done`.
 */

import {
  LiveDeltaChunks,
  TransitReader,
} from '../../../../../packages/xyne-claw-shared/browser/transit';
import { CLAW_API_BASE } from '../claw/clawRequest';
import { BASE_URL } from '../clients/apiClient';

/** One live event with its transit content opened; anything else passes as it came. */
async function openLiveEvent(
  transit: TransitReader,
  conversationId: string,
  event: string,
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const delta = event === 'delta' ? LiveDeltaChunks.safeParse(data).data : undefined;
  if (delta) {
    const chunks = await Promise.all(
      delta.chunks.map(async c =>
        c.delta?.startsWith('ENC:s1|')
          ? {
              ...c,
              delta: await transit
                .text(c.delta, c.partId, c.type === 'reasoning' ? 'reasoning' : 'text')
                .catch(() => ''),
            }
          : c,
      ),
    );
    return { ...data, chunks };
  }
  if (event === 'snapshot' || event === 'invocation') {
    return transit.openMarkers(conversationId, data).catch(() => data);
  }
  return data;
}

/** Silent EOFs to ride out before giving up. Reset on any received event. */
const MAX_RECONNECTS = 3;
const RECONNECT_DELAY_MS = 2000;

export interface LiveConversationStreamOptions {
  conversationId: string;
  agentSlug: string;
  /** Aborts the in-flight fetch. */
  signal: AbortSignal;
  /**
   * True once the caller considers the stream finished (typically on `done`).
   * Checked between reads so a terminal event stops the loop immediately rather
   * than after the next reconnect.
   */
  isClosed: () => boolean;
  onEvent: (event: string, data: Record<string, unknown>) => void;
}

/**
 * How the stream ended: `ended` (closed, aborted, or the retry budget ran out) or
 * `unavailable` (the server has no live stream for this viewer: `live-disabled` or 404).
 */
export type LiveStreamEnd = 'ended' | 'unavailable';

/**
 * Consume the stream until it ends, the caller closes it, the retry budget is
 * exhausted, or the server says there is no live stream. Resolves either way —
 * it never rejects, so callers can rely on their own terminal handling rather
 * than a catch block.
 *
 * Resolving does NOT mean the run finished: a caller that has not seen a `done`
 * must reconcile against the backend rather than assume completion (by polling,
 * when the stream was `unavailable`).
 */
export async function consumeConversationLiveStream(
  options: LiveConversationStreamOptions,
): Promise<LiveStreamEnd> {
  const { conversationId, agentSlug, signal, isClosed, onEvent } = options;
  let reconnects = 0;
  let unavailable = false;
  const transit = new TransitReader(
    `${CLAW_API_BASE}/api/v1/agent-chat/${encodeURIComponent(agentSlug)}/chat`,
    {},
  );
  // Events are opened one after another and delivered in the order they came.
  let queue: Promise<void> = Promise.resolve();
  const deliver = (event: string, data: Record<string, unknown>): void => {
    queue = queue
      .then(async () => onEvent(event, await openLiveEvent(transit, conversationId, event, data)))
      .catch(() => undefined);
  };

  while (!isClosed() && !signal.aborted) {
    try {
      // SSE stream: must use fetch for a readable response body
      // (`res.body.getReader()`) — axios can't stream in the browser.
      // eslint-disable-next-line local-rules/no-fetch-use-axios
      const res = await fetch(
        // scope=conversation: an in-flight turn may belong to whichever agent
        // the user last switched to, not the one this viewer was opened with.
        `${BASE_URL}/xyne-ai/v2/conversations/${encodeURIComponent(conversationId)}/live?agentSlug=${encodeURIComponent(agentSlug)}&scope=conversation`,
        {
          credentials: 'include',
          headers: { Accept: 'text/event-stream' },
          signal,
        },
      );

      if (res.status === 404) {
        unavailable = true;
        break;
      }
      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = '';
        let dataLines: string[] = [];

        const flush = (): void => {
          if (currentEvent && dataLines.length > 0) {
            let parsed: Record<string, unknown> = {};
            try {
              parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
            } catch {
              parsed = {};
            }
            if (currentEvent === 'live-disabled') unavailable = true;
            else reconnects = 0; // events are flowing — reset the retry budget
            deliver(currentEvent, parsed);
          }
          currentEvent = '';
          dataLines = [];
        };

        for (;;) {
          const { done, value } = await reader.read();
          if (done || isClosed() || unavailable) break;
          buffer += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nl).replace(/\r$/, '');
            buffer = buffer.slice(nl + 1);
            if (line === '') {
              flush();
              continue;
            }
            if (line.startsWith(':')) continue; // heartbeat
            if (line.startsWith('event:')) currentEvent = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
          }
        }
      }
    } catch {
      /* aborted or network error — fall through to the retry decision */
    }

    await queue;
    if (unavailable || isClosed() || signal.aborted) break;
    reconnects += 1;
    if (reconnects > MAX_RECONNECTS) break;
    await new Promise(resolve => setTimeout(resolve, RECONNECT_DELAY_MS));
  }
  await queue;
  return unavailable ? 'unavailable' : 'ended';
}
