import { createECDH, createHash, type ECDH } from 'crypto';
import { safeStorage } from 'electron';
import { existsSync, promises as fs } from 'fs';
import path from 'path';
import log from 'electron-log/main';
import { onOrgDeactivating, orgDataPath } from '../org/org-context';
import { isBrokenKey, isUnsupported } from './helper-process';
import { createEnclaveKey, enclaveAgree, hasSecureEnclave } from './secure-enclave';
import {
  deleteWindowsKey,
  deviceKeyName,
  hasTpm,
  scopedKeyName,
  windowsAgree,
  type WindowsKeyProvider,
} from './windows-key';

/**
 * The desktop app's transit keys (ECDH P-256), held by the main process for every window: one
 * per scope (a workspace), created on first use and kept across launches. The renderer gets only
 * public keys and ECDH results — no key is ever in IndexedDB.
 *
 * The store is chosen from what the machine has (a helper's `probe`) each time a key is opened;
 * nothing records the choice, so there is no label to edit:
 *
 * macOS: the Secure Enclave. Each key's encrypted handle is sealed with safeStorage (the
 * Keychain) in userData, so the same key is used across launches. A Mac without one (Intel
 * without a T2) uses the OS keyring store instead.
 * Windows: the TPM. A PC without one that does P-256 key agreement uses the Windows software key
 * storage provider instead, whose keys Windows also keeps out of this process. Windows keeps
 * either by name per user and app flavor; the app records only which names it created.
 * Linux: the OS keyring store.
 * The OS keyring store is a software key in this process, its private key sealed with
 * safeStorage (Keychain, GNOME Keyring / KWallet) in userData, so it is kept across launches.
 *
 * A scope's files are in userData/transit-keys, named by the scope's id (the first 32 hex digits
 * of its SHA-256, so no renderer input reaches a path or key name, and scopes that differ only in
 * case never share a file on a case-insensitive disk) and the store: `<id>.secure_enclave` and
 * `<id>.os_keyring` hold the sealed handle or key; `<id>.tpm` and `<id>.software` are empty
 * records of the Windows key named `XyneTransitKey<flavor>-<id>`. Clearing deletes every file
 * there and each recorded Windows key; the device key is not a scope's and is kept.
 *
 * Nothing falls back. A failure (a busy TPM, a helper timeout, a missing helper, a probe that
 * fails rather than answers, a Keychain that cannot decrypt the file now, no keyring) fails the
 * call loudly and is retried; it is never answered with another store's key. A stored key is
 * replaced only when it is itself broken. The public key would otherwise change, and data the
 * server already encrypted for the old one would be unreadable. A failure never prompts.
 *
 * A Mac that holds a Secure Enclave key but reports no Enclave fails loudly: a Mac's Enclave
 * cannot go away, so that answer is wrong. A Windows TPM can (switched off in firmware, cleared),
 * and leaves nothing here to notice it by: that PC moves to the software provider with a new key.
 */

type TransitKeyStorage = 'secure_enclave' | WindowsKeyProvider | 'os_keyring';

interface TransitKeyBackend {
  storage: TransitKeyStorage;
  /** 65-byte uncompressed P-256 point. */
  publicKey: Buffer;
  derive(serverPoint: Uint8Array): Promise<Buffer>;
}

/** Where one key is kept in each store. */
interface KeySlot {
  /** What the logs call the key. */
  label: string;
  /** The Secure Enclave's encrypted handle to the key, sealed; relative to userData. */
  enclaveFile: string;
  /** The OS keyring store's private key, sealed; relative to userData. */
  keyringFile: string;
  windowsKeyName: string;
  /** The record of the provider's key, relative to userData; null when it is not recorded. */
  windowsRecord(provider: WindowsKeyProvider): string | null;
}

/** Every scope's files, relative to userData. */
const SCOPED_DIR = 'transit-keys';

// Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
const ENCLAVE_FILE = 'transit-key.bin';

// Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
const deviceSlot = (): KeySlot => ({
  label: 'the device key',
  enclaveFile: ENCLAVE_FILE,
  keyringFile: 'transit-key-software.bin',
  windowsKeyName: deviceKeyName(),
  windowsRecord: () => null,
});

