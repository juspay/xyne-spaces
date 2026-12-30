/**
 * Saving and connecting model credentials without claw-auth ever holding the key. Every key
 * enters through the data plane (lib/data-plane.ts):
 *   typed key   the browser encrypts it to the data plane's intake key and its device signs the
 *               box (op "credential"); claw-auth relays the box (credentials/obtain)
 *   OAuth       the data plane starts the account connection (PKCE or device flow) and keeps
 *               its verifier or device code; the browser signs the flow when it finishes
 *               (credentials/grant/start, grant/finish)
 * claw-auth stores the ciphertext and the non-secret facts that come back, then checks the key
 * through the data plane (provider-credential-verify.ts).
 */
import { z } from "zod";
import { credentialIntakeKey, DataPlaneError, finishCredentialGrant, obtainCredential, startCredentialGrant, TypedKeyBox, type ConnectionActor, type SealedCredential } from "./data-plane.js";
import { restoreKey, snapshotKey } from "./model-credential-rows.js";
import { PasskeyProof } from "./passkey-proof.js";
import type { CredentialScope } from "./provider-credential-scope.js";
import { modelServedBy, verifyStoredCredential, type ProviderVerification } from "./provider-credential-verify.js";
import { credentialKind } from "./providers.js";
import type { SharedCredSettings } from "../repositories/sharedProviderCredentialRepository.js";

/** Store `sealed` on the row (the repository's upsert with the sealed columns). */
export type SealedWrite = (sealed: SealedCredential) => Promise<unknown>;

/** The kind an account connection makes: an OAuth session, `<provider>-oauth` (the row's authType is "oauth_token"). */
export function connectKind(provider: string): string {
  return credentialKind(provider, "oauth_token");
}

/**
 * Save a key the person typed: the data plane opens and seals it, the row stores it, and the key
 * is checked (and, when `model` is given, must serve it). A key that fails its check is taken
 * back off the row (the row's key columns as they were).
 */
export async function saveTypedKey(input: {
  actor: ConnectionActor;
  credential: CredentialScope;
  provider: string;
  authType: string | null;
  baseUrl: string | null;
  box: TypedKeyBox;
  write: SealedWrite;
  model?: string | null | undefined;
  check?: boolean | undefined;
}): Promise<ProviderVerification> {
  const sealed = await obtainCredential(input.actor, input.credential, credentialKind(input.provider, input.authType), input.box, input.baseUrl);
  const before = await snapshotKey(input.credential);
  await input.write(sealed);
  if (input.check === false) return { ok: true, models: [] };
  const verification = await verifyStoredCredential({ actor: input.actor, credential: input.credential, provider: input.provider, baseUrl: sealed.baseUrl ?? input.baseUrl, authType: input.authType });
  const failed = !verification.ok
    ? verification
    : !modelServedBy(verification.models, input.model)
      ? ({ ok: false, kind: "rejected", message: `This key cannot serve the model "${input.model}". Pick one it has access to.` } as const)
      : null;
  if (failed) {
    await restoreKey(input.credential, before);
    return failed;
  }
  return verification;
}

/**
 * The body that saves a provider's settings (user PUT, agent POST) and, to set or replace the
 * key, the browser's box. Strict: a field not listed here is refused. That includes `apiKey`: a
 * key never comes here in plain text (the browser encrypts it to the data plane and signs the
 * box, credentials/obtain), so an old client still sending one is refused and the key is never
 * stored or forwarded.
 */
export const SaveCredentialBody = z.strictObject({
  key: TypedKeyBox.optional(),
  model: z.string().optional(),
  baseUrl: z.string().optional(),
  authType: z.enum(["api_key", "oauth_token"], { error: "authType must be 'api_key' or 'oauth_token'" }).optional(),
  // Empty or null clears the override.
  reasoningEffort: z.union([z.enum(["low", "medium", "high"]), z.literal(""), z.null()], { error: "reasoningEffort must be 'low', 'medium', or 'high'" }).optional(),
});

/** What to tell the client about a SaveCredentialBody that didn't parse. */
export function saveBodyError(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue?.code === "unrecognized_keys" && issue.keys.includes("apiKey")) return "Keys are encrypted in the browser; update the app and try again.";
  if (issue?.path[0] === "key") return "key must be { keyId, epk, sealed, deviceSignature }";
  return issue?.message ?? "Invalid request";
}

/** `?authType=` on the intake endpoints: which kind the box is sealed for (`credentialKind`). */
export const IntakeQuery = z.object({ authType: z.enum(["api_key", "oauth_token"]).optional() });

