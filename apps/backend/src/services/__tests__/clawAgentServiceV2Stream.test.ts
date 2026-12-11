/**
 * The flipped run-start client: runClawAgentStream now POSTs the canonical
 * POST /claw/api/v2/runs and reads the T-08 conversation events stream — this
 * suite pins the TRANSLATION, i.e. that the SSE frames this service writes to
 * its own response (what XyneAIStreamManager consumes) are the ones the legacy
 * /run/stream pipe produced.
 *
 * Both HTTP calls are scripted at global fetch: the POST answers a 202 in the
 * T-01 shape, and the GET events stream plays a scripted T-08 frame sequence.
 * The claw-auth side of the contract (that the same request yields the same
 * dispatch) is pinned by claw-auth's own dual-route equivalence suite.
 */

jest.mock('@/config/env', () => ({
  config: {
    xyneAiExtended: { url: 'https://ai.example/extended' },
    xyneClaw: { authUrl: 'http://claw-auth.test' },
  },
}));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/claw/jwt', () => ({ spacesCanSign: () => true }));
jest.mock('@/claw/serviceAuth', () => ({ serviceAuthHeaders: () => ({}) }));
jest.mock('@/services/clawDelegationToken', () => ({
  clawDelegationHeaders: jest.fn(() => ({ 'x-delegation': 'signed' })),
}));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/apps/core/eventSubscriptionUtils', () => ({
  sendWebhookNotification: jest.fn(),
  signWebhookPayload: jest.fn(),
}));
jest.mock('@/apps/core/flowToken', () => ({
  attachXyneAiFlowToken: jest.fn((flow: unknown, userId: string) => ({ flow, tokenFor: userId })),
}));
jest.mock('@/services/encryptionService', () => ({ decrypt: jest.fn() }));
jest.mock('@/services/orgLLMCredentialService', () => ({ orgLLMCredentialService: {} }));
jest.mock('@/services/clawApprovedAction', () => ({
  approvedActionInstructions: jest.fn(() => 'approved action text'),
}));
// The shared package ships ESM; jest here doesn't transform it — and nothing
// in this suite needs the real value.
jest.mock('@xyne/shared', () => ({ OrgLLMServiceAccountPurpose: {} }));
// The sealed-prompt/egress chain drags ESM-only remark packages into jest's CJS
// runtime; this suite sends plain strings, so passthrough semantics are exact.
jest.mock('@/services/llm/sealedPrompt', () => ({
  holdsSealed: () => false,
  sealedTextValue: async (t: unknown) => t,
}));
jest.mock('@/services/encryption/egress', () => ({
  isEgressGatewayOn: () => false,
  sendExternal: jest.fn(),
  externalBody: (b: unknown) => JSON.stringify(b),
}));
jest.mock('@/services/clawUserToken', () => ({ clawUserTokenHeader: () => ({}) }));
// The shared package ships ESM; jest here doesn't transform it — and nothing
// in this suite needs the real value.

import { runClawAgentStream } from '../clawAgentService';

type Scripted = { calls: Array<{ url: string; init: RequestInit }> };

/** An SSE body that plays `frames` (already SSE-encoded strings) then idles. */
function sseBody(frames: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(enc.encode(f));
    },
  });
}

/** Like sseBody, but the stream NEVER closes on its own; `fail()` rejects the
 *  pending read the way a real fetch does when its signal aborts. */
function openEndedSseBody(frames: string[]): { stream: ReadableStream<Uint8Array>; fail: (err: unknown) => void } {
  const enc = new TextEncoder();
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      ctrl = controller;
      for (const f of frames) controller.enqueue(enc.encode(f));
      // no close(): the next read stays pending until fail()
    },
  });
  return { stream, fail: (err) => { try { ctrl.error(err); } catch { /* already ended */ } } };
}

