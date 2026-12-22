import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createTransformerServer, loadConfig } from './server.js';
import { createECDH } from 'node:crypto';
import { TransitKeys, frameFile, open, parseOwnKeys, parsePeerKeys, seal } from './transit.js';

/** A server with transit sealing off: these tests speak the plaintext protocol. */
const noTransit = () => new TransitKeys({ own: [], peers: [], required: false });

async function withServer(run: (call: (path: string, body?: unknown, key?: string) => Promise<{ status: number; json: any }>) => Promise<void>) {
  const server = createTransformerServer({ port: 0, s2sKey: 'k', transit: noTransit() });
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
  const config = loadConfig({ TRANSFORMER_S2S_KEY: 'k' });
  assert.equal(config.port, 3014);
  assert.equal(config.s2sKey, 'k');
  assert.equal(config.transit.configured, false);
});

test('transit keys and the pinned peer keys must be configured together', () => {
  const env = { TRANSFORMER_S2S_KEY: 'k', TRANSFORMER_TRANSIT_KEYS: `6:${'2'.repeat(63)}9` };
  assert.throws(() => loadConfig(env), /must be set together/);
  assert.throws(() => loadConfig({ TRANSFORMER_S2S_KEY: 'k', TRANSFORMER_REQUIRE_TRANSIT: 'true' }), /TRANSFORMER_REQUIRE_TRANSIT/);
});

// The sealed protocol: the same vector transit.test.ts and the Rust half pin.
const ENC_PRIVATE_HEX = `${'1'.repeat(63)}7`;
const TRANSFORMER_PRIVATE_HEX = `${'2'.repeat(63)}9`;

/** A transformer whose transit keys are configured, and the key its caller seals with. */
function sealingServer(required = true) {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(ENC_PRIVATE_HEX, 'hex'));
  const transit = new TransitKeys({
    own: parseOwnKeys(`6:${TRANSFORMER_PRIVATE_HEX}`),
    peers: parsePeerKeys(`3:${ecdh.getPublicKey().toString('base64')}`),
    required,
  });
  return { transit, key: transit.key({ encVersion: 3, transformerVersion: 6 }) };
}

async function withSealingServer(required: boolean, run: (base: string, key: Buffer) => Promise<void>) {
  const { transit, key } = sealingServer(required);
  const server = createTransformerServer({ port: 0, s2sKey: 'k', transit });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, key);
  } finally {
    server.close();
  }
}

const sealedPost = (base: string, path: string, key: Buffer, body: Buffer, transitKey = '3.6') =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-s2s-key': 'k', 'x-transit-key': transitKey },
    body: seal(key, body),
  });

test('a sealed extract-batch is answered sealed under the same key', () =>
  withSealingServer(true, async (base, key) => {
    const request = Buffer.from(JSON.stringify({ items: [{ text: 'abc', extractors: ['textLength'] }] }), 'utf8');
    const res = await sealedPost(base, '/extract-batch', key, request);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    const answer = JSON.parse(open(key, Buffer.from(await res.arrayBuffer())).toString('utf8'));
    assert.deepEqual(answer.results, [{ textLength: 3 }]);
  }));

test('a sealed extract-file carries its name and type inside the envelope', () =>
  withSealingServer(true, async (base, key) => {
    const framed = frameFile({ fileName: 'notes.txt', mimeType: 'text/plain', profile: 'text' }, Buffer.from('hello', 'utf8'));
    const res = await sealedPost(base, '/extract-file', key, framed);
    assert.equal(res.status, 200);
    const answer = JSON.parse(open(key, Buffer.from(await res.arrayBuffer())).toString('utf8'));
    assert.deepEqual(answer.chunks, ['hello']);
  }));

test('with transit required an unsealed request is refused, and a bad envelope never 200s', () =>
  withSealingServer(true, async (base, key) => {
    const plain = await fetch(`${base}/extract-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-s2s-key': 'k' },
      body: JSON.stringify({ items: [] }),
    });
    assert.equal(plain.status, 400);
    assert.match((await plain.json()).message, /must be sealed/);

    // Sealed to a key version this transformer does not hold, and a body that does not open.
    assert.equal((await sealedPost(base, '/extract-batch', key, Buffer.from('{}'), '3.7')).status, 400);
    const torn = await fetch(`${base}/extract-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-s2s-key': 'k', 'x-transit-key': '3.6' },
      body: Buffer.alloc(40),
    });
    assert.equal(torn.status, 400);
  }));

test('without transit required the plaintext protocol still answers', () =>
  withSealingServer(false, async (base) => {
    const res = await fetch(`${base}/extract-batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-s2s-key': 'k' },
      body: JSON.stringify({ items: [{ text: 'abc', extractors: ['textLength'] }] }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).results, [{ textLength: 3 }]);
  }));
