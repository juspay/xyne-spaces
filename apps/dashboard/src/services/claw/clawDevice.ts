/**
 * Claw device signatures for Ask AI (packages/xyne-claw-shared/browser/device.ts): this browser's
 * device key, approved with the user's passkey, signs each run. Approval needs the page
 * (WebAuthn); the stream worker signs.
 */
import axios from 'axios';
import { sha256Hex } from '../../../../../packages/xyne-claw-shared/src/mcp/canonical-json';
import {
  SANDBOX_ASK_OP,
  sandboxAskPath,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/asks';
import {
  sealOrgToken,
  type OrgTokenPublicKey,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/org-token-box';
import { SANDBOX_ORG_TOKEN_OP } from '../../../../../packages/xyne-claw-shared/src/sandbox-env/org-tokens';
import {
  SANDBOX_ORG_TOKENS_LIST_ACTION,
  SANDBOX_ORG_TOKENS_PASSKEY_HEADER,
  sandboxOrgTokensListTarget,
  type SandboxEnvPasskeyAction,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/passkey-actions';
import {
  cardRunSignature,
  connectionSignatureHeaders,
  credentialSignature,
  sealConnectorFields,
  sealTypedKey,
  type IntakeBox,
  shareSignature,
  type CredentialIntake,
  currentDevice,
  deviceClient,
  forgetDevice,
  forkSignature,
  HttpError,
  sandboxSignature,
  toolSignature,
  type CardClick,
  type ConnectionDelegation,
  type ConnectionFeature,
  type ConnectionOwner,
  type DeviceList,
  type ToolCall,
} from '../../../../../packages/xyne-claw-shared/browser/device';
import { apiInstance } from '../clients/apiClient';
import { authActor } from '../../machines/authMachine';
import { logger, Event as LogEvent } from '../../utils/logger';
import { CLAW_API_BASE } from './clawRequest';

/** Spaces' vouch for the user's first passkey (asked of Spaces itself; claw-auth only carries it). */
async function spacesVouch(challenge: string): Promise<string> {
  try {
    const res = await apiInstance.post<{ spacesVouch: string }>('/claw-agents/passkey-vouch', {
      challenge,
    });
    return res.data.spacesVouch;
  } catch (err) {
    if (!axios.isAxiosError(err)) throw err;
    const reason = (err.response?.data as { error?: unknown } | undefined)?.error;
    throw new HttpError(err.response?.status ?? 0, typeof reason === 'string' ? reason : 'failed');
  }
}

const devices = deviceClient(`${CLAW_API_BASE}/api/v1/devices`, spacesVouch);

/** Who the passkey is for, as the passkey manager lists it. */
export interface ClawPasskeyUser {
  email?: string | undefined;
  name?: string | undefined;
}

/** The signed-in Spaces user, for a passkey prompt that starts outside a component. */
export function signedInPasskeyUser(): ClawPasskeyUser {
  const user = authActor.getSnapshot().context.user;
  return { email: user?.email, name: user?.name };
}

/** The passkey's account name is the email (one per account), shown with the person's name. */
function passkeyUser({ email, name }: ClawPasskeyUser): { name: string; displayName: string } {
  const account = email || name || 'Xyne user';
  return { name: account, displayName: name || account };
}

/** Why approving this browser failed, as the failed turn's card explains it. */
export type ClawApprovalFailure =
  | 'passkey-cancelled'
  | 'sign-in-again'
  | 'passkeys-unsupported'
  | 'challenge-not-bound'
  | 'failed';

const APPROVAL_FAILURES: readonly ClawApprovalFailure[] = [
  'passkey-cancelled',
  'sign-in-again',
  'passkeys-unsupported',
  'challenge-not-bound',
];

/**
 * Approve this browser now, from a click (the passkey prompt needs one). Resolves to null once
 * approved, else to why it wasn't.
 */
export async function approveClawDevice(
  user: ClawPasskeyUser = {},
): Promise<ClawApprovalFailure | null> {
  try {
    // Recheck: Claw has just refused this browser, so what it remembers may be out of date.
    await devices.ensure(passkeyUser(user), { recheck: true });
    return null;
  } catch (err) {
    const reason = err instanceof HttpError ? err.reason : '';
    logger.warn(LogEvent.FRONTEND_ERROR, {
      type: 'claw_device',
      message: '[claw-device] approval from the turn card failed',
      context: [String(err)],
    });
    return APPROVAL_FAILURES.find(f => f === reason) ?? 'failed';
  }
}

export type ClawDeviceList = DeviceList;

/** What a revoke removes: one approved browser, one scheduled job's approval, or all of them. */
export type ClawDeviceRevokeTarget =
  | { deviceId: string }
  | { delegationId: string }
  | { all: true };

/** Settings → Devices: the user's passkeys, approved browsers and scheduled jobs. */
export function listClawDevices(): Promise<ClawDeviceList> {
  return devices.list();
}

/** This browser's approved device id, when it has one. */
export async function currentClawDeviceId(): Promise<string | undefined> {
  return (await currentDevice())?.id;
}

/**
 * Revoke `target`. When that includes this browser's device, its key is forgotten too, so the
 * next send asks for the passkey again.
 */
export async function revokeClawDevice(target: ClawDeviceRevokeTarget): Promise<void> {
  const current = await currentClawDeviceId();
  await devices.revoke(target);
  if ('all' in target || ('deviceId' in target && target.deviceId === current))
    await forgetDevice();
}

/**
 * This browser works out itself what a passkey would sign (the shared device.ts ownChallenge). It was handed something
 * else, and asked for no passkey.
 */
export const CHALLENGE_NOT_BOUND_TEXT =
  'What your passkey would have approved is not what you asked for, so nothing was approved. Try again; if it happens again, tell whoever runs Claw.';

/** What to tell the user when approving this browser for a signed action didn't work. */
/* eslint-disable @typescript-eslint/naming-convention -- keyed by the device client's reason codes */
const SIGNING_FAILURE_TEXT: Record<ClawApprovalFailure, string> = {
  'passkey-cancelled': 'The passkey prompt was closed. Approve this browser to continue.',
  'sign-in-again':
    'Setting up your first passkey needs a recent sign-in. Sign out and back in to Spaces, then try again.',
  'passkeys-unsupported':
    "This app can't use passkeys yet. Open Spaces in Chrome, Safari or Edge to approve this.",
  'challenge-not-bound': CHALLENGE_NOT_BOUND_TEXT,
  failed: "Couldn't approve this browser. Try again.",
};
/* eslint-enable @typescript-eslint/naming-convention */

/** Approving this browser failed while signing an action; `message` is ready to show. */
export class ClawDeviceSigningError extends Error {
  readonly reason: ClawApprovalFailure;

  constructor(reason: ClawApprovalFailure) {
    super(SIGNING_FAILURE_TEXT[reason]);
    this.name = 'ClawDeviceSigningError';
    this.reason = reason;
  }
}

const notApproved = (err: unknown): boolean =>
  err instanceof HttpError && err.reason === 'device-not-approved';

/**
 * Sign with this browser's device. When it isn't approved, approve it now with the passkey (call
 * from the click that asked for the action: the prompt needs it), then sign again. Rejects with
 * ClawDeviceSigningError when the browser can't be approved.
 */
export async function signWithClawDevice(
  sign: () => Promise<string>,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  try {
    return await sign();
  } catch (err) {
    if (!notApproved(err)) throw err;
  }
  const failed = await approveClawDevice(user);
  if (failed) throw new ClawDeviceSigningError(failed);
  return sign();
}

/** The device signature that approves one write (`deviceSignature` in the approval request). */
export function clawToolSignature(
  call: ToolCall,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  return signWithClawDevice(() => toolSignature(call), user);
}

/**
 * The device signature that approves the run one card click starts (`runSignature` in the flow
 * action): `click` on the card in `messageId`, in `conversationId`. Like a write, approves this
 * browser first from the same click when it has to.
 */
export function clawCardRunSignature(
  conversationId: string,
  messageId: string,
  click: CardClick,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  return signWithClawDevice(() => cardRunSignature(conversationId, messageId, click), user);
}

/**
 * The `x-claw-device-signature` header for a live check of a connection. With `user` (a click),
 * approves this browser first when it has to; without, an unapproved browser rejects with
 * HttpError "device-not-approved" (see isClawDeviceNotApproved).
 */
export async function clawConnectionHeaders(
  connection: { server: string; owner: ConnectionOwner; action: 'list' | 'health' },
  user?: ClawPasskeyUser,
): Promise<Record<string, string>> {
  if (!user) return connectionSignatureHeaders(connection);
  const header = await signWithClawDevice(
    async () => (await connectionSignatureHeaders(connection))['x-claw-device-signature'] ?? '',
    user,
  );
  // eslint-disable-next-line @typescript-eslint/naming-convention -- an HTTP header name
  return { 'x-claw-device-signature': header };
}

/**
 * A model key the user typed, for claw-auth to relay: encrypted here to the data plane's intake key
 * (`intake`, from claw-auth's intake endpoint) and the box signed by this device. Approves this
 * browser first from the same click when it has to. The key itself never leaves the browser.
 */
export async function clawTypedKeyBox(
  intake: CredentialIntake,
  typed: { value: string; baseUrl?: string | undefined },
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<IntakeBox & { deviceSignature: string }> {
  return signedBox(intake, await sealTypedKey(intake, typed), user);
}

/** The same for the fields a user typed for a connector (`intake` from its intake endpoint). */
export async function clawConnectorBox(
  intake: CredentialIntake,
  fields: Record<string, string>,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<IntakeBox & { deviceSignature: string }> {
  return signedBox(intake, await sealConnectorFields(intake, fields), user);
}

async function signedBox(
  intake: CredentialIntake,
  box: IntakeBox,
  user: ClawPasskeyUser,
): Promise<IntakeBox & { deviceSignature: string }> {
  // Asks whether this browser is still approved (it can be revoked elsewhere) before signing.
  const failed = await approveClawDevice(user);
  if (failed) throw new ClawDeviceSigningError(failed);
  const { path, kind, agent } = intake;
  const deviceSignature = await credentialSignature({ path, kind, agent, box: box.sealed });
  return { ...box, deviceSignature };
}

/**
 * A git org's token the user typed, for claw-auth to hand on: encrypted here for the git gateway with `key` (the
 * dashboard's own build has it, gitOrgTokenKey.ts), which nobody else can open, for `clawOrg`'s use only, and the box's
 * hash signed by this device for `path`. The box also names the person signed in here, so nobody else can hand it in as
 * theirs, for another organization. Approves this browser first from the same click when it has to. The token never
 * leaves the browser.
 */
export async function clawOrgTokenBox(
  key: OrgTokenPublicKey,
  typed: { path: string; clawOrg: string; org: string; token: string },
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<{ box: string; deviceSignature: string }> {
  const { clawOrg, org } = typed;
  // '' until the session's answer is here (authMachine.ts): sealOrgToken then refuses
  const person = authActor.getSnapshot().context.user?.memberId ?? '';
  const box = await sealOrgToken(key, { clawOrg, org, person }, typed.token);
  const hash = await sha256Hex(box);
  const deviceSignature = await signWithClawDevice(
    () => sandboxSignature({ op: SANDBOX_ORG_TOKEN_OP, path: typed.path, hash }),
    user,
  );
  return { box, deviceSignature };
}

/**
 * What the person who asks for a sandbox environment, or for a change of a profile, signs with this device: `hash` is of
 * all they ask for (asks.ts). The data plane takes an approval only of exactly this, asked by them. Approves this
 * browser first from the same click when it has to.
 */
export async function clawSandboxAsk(
  asked: { environment: string; requestId: string; hash: string },
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<{ hash: string; deviceSignature: string }> {
  const { environment, requestId, hash } = asked;
  const path = sandboxAskPath(environment, requestId);
  const deviceSignature = await signWithClawDevice(
    () => sandboxSignature({ op: SANDBOX_ASK_OP, path, hash }),
    user,
  );
  return { hash, deviceSignature };
}

export type { CredentialIntake };

/** What to sign to finish connecting an account, as claw-auth's start reply names it. */
export type ClawConnectSigning = { path: string; kind: string; agent?: string };

/** The device signature that finishes connecting an account: the flow id, for that credential. */
export function clawConnectSignature(
  sign: ClawConnectSigning,
  flow: string,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  return signWithClawDevice(() => credentialSignature({ ...sign, flow }), user);
}

/** The device signature that copies a model key to a shared row, as claw-auth's reply names both. */
export function clawShareSignature(
  sign: { op: 'share'; from: string; fromAgent?: string; to: string },
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  return signWithClawDevice(() => shareSignature(sign), user);
}

/** The device signature that forks `conversationId` into another of this user's conversations
 *  (op "refs-copy"). Approves this browser first from the same click when it has to. */
export function clawForkSignature(
  conversationId: string,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  return signWithClawDevice(() => forkSignature(conversationId), user);
}

/** Whether `err` is this browser not being approved for Claw (approve it from a click). */
export function isClawDeviceNotApproved(err: unknown): boolean {
  return notApproved(err);
}

export type {
  ConnectionDelegation as ClawConnectionDelegation,
  ConnectionFeature as ClawConnectionFeature,
};

/** What the user has let run without a browser on their connections (WhatsApp, Gmail inbox, apps…). */
export function listClawConnectionDelegations(): Promise<ConnectionDelegation[]> {
  return devices.connectionDelegations();
}

/** Allow (signed, from a click: may ask for the passkey) or stop `feature` using the `server` connection. */
export async function setClawConnectionDelegation(
  grant: { server: string; feature: ConnectionFeature },
  allowed: boolean,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<void> {
  if (!allowed) {
    await devices.revokeConnectionDelegation(grant);
    return;
  }
  try {
    await devices.delegateConnection(passkeyUser(user), grant);
  } catch (err) {
    const reason = err instanceof HttpError ? err.reason : '';
    const failure = APPROVAL_FAILURES.find(f => f === reason);
    if (failure) throw new ClawDeviceSigningError(failure);
    throw err;
  }
}

/** Admin actions claw-auth gates on the admin's passkey (lib/admin-passkey.ts). */
export type ClawAdminAction =
  | 'mcp-connector-on'
  | 'mcp-connector-off'
  | 'mcp-connector-revoke'
  /** a sandbox environment's actions and targets: xyne-claw-shared sandbox-env/passkey-actions.ts */
  | SandboxEnvPasskeyAction;

/**
 * The `x-claw-admin-passkey` header for one admin action on one target: asks for the admin's
 * passkey (Touch ID) every time. Call from the click that asked for the action.
 */
export async function clawAdminPasskeyHeaders(
  action: ClawAdminAction,
  target: string,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<Record<string, string>> {
  const proof = await devices.adminPasskey(passkeyUser(user), action, target);
  // eslint-disable-next-line @typescript-eslint/naming-convention -- an HTTP header name
  return { 'x-claw-admin-passkey': proof };
}

/**
 * The `x-claw-org-tokens-passkey` header for one read of the Claw org's list of git tokens (which git orgs have one):
 * asks for the admin's passkey (Touch ID) every time, for sandbox-org-tokens-list on `clawOrg`. Call from the click that
 * asked for it. It has a header of its own, so that one request can carry it beside another action's passkey.
 */
export async function clawOrgTokensPasskeyHeaders(
  clawOrg: string,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<Record<string, string>> {
  const proof = await devices.adminPasskey(
    passkeyUser(user),
    SANDBOX_ORG_TOKENS_LIST_ACTION,
    sandboxOrgTokensListTarget(clawOrg),
  );
  return { [SANDBOX_ORG_TOKENS_PASSKEY_HEADER]: proof };
}

/* eslint-disable @typescript-eslint/naming-convention -- keyed by claw-auth's reason codes */
const PROOF_ERROR_TEXT: Record<string, string> = {
  'device-signature-required': "Approve in Spaces from a browser you've approved.",
  'device-not-approved': "Approve in Spaces from a browser you've approved.",
  'delegation-missing': 'Allow this connection on WhatsApp in its settings.',
  'admin-passkey-required': 'Confirm with your passkey to do this.',
  'passkey-cancelled': 'Passkey prompt cancelled.',
  'passkeys-unsupported': 'This needs a browser with passkeys, not the desktop app.',
  'no-passkey': 'Add a passkey in Settings → Devices first.',
  'challenge-not-bound': CHALLENGE_NOT_BOUND_TEXT,
  'not-an-org-admin':
    'Only an admin of your organization can do this, so nothing changed. Ask one of them to do it, or to make you an admin.',
};
/* eslint-enable @typescript-eslint/naming-convention */

/**
 * Plain copy for claw-auth's proof refusals (an approval or check that needed this browser's
 * signature or a connection delegation), keyed by the exact reason code; null for anything else.
 */
export function clawProofErrorText(reason: unknown): string | null {
  return typeof reason === 'string' ? (PROOF_ERROR_TEXT[reason.trim()] ?? null) : null;
}
