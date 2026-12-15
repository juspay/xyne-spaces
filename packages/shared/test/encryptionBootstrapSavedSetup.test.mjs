import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TransitKeyring,
  TransitKeyUnavailableError,
  generateTransitKeyPair,
  toBase64,
} from '../dist/crypto/keyring.js';
import { decryptField, encryptField } from '../dist/crypto/field-decrypt.js';
import { clearClientManifest, getClientManifest } from '../dist/crypto/client-manifest.js';
import { setTransitPlatform } from '../dist/crypto/transit-platform.js';
import {
  isPassingBootstrapFailure,
  performEncryptionBootstrap,
} from '../dist/hooks/useEncryptionBootstrap.js';
import { TransitHttpError } from '../dist/crypto/transit.js';

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const WORKSPACE = 'ws1';
const SCOPE = '["ws1","u1"]';
const MANIFEST = { version: 2, tag: 't2', rules: [] };

const json = data => ({ ok: true, status: 200, json: async () => data });

/** A server with one key, which encrypts the manifest for whichever client registered. */
async function fakeServer({ apiEncryption = true, encryption = true } = {}) {
  const server = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  const serverKeys = {
    current: 1,
    keys: [{ version: 1, publicKey: toBase64(await crypto.subtle.exportKey('raw', server.publicKey)) }],
  };
  const state = { mode: 'online', registered: null, requests: 0 };
  setTransitPlatform({
    http: {
      async request(path, init = {}) {
        state.requests += 1;
        if (state.mode === 'offline') throw new Error('Network request failed');
        if (state.mode === 'error') return { ok: false, status: 500, json: async () => ({}) };
        if (path === '/transit/config') {
          return json({ clientEncryptionEnabled: encryption, apiClientEncryptionEnabled: encryption && apiEncryption });
        }
        // Fetched before registering: the proof of possession is derived from these keys.
        if (path === '/transit/server-keys') return json(serverKeys);
        if (path === '/transit/register') {
          state.registered = init.body.publicKey;
          return json(serverKeys);
        }
        if (path === '/encryption-manifest') {
          const pair = state.pair;
          const ring = new TransitKeyring(pair, serverKeys, async () => serverKeys);
          return json({ clientManifest: await encryptField(JSON.stringify(MANIFEST), ring) });
        }
        throw new Error(`unexpected ${path}`);
      },
    },
  });
  return state;
}

function memoryCache() {
  const saved = new Map();
  const cache = {
    loads: 0,
    load(key) {
      cache.loads += 1;
      return saved.get(key) ?? null;
    },
    save(key, snapshot) {
      saved.set(key, structuredClone(snapshot));
    },
  };
  return cache;
}

const storeFor = pair => ({ getOrCreate: async () => pair, clear: async () => {} });

/** A store with a pair per scope, recording the scopes it was asked for. */
function scopedStore() {
  const pairs = new Map();
  const store = {
    asked: [],
    async getOrCreate(scope) {
      store.asked.push(scope);
      if (!pairs.has(scope)) pairs.set(scope, await generateTransitKeyPair());
      return pairs.get(scope);
    },
    async clear() {
      pairs.clear();
    },
  };
  return store;
}

test('a setup with nothing saved goes to the server and saves what it got', async () => {
  clearClientManifest();
  const pair = await generateTransitKeyPair();
  const server = await fakeServer();
  server.pair = pair;
  const cache = memoryCache();

  const online = await performEncryptionBootstrap(storeFor(pair), WORKSPACE, SCOPE, { cache });
  assert.equal(online.fromSavedSetup, false);
  assert.equal(server.registered, pair.publicKey);
  assert.equal(cache.load(SCOPE)?.publicKey, pair.publicKey);
});

