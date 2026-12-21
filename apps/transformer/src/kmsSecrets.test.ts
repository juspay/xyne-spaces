import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadKmsSecrets, type Decrypt } from './kmsSecrets.js';
import { loadConfig } from './server.js';

const KEY = 'projects/p/locations/l/keyRings/r/cryptoKeys/k';
/** A stand-in for Cloud KMS: the "ciphertext" is the plaintext reversed. */
const fakeKms: Decrypt = async (keyName, ciphertext) => {
  assert.equal(keyName, KEY);
  return Buffer.from(ciphertext.toString('utf8').split('').reverse().join(''));
};
const sealed = (plain: string) => Buffer.from(plain.split('').reverse().join('')).toString('base64');

function dirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'transformer-kms-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

test('without SECRETS_KMS_KEY_NAME nothing is decrypted and env is the plaintext', async () => {
  const secrets = await loadKmsSecrets({ TRANSFORMER_S2S_KEY: 'plain' }, fakeKms);
  assert.deepEqual(secrets, {});
  assert.equal(loadConfig({ TRANSFORMER_S2S_KEY: 'plain' }, secrets).s2sKey, 'plain');
});

test('the mounted ciphertext file is decrypted and wins over env', async () => {
  const dir = dirWith({ TRANSFORMER_S2S_KEY: `${sealed('from-kms')}\n`, '..data': 'ignored' });
  const env = { SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: dir, TRANSFORMER_S2S_KEY: 'from-env' };
  const secrets = await loadKmsSecrets(env, fakeKms);
  assert.deepEqual(secrets, { TRANSFORMER_S2S_KEY: 'from-kms' });
  assert.equal(loadConfig(env, secrets).s2sKey, 'from-kms');
});

test('with no mounted directory the env variable holds the ciphertext', async () => {
  const env = { SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: join(tmpdir(), 'transformer-kms-none'), TRANSFORMER_S2S_KEY: sealed('k') };
  assert.deepEqual(await loadKmsSecrets(env, fakeKms), { TRANSFORMER_S2S_KEY: 'k' });
});

test('a missing or undecryptable secret fails startup, never falls back to env', async () => {
  const env = { SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: dirWith({}), TRANSFORMER_S2S_KEY: 'from-env' };
  await assert.rejects(loadKmsSecrets(env), /no ciphertext for TRANSFORMER_S2S_KEY/);
  const broken: Decrypt = async () => {
    throw new Error('permission denied');
  };
  const mounted = { ...env, KMS_CIPHERTEXT_DIR: dirWith({ TRANSFORMER_S2S_KEY: sealed('k') }) };
  await assert.rejects(loadKmsSecrets(mounted, broken), /KMS decryption failed for TRANSFORMER_S2S_KEY: permission denied/);
});

test('the DLP key is optional: decrypted when its file is there, never taken from plain env with KMS on', async () => {
  const withKey = dirWith({ TRANSFORMER_S2S_KEY: sealed('k'), DLP_S2S_KEY_TRANSFORMER: sealed('dlp-key') });
  const env = { SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: withKey, DLP_SERVICE_URL: 'http://dlp:3010', DLP_S2S_KEY_TRANSFORMER: 'plain-in-env' };
  assert.equal(loadConfig(env, await loadKmsSecrets(env, fakeKms)).dlp.s2sKey, 'dlp-key');

  // Without its file the transformer still starts...
  const withoutKey = dirWith({ TRANSFORMER_S2S_KEY: sealed('k') });
  const bare = { SECRETS_KMS_KEY_NAME: KEY, KMS_CIPHERTEXT_DIR: withoutKey };
  assert.deepEqual(await loadKmsSecrets(bare, fakeKms), { TRANSFORMER_S2S_KEY: 'k' });
  // ...but a DLP URL then has no key, and the plain env value is not used in its place.
  const envOnly = { ...bare, DLP_SERVICE_URL: 'http://dlp:3010', DLP_S2S_KEY_TRANSFORMER: 'plain-in-env' };
  const secrets = await loadKmsSecrets(envOnly, fakeKms);
  assert.throws(() => loadConfig(envOnly, secrets), /DLP_S2S_KEY_TRANSFORMER/);
});
