// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/clients/apiClient', () => ({ apiFetch: vi.fn(), apiFetchFile: vi.fn() }));
const warn = vi.hoisted(() => vi.fn());
vi.mock('../utils/logger', () => ({ logger: { warn } }));
// Decryption as the transit key would do it: each `ENC:<word>` reads as `<word>`; `ENC:broken` does not open.
vi.mock('../services/encryptionInterceptors', () => ({
  decryptResponseText: (text: string): Promise<string> =>
    text.includes('ENC:broken')
      ? Promise.reject(new Error('no key'))
      : Promise.resolve(text.replace(/ENC:(\w+)/g, '$1')),
}));

import { apiFetch, apiFetchFile } from '../services/clients/apiClient';
import { openEventStream, openJsonTexts, withSealedForm, workflowFetch } from './workflowFetch';

const json = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const sentBody = (init: RequestInit | undefined): unknown => JSON.parse(init?.body as string);

describe('withSealedForm', () => {
  it('sends a run form as one JSON text', () => {
    const out = withSealedForm(
      '/api/workflows-v2/workflows/wf1/trigger',
      json({ customer: 'Acme', qty: 2 }),
    );
    expect(sentBody(out)).toEqual({ input: JSON.stringify({ customer: 'Acme', qty: 2 }) });
  });

  it("seals a wait step's form, and leaves a resume without one as it is", () => {
    const out = withSealedForm(
      '/api/workflows-v2/executions/ex1/resume',
      json({ stepId: 's', data: { data: { note: 'hi' } } }),
    );
    expect(sentBody(out)).toEqual({ stepId: 's', data: { data: JSON.stringify({ note: 'hi' }) } });
    const plain = json({ stepId: 's', data: { approved: true } });
    expect(sentBody(withSealedForm('/api/workflows-v2/executions/ex1/resume', plain))).toEqual(
      sentBody(plain),
    );
  });

  it("seals a conversation turn's values and context, and a rerun's step input", () => {
    const turn = withSealedForm(
      '/api/workflows-v2/conversations',
      json({ workflowId: 'w', text: 'hello', values: { a: 1 }, context: { page: 'p' } }),
    );
    expect(sentBody(turn)).toEqual({
      workflowId: 'w',
      text: 'hello',
      values: '{"a":1}',
      context: '{"page":"p"}',
    });
    const rerun = withSealedForm(
      '/api/workflows-v2/executions/ex1/rerun',
      json({ fromStepId: 's', configOverrides: { url: 'https://x/a' } }),
    );
    expect(sentBody(rerun)).toEqual({ fromStepId: 's', configOverrides: '{"url":"https://x/a"}' });
  });

  it('leaves every other request as it is', () => {
    for (const [url, init] of [
      ['/api/workflows-v2/workflows/wf1/trigger', json({ a: 1 }, 'PUT')],
      ['/api/workflows-v2/workflows/wf1', json({ a: 1 })],
      [
        '/api/workflows-v2/workflows/wf1/trigger',
        { method: 'POST', body: 'not json', headers: { 'content-type': 'text/plain' } },
      ],
      ['/api/workflows-v2/workflows/wf1/trigger', { method: 'POST' }],
    ] as const) {
      expect(withSealedForm(url, init)).toBe(init);
    }
  });
});

describe('openJsonTexts', () => {
  it('opens the encrypted values inside JSON kept as text, at any depth', async () => {
    const stepData = JSON.stringify({
      reply: 'ENC:secret',
      inner: JSON.stringify({ deep: 'ENC:deeper' }),
    });
    await expect(openJsonTexts({ steps: [{ data: stepData, status: 'done' }] })).resolves.toEqual({
      steps: [
        {
          data: JSON.stringify({ reply: 'secret', inner: JSON.stringify({ deep: 'deeper' }) }),
          status: 'done',
        },
      ],
    });
  });

  it('shows a JSON text that does not open as it came, and says so without its text', async () => {
    await expect(openJsonTexts({ data: '{"reply":"ENC:broken"}' })).resolves.toEqual({
      data: '{"reply":"ENC:broken"}',
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be decrypted'), {
      error: 'Error',
    });
  });

  it('leaves text that is not JSON as it is', async () => {
    await expect(openJsonTexts({ a: 'ENC:x', b: '{not json ENC:x' })).resolves.toEqual({
      a: 'ENC:x',
      b: '{not json ENC:x',
    });
  });
});

describe('openEventStream', () => {
  const streamOf = (...chunks: string[]): Response =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller): void {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );

  it('opens each event, split across chunks and with CRLF line ends, in order', async () => {
    const out = await openEventStream(
      streamOf(
        'event: step\r\ndata: {"out":"ENC:one"}\r',
        '\n\r\n: keepalive\n\n',
        'data: {"out":"ENC:two"}\n\n',
      ),
    ).text();
    expect(out).toBe('event: step\ndata: {"out":"one"}\n\n: keepalive\n\ndata: {"out":"two"}\n\n');
  });

  it('ends an event at a blank line whose CRLF is split across chunks', async () => {
    const reading = openEventStream(
      streamOf('data: {"out":"ENC:one"}\r\n\r', '\ndata: {"out":"ENC:two"}\r\n\r\n'),
    ).body!.getReader();
    const first = await reading.read();
    expect(new TextDecoder().decode(first.value)).toBe('data: {"out":"one"}\n\n');
  });

  it('keeps a last event the stream ended without a blank line after', async () => {
    const out = await openEventStream(
      streamOf('data: {"out":"ENC:one"}\n\ndata: {"out":"ENC:last"}'),
    ).text();
    expect(out).toBe('data: {"out":"one"}\n\ndata: {"out":"last"}\n\n');
  });
});

describe('workflowFetch', () => {
  const answer = (body: string, contentType: string): Response =>
    new Response(body, { headers: { 'content-type': contentType } });

  it('downloads a file through the file client, and sends anything else to the attachments route through apiFetch', async () => {
    vi.mocked(apiFetchFile).mockResolvedValue(new Response('bytes'));
    vi.mocked(apiFetch).mockResolvedValue(answer('{}', 'application/json'));
    await workflowFetch('/api/workflows-v2/attachments?handle=h1');
    expect(apiFetchFile).toHaveBeenCalledWith('/api/workflows-v2/attachments?handle=h1', undefined);
    await workflowFetch('/api/workflows-v2/attachments', { method: 'POST' });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('opens the JSON texts of a JSON answer, and leaves an answer with nothing encrypted as it is', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      answer(JSON.stringify({ data: JSON.stringify({ reply: 'ENC:hi' }) }), 'application/json'),
    );
    await expect((await workflowFetch('/api/workflows-v2/executions/ex1')).json()).resolves.toEqual(
      { data: JSON.stringify({ reply: 'hi' }) },
    );
    const plain = answer('{"a":1}', 'application/json');
    vi.mocked(apiFetch).mockResolvedValue(plain);
    await expect(workflowFetch('/api/workflows-v2/executions/ex1')).resolves.toBe(plain);
  });
});
