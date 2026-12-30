import { CLAW_API_BASE } from '../../../services/claw/clawRequest';
import { xyneAIStreamManager } from '../../../services/XyneAI/XyneAIStreamManager';

/** How soon a stream that ended is opened again. */
const STREAM_RETRY_MS = 3000;
const UNSUPPORTED_BACKOFF_MS = 5 * 60 * 1000;

/** How serving a set of runs ended. */
type Outcome = 'ended' | 'refused';

/** Who hears that a conversation's artifacts changed; null for any conversation's. */
const artifactListeners = new Set<(conversationId: string | null) => void>();
const artifactsChanged = (conversationId: string | null): void =>
  artifactListeners.forEach(listener => listener(conversationId));

/** Hears the server say a conversation's artifacts changed — null after the stream
 *  (re)opens, as anything said while it was down is gone. */
export function subscribeToArtifactChanges(
  listener: (conversationId: string | null) => void,
): () => void {
  artifactListeners.add(listener);
  return () => artifactListeners.delete(listener);
}

export function streamingRunIds(): string[] {
  const ids = new Set<string>();
  for (const state of xyneAIStreamManager.getAllActiveStreams().values()) {
    if (state.status !== 'streaming') continue;
    const runId = state.traceId?.trim();
    if (runId) ids.add(runId);
  }
  return Array.from(ids);
}

function parsed(data: readonly string[]): unknown {
  try {
    return JSON.parse(data.join('\n'));
  } catch {
    return null;
  }
}

/** Hears which conversations' artifacts changed, until the stream ends or `signal` aborts. */
async function stream(runIds: readonly string[], signal: AbortSignal): Promise<Outcome> {
  // SSE: fetch for a readable body, as the conversation's live stream does.
  // eslint-disable-next-line local-rules/no-fetch-use-axios
  const res = await fetch(
    `${CLAW_API_BASE}/api/v1/surface/artifacts/stream?runIds=${encodeURIComponent(runIds.join(','))}`,
    { credentials: 'include', headers: { Accept: 'text/event-stream' }, signal },
  );
  if ([401, 403, 404].includes(res.status)) return 'refused';
  if (!res.ok || !res.body) return 'ended';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return 'ended';
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (data.length === 0) continue;
      const body = parsed(data);
      if (event === 'ready') {
        // A server that says when artifacts change; fetched once now, for whatever
        // changed while no stream was open.
        if (typeof body === 'object' && body !== null && 'artifacts' in body && body.artifacts) {
          artifactsChanged(null);
        }
      } else if (event === 'artifacts') {
        const conversationId =
          typeof body === 'object' && body !== null && 'conversationId' in body
            ? body.conversationId
            : null;
        if (typeof conversationId === 'string') artifactsChanged(conversationId);
      }
    }
  }
}

/**
 * Hears the server about this window's Xyne AI runs while any streams: one stream
 * says when a run's conversation's artifacts change. The runs changing opens it afresh.
 */
export function startArtifactStream(): () => void {
  let stopped = false;
  let serving: { key: string; abort: AbortController } | null = null;
  let pausedUntil = 0;
  let retryTimer: number | undefined;

  const refresh = (): void => {
    if (stopped) return;
    const key = Date.now() >= pausedUntil ? streamingRunIds().join(',') : '';
    if (serving?.key === key) return;
    serving?.abort.abort();
    serving = null;
    if (!key) return;
    const abort = new AbortController();
    serving = { key, abort };
    void stream(key.split(','), abort.signal)
      .catch((): Outcome => 'ended')
      .then(outcome => {
        // Replaced meanwhile, by other runs or none.
        if (serving?.abort !== abort) return;
        serving = null;
        if (outcome === 'refused') pausedUntil = Date.now() + UNSUPPORTED_BACKOFF_MS;
        window.clearTimeout(retryTimer);
        retryTimer = window.setTimeout(
          refresh,
          outcome === 'refused' ? UNSUPPORTED_BACKOFF_MS : STREAM_RETRY_MS,
        );
      });
  };

  const unsubscribeRuns = xyneAIStreamManager.subscribe(refresh);
  refresh();
  return () => {
    stopped = true;
    window.clearTimeout(retryTimer);
    serving?.abort.abort();
    unsubscribeRuns();
  };
}
