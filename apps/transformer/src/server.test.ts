import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setBrainHashKey } from '@xyne/transform';
import { createTransformerServer, loadConfig } from './server.js';

setBrainHashKey('0a'.repeat(32));

async function withServer(
  run: (call: (path: string, body?: unknown, key?: string) => Promise<{ status: number; json: any }>) => Promise<void>,
) {
  const server = createTransformerServer({ port: 0, s2sKey: 'k' });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, body?: unknown, key = 'k') => {
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'x-s2s-key': key },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    await run(call);
  } finally {
    server.close();
  }
}

test('extract-batch answers the facts per item, in order', () =>
  withServer(async (call) => {
    const { status, json } = await call('/extract-batch', { items: [{ text: 'hi https://meet.google.com/abc-defg-hij', extractors: ['textLength', 'meetLinks'] }, { text: '', extractors: ['textIsEmpty'] }] });
    assert.equal(status, 200);
    assert.deepEqual(json.results, [{ textLength: 39, meetLinks: ['https://meet.google.com/abc-defg-hij'] }, { textIsEmpty: true }]);
  }));

test('a bad item or template is refused, naming its index', () =>
  withServer(async (call) => {
    assert.deepEqual((await call('/extract-batch', { items: [{ text: 'a', extractors: ['nope'] }] })).json.index, 0);
    const compose = await call('/compose-batch', { items: [{ template: 'nope', inputs: {} }] });
    assert.equal(compose.status, 400);
    assert.equal(compose.json.index, 0);
  }));

test('only /health answers without the key; nothing else is served', () =>
  withServer(async (call) => {
    assert.equal((await call('/health', undefined, '')).status, 200);
    assert.equal((await call('/extract-batch', { items: [] }, 'wrong')).status, 401);
    assert.equal((await call('/extract', { text: 'a', extractors: [] })).status, 404);
  }));

test('the key and a valid port are required', () => {
  assert.throws(() => loadConfig({}), /TRANSFORMER_S2S_KEY/);
  assert.throws(() => loadConfig({ TRANSFORMER_S2S_KEY: 'k', TRANSFORMER_PORT: 'x' }), /TRANSFORMER_PORT/);
  assert.deepEqual(loadConfig({ TRANSFORMER_S2S_KEY: 'k' }), { port: 3014, s2sKey: 'k' });
  // The Brain's key may be missing, but not wrong.
  assert.equal(loadConfig({ TRANSFORMER_S2S_KEY: 'k', BRAIN_HASH_KEY: '0a'.repeat(32) }).brainHashKey, '0a'.repeat(32));
  assert.throws(() => loadConfig({ TRANSFORMER_S2S_KEY: 'k', BRAIN_HASH_KEY: 'short' }), /BRAIN_HASH_KEY/);
});

test('extract-file with a brain profile answers the page structure plain and its text for sealing', async () => {
  const server = createTransformerServer({ port: 0, s2sKey: 'k', brainHashKey: '0a'.repeat(32) });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (profile: string, name: string, text: string) =>
    fetch(`${base}/extract-file`, {
      method: 'POST',
      headers: { 'x-s2s-key': 'k', 'x-file-name': Buffer.from(name).toString('base64'), 'x-mime-type': 'text/markdown', 'x-extract-profile': profile },
      body: text,
    });
  try {
    const page = `---\nslug: vespa\ntitle: Vespa\ntype: thing\nkind: tool\noneLiner: Vespa is the search engine behind Spaces search and the brain index here\n---\nVespa serves search[^1].\n\n[^1]: s_0123456789ab · 2026-12-07\n`;
    const ok = await send('brain-thing', 'vespa.md', page);
    assert.equal(ok.status, 200);
    const json = (await ok.json()) as { chunks: string[]; brain: { plain: { digest: string }; texts: { slug: number; title: number } } };
    // The page's name is sealed; readable, there is only its digest.
    assert.match(json.brain.plain.digest, /^[0-9a-f]{64}$/);
    assert.equal(json.chunks[json.brain.texts.slug], 'vespa');
    // All its text is in `chunks`, the one list the encryption service encrypts.
    assert.ok(!/vespa|search/i.test(JSON.stringify(json.brain)));
    assert.equal(json.chunks[json.brain.texts.title], 'Vespa');
    // A file that isn't a page is refused, without its text in the answer.
    const bad = await send('brain-thing', 'x.md', 'secret words, no frontmatter');
    assert.equal(bad.status, 400);
    assert.ok(!(await bad.text()).includes('secret'));
  } finally {
    server.close();
  }
});

// 60 MB of words: too much for a 256 MB heap, and for 300 ms.
const HEAVY = Buffer.alloc(60_000_000, 'lorem ipsum dolor sit amet. ');

