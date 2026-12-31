import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { Platform } from 'react-native';

import { logger, type EventType } from '@/src/utils/logger';

// Not in the pinned @xyne/shared Event enum yet; the string is what the remote logger ingests.
const CALL_ACTION_EVENT = 'lotus_call_action' as EventType;

/** Where an in-call action came from; the same action can be triggered from several places. */
export type CallActionSource =
  | 'call_screen'
  | 'more_sheet'
  | 'ongoing_banner'
  | 'callkit'
  | 'android_notification'
  | 'push_to_talk'
  | 'room_event';

type CallActionLevel = 'info' | 'warn' | 'error';

/**
 * A call's id is its join link: anyone who reads it can join. Logs carry this one-way reference
 * instead, the same for every line of one call, so a call can still be followed through them.
 */
export function callLogRef(callId: string): string {
  return bytesToHex(sha256(utf8ToBytes(`lotus-call-log:${callId}`))).slice(0, 16);
}

/**
 * Logs one in-call action (mute, camera, screen share, audio route, end…) or its outcome to
 * the remote logger as `lotus_call_action`, so a user's call can be reconstructed from Grafana
 * afterwards; development builds also print it as `[XCALL][ACTION] <action>`. The call id
 * goes only as `callRef` (`callLogRef`), never as itself.
 */
export function logCallAction(
  action: string,
  fields: Record<string, unknown> = {},
  level: CallActionLevel = 'info',
): void {
  const { callId, ...rest } = fields;
  const entry = {
    action,
    platform: Platform.OS,
    ...rest,
    ...(typeof callId === 'string' && callId ? { callRef: callLogRef(callId) } : {}),
  };
  if (__DEV__) {
    // eslint-disable-next-line no-console
    console.log(`[XCALL][ACTION] ${action}`, entry);
  }
  logger[level](CALL_ACTION_EVENT, entry);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
