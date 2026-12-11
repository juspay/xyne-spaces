import { createECDH, createHash } from 'crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Windows and Linux transit keys in the main process, on any POSIX host: the platform is
 * faked, and transit-key.exe is a stand-in written in Node that keeps each provider's keys by
 * name in a temp dir, as Windows CNG does. Only Electron is faked otherwise: userData is a temp
 * dir and safeStorage seals in the clear.
 */

const env = vi.hoisted(() => ({
  userData: '',
  appPath: '',
  keyringBackend: 'gnome_libsecret',
  logError: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => env.appPath, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => env.keyringBackend,
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (sealed: Buffer) => sealed.toString().replace(/^sealed:/, ''),
  },
}));

vi.mock('electron-log/main', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: env.logError },
}));

// The longest flavor suffix, so the longest key names reach the stand-in's 64-character check.
vi.mock('../app/config', () => ({ config: { USER_DATA_SUFFIX: '-sandbox' } }));

/**
 * windows-key.c's commands, on keys kept as files named `<provider>.<key name>` in
 * $FAKE_CNG_DIR. Every call is appended to calls.log. $FAKE_TPM=1 gives the PC a TPM; a
 * provider listed in $FAKE_BUSY fails every command with exit 1, as a busy TPM does.
 */
const FAKE_WINDOWS_HELPER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const [command, provider, name] = process.argv.slice(2);
const dir = process.env.FAKE_CNG_DIR;
fs.appendFileSync(path.join(dir, 'calls.log'), process.argv.slice(2).join(' ') + '\\n');
function respond(output, code = 0) {
  process.stdout.write(JSON.stringify(output) + '\\n');
  process.exit(code);
}
if (command === 'probe') respond({ available: process.env.FAKE_TPM === '1' ? 'true' : 'false' });
if (provider === 'tpm' && process.env.FAKE_TPM !== '1') respond({ error: 'no TPM' }, 3);
if ((process.env.FAKE_BUSY || '').split(',').includes(provider)) respond({ error: 'busy' }, 1);
if (!/^[A-Za-z0-9-]{1,64}$/.test(name || '')) respond({ error: 'usage' }, 1);
const file = path.join(dir, provider + '.' + name);
if (command === 'delete') {
  fs.rmSync(file, { force: true });
  respond({ deleted: 'true' });
}
if (command === 'agree') {
  const point = Buffer.from(fs.readFileSync(0, 'utf8').trim(), 'base64');
  const ecdh = crypto.createECDH('prime256v1');
  if (fs.existsSync(file)) ecdh.setPrivateKey(fs.readFileSync(file));
  else {
    ecdh.generateKeys();
    fs.writeFileSync(file, ecdh.getPrivateKey());
  }
  respond({
    secret: ecdh.computeSecret(point).toString('base64'),
    publicKey: ecdh.getPublicKey().toString('base64'),
  });
}
respond({ error: 'usage' }, 1);
`;

type TransitKey = typeof import('./index');

/** A fresh main process: the module keeps its keys for the launch. */
async function launch(): Promise<TransitKey> {
  vi.resetModules();
  return import('./index');
}

/** ECDH with a throwaway server key on a scope's key, checked from the server's side. */
async function expectWorkingScopedKey(transitKey: TransitKey, scope: string): Promise<Buffer> {
  const publicKey = Buffer.from(await transitKey.getScopedTransitPublicKey(scope));
  const server = createECDH('prime256v1');
  server.generateKeys();
  const secret = await transitKey.deriveScopedTransitSharedSecret(
    scope,
    new Uint8Array(server.getPublicKey())
  );
  expect(Buffer.from(secret).equals(server.computeSecret(publicKey))).toBe(true);
  return publicKey;
}

const scopeId = (scope: string): string =>
  createHash('sha256').update(scope).digest('hex').slice(0, 32);
const keyName = (scope: string): string => `XyneTransitKey-sandbox-${scopeId(scope)}`;
const userDataFile = (name: string): string => path.join(env.userData, name);
const scopedFiles = (): string[] => {
  const dir = userDataFile('transit-keys');
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

let cngDir = '';
/** The keys the stand-in provider holds, as `<provider>.<key name>`. */
const providerKeys = (): string[] =>
  readdirSync(cngDir)
    .filter((name) => name !== 'calls.log')
    .sort();
const helperCalls = (): string[] =>
  existsSync(path.join(cngDir, 'calls.log'))
    ? readFileSync(path.join(cngDir, 'calls.log'), 'utf8').trim().split('\n')
    : [];

const realPlatform = process.platform;
function fakePlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

const tempDirs: string[] = [];

beforeEach(() => {
  env.userData = mkdtempSync(path.join(tmpdir(), 'transit-key-userdata-'));
  env.appPath = mkdtempSync(path.join(tmpdir(), 'transit-key-app-'));
  env.keyringBackend = 'gnome_libsecret';
  env.logError.mockClear();
  cngDir = mkdtempSync(path.join(tmpdir(), 'transit-key-cng-'));
  tempDirs.push(env.userData, env.appPath, cngDir);

  const helperDir = path.join(env.appPath, 'native', 'transit-key');
  mkdirSync(helperDir, { recursive: true });
  writeFileSync(path.join(helperDir, 'transit-key.exe'), FAKE_WINDOWS_HELPER);
  chmodSync(path.join(helperDir, 'transit-key.exe'), 0o755);

  process.env.FAKE_CNG_DIR = cngDir;
  process.env.FAKE_TPM = '1';
  process.env.FAKE_BUSY = '';
});

afterEach(() => {
  fakePlatform(realPlatform);
  delete process.env.FAKE_CNG_DIR;
  delete process.env.FAKE_TPM;
  delete process.env.FAKE_BUSY;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(realPlatform === 'win32')('Windows', () => {
  beforeEach(() => fakePlatform('win32'));

  it('keeps one TPM key per scope, named for it and recorded before it is created', async () => {
    const transitKey = await launch();
    const first = await expectWorkingScopedKey(transitKey, 'workspace-1');
    const second = await expectWorkingScopedKey(transitKey, 'a'.repeat(48));

    expect(second.equals(first)).toBe(false);
    expect(providerKeys()).toEqual(
      [`tpm.${keyName('workspace-1')}`, `tpm.${keyName('a'.repeat(48))}`].sort()
    );
    expect(scopedFiles()).toEqual(
      [`${scopeId('workspace-1')}.tpm`, `${scopeId('a'.repeat(48))}.tpm`].sort()
    );
    expect(readFileSync(userDataFile(`transit-keys/${scopeId('workspace-1')}.tpm`))).toHaveLength(
      0
    );
  });

  it('keeps the same key across launches without deleting it again', async () => {
    const first = await expectWorkingScopedKey(await launch(), 'workspace-1');
    const deletes = helperCalls().filter((call) => call.startsWith('delete')).length;

    expect((await expectWorkingScopedKey(await launch(), 'workspace-1')).equals(first)).toBe(true);
    expect(helperCalls().filter((call) => call.startsWith('delete'))).toHaveLength(deletes);
  });

  it('never reuses a provider key this app has no record of', async () => {
    const first = await expectWorkingScopedKey(await launch(), 'workspace-1');
    // userData reset; the provider still holds the key.
    rmSync(userDataFile('transit-keys'), { recursive: true });

    const second = await expectWorkingScopedKey(await launch(), 'workspace-1');
    expect(second.equals(first)).toBe(false);
    expect(scopedFiles()).toEqual([`${scopeId('workspace-1')}.tpm`]);
  });

  it('uses the software provider on a PC without a TPM', async () => {
    process.env.FAKE_TPM = '0';
    await expectWorkingScopedKey(await launch(), 'workspace-1');
    expect(providerKeys()).toEqual([`software.${keyName('workspace-1')}`]);
    expect(scopedFiles()).toEqual([`${scopeId('workspace-1')}.software`]);
  });

  it('fails loudly on a busy TPM, never moving the key to software', async () => {
    process.env.FAKE_BUSY = 'tpm';
    await expect((await launch()).getScopedTransitPublicKey('workspace-1')).rejects.toThrow(
      /Transit key unavailable \(tpm\): transit-key delete failed: busy/
    );
    expect(env.logError).toHaveBeenCalled();
    expect(providerKeys()).toEqual([]);
  });

  it('creates one key for a scope that several windows ask for at once', async () => {
    const transitKey = await launch();
    const keys = await Promise.all(
      Array.from({ length: 4 }, () => transitKey.getScopedTransitPublicKey('workspace-1'))
    );
    for (const key of keys) expect(Buffer.from(key).equals(Buffer.from(keys[0]))).toBe(true);
    expect(helperCalls().filter((call) => call.startsWith('delete'))).toHaveLength(1);
    expect(providerKeys()).toEqual([`tpm.${keyName('workspace-1')}`]);
  });
});

describe.skipIf(realPlatform === 'win32')('Windows, clearing scoped keys', () => {
  beforeEach(() => fakePlatform('win32'));

  it('deletes every recorded provider key and its record, keeping the device key', async () => {
    const transitKey = await launch();
    await transitKey.getTransitPublicKey();
    const first = await expectWorkingScopedKey(transitKey, 'workspace-1');
    await expectWorkingScopedKey(transitKey, 'workspace-2');

    await transitKey.clearScopedTransitKeys();
    expect(scopedFiles()).toEqual([]);
    expect(providerKeys()).toEqual(['tpm.XyneTransitKey-sandbox']);
    expect((await expectWorkingScopedKey(transitKey, 'workspace-1')).equals(first)).toBe(false);
  });

  it('keeps the record of a key it cannot delete and fails, deleting the rest', async () => {
    process.env.FAKE_TPM = '0';
    const transitKey = await launch();
    await expectWorkingScopedKey(transitKey, 'workspace-1');
    process.env.FAKE_TPM = '1';
    await expectWorkingScopedKey(await launch(), 'workspace-2');

    process.env.FAKE_BUSY = 'software';
    await expect(transitKey.clearScopedTransitKeys()).rejects.toThrow(
      /Cannot delete every scoped transit key: .*\.software: transit-key delete failed: busy/
    );
    expect(scopedFiles()).toEqual([`${scopeId('workspace-1')}.software`]);
    expect(providerKeys()).toEqual([`software.${keyName('workspace-1')}`]);

    // The next clear tries it again.
    process.env.FAKE_BUSY = '';
    await transitKey.clearScopedTransitKeys();
    expect(scopedFiles()).toEqual([]);
    expect(providerKeys()).toEqual([]);
  });

  it('drops the record of a key in a TPM this PC no longer has', async () => {
    await expectWorkingScopedKey(await launch(), 'workspace-1');
    process.env.FAKE_TPM = '0';

    await (await launch()).clearScopedTransitKeys();
    expect(scopedFiles()).toEqual([]);
  });

  it('never brings a cleared key back through a key agreement already running', async () => {
    const transitKey = await launch();
    await expectWorkingScopedKey(transitKey, 'workspace-1');
    const server = createECDH('prime256v1');
    server.generateKeys();

    const deriving = transitKey.deriveScopedTransitSharedSecret(
      'workspace-1',
      new Uint8Array(server.getPublicKey())
    );
    await transitKey.clearScopedTransitKeys();
    await deriving;
    expect(providerKeys()).toEqual([]);
    expect(scopedFiles()).toEqual([]);
  });
});

describe.skipIf(realPlatform === 'win32')('Linux', () => {
  beforeEach(() => fakePlatform('linux'));

  it('keeps one OS keyring key per scope across launches', async () => {
    const first = await expectWorkingScopedKey(await launch(), 'workspace-1');
    const second = await expectWorkingScopedKey(await launch(), 'workspace-2');
    expect(second.equals(first)).toBe(false);
    expect(scopedFiles()).toEqual(
      [`${scopeId('workspace-1')}.os_keyring`, `${scopeId('workspace-2')}.os_keyring`].sort()
    );
    expect((await expectWorkingScopedKey(await launch(), 'workspace-1')).equals(first)).toBe(true);
  });

  it("fails loudly with only the fixed-password 'basic_text' store", async () => {
    env.keyringBackend = 'basic_text';
    await expect((await launch()).getScopedTransitPublicKey('workspace-1')).rejects.toThrow(
      'Transit key unavailable (os_keyring): No OS keyring'
    );
    expect(scopedFiles()).toEqual([]);
  });

  it('clears every scoped key', async () => {
    const transitKey = await launch();
    await expectWorkingScopedKey(transitKey, 'workspace-1');
    await transitKey.clearScopedTransitKeys();
    expect(scopedFiles()).toEqual([]);
  });
});