for (const [what, limits, reason] of [
  ['runs out of memory', { timeoutMs: 60_000, heapMb: 256 }, 'exit SIGABRT'],
  ['takes too long', { timeoutMs: 300, heapMb: 2048 }, 'timeout'],
] as const) {
  test(`a file that ${what} fails alone: the ones behind it are parsed`, async (t) => {
    const logged = t.mock.method(console, 'error', () => undefined);
    const server = createTransformerServer({ port: 0, s2sKey: 'k' }, limits);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (body: Buffer | string) =>
      fetch(`${base}/extract-file`, { method: 'POST', headers: { 'x-s2s-key': 'k', 'x-file-name': Buffer.from('a.txt').toString('base64'), 'x-mime-type': 'text/plain' }, body });
    try {
      const [before, heavy, after] = await Promise.all([send('first'), send(HEAVY), send('last')]);
      assert.deepEqual(((await before.json()) as { chunks: string[] }).chunks, ['first']);
      assert.equal(heavy.status, 400);
      assert.deepEqual(((await after.json()) as { chunks: string[] }).chunks, ['last']);
      assert.equal(JSON.parse(String(logged.mock.calls[0]?.arguments[0])).reason, reason);
    } finally {
      server.close();
    }
  });
}

// ── DLP: text that leaves the system ────────────────────────────────────────────────────────

const token = (channel: string, fill: string) => `dlp1.PHONE.message.${channel}.${fill.repeat(22)}.${fill.repeat(43)}`;
const MINE = token('msg_9', 'a');
const OTHER = token('msg_2', 'b');
const span = (t: string) => `<span data-dlp-token="${t}" data-dlp-type="PHONE">[PHONE]</span>`;

test('dlp-egress-batch placeholder mode: no token leaves', () =>
  withServer(async (call) => {
    const { status, json } = await call('/dlp-egress-batch', {
      mode: 'placeholder',
      items: [{ text: `call ${span(MINE)} or ⟦${OTHER}⟧, card ⟦dlp1-redacted.CARD.1234⟧` }, { text: 'nothing here' }],
    });
    assert.equal(status, 200);
    assert.deepEqual(json, {
      results: [
        { text: 'call [PHONE] or [PHONE], card [CARD ending 1234]', restored: 0, placeholders: 3 },
        { text: 'nothing here', restored: 0, placeholders: 0 },
      ],
      degraded: false,
    });
  }));

test('dlp-egress-batch restore mode: a token the caller sent a value for gets it, any other a placeholder', () =>
  withServer(async (call) => {
    const { json } = await call('/dlp-egress-batch', {
      mode: 'restore',
      values: { [MINE]: '<98765>' },
      items: [{ text: `<p>${span(MINE)} and ${span(OTHER)}</p>` }, { text: `plain ⟦${MINE}⟧` }],
    });
    assert.deepEqual(json.results, [
      { text: '<p>&lt;98765&gt; and [PHONE]</p>', restored: 1, placeholders: 1 },
      { text: 'plain <98765>', restored: 1, placeholders: 0 },
    ]);
    assert.equal(json.degraded, false);
  }));

test('dlp-egress-batch restore mode: with no values every token is a placeholder; a value is escaped for the text it lands in', () =>
  withServer(async (call) => {
    const none = await call('/dlp-egress-batch', { mode: 'restore', items: [{ text: `⟦${MINE}⟧` }] });
    assert.deepEqual(none.json, { results: [{ text: '[PHONE]', restored: 0, placeholders: 1 }], degraded: false });
    const { json } = await call('/dlp-egress-batch', { mode: 'restore', values: { [MINE]: 'a<b>&c' }, items: [{ text: `x ⟦${MINE}⟧` }, { text: `<p>x ⟦${MINE}⟧</p>` }] });
    assert.equal(json.results[0].text, 'x a<b>&c');
    assert.equal(json.results[1].text, '<p>x a&lt;b&gt;&amp;c</p>');
  }));

test('dlp-egress-batch refuses a bad request', () =>
  withServer(async (call) => {
    assert.equal((await call('/dlp-egress-batch', { items: [] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { mode: 'placeholder', values: {}, items: [] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { mode: 'restore', values: [], items: [] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { mode: 'restore', values: { [MINE]: 1 }, items: [] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { mode: 'placeholder', items: [] })).status, 200);
    assert.equal((await call('/dlp-egress-batch', { mode: 'placeholder', items: [{ text: 1 }] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { mode: 'placeholder', items: [] }, 'wrong')).status, 401);
  }));

test('compose-batch with dlp rewrites the mail parts before the message is built', () =>
  withServer(async (call) => {
    const item = (extra: object) => ({ template: 'mailText', inputs: { parts: [`Hi ⟦${MINE}⟧ / ⟦${OTHER}⟧`] }, ...extra });
    const { status, json } = await call('/compose-batch', {
      items: [item({ dlp: { mode: 'restore', values: { [MINE]: '98765' } } }), item({ dlp: { mode: 'placeholder' } }), item({})],
    });
    assert.equal(status, 200);
    assert.equal(json.results[0], 'Hi 98765 / [PHONE]');
    assert.equal(json.results[1], 'Hi [PHONE] / [PHONE]');
    assert.ok(json.results[2].includes('dlp1.'), 'an item without dlp is built as it is');
    assert.deepEqual(json.dlp, [{ restored: 1, placeholders: 1, degraded: false }, { restored: 0, placeholders: 2, degraded: false }, null]);
    assert.equal((await call('/compose-batch', { items: [item({ dlp: { mode: 'placeholder', values: {} } })] })).status, 400);
  }));
