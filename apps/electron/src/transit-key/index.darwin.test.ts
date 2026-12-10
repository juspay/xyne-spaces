import { execFileSync } from 'child_process';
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
 * The macOS transit keys, end to end in the main process: the real Secure Enclave through the real
 * helper (native/transit-key, built with build.sh), and a stand-in helper for a Mac without one.
 * Only Electron is faked: userData is a temp dir and safeStorage seals in the clear.
 */

const env = vi.hoisted(() => ({
  userData: '',
  appPath: '',
  keyringAvailable: true,
  decryptFails: false,
  logError: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => env.appPath, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => env.keyringAvailable,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (sealed: Buffer) => {
      if (env.decryptFails) throw new Error('Keychain cannot decrypt right now');
      return sealed.toString().replace(/^sealed:/, '');
    },
  },
}));

vi.mock('electron-log/main', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: env.logError },
}));

const ELECTRON_ROOT = path.resolve(__dirname, '../..');
const REAL_HELPER = path.join(ELECTRON_ROOT, 'native', 'transit-key', 'transit-key');
const ENCLAVE_FILE = 'transit-key.bin';
const KEYRING_FILE = 'transit-key-software.bin';

/** This Mac has a Secure Enclave and the helper is built (`native/transit-key/build.sh`). */
function realEnclaveAvailable(): boolean {
  if (process.platform !== 'darwin' || !existsSync(REAL_HELPER)) return false;
  try {
    return JSON.parse(execFileSync(REAL_HELPER, ['probe']).toString()).available === 'true';
  } catch {
    return false;
  }
}

type TransitKey = typeof import('./index');

/** A fresh main process: the module keeps its key for the launch. */
async function launch(): Promise<TransitKey> {
  vi.resetModules();
  return import('./index');
}

/** ECDH with a throwaway server key, checked from the server's side; returns the public key. */
async function expectWorkingKey(transitKey: TransitKey): Promise<Buffer> {
  const publicKey = Buffer.from(await transitKey.getTransitPublicKey());
  const server = createECDH('prime256v1');
  server.generateKeys();
  const secret = await transitKey.deriveTransitSharedSecret(new Uint8Array(server.getPublicKey()));
  expect(Buffer.from(secret).equals(server.computeSecret(publicKey))).toBe(true);
  return publicKey;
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

const userDataFile = (name: string): string => path.join(env.userData, name);
const scopeId = (scope: string): string =>
  createHash('sha256').update(scope).digest('hex').slice(0, 32);
const scopedFile = (scope: string, storage: string): string =>
  userDataFile(path.join('transit-keys', `${scopeId(scope)}.${storage}`));
const scopedFiles = (): string[] => {
  const dir = userDataFile('transit-keys');
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};
const seal = (bytes: Buffer): Buffer => Buffer.from(`sealed:${bytes.toString('base64')}`);

/** An app dir whose transit-key helper is this shell script, for a Mac without an Enclave. */
function fakeHelper(script: string): string {
  const appPath = mkdtempSync(path.join(tmpdir(), 'transit-key-app-'));
  const dir = path.join(appPath, 'native', 'transit-key');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'transit-key'), `#!/bin/sh\n${script}\n`);
  chmodSync(path.join(dir, 'transit-key'), 0o755);
  return appPath;
}

/** A helper with no Secure Enclave: probe says so, and the key commands exit "unsupported". */
const NO_ENCLAVE = `case "$1" in
  probe) echo '{"available":"false"}' ;;
  *) echo '{"error":"Secure Enclave unavailable"}'; exit 3 ;;
esac`;

const tempDirs: string[] = [];

