import { memo, useCallback, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import {
  useChatInputActions,
  useChatInputComposerState,
  useChatInputConversation,
  useChatInputText,
} from '@/src/components/input-composer';
import { useVisibleChannelById } from '@/src/hooks/useChannels';
import { Checkbox } from '@/src/ui/checkbox';
import { haptics } from '@/src/utils/haptics';

import {
  TYPING_BAR_STRIP_GAP,
  TYPING_BAR_STRIP_HEIGHT,
  TYPING_BAR_STRIP_HIT_SLOP,
} from '../../constants/composer';
import { alsoSendLabel, conversationKindOf } from '../../model/conversation-title';

const ROW_STYLE = { minHeight: TYPING_BAR_STRIP_HEIGHT, gap: TYPING_BAR_STRIP_GAP } as const;
const HIT_SLOP = { top: TYPING_BAR_STRIP_HIT_SLOP, bottom: TYPING_BAR_STRIP_HIT_SLOP } as const;

/**
 * A thread reply's "Also send to #channel" choice, over the bar when the
 * classic one shows (a reply with something to send, outside an edit). The
 * channel's name comes from the visible channels the app already holds.
 */
function ComposerAlsoSendRowComponent(): ReactElement | null {
  const { conversationId, threadId, isEditing, isTwinEditing } = useChatInputConversation();
  const { alsoSendToChannel: checked } = useChatInputComposerState();
  const { hasComposerContent } = useChatInputText();
  const { setAlsoSendToChannelState } = useChatInputActions();
  const visible = !isEditing && !isTwinEditing && Boolean(threadId) && hasComposerContent;
  const toggle = useCallback(
    (): void => setAlsoSendToChannelState(!checked),
    [checked, setAlsoSendToChannelState],
  );
  const channel = useVisibleChannelById(conversationId);
  const label = alsoSendLabel(channel?.name ?? '', conversationKindOf(channel?.scopeType));

  const handlePress = useCallback((): void => {
    void haptics.selection();
    toggle();
  }, [toggle]);

  if (!visible) return null;

  return (
    <Pressable
      accessibilityRole='checkbox'
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      hitSlop={HIT_SLOP}
      onPress={handlePress}
      // No bottom padding: the 32 row already leaves room under the check, near the 8 every stacked strip keeps.
      className='flex-row items-center self-start px-4 active:opacity-pressed'
    >
      <View className='shrink flex-row items-center' style={ROW_STYLE}>
        <Checkbox checked={checked} />
        <Text
          className='shrink text-body-sm font-spaces-normal text-spaces-muted'
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

export const ComposerAlsoSendRow = memo(ComposerAlsoSendRowComponent);
ComposerAlsoSendRow.displayName = 'ComposerAlsoSendRow';