const TRANSIT_KEY_SCOPE = /^[A-Za-z0-9_-]{1,48}$/;

/** A workspace id: the only scope a key is kept for. */
export function isTransitKeyScope(value: unknown): value is string {
  return typeof value === 'string' && TRANSIT_KEY_SCOPE.test(value);
}

function scopedSlot(scope: string): KeySlot {
  if (!isTransitKeyScope(scope)) throw new Error('Transit key scope must be a workspace id');
  const id = createHash('sha256').update(scope).digest('hex').slice(0, 32);
  const file = (storage: TransitKeyStorage): string => path.join(SCOPED_DIR, `${id}.${storage}`);
  return {
    label: `scope ${scope}`,
    enclaveFile: file('secure_enclave'),
    keyringFile: file('os_keyring'),
    windowsKeyName: scopedKeyName(id),
    windowsRecord: file,
  };
}

// Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
let backend: Promise<TransitKeyBackend> | null = null;

/** Each scope's key, opened once per launch and shared by every window that asks for it. */
const scopedBackends = new Map<string, Promise<TransitKeyBackend>>();
/** Every scoped call still running: a clear waits for them before it deletes anything. */
const scopedCalls = new Set<Promise<unknown>>();
/** A clear in progress: scoped calls wait for it, so none opens a key it is deleting. */
let clearing: Promise<void> | null = null;

/** A key that agreed but gave the wrong secret: broken, so it is replaced. */
class SelfCheckFailed extends Error {
  constructor() {
    super('Transit key agreement self-check failed');
    this.name = 'SelfCheckFailed';
  }
}

/**
 * Every failure the renderer sees, in the text the dashboard parses back into its
 * TransitKeyUnavailableError (IPC keeps only an error's message).
 */
class TransitKeyUnavailable extends Error {
  constructor(storage: TransitKeyStorage | 'unknown', reason: string) {
    super(`Transit key unavailable (${storage}): ${reason}`);
    this.name = 'TransitKeyUnavailable';
  }
}

function unavailable(storage: TransitKeyStorage | 'unknown', error: unknown): Error {
  if (error instanceof TransitKeyUnavailable) return error;
  const reason =
    storage !== 'unknown' && storage !== 'os_keyring' && isUnsupported(error)
      ? `the hardware this key is kept in cannot be used here (${String(error)})`
      : error instanceof Error
        ? error.message
        : String(error);
  return new TransitKeyUnavailable(storage, reason);
}

// Each organization keeps its own keys, in its own data directory.
const userDataPath = (fileName: string): string => orgDataPath(fileName);

/** A 65-byte uncompressed P-256 point, as the encryption service publishes its keys. */
export function isP256Point(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array && value.length === 65 && value[0] === 0x04;
}

/**
 * Whether safeStorage is backed by a real OS keyring: the Keychain on macOS, DPAPI on Windows,
 * GNOME Keyring or KWallet on Linux — not Linux's `basic_text`, which uses a fixed password.
 */
function keyringAvailable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
}

// Written aside, synced, then moved over: neither a crash nor a power loss leaves half a file.
async function writeFileAtomic(target: string, data: Buffer | string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const pending = `${target}.tmp`;
  const file = await fs.open(pending, 'w', 0o600);
  try {
    await file.writeFile(data);
    await file.sync();
  } finally {
    await file.close();
  }
  await fs.rename(pending, target);
}

/**
 * The sealed value; null only when the file does not exist. Anything else (no keyring right now,
 * a decrypt failure after a re-sign or a Keychain or DPAPI change) is thrown and the file is
 * left as it is: treating it as "no key" would replace the key for good.
 */
async function readSealed(fileName: string): Promise<Buffer | null> {
  let sealed: Buffer;
  try {
    sealed = await fs.readFile(userDataPath(fileName));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!keyringAvailable()) throw new Error(`No OS keyring to read ${fileName}`);
  return Buffer.from(safeStorage.decryptString(sealed), 'base64');
}

// Throws when the value cannot be kept: a key that is not kept would change on the next launch.
async function writeSealed(fileName: string, value: Buffer): Promise<void> {
  if (!keyringAvailable()) throw new Error(`No OS keyring to store ${fileName}`);
  await writeFileAtomic(
    userDataPath(fileName),
    safeStorage.encryptString(value.toString('base64'))
  );
}