beforeEach(() => {
  env.userData = mkdtempSync(path.join(tmpdir(), 'transit-key-userdata-'));
  env.appPath = ELECTRON_ROOT;
  env.keyringAvailable = true;
  env.decryptFails = false;
  env.logError.mockClear();
  tempDirs.push(env.userData);
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!realEnclaveAvailable())('macOS with a Secure Enclave', () => {
  it('chooses the Secure Enclave, recording no label of the choice', async () => {
    await expectWorkingKey(await launch());
    expect(existsSync(userDataFile(ENCLAVE_FILE))).toBe(true);
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(false);
    expect(existsSync(userDataFile('transit-key-tier.json'))).toBe(false);
  });

  it('keeps the same key across launches', async () => {
    const first = await expectWorkingKey(await launch());
    const second = await expectWorkingKey(await launch());
    expect(second.equals(first)).toBe(true);
  });

  it('fails loudly, keeping the key, when the Keychain cannot decrypt it, and retries it', async () => {
    const original = await expectWorkingKey(await launch());
    const sealed = readFileSync(userDataFile(ENCLAVE_FILE));

    env.decryptFails = true;
    const transitKey = await launch();
    await expect(transitKey.getTransitPublicKey()).rejects.toThrow(
      'Transit key unavailable (secure_enclave): Keychain cannot decrypt right now'
    );
    expect(env.logError).toHaveBeenCalled();
    expect(readFileSync(userDataFile(ENCLAVE_FILE)).equals(sealed)).toBe(true);
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(false);

    // The failure is not kept: the next call in the same launch gets the original key.
    env.decryptFails = false;
    expect((await expectWorkingKey(transitKey)).equals(original)).toBe(true);
  });

  it('replaces a broken stored key with a new Enclave key, never a software one', async () => {
    await expectWorkingKey(await launch());
    writeFileSync(userDataFile(ENCLAVE_FILE), seal(Buffer.from('not an Enclave handle')));

    await expectWorkingKey(await launch());
    expect(readFileSync(userDataFile(ENCLAVE_FILE)).toString()).not.toContain(
      Buffer.from('not an Enclave handle').toString('base64')
    );
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(false);
  });

  it('fails loudly when the helper is missing from the build, without moving to the keyring', async () => {
    const original = await expectWorkingKey(await launch());

    const builtAppPath = env.appPath;
    env.appPath = mkdtempSync(path.join(tmpdir(), 'transit-key-nohelper-'));
    tempDirs.push(env.appPath);
    await expect((await launch()).getTransitPublicKey()).rejects.toThrow(
      /Transit key unavailable \(unknown\): transit-key helper cannot run/
    );
    expect(env.logError).toHaveBeenCalled();
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(false);

    // With the helper back, the next launch has the same Enclave key.
    env.appPath = builtAppPath;
    expect((await expectWorkingKey(await launch())).equals(original)).toBe(true);
  });
});

describe.skipIf(!realEnclaveAvailable())('macOS with a Secure Enclave, scoped keys', () => {
  it('keeps one Enclave key per scope, apart from the device key and from each other', async () => {
    const transitKey = await launch();
    const device = await expectWorkingKey(transitKey);
    const first = await expectWorkingScopedKey(transitKey, 'workspace-1');
    const second = await expectWorkingScopedKey(transitKey, 'workspace_2');

    expect(first.equals(device)).toBe(false);
    expect(second.equals(first)).toBe(false);
    expect(scopedFiles()).toEqual(
      [
        `${scopeId('workspace-1')}.secure_enclave`,
        `${scopeId('workspace_2')}.secure_enclave`,
      ].sort()
    );
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(false);
  });

  it('keeps the same scoped key across launches', async () => {
    const first = await expectWorkingScopedKey(await launch(), 'workspace-1');
    const second = await expectWorkingScopedKey(await launch(), 'workspace-1');
    expect(second.equals(first)).toBe(true);
  });

  it('creates one key for a scope that several windows ask for at once', async () => {
    const transitKey = await launch();
    const keys = await Promise.all(
      Array.from({ length: 4 }, () => transitKey.getScopedTransitPublicKey('workspace-1'))
    );
    for (const key of keys) expect(Buffer.from(key).equals(Buffer.from(keys[0]))).toBe(true);
    expect(scopedFiles()).toEqual([`${scopeId('workspace-1')}.secure_enclave`]);
    expect(
      (await expectWorkingScopedKey(await launch(), 'workspace-1')).equals(Buffer.from(keys[0]))
    ).toBe(true);
  });

  it('replaces a broken scoped key with a new Enclave key, leaving other scopes alone', async () => {
    const other = await expectWorkingScopedKey(await launch(), 'workspace-2');
    const original = await expectWorkingScopedKey(await launch(), 'workspace-1');
    writeFileSync(
      scopedFile('workspace-1', 'secure_enclave'),
      seal(Buffer.from('not an Enclave handle'))
    );

    const transitKey = await launch();
    expect((await expectWorkingScopedKey(transitKey, 'workspace-1')).equals(original)).toBe(false);
    expect((await expectWorkingScopedKey(transitKey, 'workspace-2')).equals(other)).toBe(true);
    expect(scopedFiles().some((name) => name.endsWith('.os_keyring'))).toBe(false);
  });

  it('fails loudly, keeping the scoped key, when the Keychain cannot decrypt it', async () => {
    const original = await expectWorkingScopedKey(await launch(), 'workspace-1');
    const sealed = readFileSync(scopedFile('workspace-1', 'secure_enclave'));

    env.decryptFails = true;
    const transitKey = await launch();
    await expect(transitKey.getScopedTransitPublicKey('workspace-1')).rejects.toThrow(
      'Transit key unavailable (secure_enclave): Keychain cannot decrypt right now'
    );
    expect(readFileSync(scopedFile('workspace-1', 'secure_enclave')).equals(sealed)).toBe(true);

    env.decryptFails = false;
    expect((await expectWorkingScopedKey(transitKey, 'workspace-1')).equals(original)).toBe(true);
  });
});

describe.skipIf(!realEnclaveAvailable())('macOS with a Secure Enclave, clearing scoped keys', () => {
  it('deletes every scoped key and keeps the device key', async () => {
    const transitKey = await launch();
    const device = await expectWorkingKey(transitKey);
    const first = await expectWorkingScopedKey(transitKey, 'workspace-1');
    await expectWorkingScopedKey(transitKey, 'workspace-2');

    await transitKey.clearScopedTransitKeys();
    expect(scopedFiles()).toEqual([]);
    expect(existsSync(userDataFile(ENCLAVE_FILE))).toBe(true);

    // The same launch creates a new key for the scope; the device key is the same.
    expect((await expectWorkingScopedKey(transitKey, 'workspace-1')).equals(first)).toBe(false);
    expect((await expectWorkingKey(transitKey)).equals(device)).toBe(true);
  });

  it('lets a key agreement already running finish, then deletes its key for good', async () => {
    const transitKey = await launch();
    const first = await expectWorkingScopedKey(transitKey, 'workspace-1');
    const server = createECDH('prime256v1');
    server.generateKeys();

    const deriving = transitKey.deriveScopedTransitSharedSecret(
      'workspace-1',
      new Uint8Array(server.getPublicKey())
    );
    const cleared = transitKey.clearScopedTransitKeys();
    const asking = transitKey.getScopedTransitPublicKey('workspace-1');

    expect(Buffer.from(await deriving).equals(server.computeSecret(first))).toBe(true);
    await cleared;
    // A call made during the clear waited for it, and got a new key.
    expect(Buffer.from(await asking).equals(first)).toBe(false);
    expect(scopedFiles()).toEqual([`${scopeId('workspace-1')}.secure_enclave`]);
  });

  it('waits for a key still being created, then deletes it', async () => {
    const transitKey = await launch();
    const creating = transitKey.getScopedTransitPublicKey('workspace-1');
    await transitKey.clearScopedTransitKeys();

    await creating;
    expect(scopedFiles()).toEqual([]);
  });

  it('succeeds with no scoped keys', async () => {
    await (await launch()).clearScopedTransitKeys();
    expect(scopedFiles()).toEqual([]);
  });
});

describe.runIf(process.platform === 'darwin')('macOS without a Secure Enclave', () => {
  it('uses the OS keyring store and keeps its key across launches', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);

    const first = await expectWorkingKey(await launch());
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(true);
    expect((await expectWorkingKey(await launch())).equals(first)).toBe(true);
  });

  it('fails loudly without a keyring', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);
    env.keyringAvailable = false;

    await expect((await launch()).getTransitPublicKey()).rejects.toThrow(
      'Transit key unavailable (os_keyring): No OS keyring'
    );
    expect(env.logError).toHaveBeenCalled();
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(false);
  });

  it('treats a probe that fails as an error, not as "no Secure Enclave"', async () => {
    env.appPath = fakeHelper(`echo '{"error":"helper crashed"}'; exit 1`);
    tempDirs.push(env.appPath);

    await expect((await launch()).getTransitPublicKey()).rejects.toThrow(
      /Transit key unavailable \(unknown\): .*helper crashed/
    );
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(false);
  });

  it('fails loudly when it holds an Enclave key but reports no Enclave, never making a keyring key', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);
    const sealed = seal(Buffer.from('an Enclave handle'));
    writeFileSync(userDataFile(ENCLAVE_FILE), sealed);

    await expect((await launch()).getTransitPublicKey()).rejects.toThrow(
      /Transit key unavailable \(secure_enclave\): this Mac holds a Secure Enclave key .* but reports no Secure Enclave/
    );
    expect(env.logError).toHaveBeenCalled();
    expect(readFileSync(userDataFile(ENCLAVE_FILE)).equals(sealed)).toBe(true);
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(false);
  });

  it('ignores a label left by an earlier build', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);
    writeFileSync(userDataFile('transit-key-tier.json'), JSON.stringify({ tier: 'secure_enclave' }));

    await expectWorkingKey(await launch());
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(true);
  });

  it('keeps one OS keyring key per scope across launches', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);

    const first = await expectWorkingScopedKey(await launch(), 'workspace-1');
    const second = await expectWorkingScopedKey(await launch(), 'workspace-2');
    expect(second.equals(first)).toBe(false);
    expect(scopedFiles()).toEqual(
      [`${scopeId('workspace-1')}.os_keyring`, `${scopeId('workspace-2')}.os_keyring`].sort()
    );
    expect((await expectWorkingScopedKey(await launch(), 'workspace-1')).equals(first)).toBe(true);
  });

  it('keeps scopes that differ only in case apart', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);

    const transitKey = await launch();
    const upper = await expectWorkingScopedKey(transitKey, 'Workspace');
    const lower = await expectWorkingScopedKey(transitKey, 'workspace');
    expect(upper.equals(lower)).toBe(false);
    expect(scopedFiles()).toHaveLength(2);
  });

  it('refuses a scope that is not a workspace id, touching nothing', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);
    const transitKey = await launch();
    const point = new Uint8Array(createECDH('prime256v1').generateKeys());

    for (const scope of ['', '../escape', 'a/b', 'a.b', 'a b', 'a'.repeat(49), 'é']) {
      expect(transitKey.isTransitKeyScope(scope)).toBe(false);
      await expect(transitKey.getScopedTransitPublicKey(scope)).rejects.toThrow(
        'Transit key scope must be a workspace id'
      );
      await expect(transitKey.deriveScopedTransitSharedSecret(scope, point)).rejects.toThrow(
        'Transit key scope must be a workspace id'
      );
    }
    expect(transitKey.isTransitKeyScope('a'.repeat(48))).toBe(true);
    expect(existsSync(userDataFile('transit-keys'))).toBe(false);
  });

  it('fails loudly when it holds a scoped Enclave key but reports no Enclave', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);
    mkdirSync(userDataFile('transit-keys'));
    writeFileSync(scopedFile('workspace-1', 'secure_enclave'), seal(Buffer.from('a handle')));

    await expect((await launch()).getScopedTransitPublicKey('workspace-2')).rejects.toThrow(
      /Transit key unavailable \(secure_enclave\): this Mac holds a Secure Enclave key .* but reports no Secure Enclave/
    );
    expect(scopedFiles()).toEqual([`${scopeId('workspace-1')}.secure_enclave`]);
  });

  it('clears every OS keyring scoped key', async () => {
    env.appPath = fakeHelper(NO_ENCLAVE);
    tempDirs.push(env.appPath);

    const transitKey = await launch();
    const device = await expectWorkingKey(transitKey);
    const first = await expectWorkingScopedKey(transitKey, 'workspace-1');
    await expectWorkingScopedKey(transitKey, 'workspace-2');

    await transitKey.clearScopedTransitKeys();
    expect(scopedFiles()).toEqual([]);
    expect(existsSync(userDataFile(KEYRING_FILE))).toBe(true);
    expect((await expectWorkingScopedKey(await launch(), 'workspace-1')).equals(first)).toBe(false);
    expect((await expectWorkingKey(await launch())).equals(device)).toBe(true);
  });
});
