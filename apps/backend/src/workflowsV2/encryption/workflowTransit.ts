/**
 * The workflow worker's own transit lane to the encryption service.
 *
 * Stored workspace data reaches the worker as storage ciphertext (`ENC:v1|<dekId>|…`): the Prisma
 * extension opens only the plaintext-list columns (PLAINTEXT_COLUMNS), as it does in every backend
 * process, and every sealed column is read as an UnreadableString. The worker never opens content: steps carry it sealed and hand any text work
 * to the encryption service (sealedInput.ts). Saved run data (context, step rows) is read as
 * stored, never opened. Only the secrets vault opens a value here: `openForWorkflow` sends the ciphertext to
 * `transform-response` as the `workflow` proxy client. The encryption service opens the DEK and
 * answers with transit ciphertext (`ENC:v1|tk-N|…`) under the key it derives from its proxy lane
 * server key and the worker's pinned public key (PROXY_WORKFLOW_CLIENT_KEYS). Only this process,
 * which holds the private half, can open that answer: ENC_S2S_KEY alone reads nothing.
 *
 * Writes never leave as plaintext either, and the provider's `encryptBatch` / `decryptBatch` are
 * not changed for it: a step hands the database layer only sealed values (UnreadableString), which
 * it writes as they are. Text the author wrote is filled in by compose (sealedInput.ts); text a step
 * has in plain (a definition saved before sealing) is sealed with `sealWorkspaceText`: encrypted
 * here to the encryption service's proxy lane key and sent to `transform-request` (the `workflow`
 * manifest's `workflow.seal` rule), which answers with workspace-DEK ciphertext to store.
 *
 * The secrets vault uses the same lane in this process (services/secretsVault/genericEncryptionAdapter.ts):
 * a secret is opened with `openStoredValue` and sealed with `sealForWorkflow`, never through
 * `batch-decrypt` or `batch-encrypt`.
 *
 * Fails closed: a value that does not open or seal throws. Nothing falls back to `batch-decrypt`
 * or `batch-encrypt`.
 */
import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { UnreadableString, openForEncryptionService } from '@xyne/spec';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption/provider';
import type { TransitCaller } from '@/services/encryption/types';
import type { EncryptBatchItem } from '@/services/encryption/types';

const TRANSIT_INFO = 'transit/v1';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;
/** The `workflow` manifest's one rule: every field transit ciphertext, out as workspace-DEK ciphertext. */
export const WORKFLOW_SEAL_MUTATOR = 'workflow.seal';

/** Storage ciphertext under a workspace DEK; transit ciphertext (`tk-…`) is excluded. */
const SERVER_CIPHERTEXT = /^ENC:v1\|(?!tk-)[^|]+\|/;
/** Transit ciphertext the encryption service encrypted to this worker. */
const TRANSIT_CIPHERTEXT = /^ENC:v1\|tk-(\d+)\|(.+)$/s;

export class WorkflowTransitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowTransitError';
  }
}

interface Lane {
  version: number;
  ecdh: ReturnType<typeof createECDH>;
  clientPoint: Buffer;
  serverPoints: Map<number, Buffer>;
  keys: Map<number, Buffer>;
}

let lane: Lane | null = null;
/** Set when the workflow worker started with its keys: only that process opens on this lane. */
let active = false;

/** Whether stored data is encrypted at all here; without it there is nothing to open. */
export function workflowTransitRequired(): boolean {
  return config.enc.enableDbEncryption && config.enc.apiClientEncryptionEnabled;
}

function parseLane(clientKey: string, serverKeys: string): Lane {
  const [v, hex] = clientKey.trim().split(':', 2);
  const version = Number(v);
  if (!Number.isInteger(version) || version < 1 || !hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    throw new WorkflowTransitError('WORKFLOW_TRANSIT_CLIENT_KEY must be "<version>:<64 hex P-256 private key>"');
  }
  const serverPoints = new Map<number, Buffer>();
  for (const entry of serverKeys.split(',')) {
    const [sv, point] = entry.trim().split(':', 2);
    const n = Number(sv);
    if (!Number.isInteger(n) || n < 1 || !point) continue;
    serverPoints.set(n, Buffer.from(point, 'base64'));
  }
  if (serverPoints.size === 0) {
    throw new WorkflowTransitError('WORKFLOW_PROXY_SERVER_KEYS must list "<version>:<base64 P-256 point>"');
  }
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(hex, 'hex'));
  return { version, ecdh, clientPoint: ecdh.getPublicKey(), serverPoints, keys: new Map() };
}