// One ECDH against a throwaway point, checked from the other side, proves a platform key works
// before anything relies on it, and yields its public key.
function createProbe(): {
  point: Buffer;
  check(result: { secret: Buffer; publicKey: Buffer }): void;
} {
  const probe = createECDH('prime256v1');
  probe.generateKeys();
  return {
    point: probe.getPublicKey(),
    check({ secret, publicKey }) {
      if (!probe.computeSecret(publicKey).equals(secret)) throw new SelfCheckFailed();
    },
  };
}

/** Each server key version is derived once per launch and reused; failures are not kept. */
function derivePerServerKey(
  agree: (serverPoint: Uint8Array) => Promise<Buffer>
): (serverPoint: Uint8Array) => Promise<Buffer> {
  const derived = new Map<string, Promise<Buffer>>();
  return (serverPoint) => {
    const id = Buffer.from(serverPoint).toString('base64');
    let pending = derived.get(id);
    if (!pending) {
      pending = agree(serverPoint);
      pending.catch(() => derived.delete(id));
      derived.set(id, pending);
    }
    return pending;
  };
}

function enclaveBackend(blob: Buffer, publicKey: Buffer): TransitKeyBackend {
  return {
    storage: 'secure_enclave',
    publicKey,
    derive: derivePerServerKey(
      async (serverPoint) => (await enclaveAgree(blob, serverPoint)).secret
    ),
  };
}

async function secureEnclaveBackend(slot: KeySlot): Promise<TransitKeyBackend> {
  const probe = createProbe();

  const stored = await readSealed(slot.enclaveFile);
  if (stored) {
    try {
      const checked = await enclaveAgree(stored, probe.point);
      probe.check(checked);
      return enclaveBackend(stored, checked.publicKey);
    } catch (error) {
      // Only a key the Enclave rejected, or one that gives the wrong secret, is replaced. Anything
      // else (a helper timeout, a spawn error, a busy Enclave) fails this call and keeps the file.
      if (!isBrokenKey(error) && !(error instanceof SelfCheckFailed)) throw error;
      log.warn(
        `[TransitKey] Stored Secure Enclave key for ${slot.label} is broken; replacing it`,
        error
      );
    }
  }

  // A new key is stored only once it passes, so a bad key is never kept for later launches; the
  // write replaces a broken file in one step.
  const blob = await createEnclaveKey();
  const checked = await enclaveAgree(blob, probe.point);
  probe.check(checked);
  await writeSealed(slot.enclaveFile, blob);
  return enclaveBackend(blob, checked.publicKey);
}

async function windowsBackend(
  provider: WindowsKeyProvider,
  slot: KeySlot
): Promise<TransitKeyBackend> {
  const record = slot.windowsRecord(provider);
  if (record && !existsSync(userDataPath(record))) {
    // A key under this name that no record names is not one this app keeps (left behind with a
    // reset userData), so it is removed first; the record is written before the new key exists,
    // so clearing always finds it.
    await deleteWindowsKey(provider, slot.windowsKeyName);
    await writeFileAtomic(userDataPath(record), '');
  }

  const probe = createProbe();
  // Windows keeps the key by name and the helper creates it on first use. It is replaced only
  // when the helper found it bad or it gives the wrong secret: a busy TPM, a lockout or a device
  // not ready after resume fails this call and keeps the key.
  const checked = await windowsAgree(provider, slot.windowsKeyName, probe.point)
    .then((result) => {
      probe.check(result);
      return result;
    })
    .catch(async (error: unknown) => {
      if (!isBrokenKey(error) && !(error instanceof SelfCheckFailed)) throw error;
      log.warn(
        `[TransitKey] Stored ${provider} key for ${slot.label} is broken; replacing it`,
        error
      );
      await deleteWindowsKey(provider, slot.windowsKeyName);
      const fresh = await windowsAgree(provider, slot.windowsKeyName, probe.point);
      probe.check(fresh);
      return fresh;
    });

  return {
    storage: provider,
    publicKey: checked.publicKey,
    derive: derivePerServerKey(
      async (serverPoint) => (await windowsAgree(provider, slot.windowsKeyName, serverPoint)).secret
    ),
  };
}

