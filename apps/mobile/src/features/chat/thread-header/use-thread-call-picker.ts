import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { useQuery } from '@/src/hooks/useQuery';
import { useUsers } from '@/src/hooks/useUsers';
import { roomActor } from '@/src/machines/roomMachine';
import { getRecordingState } from '@/src/stores/recordingStore';
import { queries } from '@/src/zero/queries';
import { startAudioCall } from '@/src/utils/startAudioCall';
import { isUserDeactivated } from '@/src/utils/statusUtils';

import { buildThreadCallInvitees, defaultThreadCallInvitees } from './thread-call-invitees';

type Options = {
  channelId: string;
  threadId: string;
  /** After the call starts: put the picker away. */
  onDone: () => void;
};

type ThreadCallRow = { id: string; title: string; subtitle: string };

type ThreadCallPicker = {
  query: string;
  setQuery: (query: string) => void;
  /** Channel members (and anyone picked), selected first, then by name. */
  rows: ThreadCallRow[];
  selectedIds: ReadonlySet<string>;
  selectedCount: number;
  toggle: (id: string) => void;
  /** Loaded, signed in and no call on the thread yet. */
  ready: boolean;
  /** The thread already has a call or recording. */
  hasCall: boolean;
  start: () => void;
};

/**
 * The thread call picker's state and start, shared by the classic sheet and
 * the conversation's tray so both pick, guard and start the call the same way.
 */
export function useThreadCallPicker({ channelId, threadId, onDone }: Options): ThreadCallPicker {
  const starting = useRef(false);
  const { userID } = useAuthContextValues();
  const users = useUsers();
  const [conversation, details] = useQuery(
    queries.getConversationById({ conversationId: threadId }),
  );
  const [members, memberDetails] = useQuery(queries.channelParticipants({ channelId }));
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<string[] | null>(null);
  const defaults = useMemo(
    () => defaultThreadCallInvitees(conversation?.participants ?? [], userID),
    [conversation?.participants, userID],
  );
  const selected = draft ?? defaults;
  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const ready =
    details.type === 'complete' &&
    memberDetails.type === 'complete' &&
    !!conversation &&
    !conversation.callId &&
    !!userID;
  const rows = useMemo(() => {
    const memberIds = new Set(members?.map(p => p.userId));
    const normalized = query.trim().toLowerCase();
    return users
      .filter(
        user =>
          user.id !== userID &&
          !isUserDeactivated(user) &&
          (memberIds.has(user.id) || selectedIds.has(user.id)),
      )
      .map(user => ({
        id: user.id,
        title: user.displayName || user.name || user.email || user.id,
        subtitle: user.email ?? '',
      }))
      .filter(user => `${user.title} ${user.subtitle}`.toLowerCase().includes(normalized))
      .sort(
        (a, b) =>
          Number(selectedIds.has(b.id)) - Number(selectedIds.has(a.id)) ||
          a.title.localeCompare(b.title),
      );
  }, [members, users, userID, query, selectedIds]);
  const toggle = useCallback(
    (id: string): void => {
      if (!ready) return;
      setDraft(selectedIds.has(id) ? selected.filter(value => value !== id) : [...selected, id]);
    },
    [ready, selected, selectedIds],
  );
  const start = useCallback((): void => {
    if (!ready || conversation?.callId || starting.current) return;
    const recording = getRecordingState().status;
    if (
      !roomActor.getSnapshot().matches('idle') ||
      (recording !== 'idle' && recording !== 'error')
    ) {
      Alert.alert('Call unavailable', 'Please finish your current call or recording first.');
      return;
    }
    starting.current = true;
    void startAudioCall(channelId, threadId, buildThreadCallInvitees(selected, userID));
    onDone();
  }, [ready, conversation?.callId, channelId, threadId, selected, userID, onDone]);
  return {
    query,
    setQuery,
    rows,
    selectedIds,
    selectedCount: selected.length,
    toggle,
    ready,
    hasCall: !!conversation?.callId,
    start,
  };
}