test('a saved setup is used without asking the server, and decrypts what the server encrypted', async () => {
  clearClientManifest();
  const pair = await generateTransitKeyPair();
  const server = await fakeServer();
  server.pair = pair;
  const cache = memoryCache();
  const online = await performEncryptionBootstrap(storeFor(pair), WORKSPACE, SCOPE, { cache });
  const ciphertext = await encryptField('hello', online.keyring);

  clearClientManifest();
  server.requests = 0;
  const saved = await performEncryptionBootstrap(storeFor(pair), WORKSPACE, SCOPE, { cache });
  assert.equal(server.requests, 0);
  assert.equal(saved.isReady, true);
  assert.equal(saved.fromSavedSetup, true);
  assert.deepEqual(getClientManifest(), MANIFEST);
  assert.equal(await decryptField(ciphertext, saved.keyring), 'hello');
});

test('a saved setup is used whatever the server is doing', async () => {
  const server = await fakeServer();
  server.pair = await generateTransitKeyPair();
  const cache = memoryCache();
  await performEncryptionBootstrap(storeFor(server.pair), WORKSPACE, SCOPE, { cache });

  for (const mode of ['offline', 'error']) {
    server.mode = mode;
    const saved = await performEncryptionBootstrap(storeFor(server.pair), WORKSPACE, SCOPE, { cache });
    assert.equal(saved.isReady, true, mode);
    assert.equal(saved.fromSavedSetup, true, mode);
  }
});

test('without a saved setup and without the server, setup fails as before', async () => {
  const server = await fakeServer();
  server.mode = 'offline';
  await assert.rejects(
    performEncryptionBootstrap(storeFor(await generateTransitKeyPair()), WORKSPACE, SCOPE, { cache: memoryCache() }),
    /Network request failed/,
  );
});

test('a setup saved for another device key goes to the server instead', async () => {
  const server = await fakeServer();
  server.pair = await generateTransitKeyPair();
  const cache = memoryCache();
  await performEncryptionBootstrap(storeFor(server.pair), WORKSPACE, SCOPE, { cache });

  const replaced = await generateTransitKeyPair();
  server.pair = replaced;
  const online = await performEncryptionBootstrap(storeFor(replaced), WORKSPACE, SCOPE, { cache });
  assert.equal(online.fromSavedSetup, false);
  assert.equal(server.registered, replaced.publicKey);

  server.mode = 'offline';
  await assert.rejects(
    performEncryptionBootstrap(storeFor(await generateTransitKeyPair()), WORKSPACE, SCOPE, { cache }),
    /Network request failed/,
  );
});

test('a key store failure fails as it is, even with a saved setup', async () => {
  const server = await fakeServer();
  server.pair = await generateTransitKeyPair();
  const cache = memoryCache();
  await performEncryptionBootstrap(storeFor(server.pair), WORKSPACE, SCOPE, { cache });

  const failing = {
    getOrCreate: async () => {
      throw new TransitKeyUnavailableError('keystore', 'Timed out after 6000ms');
    },
    clear: async () => {},
  };
  await assert.rejects(performEncryptionBootstrap(failing, WORKSPACE, SCOPE, { cache }), TransitKeyUnavailableError);
});

test('with encryption off, a saved setup is ready without a keyring', async () => {
  const server = await fakeServer({ encryption: false });
  const cache = memoryCache();
  const pair = await generateTransitKeyPair();
  await performEncryptionBootstrap(storeFor(pair), WORKSPACE, SCOPE, { cache });

  server.mode = 'offline';
  const saved = await performEncryptionBootstrap(storeFor(pair), WORKSPACE, SCOPE, { cache });
  assert.equal(saved.isReady, true);
  assert.equal(saved.fromSavedSetup, true);
  assert.equal(saved.keyring, null);
});

test('a new session goes to the server even with a saved setup, and saves what it got', async () => {
  clearClientManifest();
  const server = await fakeServer();
  server.pair = await generateTransitKeyPair();
  const cache = memoryCache();
  await performEncryptionBootstrap(storeFor(server.pair), WORKSPACE, SCOPE, { cache });

  server.registered = null;
  server.requests = 0;
  const fresh = await performEncryptionBootstrap(storeFor(server.pair), WORKSPACE, SCOPE, { cache, newSession: true });
  assert.equal(fresh.fromSavedSetup, false);
  assert.equal(server.registered, server.pair.publicKey);
  assert.ok(server.requests > 0);
  assert.equal(cache.load(SCOPE)?.publicKey, server.pair.publicKey);

  server.mode = 'offline';
  await assert.rejects(
    performEncryptionBootstrap(storeFor(server.pair), WORKSPACE, SCOPE, { cache, newSession: true }),
    /Network request failed/,
  );
});

