import { type ReactElement } from 'react';
import { Phone, Users } from 'lucide-react-native';

import type { TrayRow } from '../../model/tray-row';
import { TrayCard, TrayCardSection, useTrayClose } from './tray-card';
import { TrayRowButton } from './tray-row';

type CallRowId = 'thread-call' | 'conversation-call';

type CallTrayProps = {
  /** "#payments-core", or the person or group's name. */
  conversationName: string;
  /** A DM's call rings the person; the conversation's call is open to everyone in it. */
  isDm: boolean;
  onConversationCall: () => void;
  /** In a thread: a call with the people in it, picked first. */
  onThreadCall?: (() => void) | undefined;
  /**
   * The thread's call can't start (it has one already, notes are recording,
   * or the user can't edit it), so its row shows, dimmed, rather than doing nothing.
   */
  threadCallDisabled?: boolean;
  /** The tray has animated away and can unmount. */
  onClosed: () => void;
};

/**
 * The call button's tray, the same in the conversation and in a thread: call the
 * conversation, and in a thread first a call with the thread's people. A choice runs
 * once the tray has gone, so its sheet or call screen does not rise under it.
 */
export function CallTray({
  conversationName,
  isDm,
  onConversationCall,
  onThreadCall,
  threadCallDisabled = false,
  onClosed,
}: CallTrayProps): ReactElement {
  const { motion, close, dismiss } = useTrayClose(onClosed);

  const run = (id: CallRowId): void => {
    // Rows stay on screen while the tray slides away; only the first choice counts.
    if (motion.isHiding()) return;
    void close().then(() => (id === 'thread-call' ? onThreadCall?.() : onConversationCall()));
  };

  const conversationRow: TrayRow<CallRowId> = {
    id: 'conversation-call',
    title: `Call ${conversationName}`,
    subtitle: isDm ? null : 'Everyone here can join',
    disabled: false,
  };
  const threadRow: TrayRow<CallRowId> = {
    id: 'thread-call',
    title: 'Start thread call',
    // The overflow gives no reason, so the row says only that it is unavailable.
    subtitle: threadCallDisabled
      ? 'Not available in this thread'
      : 'Invite the people in this thread',
    disabled: threadCallDisabled,
  };

  return (
    <TrayCard motion={motion} title='Call' onDismiss={dismiss}>
      <TrayCardSection last>
        {onThreadCall ? <TrayRowButton row={threadRow} icon={Users} onPress={run} /> : null}
        <TrayRowButton row={conversationRow} icon={Phone} onPress={run} />
      </TrayCardSection>
    </TrayCard>
  );
}
