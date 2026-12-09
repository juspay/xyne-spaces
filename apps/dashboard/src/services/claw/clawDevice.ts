/**
 * Claw device signatures for Ask AI (packages/xyne-claw-shared/browser/device.ts): this browser's
 * device key, approved with the user's passkey, signs each run. Approval needs the page
 * (WebAuthn); the stream worker signs.
 */
import axios from 'axios';
import {
  currentDevice,
  deviceClient,
  forgetDevice,
  HttpError,
  type DeviceList,
} from '../../../../../packages/xyne-claw-shared/browser/device';
import { apiInstance } from '../clients/apiClient';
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
  | 'failed';

const APPROVAL_FAILURES: readonly ClawApprovalFailure[] = [
  'passkey-cancelled',
  'sign-in-again',
  'passkeys-unsupported',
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
