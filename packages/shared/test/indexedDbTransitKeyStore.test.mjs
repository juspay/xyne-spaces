import test from 'node:test';
import assert from 'node:assert/strict';

/** The IndexedDB calls the store makes, over one Map; requests answer on a later tick. */
function fakeIndexedDb() {
  const entries = new Map();
  const answer = (result, apply = () => {}) => {
    const request = { result: undefined };
    setTimeout(() => {
      apply();
      request.result = result();
      request.onsuccess?.();
    });
    return request;
  };
  const objectStore = {
    get: key => answer(() => entries.get(key)),
    put: (value, key) => answer(() => undefined, () => entries.set(key, value)),
    clear: () => answer(() => undefined, () => entries.clear()),
  };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => ({ objectStore: () => objectStore }),
  };
  return { entries, open: () => answer(() => db) };
}

/** Web Locks: one holder at a time, in the order asked. */
function fakeLocks() {
  let tail = Promise.resolve();
  return {
    request(_name, fn) {
      const run = tail.then(() => fn());
      tail = run.catch(() => {});
      return run;
    },
  };
}

const idb = fakeIndexedDb();
globalThis.window = { isSecureContext: true };
globalThis.indexedDB = idb;
Object.defineProperty(globalThis.navigator, 'locks', { value: fakeLocks(), configurable: true });

const { indexedDbTransitKeyStore: store } = await import('../dist/crypto/transit-key-stores.js');
const { TransitKeyUnavailableError } = await import('../dist/crypto/keyring.js');

test('each scope has its own pair, kept across calls', async () => {
  await store.clear();
  const a = await store.getOrCreate('ws1');
  const b = await store.getOrCreate('ws2');
  assert.notEqual(a.publicKey, b.publicKey);
  assert.equal((await store.getOrCreate('ws1')).publicKey, a.publicKey);
  assert.equal((await store.getOrCreate('ws2')).publicKey, b.publicKey);
  assert.deepEqual([...idb.entries.keys()].sort(), ['pair:ws1', 'pair:ws2']);
});

test('the private key is not extractable', async () => {
  await store.clear();
  await store.getOrCreate('ws1');
  const stored = idb.entries.get('pair:ws1');
  assert.equal(stored.keyPair.privateKey.extractable, false);
});

test('two callers at once get one pair for a scope', async () => {
  await store.clear();
  const [a, b] = await Promise.all([store.getOrCreate('ws1'), store.getOrCreate('ws1')]);
  assert.equal(a.publicKey, b.publicKey);
});

test('clear deletes every pair, the device-wide one included, and new pairs follow', async () => {
  await store.clear();
  const before = await store.getOrCreate('ws1');
  await store.getOrCreate('ws2');
  idb.entries.set('pair', idb.entries.get('pair:ws1'));

  await store.clear();
  assert.equal(idb.entries.size, 0);
  const after = await store.getOrCreate('ws1');
  assert.notEqual(after.publicKey, before.publicKey);
});

test('a getOrCreate asked for after a clear sees the store empty', async () => {
  await store.clear();
  const before = await store.getOrCreate('ws1');
  const cleared = store.clear();
  const next = store.getOrCreate('ws1');
  await cleared;
  assert.notEqual((await next).publicKey, before.publicKey);
});

test('a scope that is not a workspace id is refused', async () => {
  for (const scope of ['', '../x', 'a'.repeat(49), undefined]) {
    await assert.rejects(store.getOrCreate(scope), TransitKeyUnavailableError, String(scope));
  }
});

test('the device-wide pair is never read, even for a workspace named `pair`', async () => {
  await store.clear();
  const legacy = await store.getOrCreate('ws1');
  idb.entries.set('pair', idb.entries.get('pair:ws1'));
  assert.notEqual((await store.getOrCreate('pair')).publicKey, legacy.publicKey);
});
