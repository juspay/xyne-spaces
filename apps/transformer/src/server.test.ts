import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setBrainHashKey } from '@xyne/transform';
import { createTransformerServer, loadConfig } from './server.js';

setBrainHashKey('0a'.repeat(32));

async function withServer(run: (call: (path: string, body?: unknown, key?: string) => Promise<{ status: number; json: any }>) => Promise<void>) {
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
  assert.deepEqual(loadConfig({ TRANSFORMER_S2S_KEY: 'k' }), { port: 3014, s2sKey: 'k', fileJsonLimit: 64 * 1024 * 1024 });
  // The Brain's key may be missing, but not wrong.
  assert.equal(loadConfig({ TRANSFORMER_S2S_KEY: 'k', BRAIN_HASH_KEY: '0a'.repeat(32) }).brainHashKey, '0a'.repeat(32));
  assert.throws(() => loadConfig({ TRANSFORMER_S2S_KEY: 'k', BRAIN_HASH_KEY: 'short' }), /BRAIN_HASH_KEY/);
  assert.equal(loadConfig({ TRANSFORMER_S2S_KEY: 'k', FILE_JSON_LIMIT_MB: '40' }).fileJsonLimit, 40 * 1024 * 1024);
  assert.throws(() => loadConfig({ TRANSFORMER_S2S_KEY: 'k', FILE_JSON_LIMIT_MB: '5' }), /FILE_JSON_LIMIT_MB/);
});

test('extract-file with a brain profile answers the page structure plain and its text for sealing', async () => {
  const server = createTransformerServer({ port: 0, s2sKey: 'k' });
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

test('transform-file takes its inputs as a frame before the file, and stringifies template values', async () => {
  const server = createTransformerServer({ port: 0, s2sKey: 'k' });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const inputs = Buffer.from(
      JSON.stringify({ maxBytes: 1024, expectedPaths: ['a', 'b', 'c'], values: { a: 'x'.repeat(20000), b: { n: 1 }, c: null } }),
    );
    const length = Buffer.alloc(4);
    length.writeUInt32BE(inputs.length, 0);
    const body = Buffer.concat([length, inputs, Buffer.from('{{a}}|{{b}}|{{c}}')]);
    const res = await fetch(`${base}/transform-file`, {
      method: 'POST',
      headers: { 'x-s2s-key': 'k', 'x-transform': 'automationTemplateRender' },
      body,
    });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), `${'x'.repeat(20000)}|{\n  "n": 1\n}|`);

    const missing = await fetch(`${base}/transform-file`, {
      method: 'POST',
      headers: { 'x-s2s-key': 'k', 'x-transform': 'automationTemplateRender' },
      body: Buffer.from([0, 0]),
    });
    assert.equal(missing.status, 400);
  } finally {
    server.close();
  }
});