const frame = (event: string, data: Record<string, unknown>, id?: number) =>
  `${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function scriptFetch(args: {
  accepted?: Record<string, unknown>;
  events: string[];
  /** Keep the events stream open after the frames (the real stream's shape). */
  openEnded?: boolean;
}): Scripted {
  const calls: Scripted['calls'] = [];
  global.fetch = jest.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init: init ?? {} });
    if (u.includes('/claw/api/v2/conversations/')) {
      if (args.openEnded) {
        // A real fetch rejects the pending read when its signal aborts; error
        // the controller to reproduce that, since the stream never closes.
        const open = openEndedSseBody(args.events);
        init?.signal?.addEventListener('abort', () => open.fail(new DOMException('aborted', 'AbortError')), { once: true });
        return new Response(open.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response(sseBody(args.events), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    if (u.endsWith('/claw/api/v2/runs')) {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            runId: 'run-77',
            conversationId: 'chat-c1',
            userMessageId: 'umsg-1',
            assistantMessageId: 'amsg-1',
            status: 'running',
            ...(args.accepted ?? {}),
          },
        }),
        { status: 202, headers: { 'content-type': 'application/json' } }
      );
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as unknown as typeof fetch;
  return { calls };
}

function collectorRes(): { res: { write: jest.Mock }; frames: Array<Record<string, unknown>> } {
  const frames: Array<Record<string, unknown>> = [];
  const res = {
    write: jest.fn((chunk: string) => {
      const m = /^data: ([\s\S]*)\n\n$/.exec(chunk);
      if (m?.[1]) frames.push(JSON.parse(m[1]) as Record<string, unknown>);
      return true;
    }),
  };
  return { res, frames };
}

const REQUEST = {
  userId: 'u-1',
  userName: 'Ann',
  userEmail: 'ann@example.com',
  agentSlug: 'assistant',
  query: 'do a thing',
  sessionId: 'chat-c1',
  webSearchEnabled: true,
  deepResearchEnabled: false,
  createCanvasEnabled: false,
  conversationId: 'spaces-conv-9',
  answerScope: 'mail',
  instant: true,
} as Parameters<typeof runClawAgentStream>[2];

const DONE = frame(
  'done',
  {
    status: 'completed',
    messageId: 'amsg-1',
    userMessageId: 'umsg-1',
    parentId: 'umsg-1',
    content: 'the answer',
    parts: [{ type: 'text', text: 'the answer' }],
    followUpSuggestions: ['a?', 'b?', 'c?'],
    citationTokens: ['tok-1'],
    ts: 9,
  },
  7
);

describe('runClawAgentStream on the canonical v2 contract', () => {
  it('opens the events stream BEFORE the start, so no frame can be missed', async () => {
    const scripted = scriptFetch({ events: [DONE] });
    const { res } = collectorRes();
    await runClawAgentStream({ headers: {} }, res as never, REQUEST, { includeDebug: false });
    expect(scripted.calls[0]!.url).toContain('/claw/api/v2/conversations/chat-c1/events');
    expect(scripted.calls[1]!.url).toContain('/claw/api/v2/runs');
  });

  it('sends the T-01 body: identity in the credential only, named surface fields, no dead fields', async () => {
    const scripted = scriptFetch({ events: [DONE] });
    const { res } = collectorRes();
    await runClawAgentStream({ headers: {} }, res as never, REQUEST, { includeDebug: false });
    const post = scripted.calls.find((c) => c.url.endsWith('/claw/api/v2/runs'))!;
    const body = JSON.parse(String(post.init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      agent: 'assistant',
      input: { text: 'do a thing' },
      conversation: { id: 'chat-c1' },
      source: { type: 'chat' },
      webSearchEnabled: true,
      answerScope: 'mail',
      spacesConversationId: 'spaces-conv-9',
      extendedAiUrl: 'https://ai.example/extended',
    });
    for (const gone of ['userId', 'userName', 'userEmail', 'agentConfig', 'instant', 'task', 'sessionId']) {
      expect(body[gone]).toBeUndefined();
    }
  });

  it('start frame: the conversation as sessionId, the v2 runId as traceId', async () => {
    scriptFetch({ events: [DONE] });
    const { res, frames } = collectorRes();
    await runClawAgentStream({ headers: {} }, res as never, REQUEST, { includeDebug: false });
    expect(frames[0]).toEqual({ type: 'start', sessionId: 'chat-c1', traceId: 'run-77' });
  });

  it('translates the T-08 frames into the exact legacy downstream frames', async () => {
    scriptFetch({
      events: [
        frame('open', { conversationId: 'chat-c1' }, 1),
        frame('snapshot', { messages: [] }, 2),
        frame('label', { toolLabel: 'Searching…' }, 3),
        frame('text', { delta: 'hel', chunks: [{ type: 'text', partId: 'p1', delta: 'hel' }] }, 4),
        frame('reasoning', { delta: 'hmm', chunks: [{ type: 'reasoning', partId: 'r1', delta: 'hmm' }] }, 5),
        frame('tool', { toolInvocation: { tool: 'web-search' } }, 6),
        frame('plan', { todos: [{ id: 1 }], title: 'Plan' }, 7),
        frame('attachment', { attachment: { fileName: 'a.png', mimeType: 'image/png' } }, 8),
        frame('ui_flow', { flow: { kind: 'form' } }, 9),
        DONE,
      ],
    });
    const { res, frames } = collectorRes();
    await runClawAgentStream({ headers: {} }, res as never, REQUEST, { includeDebug: false });
    expect(frames).toEqual([
      { type: 'start', sessionId: 'chat-c1', traceId: 'run-77' },
      { type: 'delta', content: 'hel', partId: 'p1' },
      { type: 'reasoning_delta', reasoningDelta: 'hmm', partId: 'r1' },
      { type: 'tool_invocation', toolInvocation: { tool: 'web-search' } },
      { type: 'plan', todos: [{ id: 1 }], title: 'Plan' },
      { type: 'attachment', attachment: { fileName: 'a.png', mimeType: 'image/png' } },
      { type: 'ui_flow', flow: { flow: { kind: 'form' }, tokenFor: 'u-1' } },
      {
        type: 'complete',
        sessionId: 'chat-c1',
        content: 'the answer',
        status: 'completed',
        messageId: 'amsg-1',
        userMessageId: 'umsg-1',
        parentId: 'umsg-1',
        followUpSuggestions: ['a?', 'b?', 'c?'],
        parts: [{ type: 'text', text: 'the answer' }],
        citationTokens: ['tok-1'],
      },
    ]);
  });

  it("another turn's done in the same conversation is NOT this run's completion", async () => {
    scriptFetch({
      events: [
        frame('done', { status: 'completed', messageId: 'someone-elses', content: 'x' }, 4),
        DONE,
      ],
    });
    const { res, frames } = collectorRes();
    await runClawAgentStream({ headers: {} }, res as never, REQUEST, { includeDebug: false });
    const completes = frames.filter((f) => f['type'] === 'complete');
    expect(completes).toHaveLength(1);
    expect(completes[0]!['messageId']).toBe('amsg-1');
  });

  it('followUpsPending: holds past complete and forwards the late follow_ups frame', async () => {
    scriptFetch({
      events: [
        frame('done', { status: 'completed', messageId: 'amsg-1', content: 'ans', followUpsPending: true }, 4),
        frame('follow_ups', { suggestions: ['x?', 'y?', 'z?'], messageId: 'amsg-1' }, 5),
      ],
    });
    const { res, frames } = collectorRes();
    await runClawAgentStream({ headers: {} }, res as never, REQUEST, { includeDebug: false });
    expect(frames.map((f) => f['type'])).toEqual(['start', 'complete', 'follow_ups']);
    expect(frames[2]).toMatchObject({ followUpSuggestions: ['x?', 'y?', 'z?'], messageId: 'amsg-1' });
  });

  it('a regenerate turn (no 202 userMessageId) omits userMessageId, as the legacy frame did', async () => {
    scriptFetch({
      accepted: { userMessageId: undefined },
      events: [frame('done', { status: 'completed', messageId: 'amsg-1', userMessageId: 'u-old', parentId: 'u-old', content: 'again' }, 4)],
    });
    const { res, frames } = collectorRes();
    await runClawAgentStream({ headers: {} }, res as never, { ...REQUEST, isRegenerate: true, parentMessageId: 'u-old' }, { includeDebug: false });
    const complete = frames.find((f) => f['type'] === 'complete')!;
    expect(complete['userMessageId']).toBeUndefined();
    expect(complete['parentId']).toBe('u-old');
  });

  it('error frames pass through; a fatal one ends the stream', async () => {
    scriptFetch({
      events: [frame('error', { error: 'denied mid-run', fatal: true }, 4)],
    });
    const { res, frames } = collectorRes();
    await runClawAgentStream({ headers: {} }, res as never, REQUEST, { includeDebug: false });
    expect(frames.find((f) => f['type'] === 'error')).toEqual({ type: 'error', error: 'denied mid-run' });
  });

  it('the follow-ups hold expiring is a clean end, not a thrown error', async () => {
    // followUpsPending with no late frame: the internal deadline aborts OUR OWN
    // stream — the function must still resolve success (the user already has
    // their answer), never surface its own teardown as a failure.
    scriptFetch({
      openEnded: true,
      events: [frame('done', { status: 'completed', messageId: 'amsg-1', content: 'ans', followUpsPending: true }, 4)],
    });
    const { res, frames } = collectorRes();
    const result = await runClawAgentStream({ headers: {} }, res as never, REQUEST, {
      includeDebug: false,
      followUpsWaitMs: 60,
    });
    expect(result).toEqual({ success: true, sessionId: 'chat-c1' });
    expect(frames.map((f) => f['type'])).toEqual(['start', 'complete']);
  });

  it('a caller abort mid-read returns the legacy aborted result, not a throw', async () => {
    scriptFetch({ openEnded: true, events: [] });
    const abort = new AbortController();
    const { res } = collectorRes();
    const pending = runClawAgentStream({ headers: {} }, res as never, REQUEST, {
      includeDebug: false,
      signal: abort.signal,
    });
    await new Promise((r) => setTimeout(r, 30));
    abort.abort();
    await expect(pending).resolves.toEqual({ success: false, sessionId: 'chat-c1', error: 'aborted' });
  });

  it('a non-202 start throws, exactly as the legacy POST did', async () => {
    global.fetch = jest.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/events')) {
        return new Response(sseBody([]), { status: 200 });
      }
      return new Response('boom', { status: 403 });
    }) as unknown as typeof fetch;
    const { res } = collectorRes();
    await expect(
      runClawAgentStream({ headers: {} }, res as never, REQUEST, { includeDebug: false })
    ).rejects.toThrow(/403/);
  });
});
