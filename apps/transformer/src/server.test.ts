import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { setBrainHashKey } from '@xyne/transform';
import { createTransformerServer, loadConfig } from './server.js';

setBrainHashKey('0a'.repeat(32));

const NO_DLP = { url: '', s2sKey: '' };

async function withServer(
  run: (call: (path: string, body?: unknown, key?: string) => Promise<{ status: number; json: any }>) => Promise<void>,
  dlp = NO_DLP,
) {
  const server = createTransformerServer({ port: 0, s2sKey: 'k', dlp });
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
  assert.deepEqual(loadConfig({ TRANSFORMER_S2S_KEY: 'k' }), { port: 3014, s2sKey: 'k', dlp: { url: '', s2sKey: '' } });
  assert.throws(() => loadConfig({ TRANSFORMER_S2S_KEY: 'k', DLP_SERVICE_URL: 'http://dlp:3010' }), /DLP_S2S_KEY_TRANSFORMER/);
  assert.deepEqual(loadConfig({ TRANSFORMER_S2S_KEY: 'k', DLP_SERVICE_URL: 'http://dlp:3010/', DLP_S2S_KEY_TRANSFORMER: 't' }).dlp, { url: 'http://dlp:3010', s2sKey: 't' });
  // The Brain's key may be missing, but not wrong.
  assert.equal(loadConfig({ TRANSFORMER_S2S_KEY: 'k', BRAIN_HASH_KEY: '0a'.repeat(32) }).brainHashKey, '0a'.repeat(32));
  assert.throws(() => loadConfig({ TRANSFORMER_S2S_KEY: 'k', BRAIN_HASH_KEY: 'short' }), /BRAIN_HASH_KEY/);
});

test('extract-file with a brain profile answers the page structure plain and its text for sealing', async () => {
  const server = createTransformerServer({ port: 0, s2sKey: 'k', brainHashKey: '0a'.repeat(32), dlp: NO_DLP });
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
    const server = createTransformerServer({ port: 0, s2sKey: 'k', dlp: NO_DLP }, limits);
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

/** A stand-in DLP service: answers values for `known` tokens, or fails with `status`. */
async function withDlp(known: Record<string, string>, status: number, run: (dlp: typeof NO_DLP, seen: any[]) => Promise<void>) {
  const seen: any[] = [];
  const dlp = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push({ url: req.url, key: req.headers['x-s2s-key'], body });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ results: body.tokens.map((t: string) => (known[t] ? { token: t, piiType: 'PHONE', value: known[t] } : { token: t, error: 'origin_mismatch' })) }));
    });
  });
  await new Promise<void>((resolve) => dlp.listen(0, resolve));
  try {
    await run({ url: `http://127.0.0.1:${(dlp.address() as AddressInfo).port}`, s2sKey: 'tk' }, seen);
  } finally {
    dlp.close();
  }
}

