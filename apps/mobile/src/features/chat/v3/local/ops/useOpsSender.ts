import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { useConnectionState } from '@rocicorp/zero/react';

import { useAuth } from '@/src/contexts/AuthContext';
import { useZero } from '@/src/hooks/useZero';

import { useChatDb } from '../chatDb';
import type { OpEntry } from './kinds';
import { cancelOpsWake, dropInflight, requeueInterrupted, runOps, type OpsEnv } from './sender';
import { serverHas } from './serverHas';
import { opsVersion, pendingOps, subscribeOps } from './store';

// No alert for a read position: there is nothing the user could do about one.
const TITLES: Record<OpEntry['args']['kind'], string | null> = {
  edit: 'Failed to update message',
  delete: 'Failed to delete message',
  react: 'Failed to react to message',
  pin: 'Failed to update pin',
  bookmark: 'Failed to update bookmark',
  unread: 'Could not mark as unread',
  read: null,
  star: 'Failed to update star',
  close: 'Failed to archive conversation',
  // Like V2, a failed mark-as-read is not reported: the activities show unread again.
  activityRead: null,
  activitiesRead: null,
  // Like V2, the channel list's own changes are not reported: the list shows the server's again.
  sectionCreate: null,
  sectionUpdate: null,
  sectionRemove: null,
  move: null,
  groupPreference: null,
  memberRole: 'Could not change the role',
  memberRemove: 'Could not remove member',
  // As V2 reports them: a deleted draft, a cancel or a missed-call read fails silently.
  draftSend: 'Send failed',
  draftDelete: null,
  scheduledSendNow: 'Send failed',
  scheduledCancel: null,
  scheduledReschedule: 'Could not reschedule message',
  scheduledCreate: 'Could not schedule message',
  missedCallsRead: null,
};

const ENV: OpsEnv = { serverHas };

// The screen that made the op is gone (the app restarted since), so the alert is all there is.
const reportLost = (op: OpEntry): void => {
  const title = TITLES[op.args.kind];
  if (title) Alert.alert(title, 'The change could not be saved and was undone.');
};

/**
 * Mount once: sends the edits, reactions and deletes the server still owes, while connected. With
 * Chat V3 off it still sends those V3 left, while the database is open, until none is left.
 */
export function useOpsSender(enabled: boolean): void {
  // `useZero()` returns a new proxy every render; it must not be an effect dependency.
  const zero = useZero();
  const zeroRef = useRef(zero);
  zeroRef.current = zero;
  const { user } = useAuth();
  const chatDb = useChatDb();
  const version = useSyncExternalStore(subscribeOps, opsVersion);
  const open = chatDb.status === 'ready' ? chatDb.db : null;
  const db = open && (enabled || pendingOps(open).length > 0) ? open : null;
  // Only while Zero serves the signed-in workspace (it can lag a switch).
  const serving = !!user?.workspaceId && zero.context.workspaceId === user.workspaceId;
  const connection = useConnectionState().name;

  useEffect(() => {
    if (db) requeueInterrupted(db);
  }, [db]);

  useEffect(() => {
    if (!db || !serving) return undefined;
    if (connection === 'connected') runOps(zeroRef.current, db, reportLost, ENV);
    else dropInflight(db);
    return cancelOpsWake;
    // The ops version is the signal that ops changed.
  }, [db, serving, connection, version]);
}
