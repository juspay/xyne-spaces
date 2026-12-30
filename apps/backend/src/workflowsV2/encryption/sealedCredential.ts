/**
 * A workflow credential's secret values, kept from the workflow worker.
 *
 * Stored (workflow_credentials.data): the values as JSON, each secret field (a token, a password,
 * a key: the fields the credential form shows as a password) encrypted under the workspace's key,
 * the rest (a username, a header's name, an address) as they are. The worker reads them back as
 * stored, with the ciphertext inside, and puts that into the request's header; the request then
 * goes out through the gateway (adapters/api.ts), where the encryption service opens the header.
 * Nothing is opened here.
 *
 * A secret a request sends (every shape but `secret`) is sealed with the hosts it may go to
 * (`allowedHosts`, set by whoever can manage the credential; an endpoint & key credential's own
 * endpoint always among them). The hosts are inside the ciphertext, and the encryption service opens
 * it only for a request's header to one of them (seal-event): whoever edits a workflow, or reruns it
 * with other settings, cannot send it anywhere else. No hosts: it goes nowhere. A stored secret can
 * be sealed again only with hosts no wider than its own: adding a host takes the secret as a user
 * types it (`CredentialSecretNeededError`), so holding a ciphertext never lets anyone move it.
 *
 *   - bearer, endpoint & key: the step writes `Bearer <ciphertext>`; the adapter sends it as parts.
 *   - custom header: the value is the ciphertext, sent as it is.
 *   - basic: the step writes `Basic base64(username:<ciphertext>)`; the adapter sends the username
 *     and the sealed password, and the encryption service builds the header.
 *   - OAuth 2.0 client credentials: its client secret is sealed the same way (no step sends it yet).
 *
 *   - secret (a webhook's signing secret): a trigger checks an inbound request's signature with
 *     it. The encryption service computes the signature (compose `hmacSha256Hex`) and compares
 *     it with the one the sender gave (prepareSealedTriggerSecrets); only yes or no comes back.
 *
 * A row written before this (the old single-key form, not JSON) is limited to no host: while run
 * data is encrypted it is not sent (`sendableCredentialValues`) until the credential backfill, or a
 * new secret, seals it.
 */
import { UnreadableString, hmacSha256HexTemplate } from '@xyne/spec';
import {
  CREDENTIAL_AUTH_REGISTRY,
  type AuthSpecificValues,
  type CredentialAuthType,
  type ResolvedCredential,
} from '@xyne/workflow-sdk';
import { ProviderRequestError, getEncryptionProvider } from '@/services/encryption/provider';
import { decrypt, encrypt } from '@/services/encryptionService';
import { composeSafe, matchTextSafe } from '@/services/encryption/unreadableBuilder';
import { logger } from '@/utils/logger';
import { attrsOf } from '../utils';
import { runDataEncrypted } from './storedRunJson';
import { encryptWorkspaceTexts, isStorageCiphertext, storedOf } from './workflowTransit';

export class SealedCredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedCredentialError';
  }
}

/** The secret fields of a credential shape: the ones its form shows as a password. */
function secretFieldsOf(authType: string): { key: string; label: string }[] {
  const entry = CREDENTIAL_AUTH_REGISTRY.find(({ type }) => type === authType);
  return (entry?.fields ?? [])
    .filter(({ control }) => control === 'password')
    .map(({ key, label }) => ({ key, label }));
}

/** The keys of a credential shape's secret fields. */
function secretFields(authType: string): string[] {
  return secretFieldsOf(authType).map(({ key }) => key);
}

/** Thrown when a credential would get a host its sealed secret does not have, and no new secret was given. */
export class CredentialSecretNeededError extends Error {
  constructor() {
    super("Adding a host needs the credential's secret again: enter it with the new hosts");
    this.name = 'CredentialSecretNeededError';
  }
}

/**
 * Thrown when a credential still in the old form would be sent while run data is encrypted. What
 * the run shows is generic; why is logged (`sendableCredentialValues`).
 */
export class OldCredentialError extends Error {
  constructor(name: string) {
    super(`Credential "${name}" could not be used because of an internal issue`);
    this.name = 'OldCredentialError';
  }
}

export class CredentialHostsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialHostsError';
  }
}

/** The most hosts one credential may name (the encryption service's limit). */
export const MAX_CREDENTIAL_HOSTS = 20;
const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * `raw` as the hosts a credential may be sent to, as stored: lowercased, without repeats, in
 * order. Each a DNS name (no scheme, port, path or address), or `*.` and a name of at least two
 * labels for any subdomain of it. The encryption service checks them the same way.
 */
