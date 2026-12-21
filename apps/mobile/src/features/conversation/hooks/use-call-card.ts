import { useCallback, useMemo } from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';

import { useQuery } from '@/src/hooks/useQuery';
import { isInCallState, useCurrentCallExternalId, useIsInCall } from '@/src/hooks/useRoomMachine';
import { roomActor } from '@/src/machines/roomMachine';
import { queries } from '@/src/zero/queries';

import {
  callCardState,
  callPeopleIds,
  callTitleOf,
  isCallActive,
  selfJoinedCall,
  type CallCardModel,
  type CallCardState,
} from '../model/call-card';

/** A call message with what the call itself says: everything its card draws. */
export type CallCardView = Omit<CallCardModel, 'title' | 'callId'> & {
  state: CallCardState;
  title: string;
  /** When the call started, for the live length and the "You're in" timer. */
  startedAt: number;
  /** The people the card counts and shows; empty while unknown. */
  peopleIds: string[];
  /** Who started the call, drawn as the message's sender; null until the call loads. */
  starterId: string | null;
  /**
   * The call is still loading, so its starter's header may yet come: the row
   * keeps the header's room, and does not grow when it does.
   */
  reservesHeader: boolean;
  /** Joins the call, or returns to it when you are in it; null until the call loads. */
  openCall: (() => void) | null;
  /** The call's own page, for a call you missed; null until the call loads. */
  openCatchUp: (() => void) | null;
};

/**
 * The call behind a call message: the call row by its public id (with your
 * own participant row), then its roster, as the call page's roster loads it.
 * Both run only for a call row, so every other system row costs nothing.
 *
 * Joining is the call list's own flow (`useCalls`' `joinCallByExternalId` and
 * its "Already in a call" guard). That hook loads the whole call history, too
 * much for a row, so its few lines are repeated here.
 */
export function useCallCard(model: CallCardModel | null, createdAt: number): CallCardView | null {
  const callId = model?.callId ?? null;
  const [call, callDetails] = useQuery(queries.callByExternalId({ callId: callId ?? '' }), {
    enabled: callId !== null,
  });
  const [rows] = useQuery(queries.callParticipantsByCallId({ callId: call?.id ?? '' }), {
    enabled: Boolean(callId && call?.id),
  });
  const isInCall = useIsInCall();
  const currentCallExternalId = useCurrentCallExternalId();
  const isInItNow = isInCall && callId !== null && currentCallExternalId === callId;

  const callType = call?.callType;
  // The room is read at the press, so joining or leaving any call does not
  // remake this for every call row on screen.
  const openCall = useCallback((): void => {
    if (!callId || !callType) return;
    const room = roomActor.getSnapshot();
    if (isInCallState(room.value) && room.context.externalId !== callId) {
      Alert.alert(
        'Already in a call',
        'You are already in a call. Please leave your current call first.',
      );
      return;
    }
    router.push({
      pathname: '/native-call',
      params: { channelId: callId, callType, initiateCall: 'false' },
    });
  }, [callId, callType]);

  const internalId = call?.id;
  const openCatchUp = useCallback((): void => {
    if (!internalId) return;
    router.push({ pathname: '/call-detail/[callId]', params: { callId: internalId } });
  }, [internalId]);

  const isCallLoading = callId !== null && !call && callDetails.type !== 'complete';
  return useMemo(() => {
    if (!model) return null;
    const isActive = isCallActive(model.isActive, call?.status);
    return {
      isActive,
      startedLabel: model.startedLabel,
      lengthLabel: model.lengthLabel,
      timesLabel: model.timesLabel,
      state: callCardState({
        isActive,
        isInItNow,
        selfJoined: selfJoinedCall(call?.participants),
      }),
      title: callTitleOf(model.title, call?.title),
      startedAt: call?.startedAt ?? createdAt,
      peopleIds: callPeopleIds(rows ?? [], isActive),
      starterId: call?.createdByUserId ?? null,
      reservesHeader: isCallLoading,
      openCall: callType ? openCall : null,
      openCatchUp: internalId ? openCatchUp : null,
    };
  }, [
    call?.createdByUserId,
    call?.participants,
    call?.startedAt,
    call?.status,
    call?.title,
    callType,
    createdAt,
    internalId,
    isCallLoading,
    isInItNow,
    model,
    openCall,
    openCatchUp,
    rows,
  ]);
}
