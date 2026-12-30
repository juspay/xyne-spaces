/**
 * Claw device signatures for Ask AI (packages/xyne-claw-shared/browser/device.ts): this browser's
 * device key, approved with the user's passkey, signs each run. Approval needs the page
 * (WebAuthn); the stream worker signs.
 */
import axios from 'axios';
import { toast } from 'sonner';
import {
  aimAtRow,
  cardRunSignature,
  checkPlace,
  connectionSignatureHeaders,
  credentialPlace,
  credentialSignature,
  sealConnectorFields,
  sealText,
  sealTypedKey,
  type IntakeBox,
  textActivateSignature,
  textDeleteSignature,
  clawOrg,
  ADMIN_ACTION_FAILURES,
  forgetClawOrg,
  textSignature,
  type NewTextRow,
  type TextIntake,
  type ConnectorRef,
  type CredentialIntake,
  type CredentialPlace,
  currentDevice,
  deviceClient,
  forgetDevice,
  forkSignature,
  oauthStartSignature,
  HttpError,
  isDeviceKey,
  type PendingDevice,
  jobSignature,
  PASSKEY_SETUP_FAILURES,
  toolSignature,
  type CardClick,
  type ConnectionDelegation,
  type ConnectionFeature,
  type ConnectionOwner,
  type AdminAction,
  type DeviceList,
  type ToolCall,
  withSealedTexts,
} from '../../../../../packages/xyne-claw-shared/browser/device';
import type { JobOnCard } from '../../../../../packages/xyne-claw-shared/src/flow/job-approval';
import { apiInstance, tabWorkspaceId } from '../clients/apiClient';
import { queryClient } from '../clients/queryClient';
import { authActor } from '../../machines/authMachine';
import { logger, Event as LogEvent } from '../../utils/logger';
import { CLAW_API_BASE, ClawApiError, clawApiRequest, clawErrorText } from './clawRequest';