/**
 * What the browser needs to encrypt a typed key for this row and sign it: the data plane's intake
 * key, and the owner, path and kind the box is sealed for (its AAD) and the signature names.
 */
export async function credentialIntake(credential: CredentialScope, provider: string, authType: string | null): Promise<Record<string, unknown>> {
  const key = await credentialIntakeKey();
  return { ...key, org: credential.org, user: credential.user, ...(credential.agent ? { agent: credential.agent } : {}), path: credential.path, kind: credentialKind(provider, authType) };
}

/**
 * Start connecting an account: what to show the person (an authorize URL, or a device code), the
 * flow id, and what the browser signs to finish it (op "credential" over the flow).
 */
export async function startConnect(actor: ConnectionActor, credential: CredentialScope, provider: string): Promise<Record<string, unknown>> {
  const kind = connectKind(provider);
  const flow = await startCredentialGrant(actor, credential, kind);
  return { ...flow, sign: { path: credential.path, kind, ...(credential.agent ? { agent: credential.agent } : {}) } };
}

/**
 * Finish connecting: the code the person pasted (PKCE) or a poll (device flow), with their device
 * signature over the flow. Stores the sealed session when it is ready.
 */
export async function finishConnect(
  actor: ConnectionActor,
  credential: CredentialScope,
  provider: string,
  input: { flow: string; code?: string | undefined; deviceSignature: string },
  write: SealedWrite,
): Promise<"pending" | "slow_down" | "approved"> {
  const out = await finishCredentialGrant(actor, credential, connectKind(provider), input);
  if ("pending" in out) return out.slowDown ? "slow_down" : "pending";
  await write(out);
  return "approved";
}

/** The org a Claw user belongs to (credential scopes are per org). */
export async function orgOfUser(userId: string): Promise<string> {
  const { prisma } = await import("../db.js");
  return (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { orgId: true } })).orgId;
}

/** The HTTP status to answer with when a data-plane call failed: its refusal (4xx) as is, else 502. */
export function dataPlaneStatus(err: unknown): number {
  return err instanceof DataPlaneError && err.status >= 400 && err.status < 500 ? err.status : 502;
}

/** What the person's passkey approves to copy a key to a shared row (purpose "share", plane/devices.rs). */
export interface KeyShare {
  from: string;
  fromAgent?: string;
  to: string;
}

/**
 * Copy a person's or an agent's key to a shared row the acting person owns, in two steps: without
 * an approval the shared row is made (no key yet) and the browser gets what to approve; with it the
 * data plane copies the key there (credentials/copy). claw-auth never opens it.
 *   create     makes the shared row when `sharedId` is not given (its owner must be the actor)
 *   settings   the source's, kept with its key
 *   takesOver  the actor may fill another owner's row, or one with a key, and becomes its owner
 *              with the new key
 */
export async function copyToShared(input: {
  actor: ConnectionActor;
  from: CredentialScope;
  sharedId?: string | undefined;
  /** The person's passkey approving the copy, as their browser sent it. */
  approval?: unknown;
  create: () => Promise<{ id: string; orgId: string; ownerUserId: string; provider: string }>;
  settings: Partial<SharedCredSettings>;
  takesOver?: true;
}): Promise<{ status: "approve"; sharedId: string; share: KeyShare } | { status: "copied"; sharedId: string }> {
  const { sharedProviderCredentialRepository } = await import("../repositories/index.js");
  const { sharedCredentialScope } = await import("./provider-credential-scope.js");
  const { copyCredential } = await import("./data-plane.js");
  const row = input.sharedId ? await sharedProviderCredentialRepository.findById(input.sharedId) : await input.create();
  const ownerUserId = input.actor.userId;
  if (!row || row.orgId !== input.from.org || (row.ownerUserId !== ownerUserId && !input.takesOver) || row.provider !== input.from.path.split("/")[2]) throw new DataPlaneError(403, "shared credential not yours to fill", "shared-not-owned");
  const to = sharedCredentialScope({ ...row, ownerUserId });
  const share: KeyShare = { from: input.from.path, ...(input.from.agent ? { fromAgent: input.from.agent } : {}), to: to.path };
  const approval = PasskeyProof.safeParse(input.approval).data;
  if (!approval) return { status: "approve", sharedId: row.id, share };
  const sealed = await copyCredential(input.actor, input.from, to, approval);
  if (!(await sharedProviderCredentialRepository.replaceKey(row, ownerUserId, sealed, input.settings, input.takesOver))) throw new DataPlaneError(409, "the shared credential changed meanwhile, try again", "shared-changed");
  return { status: "copied", sharedId: row.id };
}
