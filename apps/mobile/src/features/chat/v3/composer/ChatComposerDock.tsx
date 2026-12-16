import { useMemo, type ReactElement, type RefObject } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { KeyboardStickyView, useKeyboardState } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { JoinChannelCard } from '@/src/components/chat/join-channel-card';
import { ConversationInput, type ChatInputSendHandler } from '@/src/components/input-composer';
import type { ChatInputEditingMessage } from '@/src/components/input-composer/input-composer.types';
import {
  alsoSendLabel,
  conversationKindOf,
} from '@/src/features/conversation/model/conversation-title';

import { useLocalChannel } from '../local/directory/useDirectory';
import { getChatKeyboardGeometry } from './chatKeyboardConfig';

export type ChatComposerDockProps = {
  conversationId: string;
  threadId?: string;
  onSend: ChatInputSendHandler;
  disabled?: boolean;
  editingMessage?: ChatInputEditingMessage | null;
  onCancelEdit?: () => void;
  composerRef?: RefObject<View | null>;
  onComposerLayout?: (event: LayoutChangeEvent) => void;
  joinChannel?: { channelId: string; channelTitle?: string };
  placeholder?: string;
};

// Held composer stays laid out (the list reserves its height) but unseen, as v2.
const HELD = { opacity: 0 } as const;

const DOCK = {
  position: 'absolute',
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 30,
  backgroundColor: 'transparent',
} as const;

/**
 * Composer dock + geometry (design §3.1). Hosts `components/input-composer`
 * (R4), or the join-channel card when the viewer is not a member. Pass as
 * `ConversationList` children so B8 measures this node.
 */
export function ChatComposerDock({
  conversationId,
  threadId,
  onSend,
  disabled = false,
  editingMessage = null,
  onCancelEdit,
  composerRef,
  onComposerLayout,
  joinChannel,
  placeholder,
}: ChatComposerDockProps): ReactElement {
  const insets = useSafeAreaInsets();
  const geometry = useMemo(() => getChatKeyboardGeometry(insets.bottom), [insets.bottom]);
  const isKeyboardVisible = useKeyboardState(state => state.isVisible);
  const blockInput = disabled && joinChannel === undefined;
  // v2's thread composer names where the reply also goes; a DM or group reads "conversation".
  const channel = useLocalChannel(conversationId);
  const alsoSendTo = alsoSendLabel(channel?.name ?? '', conversationKindOf(channel?.scopeType));

  return (
    <KeyboardStickyView
      enabled={isKeyboardVisible}
      offset={geometry.stickyOffset}
      pointerEvents={blockInput ? 'none' : 'box-none'}
      style={DOCK}
    >
      <View
        ref={composerRef}
        collapsable={false}
        onLayout={onComposerLayout}
        accessibilityElementsHidden={blockInput}
        importantForAccessibility={blockInput ? 'no-hide-descendants' : 'auto'}
        style={blockInput ? HELD : undefined}
      >
        {joinChannel ? (
          <JoinChannelCard
            channelId={joinChannel.channelId}
            channelTitle={joinChannel.channelTitle}
          />
        ) : (
          <ConversationInput
            key={conversationId}
            conversationId={conversationId}
            {...(threadId ? { threadId } : {})}
            onSend={onSend}
            disabled={disabled}
            editingMessage={editingMessage}
            sendsOnReconnect
            {...(placeholder
              ? { placeholder }
              : threadId
                ? { placeholder: 'Reply to thread' }
                : {})}
            {...(onCancelEdit ? { onCancelEdit } : {})}
            {...(threadId ? { alsoSendLabel: alsoSendTo } : {})}
          />
        )}
      </View>
    </KeyboardStickyView>
  );
}
