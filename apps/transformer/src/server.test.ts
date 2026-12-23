import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createTransformerServer, loadConfig } from './server.js';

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
  assert.equal(loadConfig({ TRANSFORMER_S2S_KEY: 'k', FILE_JSON_LIMIT_MB: '40' }).fileJsonLimit, 40 * 1024 * 1024);
  assert.throws(() => loadConfig({ TRANSFORMER_S2S_KEY: 'k', FILE_JSON_LIMIT_MB: '5' }), /FILE_JSON_LIMIT_MB/);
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
