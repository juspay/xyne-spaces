import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../../packages/xyne-claw-shared/browser/transit', () => ({
  LiveDeltaChunks: { safeParse: () => ({ data: undefined }) },
  TransitReader: class {
    openMarkers(_c: string, data: unknown): Promise<unknown> {
      return Promise.resolve(data);
    }
  },
}));
vi.mock('../../claw/clawRequest', () => ({ CLAW_API_BASE: 'http://claw' }));
vi.mock('../../clients/apiClient', () => ({ BASE_URL: 'http://test' }));

const { consumeConversationLiveStream } = await import('../liveConversationStream');

function sse(text: string): Response {
  return new Response(new Blob([text]).stream(), { status: 200 });
}

function consume(
  fetchMock: ReturnType<typeof vi.fn>,
  events: string[] = [],
): Promise<'ended' | 'unavailable'> {
  vi.stubGlobal('fetch', fetchMock);
  return consumeConversationLiveStream({
    conversationId: 'app_x',
    agentSlug: 'helper',
    signal: new AbortController().signal,
    isClosed: () => false,
    onEvent: name => events.push(name),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('consumeConversationLiveStream', () => {
  it('stops at once on a 404, without reconnecting', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('', { status: 404 })));
    expect(await consume(fetchMock)).toBe('unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops on a live-disabled event, delivering it, without reconnecting', async () => {
    const events: string[] = [];
    const fetchMock = vi.fn(() => Promise.resolve(sse('event: live-disabled\ndata: {}\n\n')));
    expect(await consume(fetchMock, events)).toBe('unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['live-disabled']);
  });

  it('still reconnects after a silent EOF, then gives up as ended', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() => Promise.resolve(sse(': ping\n\n')));
    const done = consume(fetchMock);
    await vi.runAllTimersAsync();
    expect(await done).toBe('ended');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