function keyringKeyBackend(ecdh: ECDH): TransitKeyBackend {
  return {
    storage: 'os_keyring',
    publicKey: ecdh.getPublicKey(),
    derive: async (serverPoint) => ecdh.computeSecret(serverPoint),
  };
}

// A software key in this process, its private key sealed with safeStorage in userData, so the
// same key is used across launches. Node runs the ECDH, so there is no helper to self-check.
async function keyringBackend(slot: KeySlot): Promise<TransitKeyBackend> {
  if (!keyringAvailable()) throw new Error(`No OS keyring to store ${slot.keyringFile}`);
  const ecdh = createECDH('prime256v1');
  const stored = await readSealed(slot.keyringFile);
  if (stored) {
    try {
      ecdh.setPrivateKey(stored);
      return keyringKeyBackend(ecdh);
    } catch (error) {
      // It decrypted, so the keyring is fine; the bytes themselves are not a key.
      log.warn(
        `[TransitKey] Stored OS keyring key for ${slot.label} is broken; replacing it`,
        error
      );
    }
  }
  ecdh.generateKeys();
  await writeSealed(slot.keyringFile, ecdh.getPrivateKey());
  return keyringKeyBackend(ecdh);
}

function openStore(storage: TransitKeyStorage, slot: KeySlot): Promise<TransitKeyBackend> {
  switch (storage) {
    case 'secure_enclave':
      return secureEnclaveBackend(slot);
    case 'tpm':
    case 'software':
      return windowsBackend(storage, slot);
    case 'os_keyring':
      return keyringBackend(slot);
  }
}

