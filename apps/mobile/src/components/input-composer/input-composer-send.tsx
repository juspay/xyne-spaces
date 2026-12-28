import { memo, useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { Pressable, View, type ViewStyle, type StyleProp } from 'react-native';
import { SendHorizontal } from 'lucide-react-native';

import {
  useChatInputComposerState,
  useChatInputConversation,
  useChatInputHandlers,
  useChatInputText,
} from './input-composer-context';
import type { ChatInputSendHandler } from './input-composer.types';
import { COMPOSER_SEND_BUTTON_SIZE, composerSendOpacity } from './composer-input-typography';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';
import { showMessageToast } from '@/src/utils/toast';
import { useBubbleAccent } from '@/src/theme/useBubbleAccent';

type SendProps = {
  className?: string;
  style?: StyleProp<ViewStyle>;
  onSend?: ChatInputSendHandler;
  children?: ReactNode;
  /** Optional edge length; unset keeps the composer's send button size. */
  size?: number;
  /** Optional style for the wrapper around the button (e.g. to drop its bottom margin). */
  containerStyle?: StyleProp<ViewStyle>;
};

const SendComponent = ({
  className,
  style,
  onSend,
  children,
  size = COMPOSER_SEND_BUTTON_SIZE,
  containerStyle,
}: SendProps): ReactElement | null => {
  const { isEditing, isTwinEditing } = useChatInputConversation();
  const { accentBg, accentFg } = useBubbleAccent();
  const { canSend } = useChatInputText();
  const { attachments } = useChatInputComposerState();
  // A failed file blocks sending. The button stays dim, but a tap says why.
  const hasFailedFile = !canSend && attachments.some(({ status }) => status === 'failed');
  const { send, openSchedule, registerSendOverride } = useChatInputHandlers();

  useEffect(() => {
    if (isEditing || isTwinEditing) {
      registerSendOverride(null);
      return (): void => registerSendOverride(null);
    }
    registerSendOverride(onSend ?? null);
    return (): void => registerSendOverride(null);
  }, [isEditing, isTwinEditing, onSend, registerSendOverride]);

  const handlePress = (): void => {
    if (hasFailedFile) {
      showMessageToast('A file didn’t upload. Remove it or add it again to send.', 'warning');
      return;
    }
    if (!canSend) return;
    void haptics.buttonTap();
    void send();
  };

  const opensScheduleRef = useRef(false);
  const handleLongPress = (): void => {
    if (isEditing || isTwinEditing || !canSend) return;
    void haptics.longPress();
    opensScheduleRef.current = true;
  };
  // Opening blurs the field, which can move this button to another row. Under a finger that loses
  // the end of the touch, and the first tap in the sheet with it, so it waits for the finger to lift.
  const handlePressOut = (): void => {
    if (!opensScheduleRef.current) return;
    opensScheduleRef.current = false;
    openSchedule();
  };

  return (
    <View
      collapsable={false}
      style={[
        {
          width: size,
          height: size,
          marginBottom: 4,
          flexShrink: 0,
        },
        containerStyle,
      ]}
    >
      <Pressable
        className={cn('items-center justify-center rounded-full', className)}
        style={[
          {
            width: size,
            height: size,
            backgroundColor: accentBg,
          },
          style,
          { opacity: composerSendOpacity(canSend) },
        ]}
        onPress={handlePress}
        onLongPress={handleLongPress}
        onPressOut={handlePressOut}
        delayLongPress={350}
        disabled={!canSend && !hasFailedFile}
        accessibilityRole='button'
        accessibilityLabel={
          isTwinEditing ? 'Send twin draft' : isEditing ? 'Save edited message' : 'Send message'
        }
        accessibilityState={{ disabled: !canSend && !hasFailedFile }}
      >
        {children ?? <SendHorizontal size={20} color={accentFg} />}
      </Pressable>
    </View>
  );
};
const Send = memo(SendComponent);
Send.displayName = 'ChatInput.Submit';

export { Send };