test('a failed check keeps the saved setup only when it may succeed later', () => {
  for (const passing of [
    new TransitHttpError('no answer', 0),
    new TransitHttpError('server', 500),
    new TransitHttpError('gateway', 503),
    new TypeError('Failed to fetch'),
    new Error('Network request failed'),
    new Error('Timed out after 6000ms'),
    Object.assign(new Error('aborted'), { name: 'AbortError' }),
    new TransitKeyUnavailableError('keystore', 'Timed out after 6000ms'),
  ]) {
    assert.equal(isPassingBootstrapFailure(passing), true, passing.message);
  }
  for (const lasting of [
    new TransitHttpError('unauthorized', 401),
    new TransitHttpError('forbidden', 403),
    new TransitHttpError('bad request', 400),
    new TransitHttpError('rate limited', 429),
    new Error('Transit server keys response is malformed'),
    'not an error',
  ]) {
    assert.equal(isPassingBootstrapFailure(lasting), false, String(lasting));
  }
});

test('refused setup requests fail with their status', async () => {
  setTransitPlatform({
    http: { request: async () => ({ ok: false, status: 401, json: async () => ({}) }) },
  });
  await assert.rejects(
    performEncryptionBootstrap(storeFor(await generateTransitKeyPair()), WORKSPACE, SCOPE, {}),
    err => err instanceof TransitHttpError && err.status === 401,
  );
});

test('setup uses the pair of the workspace it is for, from the server and from a saved setup', async () => {
  clearClientManifest();
  const server = await fakeServer();
  const store = scopedStore();
  server.pair = await store.getOrCreate('ws2');
  store.asked.length = 0;
  const cache = memoryCache();

  const online = await performEncryptionBootstrap(store, 'ws2', '["ws2","u1"]', { cache });
  assert.equal(server.registered, server.pair.publicKey);
  assert.equal(online.keyring.clientPublicKey, server.pair.publicKey);

  const saved = await performEncryptionBootstrap(store, 'ws2', '["ws2","u1"]', { cache });
  assert.equal(saved.fromSavedSetup, true);
  assert.equal(saved.keyring.clientPublicKey, server.pair.publicKey);
  assert.deepEqual(store.asked, ['ws2', 'ws2']);
});

test("a setup saved with one workspace's pair is not used with another's", async () => {
  clearClientManifest();
  const server = await fakeServer();
  const store = scopedStore();
  server.pair = await store.getOrCreate('ws1');
  // A cache that answers every scope with the last snapshot it saved.
  let last = null;
  const cache = { load: () => last, save: (_key, snapshot) => (last = structuredClone(snapshot)) };
  await performEncryptionBootstrap(store, 'ws1', SCOPE, { cache });

  server.pair = await store.getOrCreate('ws2');
  server.requests = 0;
  const other = await performEncryptionBootstrap(store, 'ws2', '["ws2","u1"]', { cache });
  assert.equal(other.fromSavedSetup, false);
  assert.ok(server.requests > 0);
  assert.equal(server.registered, server.pair.publicKey);
  assert.equal(other.keyring.clientPublicKey, server.pair.publicKey);
});

test('after the store is cleared, a saved setup is not used: the new pair goes to the server', async () => {
  clearClientManifest();
  const server = await fakeServer();
  const store = scopedStore();
  server.pair = await store.getOrCreate(WORKSPACE);
  const cache = memoryCache();
  await performEncryptionBootstrap(store, WORKSPACE, SCOPE, { cache });

  await store.clear();
  server.pair = await store.getOrCreate(WORKSPACE);
  const fresh = await performEncryptionBootstrap(store, WORKSPACE, SCOPE, { cache });
  assert.equal(fresh.fromSavedSetup, false);
  assert.equal(server.registered, server.pair.publicKey);
  assert.equal(cache.load(SCOPE)?.publicKey, server.pair.publicKey);
});
