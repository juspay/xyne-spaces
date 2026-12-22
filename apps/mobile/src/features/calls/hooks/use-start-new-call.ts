import { CallType } from '@xyne/shared';
import { useCallback } from 'react';
import { Alert } from 'react-native';

import { useCallActions, useIsInCall } from '@/src/hooks/useRoomMachine';
import { useZero } from '@/src/hooks/useZero';

export type NewCallTarget =
  | { kind: 'people'; userIds: readonly string[] }
  | { kind: 'channel'; channelId: string; scopeType: string };

/**
 * Starts an audio call, as the instant-call tray does: in a channel, or with
 * people, whose DM or group DM the backend finds or makes. Returns whether it
 * started; it doesn't while you are on another call.
 */
export function useStartNewCall(): (target: NewCallTarget) => boolean {
  const zero = useZero();
  const isInCall = useIsInCall();
  const { initiateCall } = useCallActions();

  return useCallback(
    (target: NewCallTarget): boolean => {
      if (isInCall) {
        Alert.alert('Already in a call', 'Please leave your current call first.');
        return false;
      }
      if (target.kind === 'channel') {
        initiateCall({
          callType: CallType.AUDIO,
          channelId: target.channelId,
          scopeType: target.scopeType,
          zero,
        });
      } else {
        initiateCall({ callType: CallType.AUDIO, targetUserIds: [...target.userIds], zero });
      }
      return true;
    },
    [initiateCall, isInCall, zero],
  );
}