export function credentialHosts(raw: readonly string[]): string[] {
  if (raw.length > MAX_CREDENTIAL_HOSTS)
    throw new CredentialHostsError(`a credential names at most ${MAX_CREDENTIAL_HOSTS} hosts`);
  const out: string[] = [];
  for (const entry of raw) {
    const host = entry.trim().toLowerCase();
    const wildcard = host.startsWith('*.');
    const labels = (wildcard ? host.slice(2) : host).split('.');
    const valid =
      host.length > 0 &&
      host.length <= 255 &&
      labels.every((label) => HOST_LABEL.test(label)) &&
      !/^\d+$/.test(labels[labels.length - 1]) &&
      (!wildcard || labels.length >= 2);
    if (!valid)
      throw new CredentialHostsError(
        `"${entry}" is not a host a credential can name (a name such as api.example.com, or *.example.com)`
      );
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

/** Whether a request sends this shape's secret: every shape but a webhook's signing secret, which only checks inbound requests. */
const sentByRequests = (authType: string): boolean => authType !== 'secret';

/** The hosts a credential's secret is sealed with: its allowed hosts, and an endpoint & key credential's own endpoint. */
function sealedHosts(
  authType: string,
  values: Record<string, unknown>,
  allowedHosts: readonly string[]
): string[] {
  const hosts = [...allowedHosts];
  if (authType === 'endpoint_key' && typeof values.endpoint === 'string') {
    try {
      hosts.push(new URL(values.endpoint).hostname);
    } catch {
      // Not a URL: the credential's schema has checked it already; no host to add.
    }
  }
  return credentialHosts(hosts);
}

/**
 * Which secret fields of `values` a user just typed, as the caller knows: `'all'` (creating a
 * credential, replacing its values) or the fields named (a host change with some typed again; none
 * for the backfill). Any other field is the row's own: one not yet ciphertext (an old-form row's)
 * is sealed as a typed one would be, a sealed one keeps no wider hosts than it has.
 */
export type TypedSecrets = 'all' | readonly string[];

/**
 * A credential's validated values as the `data` column holds them. A secret a request sends is
 * sealed with `allowedHosts` (see above): one a user typed, with any hosts; one stored before, only
 * with hosts no wider than its own, else `CredentialSecretNeededError`. A change of hosts goes
 * through here too. Which is which comes from the caller (`typedSecrets`), never from what a value
 * looks like: a typed value that happens to be another credential's ciphertext is sealed as the
 * text it is, so it cannot carry that credential's secret.
 */
export async function credentialDataToStore(
  authType: CredentialAuthType,
  values: AuthSpecificValues,
  workspaceId: string,
  allowedHosts: readonly string[],
  typedSecrets: TypedSecrets
): Promise<string> {
  const fields = runDataEncrypted() ? secretFields(authType) : [];
  if (fields.length === 0) return encrypt(JSON.stringify(values));
  const record = { ...(values as Record<string, unknown>) };
  const present = fields.filter((field) => typeof record[field] === 'string');
  const isTyped = (field: string): boolean =>
    typedSecrets === 'all' || typedSecrets.includes(field) || !isStorageCiphertext(record[field]);
  const typed = present.filter(isTyped);
  const stored = present.filter((field) => !isTyped(field));
  if (!sentByRequests(authType)) {
    // A signing secret: under the workspace's key, never sent by a request.
    const sealed = await encryptWorkspaceTexts(
      typed.map((field) => record[field] as string),
      workspaceId
    );
    if (sealed.length !== typed.length || !sealed.every(isStorageCiphertext))
      throw new SealedCredentialError('the encryption service did not encrypt the credential');
    typed.forEach((field, index) => {
      record[field] = sealed[index];
    });
    return JSON.stringify(record);
  }
  if (present.length === 0) return JSON.stringify(record);
  let bound: { values: string[]; secrets: string[] };
  try {
    bound = await getEncryptionProvider().sealWorkflowCredential({
      entityId: workspaceId,
      hosts: sealedHosts(authType, record, allowedHosts),
      values: stored.map((field) => record[field] as string),
      secrets: typed.map((field) => record[field] as string),
    });
  } catch (error) {
    const code =
      error instanceof ProviderRequestError
        ? (error.body as { code?: unknown } | undefined)?.code
        : undefined;
    if (code === 'ENC_CREDENTIAL_HOSTS_WIDER' || code === 'ENC_CREDENTIAL_UNSEALED')
      throw new CredentialSecretNeededError();
    throw error;
  }
  if (![...bound.values, ...bound.secrets].every(isStorageCiphertext))
    throw new SealedCredentialError('the encryption service did not seal the credential');
  stored.forEach((field, index) => {
    record[field] = bound.values[index];
  });
  typed.forEach((field, index) => {
    record[field] = bound.secrets[index];
  });
  return JSON.stringify(record);
}

/**
 * The secret fields a user must enter again to add a host: those sealed with hosts (while run data
 * is encrypted, a shape a request sends). None when hosts are not sealed.
 */
export function resealedSecretFields(authType: string): { key: string; label: string }[] {
  if (!runDataEncrypted() || !sentByRequests(authType)) return [];
  return secretFieldsOf(authType);
}

/** Whether `data` is a row in the old single-key form (not JSON). */
export const isOldForm = (data: string): boolean => !data.trimStart().startsWith('{');

/**
 * A stored credential's values for a run to send. While run data is encrypted, a row still in the
 * old form whose shape has a secret field is refused (`OldCredentialError`): its secret would be
 * opened readable here, and one a request sends is limited to no host. That includes a webhook
 * signing secret, which then verifies nothing until the credential backfill (or a new secret)
 * seals it: run the backfill before turning run-data encryption on.
 */
export function sendableCredentialValues(name: string, authType: string, data: string): unknown {
  if (runDataEncrypted() && isOldForm(data) && secretFields(authType).length > 0) {
    // For us, not the run: the credential backfill (or a new secret) puts it in the sealed form.
    logger.warn(
      '[workflows] refused a credential in the old form: not limited to hosts until the credential backfill seals it',
      { credential: name, authType }
    );
    throw new OldCredentialError(name);
  }
  return storedCredentialValues(data);
}

/** The values a stored `data` column holds: secret fields as ciphertext, or all readable for a row in the old form. */
export function storedCredentialValues(data: string): unknown {
  return JSON.parse(isOldForm(data) ? decrypt(data) : data);
}

/** The signature headers checked for a sealed signing secret: `sha256=<hex>` over the exact body (GitHub, Bitbucket, WebSub). */
const SIGNATURE_HEADERS = ['x-hub-signature-256', 'x-hub-signature'];
const SHA256_SIGNATURE = /^sha256=([0-9a-f]{64})$/i;

type SecretTrigger = { type?: unknown; verify?: unknown; credentialSlots?: readonly unknown[] };
type InboundRequest = {
  headers?: Readonly<Record<string, string | string[] | undefined>>;
  rawBody?: Uint8Array;
};
type TriggerContext = {
  credentials?: Readonly<Record<string, ResolvedCredential>>;
  attributes?: unknown;
};

/** Whether `request` carries the HMAC-SHA256 of its body under the sealed `secret`. The secret is never read here. */
async function signedWithSealedSecret(
  request: InboundRequest,
  secret: string,
  workspaceId: string
): Promise<boolean> {
  const headers = Object.fromEntries(
    Object.entries(request.headers ?? {}).map(([name, value]) => [
      name.toLowerCase(),
      Array.isArray(value) ? value[0] : value,
    ])
  );
  const given = SIGNATURE_HEADERS.map(
    (name) => SHA256_SIGNATURE.exec(headers[name] ?? '')?.[1]
  ).find((hex) => hex !== undefined);
  if (!given || !request.rawBody) return false;
  const built = await composeSafe(
    {
      template: hmacSha256HexTemplate,
      inputs: {
        key: UnreadableString.make(secret),
        messageBase64: Buffer.from(request.rawBody).toString('base64'),
      },
    },
    { workspaceId }
  );
  const expected = built.unchanged ? null : storedOf(built.value);
  if (expected === null)
    throw new SealedCredentialError('the encryption service computed no signature');
  const matched = await matchTextSafe(UnreadableString.make(expected), [given.toLowerCase()], {
    workspaceId,
    caseSensitive: true,
    mode: 'equals',
  });
  return matched.length > 0;
}

/**
 * A webhook trigger whose signing secret is sealed has its signature checked by the encryption
 * service: the trigger's own `verify` would sign with the ciphertext. Each trigger's `verify` is
 * wrapped once at start-up. A request signed any other way than `sha256=<hex>` in
 * X-Hub-Signature(-256) is refused: there is no readable secret to check it with.
 */
export function prepareSealedTriggerSecrets(triggers: ReadonlyArray<object>): void {
  for (const trigger of triggers as ReadonlyArray<SecretTrigger>) {
    const original = trigger.verify;
    if (!trigger.credentialSlots?.length || typeof original !== 'function') continue;
    trigger.verify = async function (this: unknown, ...args: unknown[]): Promise<boolean> {
      const [request, , ctx] = args as [
        InboundRequest | undefined,
        unknown,
        TriggerContext | undefined,
      ];
      const sealed = Object.values(ctx?.credentials ?? {}).find(
        (credential) =>
          credential.authType === 'secret' && isStorageCiphertext(credential.values.value)
      );
      if (!sealed || sealed.authType !== 'secret')
        return (await original.apply(this, args)) as boolean;
      const workspaceId = attrsOf(ctx?.attributes)?.workspaceId;
      if (!request || !workspaceId) return false;
      const signed = await signedWithSealedSecret(request, sealed.values.value, workspaceId);
      if (!signed)
        logger.warn(
          '[workflows] webhook refused: no matching sha256 signature for the sealed signing secret',
          { trigger: String(trigger.type) }
        );
      return signed;
    };
  }
}
