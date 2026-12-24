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
 *   - bearer, endpoint & key: the step writes `Bearer <ciphertext>`; the adapter joins it into
 *     one sealed header value.
 *   - custom header: the value is the ciphertext, sent as it is.
 *   - basic: `Basic base64(username:password)` cannot be built from ciphertext, so the encryption
 *     service builds it (sealedBasicAuth) and the step gets it as one sealed Authorization header.
 *
 *   - secret (a webhook's signing secret): a trigger checks an inbound request's signature with
 *     it. The encryption service computes the signature (compose `hmacSha256Hex`) and compares
 *     it with the one the sender gave (prepareSealedTriggerSecrets); only yes or no comes back.
 *
 * A row written before this (the old single-key form, not JSON) is still read the old way.
 */
import {
  UnreadableString,
  WORKFLOW_EXPRESSION_VALUE_MARKS,
  hmacSha256HexTemplate,
  workflowExpressionTemplate,
} from '@xyne/spec';
import {
  CREDENTIAL_AUTH_REGISTRY,
  type AuthSpecificValues,
  type CredentialAuthType,
  type ResolvedCredential,
} from '@xyne/workflow-sdk';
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
function secretFields(authType: string): string[] {
  const entry = CREDENTIAL_AUTH_REGISTRY.find(({ type }) => type === authType);
  return (entry?.fields ?? [])
    .filter(({ control }) => control === 'password')
    .map(({ key }) => key);
}

/** A credential's validated values as the `data` column holds them. */
export async function credentialDataToStore(
  authType: CredentialAuthType,
  values: AuthSpecificValues,
  workspaceId: string
): Promise<string> {
  const fields = runDataEncrypted() ? secretFields(authType) : [];
  if (fields.length === 0) return encrypt(JSON.stringify(values));
  const record = { ...(values as Record<string, unknown>) };
  const toSeal = fields.filter(
    (field) => typeof record[field] === 'string' && !isStorageCiphertext(record[field])
  );
  const sealed = await encryptWorkspaceTexts(
    toSeal.map((field) => record[field] as string),
    workspaceId
  );
  if (sealed.length !== toSeal.length || !sealed.every(isStorageCiphertext))
    throw new SealedCredentialError('the encryption service did not encrypt the credential');
  toSeal.forEach((field, index) => {
    record[field] = sealed[index];
  });
  return JSON.stringify(record);
}

/** The values a stored `data` column holds: secret fields as ciphertext, or all readable for a row in the old form. */
export function storedCredentialValues(data: string): unknown {
  return JSON.parse(data.trimStart().startsWith('{') ? data : decrypt(data));
}

/** `Basic base64(username:password)` as one sealed value, built by the encryption service from the sealed password. */
async function sealedBasicAuth(
  username: string,
  password: string,
  workspaceId: string
): Promise<string> {
  const { open, close } = WORKFLOW_EXPRESSION_VALUE_MARKS;
  const result = await composeSafe(
    {
      template: workflowExpressionTemplate,
      inputs: {
        expression: '"Basic " & $base64encode(u & ":" & p)',
        input: JSON.stringify({ u: username, p: `${open}p${close}` }),
        values: [{ name: 'p', value: UnreadableString.make(password) }],
      },
    },
    { workspaceId }
  );
  const stored = result.unchanged ? null : storedOf(result.value);
  if (stored === null)
    throw new SealedCredentialError(
      'the encryption service built no Authorization header for the credential'
    );
  return stored;
}

/** A credential as a step can apply it: a basic one with a sealed password becomes its sealed Authorization header. */
async function applicable(
  credential: ResolvedCredential,
  workspaceId: string | undefined
): Promise<ResolvedCredential> {
  if (credential.authType !== 'basic' || !isStorageCiphertext(credential.values.password))
    return credential;
  if (!workspaceId)
    throw new SealedCredentialError(
      `credential "${credential.name}" needs the workflow's workspace`
    );
  const value = await sealedBasicAuth(
    credential.values.username,
    credential.values.password,
    workspaceId
  );
  return {
    name: credential.name,
    credType: credential.credType,
    status: credential.status,
    authType: 'custom_header',
    values: { name: 'authorization', value },
  };
}

type CredentialStep = { execute?: unknown; credentialSlots?: readonly unknown[] };
type CredentialStepContext = {
  credentials?: Readonly<Record<string, ResolvedCredential>>;
  runtime?: { attributes?: unknown };
};

/**
 * Every step that takes a credential gets it in a form it can apply without reading it. The
 * step's `execute` is wrapped once at start-up, as the steps' outputs are (storedRunJson.ts).
 */
export function prepareSealedCredentials(steps: ReadonlyArray<object>): void {
  for (const step of steps as ReadonlyArray<CredentialStep>) {
    const original = step.execute;
    if (!step.credentialSlots?.length || typeof original !== 'function') continue;
    step.execute = async function (this: unknown, ...args: unknown[]): Promise<unknown> {
      const ctx = args[args.length - 1] as CredentialStepContext | undefined;
      const entries = Object.entries(ctx?.credentials ?? {});
      if (!ctx || entries.length === 0) return original.apply(this, args);
      const workspaceId = attrsOf(ctx.runtime?.attributes)?.workspaceId;
      const credentials: Record<string, ResolvedCredential> = {};
      for (const [slot, credential] of entries)
        credentials[slot] = await applicable(credential, workspaceId);
      return original.apply(this, [...args.slice(0, -1), { ...ctx, credentials }]);
    };
  }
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
