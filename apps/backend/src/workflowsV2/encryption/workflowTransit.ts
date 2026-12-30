/**
 * The workflow worker's own transit lane to the encryption service.
 *
 * Stored workspace data reaches the worker as storage ciphertext (`ENC:v1|<dekId>|…`): the Prisma
 * extension opens only the plaintext-list columns (PLAINTEXT_COLUMNS), as it does in every backend
 * process, and every sealed column is read as an UnreadableString. The worker never opens content:
 * steps carry it sealed and hand any text work to the encryption service (sealedInput.ts), and saved
 * run data (context, step rows) is read as stored. The encryption service takes this lane for one
 * call only (`transform-request` with the `workflow.seal` rule), so nothing is ever encrypted to the
 * worker's key.
 *
 * Writes never leave as plaintext either, and the provider's `encryptBatch` / `decryptBatch` are
 * not changed for it: a step hands the database layer only sealed values (UnreadableString), which
 * it writes as they are. Text the author wrote is filled in by compose (sealedInput.ts); text a step
 * has in plain (a definition saved before sealing) is sealed with `sealWorkspaceText`: encrypted
 * here to the encryption service's proxy lane key (the `workflow` row of its service_keys pins the
 * worker's public half) and sent to `transform-request` (the `workflow` manifest's `workflow.seal`
 * rule), which answers with workspace-DEK ciphertext to store. A signed call alone seals nothing on
 * this lane.
 *
 * Fails closed: a value that does not seal throws. On the worker nothing falls back to
 * `batch-encrypt` (encryptWorkspaceTexts).
 */
import { createCipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { GATEWAY_ANSWERS, UnreadableString, openForEncryptionService } from '@xyne/spec';
import { isCiphertextValue, isTransitCiphertextValue } from '@xyne/crypto';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption/provider';
import type {
  EncryptBatchItem,
  TransformRequestInput,
  TransformRequestResult,
  TransitCaller,
} from '@/services/encryption/types';

/** HKDF info of what a client encrypts to the encryption service: the only transit key it opens (F-002; `transit/v1` is for what it encrypts to a client). */
const TRANSIT_INFO = 'transit-in/v1';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
/** The `workflow` manifest's one rule: every field transit ciphertext, out as workspace-DEK ciphertext. */
const WORKFLOW_SEAL_MUTATOR = 'workflow.seal';

/** The one entity type workflow data is stored under, and the only one this worker seals: workspace data. */
export const WORKSPACE_ENTITY_TYPE = 'WORKSPACE';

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
/** Set when the workflow worker started with its keys: only that process seals on this lane. */
let active = false;

/** Whether stored data is encrypted at all here; without it there is nothing to open. */
export function workflowTransitRequired(): boolean {
  return config.enc.enableDbEncryption;
}

function parseLane(clientKey: string, serverKeys: string): Lane {
  const [v, hex] = clientKey.trim().split(':', 2);
  const version = Number(v);
  if (!Number.isInteger(version) || version < 1 || !hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    throw new WorkflowTransitError(
      'WORKFLOW_TRANSIT_CLIENT_KEY must be "<version>:<64 hex P-256 private key>"'
    );
  }
  const serverPoints = new Map<number, Buffer>();
  for (const entry of serverKeys.split(',')) {
    const [sv, point] = entry.trim().split(':', 2);
    const n = Number(sv);
    // A malformed entry is refused, not skipped: a key left out would only fail on the first job.
    if (!Number.isInteger(n) || n < 1 || !point) {
      throw new WorkflowTransitError(
        'WORKFLOW_PROXY_SERVER_KEYS must list "<version>:<base64 P-256 point>", comma-separated'
      );
    }
    serverPoints.set(n, Buffer.from(point, 'base64'));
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
 * Called once when a worker that runs workflow steps starts (workflows and conversational flows): one
 * that cannot seal what it writes must not take jobs. Throws when encryption is on and the keys are
 * missing or malformed, a server key included (each pinned key is derived here, not on the first job).
 */
export function assertWorkflowTransitConfigured(): void {
  if (!workflowTransitRequired()) return;
  if (!config.workflows.transitClientKey || !config.workflows.proxyServerKeys) {
    throw new WorkflowTransitError(
      'WORKFLOW_TRANSIT_CLIENT_KEY and WORKFLOW_PROXY_SERVER_KEYS are required when DB encryption is on'
    );
  }
  for (const version of getLane().serverPoints.keys()) transitKey(version);
  active = true;
}

/** Whether this process is the workflow worker with its lane: everything it seals goes over it. */
export function workflowLaneConfigured(): boolean {
  return active;
}

/** This worker as the encryption service knows it: its pinned key version on the `workflow` lane. */
export function workflowTransitCaller(): TransitCaller {
  return { proxyClient: { role: 'workflow', version: getLane().version } };
}

/** HKDF-SHA256(ECDH(worker, server), salt = worker point | server point, info "transit-in/v1"). */
function transitKey(serverVersion: number): Buffer {
  const l = getLane();
  const cached = l.keys.get(serverVersion);
  if (cached) return cached;
  const server = l.serverPoints.get(serverVersion);
  if (!server)
    throw new WorkflowTransitError(
      `no proxy server key version ${serverVersion} in WORKFLOW_PROXY_SERVER_KEYS`
    );
  const shared = l.ecdh.computeSecret(server);
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      shared,
      Buffer.concat([l.clientPoint, server]),
      Buffer.from(TRANSIT_INFO, 'utf8'),
      KEY_LENGTH
    )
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

/** Storage ciphertext under a workspace DEK, whole and well-formed (@xyne/shared isCiphertextValue); transit ciphertext (`tk-…`) is not. */
/** `text` (an error's) with any ciphertext in it replaced by a word. */
export const withoutCiphertext = (text: string): string => text.replace(/ENC:v[^\s"',}\]]+/g, '(encrypted)');

export function isStorageCiphertext(value: unknown): value is string {
  return isCiphertextValue(value) && !isTransitCiphertextValue(value);
}

/**
 * The stored value a sealed read holds: the database layer hands a sealed column out as an
 * UnreadableString holding its storage ciphertext, which goes to the encryption service as it is
 * (door 4). Also how a value the encryption service built (compose) goes back into a run's saved
 * JSON (storedRunJson.ts): as the ciphertext it holds, and null when it holds anything else.
 */
export function storedOf(value: unknown): string | null {
  if (value instanceof UnreadableString) {
    const inner = innerOf(value);
    return isStorageCiphertext(inner) ? inner : null;
  }
  return isStorageCiphertext(value) ? value : null;
}

const innerOf = (value: UnreadableString): string => openForEncryptionService(value);

/**
 * An agent's text as a run's saved data holds it: storage ciphertext, or with encryption off the
 * text itself. Throws for anything else, so readable text is never saved while encryption is on.
 */
export function savedTextOf(value: UnreadableString): string {
  const inner = innerOf(value);
  if (inner !== '' && workflowTransitRequired() && !isStorageCiphertext(inner))
    throw new WorkflowTransitError("an agent's result must be stored ciphertext");
  return inner;
}

/**
 * Plain workspace text a step writes, sealed on this lane (transform-request) and held as an
 * UnreadableString, so the database layer stores it as it is and never calls batch-encrypt. With
 * encryption off the text comes back as it is; with it on, a process without the lane is refused.
 */
export async function sealWorkspaceText(
  text: string,
  workspaceId: string
): Promise<string | UnreadableString> {
  if (!active) {
    if (workflowTransitRequired())
      throw new WorkflowTransitError(
        'workflow steps seal on the worker lane only: assertWorkflowTransitConfigured() did not run'
      );
    return text;
  }
  const [sealed] = await sealForWorkflow([
    { value: text, entityId: workspaceId, entityType: WORKSPACE_ENTITY_TYPE },
  ]);
  return UnreadableString.make(sealed);
}

/**
 * transform-request: transit ciphertext in, workspace-DEK ciphertext out. The one place this
 * worker calls it: for its own writes (sealForWorkflow), and for an outside call's answer that
 * the egress gateway encrypted (storeGatewayReply). Neither opens anything here.
 */
function toStorage<T>(input: TransformRequestInput<T>): Promise<TransformRequestResult<T>> {
  return getEncryptionProvider().transformRequest(input);
}

/**
 * The strings of an outside call's answer, as the workspace stores them. The egress gateway
 * encrypts every string of an answer for its own lane; the encryption service turns each into
 * workspace-DEK ciphertext (apps manifest rule `gatewayAnswers.workflowHttpReply`: numbered
 * fields, none plaintext). The worker holds neither key, so it only carries them.
 */
export async function storeGatewayReply(
  values: readonly string[],
  workspaceId: string
): Promise<string[]> {
  if (values.length === 0) return [];
  // A variable, not a literal: the public and private TransformRequestInput differ in `environment`.
  const input = {
    proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion } as const,
    method: 'POST',
    path: GATEWAY_ANSWERS.workflowHttpReply.path,
    operation: 'gatewayAnswers.workflowHttpReply',
    // Numbered fields, not a list: this lane opens no string inside an array.
    body: Object.fromEntries(values.map((value, index) => [String(index), value])),
    environment: config.env === 'production' ? 'production' : 'development',
    entityId: workspaceId,
    entityType: WORKSPACE_ENTITY_TYPE,
  };
  const { body } = await toStorage(input as TransformRequestInput<Record<string, string>>);
  const stored = values.map(
    (_, index) => (body as Record<string, unknown> | undefined)?.[String(index)]
  );
  if (!stored.every(isStorageCiphertext)) {
    throw new WorkflowTransitError(
      "encryption service did not return DEK ciphertext for an outside call's answer"
    );
  }
  return stored;
}

/**
 * The values of one `encryptBatch` as DEK ciphertext, without sending their plaintext: one
 * `transform-request` per workspace. Any other entity is refused rather than sent to `batch-encrypt`.
 */
export async function sealForWorkflow(items: EncryptBatchItem[]): Promise<string[]> {
  const out = new Array<string>(items.length);
  const byWorkspace = new Map<string, number[]>();
  items.forEach((item, i) => {
    if (item.entityType !== WORKSPACE_ENTITY_TYPE) {
      throw new WorkflowTransitError(
        `the workflow worker seals workspace data only, not ${item.entityType}`
      );
    }
    byWorkspace.set(item.entityId, [...(byWorkspace.get(item.entityId) ?? []), i]);
  });
  const caller = workflowTransitCaller();
  for (const [entityId, indexes] of byWorkspace) {
    const body: Record<string, string> = {};
    indexes.forEach((index, n) => {
      body[String(n)] = sealTransitValue(items[index].value);
    });
    const { body: answer } = await toStorage({
      ...caller,
      mutator: WORKFLOW_SEAL_MUTATOR,
      body,
      entityId,
      entityType: WORKSPACE_ENTITY_TYPE,
    });
    indexes.forEach((index, n) => {
      const value = (answer as Record<string, unknown> | undefined)?.[String(n)];
      if (!isStorageCiphertext(value)) {
        throw new WorkflowTransitError(
          'encryption service did not return DEK ciphertext for a sealed write'
        );
      }
      out[index] = value;
    });
  }
  return out;
}

/**
 * Plain workspace texts as DEK ciphertext, in order: on the workflow worker over its own lane
 * (sealForWorkflow), in any other backend process (a credential saved from the dashboard, a run's
 * data stored by the API) through `encryptBatch`, as every other write is.
 */
export async function encryptWorkspaceTexts(
  texts: readonly string[],
  workspaceId: string
): Promise<string[]> {
  if (texts.length === 0) return [];
  const items = texts.map((value) => ({
    value,
    entityId: workspaceId,
    entityType: WORKSPACE_ENTITY_TYPE,
  }));
  return workflowLaneConfigured()
    ? sealForWorkflow(items)
    : getEncryptionProvider().encryptBatch(items);
}

/** Test seam: forget the parsed lane (config changed). */
export function resetWorkflowTransitForTests(): void {
  lane = null;
  active = false;
}