/** Spaces' vouch for the user's first passkey (asked of Spaces itself; claw-auth only carries it). */
async function spacesVouch(challenge: string, passkey: string): Promise<string> {
  try {
    const res = await apiInstance.post<{ spacesVouch: string }>('/claw-agents/passkey-vouch', {
      challenge,
      passkey,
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
  | 'app-not-approved'
  | keyof typeof PASSKEY_SETUP_FAILURES
  | 'failed';

/** Those a browser approving a device can meet: all but the desktop app's own. */
export type PasskeyFailure = Exclude<ClawApprovalFailure, 'app-not-approved'>;

const APPROVAL_FAILURES: readonly PasskeyFailure[] = [
  'passkey-cancelled',
  'sign-in-again',
  'passkeys-unsupported',
  ...(Object.keys(PASSKEY_SETUP_FAILURES) as (keyof typeof PASSKEY_SETUP_FAILURES)[]),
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
    void queryClient.invalidateQueries({ queryKey: ['claw-devices'] });
    return null;
  } catch (err) {
    const failure = approvalFailure(err, 'approval from the turn card failed');
    // The desktop app is approved in a browser instead (ClawDeviceApproval).
    return failure === 'passkeys-unsupported' && isDesktopApp() ? 'app-not-approved' : failure;
  }
}

function approvalFailure(err: unknown, what: string): PasskeyFailure {
  const reason = err instanceof HttpError ? err.reason : '';
  logger.warn(LogEvent.FRONTEND_ERROR, {
    type: 'claw_device',
    message: `[claw-device] ${what}`,
    context: [String(err)],
  });
  return APPROVAL_FAILURES.find(f => f === reason) ?? 'failed';
}

/**
 * Whether this is the desktop app, which is approved in the user's browser. Its built-in browser
 * panel isn't: a page there can't open one.
 */
export const isDesktopApp = (): boolean =>
  typeof window !== 'undefined' && typeof window.electronAPI?.openExternal === 'function';

/** The page where a browser approves the desktop app (routes/ApproveDeviceScreen). */
export const APPROVE_DEVICE_PATH = '/approve-device';

/** The desktop app's new device key, waiting for the user to approve it in a browser. */
export interface DesktopApproval {
  /** What the app shows and the user types on the page. */
  code: string;
  /** The approval page for this key, which is in the fragment: it reaches the page through no server. */
  link: string;
  approved: PendingDevice['approved'];
}

/** Null when the app is approved already. */
export async function startDesktopApproval(): Promise<DesktopApproval | null> {
  const member = authActor.getSnapshot().context.user?.memberId;
  if (!member) throw new Error('no signed-in member to approve the app for');
  // The website, not this app's own host: passkeys are used only there.
  const { data } = await apiInstance.get<{ origin: string }>('/claw-agents/web-origin');
  const pending = await devices.approveElsewhere();
  if (!pending) return null;
  const { publicKey, code, approved } = pending;
  const about = new URLSearchParams({ key: publicKey, member });
  return {
    code,
    link: `${data.origin}${APPROVE_DEVICE_PATH}#${about.toString()}`,
    approved: async signal => {
      await approved(signal);
      void queryClient.invalidateQueries({ queryKey: ['claw-devices'] });
    },
  };
}

/**
 * Approve the desktop app (or, with `client` "sdk", an SDK or MCP client) whose device key is
 * `publicKey`, from a click on the approval page. Resolves to null once approved, else to why it
 * wasn't ("wrong-code": not the code that app shows; "other-account": this browser is no longer
 * signed in as `member`, the app's person).
 */
export async function approveDesktopApp(
  publicKey: string,
  member: string,
  code: string,
  client: 'desktop' | 'sdk' = 'desktop',
): Promise<PasskeyFailure | 'wrong-code' | 'other-account' | null> {
  try {
    // Asked again now: another tab may have signed in as someone else since the page opened.
    const { data } = await apiInstance.get<{ user?: { memberId?: string } }>('/auth/validate');
    if (data.user?.memberId !== member) return 'other-account';
    await devices.approveOther(
      passkeyUser(signedInPasskeyUser()),
      publicKey,
      code,
      client === 'sdk' ? SDK_DEVICE_LABEL : undefined,
    );
    return null;
  } catch (err) {
    if (err instanceof HttpError && err.reason === 'wrong-code') return 'wrong-code';
    return approvalFailure(err, 'approving the desktop app failed');
  }
}

/** Whether `value` is a device public key as a link carries it (an uncompressed P-256 point). */
export const isClawDeviceKey = (value: string): boolean => isDeviceKey(value);

/** How an SDK client's device key is listed among the user's devices (fixed: a link must not name it). */
const SDK_DEVICE_LABEL = 'Spaces SDK or MCP';

/**
 * Approve the device key of an SDK or MCP client the user is signing in (`publicKey`, from the
 * sign-in link's fragment), from a click on the sign-in page. The person signed in here is the one
 * the sign-in is for, so there is no member to compare. Resolves to null once approved, else to why
 * it wasn't ("wrong-code": not the code that client shows).
 */
export async function approveSdkClient(
  publicKey: string,
  code: string,
): Promise<PasskeyFailure | 'wrong-code' | null> {
  try {
    await devices.approveOther(
      passkeyUser(signedInPasskeyUser()),
      publicKey,
      code,
      SDK_DEVICE_LABEL,
    );
    void queryClient.invalidateQueries({ queryKey: ['claw-devices'] });
    return null;
  } catch (err) {
    if (err instanceof HttpError && err.reason === 'wrong-code') return 'wrong-code';
    return approvalFailure(err, 'approving an SDK client failed');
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
 * next send asks for the passkey again. Asks for the passkey: call from a click.
 */
export async function revokeClawDevice(target: ClawDeviceRevokeTarget): Promise<void> {
  const current = await currentClawDeviceId();
  await saidPlainly(() => devices.revoke(passkeyUser(signedInPasskeyUser()), target));
  if ('all' in target || ('deviceId' in target && target.deviceId === current))
    await forgetDevice();
}

/** Add another passkey (a backup), approved with one the user has. Call from a click. */
export function addClawPasskey(user: ClawPasskeyUser = signedInPasskeyUser()): Promise<void> {
  return saidPlainly(() => devices.addPasskey(passkeyUser(user)));
}

/** Remove a passkey and everything it approved, with one the user has. Call from a click. */
export function removeClawPasskey(
  passkeyId: string,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<void> {
  return saidPlainly(() => devices.removePasskey(passkeyUser(user), passkeyId));
}

/** What to tell the user when approving this browser for a signed action didn't work. */
/* eslint-disable @typescript-eslint/naming-convention -- keyed by the device client's reason codes */
const SIGNING_FAILURE_TEXT: Record<ClawApprovalFailure, string> = {
  'passkey-cancelled': 'The passkey prompt was closed. Approve this browser to continue.',
  'sign-in-again': 'Your Spaces session has ended. Sign out and back in to Spaces, then try again.',
  'passkeys-unsupported':
    "This needs your passkey, which can't be used here. Open Spaces in Chrome, Safari or Edge.",
  'app-not-approved':
    "This app isn't approved for Claw. Open Ask AI to approve it, then try again.",
  ...PASSKEY_SETUP_FAILURES,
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

/** `work`, its passkey failures as a ClawDeviceSigningError whose message is ready to show. */
async function saidPlainly(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    const reason = err instanceof HttpError ? err.reason : '';
    const failure = APPROVAL_FAILURES.find(f => f === reason);
    if (failure) throw new ClawDeviceSigningError(failure);
    throw err;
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
  // Its approval is sent through Spaces' client, which names this tab's workspace.
  const workspaceId = tabWorkspaceId();
  return signForClawOrg(
    org => toolSignature({ ...call, org }),
    user,
    workspaceId ? { 'x-workspace-id': workspaceId } : {},
  );
}

/**
 * The device signature that approves a scheduled job from its card (`deviceSignature` in the flow
 * action): exactly this task and context, posting in the workspace this browser is in.
 */
export function clawJobSignature(
  job: JobOnCard,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  const workspaceId = authActor.getSnapshot().context.user?.workspaceId;
  if (!workspaceId) throw new Error('No workspace');
  return signWithClawDevice(() => jobSignature({ ...job, workspaceId }), user);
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
 * A model key the user typed for `place`, for claw-auth to relay: encrypted here to the data plane's
 * intake key (`intake`, from claw-auth's intake endpoint, must name `place`) and the box signed by this device. Approves this
 * browser first from the same click when it has to. The key itself never leaves the browser.
 */
export async function clawTypedKeyBox(
  intake: CredentialIntake,
  place: CredentialPlace,
  typed: { value: string; baseUrl?: string | undefined },
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<IntakeBox & { deviceSignature: string }> {
  return signedBox(place, await sealTypedKey(intake, place, typed), user);
}

/** The same for the fields a user typed for a connector (`intake` from its intake endpoint). */
export async function clawConnectorBox(
  intake: CredentialIntake,
  place: CredentialPlace,
  fields: Record<string, string>,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<IntakeBox & { deviceSignature: string }> {
  return signedBox(place, await sealConnectorFields(intake, place, fields), user);
}

/** The device signature that starts signing in to the connector the user picked (`intake` as above). */
export async function clawOAuthStartSignature(
  intake: CredentialIntake,
  serverType: string,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  await stillApproved(user);
  return oauthStartSignature(intake, serverType);
}

/** Asks whether this browser is still approved (it can be revoked elsewhere) before signing. */
async function stillApproved(user: ClawPasskeyUser): Promise<void> {
  const failed = await approveClawDevice(user);
  if (failed) throw new ClawDeviceSigningError(failed);
}

async function signedBox(
  place: CredentialPlace,
  box: IntakeBox,
  user: ClawPasskeyUser,
): Promise<IntakeBox & { deviceSignature: string }> {
  await stillApproved(user);
  const deviceSignature = await credentialSignature({ ...place, box: box.sealed });
  return { ...box, deviceSignature };
}

export { credentialPlace, type ConnectorRef, type CredentialIntake, type CredentialPlace };

/** A save's text field as this browser sends it: sealed for the data plane, signed by this device. */
export interface SealedClawText {
  box: { keyId: string; epk: string; sealed: string };
  deviceSignature: string;
  base?: number;
}

/**
 * `text` sealed here for stored text `kind` of the row `target` names (claw-auth's POST
 * /texts/intake gives the intake key, slot and the version it edits) and signed by this device,
 * so claw-auth never holds it. Approves this browser first from the same click when it has to.
 */
export async function sealClawText(
  kind: string,
  target: Record<string, unknown>,
  text: string,
  newRow?: NewTextRow,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<SealedClawText> {
  const named = await clawApiRequest<TextIntake>('/texts/intake', {
    method: 'POST',
    body: JSON.stringify({ kind, for: target, ...(newRow ? { create: true } : {}) }),
  });
  const intake = newRow ? aimAtRow(named, newRow) : named;
  const box = await sealText(intake, text);
  const deviceSignature = await signWithClawDevice(
    () =>
      textSignature({
        org: intake.org,
        kind: intake.kind,
        slot: intake.slot,
        box: box.sealed,
        base: intake.base,
        activate: true,
      }),
    user,
  );
  return { box, deviceSignature, ...(intake.base ? { base: intake.base } : {}) };
}

/** `payload` with each named text field sealed (sealClawText) for its kind and target, for `newRow` on a create; the rest as they are. */
export function withSealedClawTexts<P extends object>(
  payload: P,
  fields: Partial<Record<keyof P, [kind: string, target: Record<string, unknown>]>>,
  newRow?: NewTextRow,
): Promise<P> {
  return withSealedTexts(payload, fields, (kind, target, text) =>
    sealClawText(kind, target, text, newRow),
  );
}

/** A create's body with its texts sealed for the new row, and the row id the intake named. */
export async function sealedClawCreate<P extends object>(
  payload: P,
  fields: Partial<Record<keyof P, [kind: string, target: Record<string, unknown>]>>,
): Promise<P & { id?: string }> {
  const row: NewTextRow = {};
  const body = await withSealedClawTexts(payload, fields, row);
  return { ...body, ...(row.id ? { id: row.id } : {}) };
}

/** The device signature that makes version `key` (`t_…@n`) of a text active, or rejects it (a skill proposal). */
export function clawTextActivateSignature(
  key: string,
  action: 'activate' | 'reject',
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  const [id = '', version] = key.split('@');
  return signForClawOrg(org => textActivateSignature(org, id, Number(version), action), user);
}

/** The device signature that deletes stored texts `ids` (a skill's removed files). */
export function clawTextDeleteSignature(ids: readonly string[]): Promise<string> {
  return signForClawOrg(org => textDeleteSignature(org, ids));
}

/** A signature naming the org this session acts in, asked for afresh: a workspace switch changes it. */
function signForClawOrg(
  sign: (org: string | undefined) => Promise<string>,
  user: ClawPasskeyUser = signedInPasskeyUser(),
  headers: Record<string, string> = {},
): Promise<string> {
  forgetClawOrg();
  return signWithClawDevice(
    async () => sign(await clawOrg(`${CLAW_API_BASE}/api/v1`, headers)),
    user,
  );
}

/** An account connection as claw-auth's start reply names it: its flow, and the credential it fills. */
export type ClawConnectStart = {
  flow?: string;
  sign?: { path: string; kind: string; agent?: string };
};

/** An account being connected: its flow and the credential it fills, kept between start and finish. */
export type ClawConnect = { flow: string; place: CredentialPlace };

/** The connection `reply` started, which must be for `place`; undefined when it names no flow. */
export function clawConnect(
  reply: ClawConnectStart,
  place: CredentialPlace,
): ClawConnect | undefined {
  if (!reply.flow || !reply.sign) return undefined;
  checkPlace(reply.sign, place);
  return { flow: reply.flow, place };
}

/** The device signature that finishes connecting an account: the flow id, for that credential. */
export function clawConnectSignature(
  { flow, place }: ClawConnect,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<string> {
  return signWithClawDevice(() => credentialSignature({ ...place, flow }), user);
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

/** What the user has let run without a browser on their connections (Gmail inbox, apps…). */
export function listClawConnectionDelegations(): Promise<ConnectionDelegation[]> {
  return devices.connectionDelegations();
}

/** Allow (for 90 days) or stop `feature` using the `server` connection, with the passkey, from a click. */
export async function setClawConnectionDelegation(
  grant: { server: string; feature: ConnectionFeature },
  allowed: boolean,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<void> {
  await saidPlainly(() =>
    allowed
      ? devices.delegateConnection(passkeyUser(user), grant)
      : devices.revoke(passkeyUser(user), grant),
  );
}

/** An agent or skill as the page shows it: an approval names both its id and its handle. */
export type ClawHandle = { readonly id: string; readonly slug: string };

/** Admin actions claw-auth gates on the admin's passkey (lib/admin-passkey.ts). */
export type ClawAdminAction = 'mcp-connector-on' | 'mcp-connector-off' | 'mcp-connector-revoke';

/** An admin's prompt is open: a second click must not open another. */
let passkeyAsked = false;

/** One passkey prompt of an admin, saying what it approves (`words`) while it is open. */
const askAdmin = async <T>(words: string, prompt: () => Promise<T>): Promise<T> => {
  if (passkeyAsked) throw new Error('Finish the passkey prompt that is open first.');
  passkeyAsked = true;
  const done = passkeyNotice(words);
  try {
    return await prompt();
  } catch (err) {
    throw notApprovedByPasskey(err);
  } finally {
    passkeyAsked = false;
    done();
  }
};

/** Says what the open passkey prompt approves; returns how to take it away. */
const passkeyNotice = (words: string): (() => void) => {
  const notice = toast.loading('Confirm with your passkey', {
    description: `To ${words}.`,
    classNames: { description: 'max-h-60 overflow-y-auto' },
  });
  return () => void toast.dismiss(notice);
};

/** Why the passkey didn't approve an admin's change: a reason clawErrorText puts in words, or words. */
const notApprovedByPasskey = (err: unknown): unknown => {
  if (err instanceof ClawApiError) return err;
  if (err instanceof TypeError || (err instanceof HttpError && err.status >= 500))
    return new Error("Couldn't reach Claw. Try again.");
  return err instanceof HttpError && ADMIN_ACTION_FAILURES[err.reason]
    ? new ClawApiError(403, err.reason)
    : new Error("Your passkey couldn't be used. Try again.");
};

/**
 * An admin's change. claw-auth checks it first and says when it needs the passkey; then the admin
 * approves exactly `change`, as this page knows it, and it is sent again. Call from a click.
 * `init` as a function is made for each send: a device signature in it is short-lived.
 */
export async function clawAdminRequest<T = unknown>(
  userId: string,
  change: AdminAction,
  path: string,
  init: RequestInit | (() => Promise<RequestInit>),
): Promise<T> {
  const send = async (headers: Record<string, string> = {}): Promise<T> =>
    clawApiRequest<T>(path, {
      ...(typeof init === 'function' ? await init() : init),
      userId,
      headers,
    });
  try {
    return await send();
  } catch (err) {
    if (!(err instanceof ClawApiError && err.message === 'admin-passkey-required')) throw err;
  }
  const approval = await askAdmin(change.words, async () => {
    const user = passkeyUser(signedInPasskeyUser());
    // Asked for afresh: a workspace switch changes it.
    forgetClawOrg();
    return change.role === 'agent-admin'
      ? devices.agentAdminPasskey(
          user,
          (await clawOrg(`${CLAW_API_BASE}/api/v1`)) ?? '',
          change.action,
          change.target,
        )
      : devices.adminPasskey(user, change.action, change.target);
  });
  // eslint-disable-next-line @typescript-eslint/naming-convention -- an HTTP header name
  return send({ 'x-claw-admin-passkey': approval });
}

/** Put `target` (`name`: who, for the admin to read) on the org's list of admins, or take them off it, with the admin's passkey. */
export async function changeClawOrgAdmin(
  orgId: string,
  change: 'add' | 'remove',
  target: { id: string; name: string },
): Promise<void> {
  const words =
    change === 'add'
      ? `make ${target.name} an admin of the organization`
      : `stop ${target.name} being an admin of the organization`;
  await askAdmin(words, () =>
    devices.changeOrgAdmin(passkeyUser(signedInPasskeyUser()), orgId, change, target.id),
  );
}

/** Put several people on that list with one approval (`words`: who, for the admin to read). */
export async function addClawOrgAdmins(
  orgId: string,
  targetUserIds: string[],
  words: string,
): Promise<void> {
  await askAdmin(words, () =>
    devices.addOrgAdmins(passkeyUser(signedInPasskeyUser()), orgId, targetUserIds),
  );
}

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
 * The same header for approving where a connector of `orgId` goes (`target`: connectorApprovalTarget):
 * the passkey approves it for that org.
 */
export async function clawConnectorAddressPasskeyHeaders(
  orgId: string,
  target: string,
  user: ClawPasskeyUser = signedInPasskeyUser(),
): Promise<Record<string, string>> {
  const proof = await devices.connectorAddressPasskey(passkeyUser(user), orgId, target);
  // eslint-disable-next-line @typescript-eslint/naming-convention -- an HTTP header name
  return { 'x-claw-admin-passkey': proof };
}

/* eslint-disable @typescript-eslint/naming-convention -- keyed by claw-auth's reason codes */
const PROOF_ERROR_TEXT: Record<string, string> = {
  'device-signature-required': "Approve in Spaces from a browser you've approved.",
  'device-not-approved': "Approve in Spaces from a browser you've approved.",
  'device-unknown': "This browser's approval has expired or was revoked. Try again.",
  'delegation-missing': 'Allow this use of the connection in its settings.',
  'admin-passkey-required': 'Confirm with your passkey to do this.',
  'connector-address-not-approved': 'An org admin needs to approve this connector first.',
  'connector-login-address-changed': "This connector's address changed. Connect it again.",
  'passkey-cancelled': 'Passkey prompt cancelled.',
  'passkeys-unsupported': 'This needs a browser with passkeys, not the desktop app.',
  'no-passkey': 'Add a passkey in Settings → Devices first.',
  'challenge-not-bound': 'This changed since you opened it. Reload the page and review it again.',
};
/* eslint-enable @typescript-eslint/naming-convention */

/**
 * Plain copy for claw-auth's proof refusals (an approval or check that needed this browser's
 * signature or a connection delegation), keyed by the exact reason code; null for anything else.
 */
export function clawProofErrorText(reason: unknown): string | null {
  return typeof reason === 'string' ? (PROOF_ERROR_TEXT[reason.trim()] ?? null) : null;
}

/** A passkey refusal or cancel in plain words, else the usual claw error copy. */
export function clawAdminActionErrorText(error: unknown, fallback: string): string {
  if (error instanceof ClawDeviceSigningError) return error.message;
  const reason =
    error instanceof Error ? ('reason' in error ? String(error.reason) : error.message) : '';
  return clawProofErrorText(reason) ?? clawErrorText(error, fallback);
}