function getLane(): Lane {
  if (!lane) lane = parseLane(config.workflows.transitClientKey, config.workflows.proxyServerKeys);
  return lane;
}

/**
 * Called once when the worker starts: a worker that cannot open what it reads must not take
 * jobs. Throws when encryption is on and the keys are missing or malformed.
 */
export function assertWorkflowTransitConfigured(): void {
  if (!workflowTransitRequired()) return;
  if (!config.workflows.transitClientKey || !config.workflows.proxyServerKeys) {
    throw new WorkflowTransitError(
      'WORKFLOW_TRANSIT_CLIENT_KEY and WORKFLOW_PROXY_SERVER_KEYS are required when DB and API client encryption are on',
    );
  }
  getLane();
  active = true;
}

/**
 * Whether this process is the workflow worker with its lane: everything it encrypts or decrypts
 * through the encryption service goes over it, inside a job or not (the secrets vault).
 */
export function workflowLaneConfigured(): boolean {
  return active;
}

/** The caller the encryption service encrypts answers to: this worker's pinned key. */
export function workflowTransitCaller(): TransitCaller {
  return { proxyClient: { role: 'workflow', version: getLane().version } };
}

/** HKDF-SHA256(ECDH(worker, server), salt = worker point | server point, info "transit/v1"). */
function transitKey(serverVersion: number): Buffer {
  const l = getLane();
  const cached = l.keys.get(serverVersion);
  if (cached) return cached;
  const server = l.serverPoints.get(serverVersion);
  if (!server) throw new WorkflowTransitError(`no proxy server key version ${serverVersion} in WORKFLOW_PROXY_SERVER_KEYS`);
  const shared = l.ecdh.computeSecret(server);
  const key = Buffer.from(
    hkdfSync('sha256', shared, Buffer.concat([l.clientPoint, server]), Buffer.from(TRANSIT_INFO, 'utf8'), KEY_LENGTH),
  );
  l.keys.set(serverVersion, key);
  return key;
}

/** The newest server key version this worker pins: new transit ciphertext goes under it. */
function currentServerVersion(): number {
  return Math.max(...getLane().serverPoints.keys());
}

/** `text` encrypted to the encryption service on this worker's lane: `ENC:v1|tk-N|base64(iv | ciphertext | tag)`. */
export function sealTransitValue(text: string): string {
  const version = currentServerVersion();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', transitKey(version), iv);
  const ct = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `ENC:v1|tk-${version}|${Buffer.concat([iv, ct, cipher.getAuthTag()]).toString('base64')}`;
}

/** One transit value (`ENC:v1|tk-N|base64(iv | ciphertext | tag)`) back to its text. */
export function openTransitValue(value: string): string {
  const m = TRANSIT_CIPHERTEXT.exec(value);
  if (!m) throw new WorkflowTransitError('not transit ciphertext');
  const raw = Buffer.from(m[2], 'base64');
  if (raw.length < IV_LENGTH + TAG_LENGTH) throw new WorkflowTransitError('transit ciphertext too short');
  const decipher = createDecipheriv('aes-256-gcm', transitKey(Number(m[1])), raw.subarray(0, IV_LENGTH));
  decipher.setAuthTag(raw.subarray(raw.length - TAG_LENGTH));
  try {
    return Buffer.concat([decipher.update(raw.subarray(IV_LENGTH, raw.length - TAG_LENGTH)), decipher.final()]).toString('utf8');
  } catch {
    throw new WorkflowTransitError("transit value does not open with the workflow worker's key");
  }
}

export function isStorageCiphertext(value: unknown): value is string {
  return typeof value === 'string' && SERVER_CIPHERTEXT.test(value);
}

/**
 * The stored value a sealed read holds. The database layer hands a sealed column out as an
 * UnreadableString, holding the storage ciphertext; it goes to the
 * encryption service as it is (door 4), and only its answer, encrypted to this worker, is opened.
 */
function storedOf(value: unknown): string | null {
  if (value instanceof UnreadableString) {
    const inner = openForEncryptionService(value);
    return isStorageCiphertext(inner) ? inner : null;
  }
  return isStorageCiphertext(value) ? value : null;
}

function collect(value: unknown, out: Set<string>): void {
  const stored = storedOf(value);
  if (stored !== null) out.add(stored);
  else if (value instanceof UnreadableString) return;
  else if (Array.isArray(value)) for (const v of value) collect(v, out);
  else if (value && typeof value === 'object' && !(value instanceof Date)) for (const v of Object.values(value)) collect(v, out);
}