/** The names in userData/transit-keys; none when it does not exist. */
async function listScopedFiles(): Promise<string[]> {
  try {
    return await fs.readdir(userDataPath(SCOPED_DIR));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** A Secure Enclave key file this Mac holds, relative to userData; null when it holds none. */
async function heldEnclaveFile(): Promise<string | null> {
  // Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
  if (existsSync(userDataPath(ENCLAVE_FILE))) return ENCLAVE_FILE;
  const scoped = (await listScopedFiles()).find((name) => name.endsWith('.secure_enclave'));
  return scoped ? path.join(SCOPED_DIR, scoped) : null;
}

/**
 * This machine's store, from what it has: its secure hardware, else that platform's software
 * store. A probe that fails (rather than answering) fails the choice.
 */
async function detectStore(): Promise<TransitKeyStorage> {
  switch (process.platform) {
    case 'darwin': {
      if (await hasSecureEnclave()) return 'secure_enclave';
      // An Enclave key here means this Mac has an Enclave; the answer is wrong, not the key.
      const enclaveFile = await heldEnclaveFile();
      if (enclaveFile) {
        throw new TransitKeyUnavailable(
          'secure_enclave',
          `this Mac holds a Secure Enclave key (${enclaveFile}) but reports no Secure Enclave`
        );
      }
      return 'os_keyring';
    }
    case 'win32':
      return (await hasTpm()) ? 'tpm' : 'software';
    case 'linux':
      return 'os_keyring';
    default:
      throw new Error(`No transit key store on ${process.platform}`);
  }
}

async function selectBackend(slot: KeySlot): Promise<TransitKeyBackend> {
  let storage: TransitKeyStorage | 'unknown' = 'unknown';
  try {
    storage = await detectStore();
    return await openStore(storage, slot);
  } catch (error) {
    throw unavailable(storage, error);
  }
}

function openBackend(slot: KeySlot): Promise<TransitKeyBackend> {
  return selectBackend(slot).then(
    (selected) => {
      log.info(`[TransitKey] Using ${selected.storage} storage for ${slot.label}`);
      return selected;
    },
    (error: unknown) => {
      log.error(
        `[TransitKey] No transit key for ${slot.label}; encrypted data stays closed until a retry`,
        error
      );
      throw error;
    }
  );
}

// Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
function getBackend(): Promise<TransitKeyBackend> {
  backend ??= openBackend(deviceSlot()).catch((error: unknown) => {
    // A failure is not kept, so the next call (from any window) tries the same store again.
    backend = null;
    throw error;
  });
  return backend;
}

function getScopedBackend(scope: string, slot: KeySlot): Promise<TransitKeyBackend> {
  const opened = scopedBackends.get(scope);
  if (opened) return opened;
  const opening: Promise<TransitKeyBackend> = openBackend(slot).catch((error: unknown) => {
    // A failure is not kept, so the next call (from any window) tries the same store again.
    if (scopedBackends.get(scope) === opening) scopedBackends.delete(scope);
    throw error;
  });
  scopedBackends.set(scope, opening);
  return opening;
}

async function derive(selected: TransitKeyBackend, serverPoint: Uint8Array): Promise<Uint8Array> {
  try {
    return new Uint8Array(await selected.derive(serverPoint));
  } catch (error) {
    log.error(`[TransitKey] ${selected.storage} key agreement failed`, error);
    throw unavailable(selected.storage, error);
  }
}

// Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
export async function getTransitPublicKey(): Promise<Uint8Array> {
  return new Uint8Array((await getBackend()).publicKey);
}

// Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
export async function deriveTransitSharedSecret(serverPoint: Uint8Array): Promise<Uint8Array> {
  return derive(await getBackend(), serverPoint);
}

/** Runs `use` on the scope's key once no clear is in progress, tracked until it settles. */
async function withScopedKey<T>(
  scope: string,
  use: (selected: TransitKeyBackend) => Promise<T>
): Promise<T> {
  const slot = scopedSlot(scope);
  while (clearing) await clearing.catch(() => undefined);
  // Nothing awaits between the check and the tracking: a clear that starts later sees this call.
  const call = getScopedBackend(scope, slot).then(use);
  const settled = (): void => void scopedCalls.delete(call);
  scopedCalls.add(call);
  call.then(settled, settled);
  return call;
}

/** The scope's public key; its key is created on first use. */
export async function getScopedTransitPublicKey(scope: string): Promise<Uint8Array> {
  return withScopedKey(scope, async (selected) => new Uint8Array(selected.publicKey));
}

export async function deriveScopedTransitSharedSecret(
  scope: string,
  serverPoint: Uint8Array
): Promise<Uint8Array> {
  return withScopedKey(scope, (selected) => derive(selected, serverPoint));
}

const WINDOWS_RECORD = /^([0-9a-f]{32})\.(tpm|software)$/;

/**
 * Deletes every file in userData/transit-keys and the Windows key each record names. A key that
 * cannot be deleted keeps its record, so the next clear tries it again, and fails the clear once
 * the rest are gone.
 */
async function deleteScopedKeys(): Promise<void> {
  const failures: string[] = [];
  for (const name of await listScopedFiles()) {
    const record = WINDOWS_RECORD.exec(name);
    try {
      if (record && process.platform === 'win32') {
        const [, id, provider] = record;
        await deleteWindowsKey(provider as WindowsKeyProvider, scopedKeyName(id)).catch(
          (error: unknown) => {
            // A provider this PC no longer has (a TPM switched off or cleared) holds nothing the
            // app can reach; a key left there is never reused, as it would have no record.
            if (!isUnsupported(error)) throw error;
            log.warn(`[TransitKey] ${provider} is gone; dropping the record ${name}`, error);
          }
        );
      }
      await fs.rm(userDataPath(path.join(SCOPED_DIR, name)), { force: true });
    } catch (error) {
      log.error(`[TransitKey] Cannot delete the scoped key ${name}`, error);
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`Cannot delete every scoped transit key: ${failures.join('; ')}`);
  }
}

/**
 * Deletes every scope's key and forgets them. Calls already running finish first (on the keys
 * they had); calls made meanwhile wait, then open new keys. The device key is kept.
 */
// Keys opened for one organization are let go before another's are opened; calls still
// running finish against the keys they started with.
onOrgDeactivating(async () => {
  while (clearing) await clearing.catch(() => undefined);
  await Promise.allSettled([...scopedCalls, ...(backend ? [backend] : [])]);
  scopedBackends.clear();
  backend = null;
});

export function clearScopedTransitKeys(): Promise<void> {
  clearing ??= (async () => {
    scopedBackends.clear();
    await Promise.allSettled([...scopedCalls]);
    await deleteScopedKeys();
    log.info('[TransitKey] Cleared every scoped transit key');
  })().finally(() => {
    clearing = null;
  });
  return clearing;
}
