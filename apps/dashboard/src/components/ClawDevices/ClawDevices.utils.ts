import type { ClawDeviceRevokeTarget } from '../../services/claw/clawDevice';

/** A unix time (seconds) as a short date, e.g. "1 Dec 2026". */
export function formatDay(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** Whether `revoking` (the revoke in flight) removes `target`. */
export function isRevoking(
  revoking: ClawDeviceRevokeTarget | undefined,
  target: ClawDeviceRevokeTarget,
): boolean {
  if (!revoking) return false;
  if ('all' in revoking) return true;
  if ('deviceId' in revoking && 'deviceId' in target) return revoking.deviceId === target.deviceId;
  if ('delegationId' in revoking && 'delegationId' in target) {
    return revoking.delegationId === target.delegationId;
  }
  return false;
}