function replace(value: unknown, opened: Map<string, string>): unknown {
  const stored = storedOf(value);
  if (stored !== null) return opened.get(stored) ?? value;
  if (Array.isArray(value)) return value.map((v) => replace(v, opened));
  if (value instanceof Date || value instanceof UnreadableString || value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v, opened)]));
}

/**
 * Every stored sealed value in `value` (searched recursively: storage-ciphertext strings, and
 * UnreadableStrings holding them) opened to its text, in one encryption service call. Plaintext and other values are returned as they are. Throws if any
 * value does not open: a step never runs on ciphertext it took for text.
 */
export async function openForWorkflow<T>(value: T): Promise<T> {
  const sealed = new Set<string>();
  collect(value, sealed);
  if (sealed.size === 0) return value;
  const list = [...sealed];
  const { body } = await getEncryptionProvider().transformResponse(list, workflowTransitCaller());
  if (!Array.isArray(body) || body.length !== list.length) {
    throw new WorkflowTransitError('encryption service returned a malformed transform-response');
  }
  const opened = new Map<string, string>();
  list.forEach((original, i) => {
    const answer = body[i];
    if (typeof answer !== 'string' || !TRANSIT_CIPHERTEXT.test(answer)) {
      throw new WorkflowTransitError('encryption service did not encrypt a stored value to the workflow lane');
    }
    opened.set(original, openTransitValue(answer));
  });
  return replace(value, opened) as T;
}

/**
 * Plain workspace text a step writes, sealed on this lane (transform-request) and held as an
 * UnreadableString, so the database layer stores it as it is and never calls batch-encrypt. Outside
 * the worker's lane (encryption off), the text comes back as it is.
 */
export async function sealWorkspaceText(text: string, workspaceId: string): Promise<string | UnreadableString> {
  if (!active) return text;
  const [sealed] = await sealForWorkflow([{ value: text, entityId: workspaceId, entityType: 'WORKSPACE' }]);
  return UnreadableString.make(sealed);
}

/** The entity types this worker seals: workspace data, and the secrets vault's values. */
const SEALABLE_ENTITY_TYPES: ReadonlySet<string> = new Set(['WORKSPACE', 'SecretVersion']);

/**
 * The values of one `encryptBatch` as DEK ciphertext, without sending their plaintext: one
 * `transform-request` per entity. Only workspace data and secrets-vault values: any other entity
 * is refused rather than sent to `batch-encrypt`.
 */
export async function sealForWorkflow(items: EncryptBatchItem[]): Promise<string[]> {
  const out = new Array<string>(items.length);
  const byEntity = new Map<string, { entityType: string; entityId: string; indexes: number[] }>();
  items.forEach((item, i) => {
    if (!SEALABLE_ENTITY_TYPES.has(item.entityType)) {
      throw new WorkflowTransitError(`the workflow worker seals workspace and secrets-vault data only, not ${item.entityType}`);
    }
    const key = `${item.entityType}\u0000${item.entityId}`;
    const group = byEntity.get(key) ?? { entityType: item.entityType, entityId: item.entityId, indexes: [] };
    group.indexes.push(i);
    byEntity.set(key, group);
  });
  const caller = workflowTransitCaller();
  for (const { entityType, entityId, indexes } of byEntity.values()) {
    const body: Record<string, string> = {};
    indexes.forEach((index, n) => {
      body[String(n)] = sealTransitValue(items[index].value);
    });
    const { body: answer } = await getEncryptionProvider().transformRequest({
      ...caller,
      mutator: WORKFLOW_SEAL_MUTATOR,
      body,
      entityId,
      entityType,
    });
    indexes.forEach((index, n) => {
      const value = (answer as Record<string, unknown> | undefined)?.[String(n)];
      if (!isStorageCiphertext(value)) {
        throw new WorkflowTransitError('encryption service did not return DEK ciphertext for a sealed write');
      }
      out[index] = value;
    });
  }
  return out;
}

/**
 * One stored value (`ENC:v1|<dekId>|…`) opened on this lane, wherever the worker reads it (the
 * secrets vault reads outside the database layer). Anything that is not storage ciphertext is
 * refused: it is never sent to `batch-decrypt`.
 */
export async function openStoredValue(value: string): Promise<string> {
  if (!isStorageCiphertext(value)) throw new WorkflowTransitError('not storage ciphertext');
  const [opened] = await openForWorkflow([value]);
  return opened;
}

/** Test seam: forget the parsed lane (config changed). */
export function resetWorkflowTransitForTests(): void {
  lane = null;
  active = false;
}
