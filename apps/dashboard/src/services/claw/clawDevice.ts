/**
 * Claw device signatures for Ask AI (packages/xyne-claw-shared/browser/device.ts): this browser's
 * device key, approved with the user's passkey, signs each run. Approval needs the page
 * (WebAuthn); the stream worker signs. The desktop app has no passkey: it is approved from the
 * system browser (clawDesktopLink.ts).
 */
import axios from 'axios';
import {
  connectionSignatureHeaders,
  currentDevice,
  deviceClient,
  forgetDevice,
  HttpError,
  toolSignature,
  type ConnectionDelegation,
  type ConnectionFeature,
  type ConnectionOwner,
  type DeviceList,
  type LinkInfo,
  type ToolCall,
} from '../../../../../packages/xyne-claw-shared/browser/device';
import { apiInstance } from '../clients/apiClient';
import { authActor } from '../../machines/authMachine';
import { logger, Event as LogEvent } from '../../utils/logger';
import { isElectronApp } from '../../utils/electronApp';
import { CLAW_API_BASE, clawApiRequest } from './clawRequest';
import { linkClawDesktop } from './clawDesktopLink';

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
  | 'desktop-link-cancelled'
  | 'failed';

const APPROVAL_FAILURES: readonly ClawApprovalFailure[] = [
  'passkey-cancelled',
  'sign-in-again',
  'passkeys-unsupported',
  'desktop-link-cancelled',
];

const linkRequired = (err: unknown): boolean =>
  err instanceof HttpError && err.reason === 'device-link-required';

/** The signed-in person's Claw user id, which the desktop's link request is signed for. */
async function clawUserId(): Promise<string> {
  const spacesUserId = authActor.getSnapshot().context.user?.id;
  const me = await clawApiRequest<{ userId: string }>('/users/me', {
    ...(spacesUserId ? { userId: spacesUserId } : {}),
  });
  return me.userId;
}

/**
 * In the desktop app: show the code and wait until the person approves this app from their
 * browser. Rejects with HttpError "desktop-link-cancelled" when they cancel.
 */
async function linkThisDesktop(): Promise<void> {
  const approved = await linkClawDesktop({
    request: async device => devices.linkRequest(await clawUserId(), device),
    redeem: requestId => devices.linkRedeem(requestId),
  });
  if (!approved) throw new HttpError(400, 'desktop-link-cancelled');
}

/** `ensure`, approving from the browser when this is the desktop app. */
async function ensureDevice(
  user: ClawPasskeyUser,
  opts: { recheck?: boolean } = {},
): Promise<void> {
  try {
    await devices.ensure(passkeyUser(user), { ...opts, isDesktopApp: isElectronApp() });
  } catch (err) {
    if (!linkRequired(err)) throw err;
    await linkThisDesktop();
  }
}

/**
 * Approve this browser now, from a click (the passkey prompt needs one). Resolves to null once
 * approved, else to why it wasn't.
 */
export async function approveClawDevice(
  user: ClawPasskeyUser = {},
): Promise<ClawApprovalFailure | null> {
  try {
    // Recheck: Claw has just refused this browser, so what it remembers may be out of date.
    await ensureDevice(user, { recheck: true });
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

/** What to tell the user when approving this browser for a signed action didn't work. */
/* eslint-disable @typescript-eslint/naming-convention -- keyed by the device client's reason codes */
const SIGNING_FAILURE_TEXT: Record<ClawApprovalFailure, string> = {
  'passkey-cancelled': 'The passkey prompt was closed. Approve this browser to continue.',
  'sign-in-again':
    'Setting up your first passkey needs a recent sign-in. Sign out and back in to Spaces, then try again.',
  'passkeys-unsupported':
    "This app can't use passkeys yet. Open Spaces in Chrome, Safari or Edge to approve this.",
  'desktop-link-cancelled': 'Approve this desktop app from your browser to continue.',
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
    // Approve first (from the browser, in the desktop app), then sign the grant.
    await ensureDevice(user);
    await devices.delegateConnection(passkeyUser(user), grant);
  } catch (err) {
    const reason = err instanceof HttpError ? err.reason : '';
    const failure = APPROVAL_FAILURES.find(f => f === reason);
    if (failure) throw new ClawDeviceSigningError(failure);
    throw err;
  }
}

/* eslint-disable @typescript-eslint/naming-convention -- keyed by claw-auth's reason codes */
const PROOF_ERROR_TEXT: Record<string, string> = {
  'device-signature-required': "Approve in Spaces from a browser you've approved.",
  'device-not-approved': "Approve in Spaces from a browser you've approved.",
  'delegation-missing': 'Allow this connection on WhatsApp in its settings.',
};
/* eslint-enable @typescript-eslint/naming-convention */

/**
 * Plain copy for claw-auth's proof refusals (an approval or check that needed this browser's
 * signature or a connection delegation), keyed by the exact reason code; null for anything else.
 */
export function clawProofErrorText(reason: unknown): string | null {
  return typeof reason === 'string' ? (PROOF_ERROR_TEXT[reason.trim()] ?? null) : null;
}

/** The desktop app's link request, as the approving browser shows it (never its code or key). */
export type ClawLinkRequest = LinkInfo;

/** The link request `requestId` (from the desktop app), for the page that approves it. */
export function getClawLinkRequest(requestId: string): Promise<ClawLinkRequest> {
  return devices.linkGet(requestId);
}

/** Whether this browser has an approved device yet (the approving page asks for it first). */
export async function isThisBrowserApproved(): Promise<boolean> {
  return (await currentDevice()) !== undefined;
}

/** Approve this browser with the passkey (registering a first one), from a click. */
export function approveThisBrowser(user: ClawPasskeyUser): Promise<void> {
  return devices.ensure(passkeyUser(user));
}

/**
 * Approve the desktop app's link request with the code the person typed and their passkey, from
 * a click. Rejects with HttpError ("link-code-wrong", "link-expired", "passkey-cancelled"…).
 */
export function approveClawDesktopLink(requestId: string, code: string): Promise<void> {
  return devices.approveLink(requestId, code);
}

export { HttpError };