test('dlp-egress-batch placeholder mode: no token leaves and the DLP service is not called', () =>
  withDlp({ [MINE]: '+91 98765 43210' }, 200, (dlp, seen) =>
    withServer(async (call) => {
      const { status, json } = await call('/dlp-egress-batch', {
        workspaceId: 'ws_1',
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
      assert.equal(seen.length, 0);
    }, dlp)));

test('dlp-egress-batch restore mode: a token of the same conversation gets its value, another conversation\'s a placeholder', () =>
  withDlp({ [MINE]: '<98765>' }, 200, (dlp, seen) =>
    withServer(async (call) => {
      const { json } = await call('/dlp-egress-batch', {
        workspaceId: 'ws_1',
        mode: 'restore',
        conversationId: 'conv_9',
        items: [{ text: `<p>${span(MINE)} and ${span(OTHER)}</p>` }, { text: `plain ⟦${MINE}⟧` }],
      });
      assert.deepEqual(json.results, [
        { text: '<p>&lt;98765&gt; and [PHONE]</p>', restored: 1, placeholders: 1 },
        { text: 'plain <98765>', restored: 1, placeholders: 0 },
      ]);
      assert.equal(json.degraded, false);
      // One call for the unique tokens, with the transformer's own key.
      assert.equal(seen.length, 1);
      assert.equal(seen[0].url, '/v1/detokenize');
      assert.equal(seen[0].key, 'tk');
      assert.deepEqual(seen[0].body, { workspaceId: 'ws_1', tokens: [MINE, OTHER], conversationId: 'conv_9' });
    }, dlp)));

test('dlp-egress-batch restore mode: DLP down or not configured gives placeholders and degraded, never an error', async () => {
  await withDlp({}, 500, (dlp) =>
    withServer(async (call) => {
      const { status, json } = await call('/dlp-egress-batch', { workspaceId: 'ws_1', mode: 'restore', conversationId: 'conv_9', items: [{ text: `⟦${MINE}⟧` }] });
      assert.equal(status, 200);
      assert.deepEqual(json, { results: [{ text: '[PHONE]', restored: 0, placeholders: 1 }], degraded: true });
    }, dlp));
  await withServer(async (call) => {
    const { json } = await call('/dlp-egress-batch', { workspaceId: 'ws_1', mode: 'restore', conversationId: 'conv_9', items: [{ text: `⟦${MINE}⟧` }, { text: 'no token' }] });
    assert.deepEqual(json, { results: [{ text: '[PHONE]', restored: 0, placeholders: 1 }, { text: 'no token', restored: 0, placeholders: 0 }], degraded: true });
  });
});

test('dlp-egress-batch refuses a bad request', () =>
  withServer(async (call) => {
    assert.equal((await call('/dlp-egress-batch', { workspaceId: 'ws_1', mode: 'restore', items: [] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { mode: 'placeholder', items: [] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { workspaceId: '', mode: 'restore', conversationId: 'conv_9', items: [] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { workspaceId: '', mode: 'placeholder', items: [] })).status, 200);
    assert.equal((await call('/dlp-egress-batch', { workspaceId: 'ws_1', mode: 'placeholder', items: [{ text: 1 }] })).status, 400);
    assert.equal((await call('/dlp-egress-batch', { workspaceId: 'ws_1', mode: 'placeholder', items: [] }, 'wrong')).status, 401);
  }));

test('compose-batch with dlp rewrites the mail parts before the message is built', () =>
  withDlp({ [MINE]: '98765' }, 200, (dlp) =>
    withServer(async (call) => {
      const item = (extra: object) => ({ template: 'mailText', inputs: { parts: [`Hi ⟦${MINE}⟧ / ⟦${OTHER}⟧`] }, ...extra });
      const { status, json } = await call('/compose-batch', {
        items: [
          item({ dlp: { workspaceId: 'ws_1', mode: 'restore', conversationId: 'conv_9' } }),
          item({ dlp: { workspaceId: 'ws_1', mode: 'placeholder' } }),
          item({}),
        ],
      });
      assert.equal(status, 200);
      assert.equal(json.results[0], 'Hi 98765 / [PHONE]');
      assert.equal(json.results[1], 'Hi [PHONE] / [PHONE]');
      assert.ok(json.results[2].includes('dlp1.'), 'an item without dlp is built as it is');
      assert.deepEqual(json.dlp, [{ restored: 1, placeholders: 1, degraded: false }, { restored: 0, placeholders: 2, degraded: false }, null]);
    }, dlp)));

test('compose-batch with dlp purpose index restores without a conversation and tells the DLP service the purpose', () =>
  withDlp({ [MINE]: '98765', [OTHER]: '43210' }, 200, (dlp, seen) =>
    withServer(async (call) => {
      const { status, json } = await call('/compose-batch', {
        items: [{ template: 'vespaPlainText', inputs: { content: `<p>Hi ⟦${MINE}⟧ / ⟦${OTHER}⟧</p>` }, dlp: { workspaceId: 'ws_1', mode: 'restore', purpose: 'index' } }],
      });
      assert.equal(status, 200);
      assert.equal(json.results[0], 'Hi 98765 / 43210');
      assert.deepEqual(json.dlp, [{ restored: 2, placeholders: 0, degraded: false }]);
      assert.deepEqual(seen[0].body, { workspaceId: 'ws_1', tokens: [MINE, OTHER], purpose: 'index' });
    }, dlp)));

test('compose-batch with dlp purpose index and the DLP service down: placeholders and degraded', () =>
  withDlp({}, 500, (dlp) =>
    withServer(async (call) => {
      const { status, json } = await call('/compose-batch', {
        items: [{ template: 'vespaPlainText', inputs: { content: `<p>Hi ⟦${MINE}⟧</p>` }, dlp: { workspaceId: 'ws_1', mode: 'restore', purpose: 'index' } }],
      });
      assert.equal(status, 200);
      assert.equal(json.results[0], 'Hi [PHONE]');
      assert.deepEqual(json.dlp, [{ restored: 0, placeholders: 1, degraded: true }]);
    }, dlp)));

test('purpose index is refused outside a compose item, without a workspace, and with placeholder mode', () =>
  withServer(async (call) => {
    assert.equal((await call('/dlp-egress-batch', { workspaceId: 'ws_1', mode: 'restore', purpose: 'index', items: [{ text: 'x' }] })).status, 400);
    const item = (dlp: object, template = 'vespaPlainText') => ({ items: [{ template, inputs: template === 'mailText' ? { parts: ['x'] } : { content: 'x' }, dlp }] });
    // only the indexing templates: a mail can never be built with every value of the workspace
    const mail = await call('/compose-batch', item({ workspaceId: 'ws_1', mode: 'restore', purpose: 'index' }, 'mailText'));
    assert.equal(mail.status, 400);
    assert.equal((await call('/compose-batch', item({ workspaceId: '', mode: 'restore', purpose: 'index' }))).status, 400);
    assert.equal((await call('/compose-batch', item({ workspaceId: 'ws_1', mode: 'placeholder', purpose: 'index' }))).status, 400);
    // a reply still needs its conversation
    assert.equal((await call('/compose-batch', item({ workspaceId: 'ws_1', mode: 'restore' }, 'mailText'))).status, 400);
  }));

