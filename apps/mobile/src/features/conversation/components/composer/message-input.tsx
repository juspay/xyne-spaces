import { Plus } from 'lucide-react-native';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from 'react';
import {
  AppState,
  Platform,
  View,
  type BlurEvent,
  type FocusEvent,
  type NativeSyntheticEvent,
  type ViewStyle,
} from 'react-native';
import type { OnChangeTextEvent } from 'react-native-enriched-html';
import Animated, { Easing, FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { KeyboardController, KeyboardEvents } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import {
  ChatInput,
  useChatInputActions,
  useChatInputConversation,
  useChatInputHandlers,
  useChatInputPanelState,
  useChatInputText,
  type ConversationInput,
} from '@/src/components/input-composer';
import type { ComposerFieldMetrics } from '@/src/components/input-composer/input-composer-input';
import { AgentProgressIndicator } from '@/src/components/chat/agent-progress-indicator';
import { OfflineComposerBanner } from '@/src/components/chat/offline-composer-banner';
import { ComposerScheduleHost } from '@/src/components/input-composer/composer-schedule-host';
import { ComposerTwinAssistHost } from '@/src/components/input-composer/composer-twin-assist-host';
import { useEditComposerSession } from '@/src/components/input-composer/hooks/useEditComposerSession';
import { getConversationInputComposerKey } from '@/src/components/input-composer/utils/conversation-input.utils';
import { getChatComposerBottomPadding } from '@/src/features/chat/v2/chatKeyboardConfig';
import { getEditComposerInitialContent } from '@/src/utils/prepareEditComposerContent';
import { useIsDark } from '@/src/design-system';

import {
  TYPING_BAR_CARD_BORDER,
  TYPING_BAR_CARD_MORPH_MS,
  TYPING_BAR_CARD_PADDING_BOTTOM,
  TYPING_BAR_CARD_RADIUS,
  TYPING_BAR_FIELD_PADDING_LEFT,
  TYPING_BAR_FIELD_PADDING_RIGHT,
  TYPING_BAR_FIELD_PADDING_Y,
  TYPING_BAR_ICON_SIZE,
  TYPING_BAR_LINE_HEIGHT,
  TYPING_BAR_MAX_LINES,
  TYPING_BAR_PADDING_TOP,
  TYPING_BAR_PLUS_INSET,
  TYPING_BAR_TOOL_HIT_SLOP,
  TYPING_BAR_TOOL_SIZE,
  TYPING_BAR_TOOLS_SWAP_MS,
  TYPING_BAR_TRAILING_GUTTER,
} from '../../constants/composer';
import { CONVERSATION_CHROME_COLOR, CONVERSATION_HEADER_RIM } from '../../constants/conversation';
import { useBarAnchor } from '../../hooks/use-bar-anchor';
import {
  ComposerDictationProvider,
  useComposerDictationControls,
  useComposerDictationStatus,
} from '../../hooks/use-composer-dictation';
import { openPlusTray, PLUS_TRAY_CLOSED, type PlusTrayState } from '../../model/plus-tray';
import { colorOf } from '../../model/token-color';
import { fieldTrailingInset, typingBarAction, typingBarPlaceholder } from '../../model/typing-bar';
import { ChromeFade, ChromeGlass } from '../conversation-header';
import { IconButton } from '../icon-button';
import { LinkTray } from '../trays/link-tray';
import { PlusTray } from '../trays/plus-tray';
import { ComposerAlsoSendRow } from './composer-also-send-row';
import { ComposerAttachmentStrip } from './composer-attachment-strip';
import { ComposerEditStrip } from './composer-edit-strip';
import { ComposerMentions } from './composer-mentions';
import { ConversationOfflineBanner } from '../conversation-offline-banner';
import { ComposerToolRow } from './composer-tool-row';
import { ComposerTrailing } from './composer-trailing';
import { ScheduledPill } from '../scheduled-pill';
import { ScheduleTray } from '../trays/schedule-tray';

const EDIT_PLACEHOLDER = 'Edit message…';
const noopCancelEdit = (): void => {};
const FIELD_STYLE = {
  borderRadius: TYPING_BAR_CARD_RADIUS - TYPING_BAR_CARD_BORDER,
  paddingVertical: TYPING_BAR_FIELD_PADDING_Y,
  paddingLeft: TYPING_BAR_FIELD_PADDING_LEFT,
  paddingRight: TYPING_BAR_FIELD_PADDING_RIGHT,
} as const;
/** Unfocused beside "+": the text starts a gutter after it. */
const FIELD_AFTER_PLUS_STYLE = { ...FIELD_STYLE, paddingLeft: TYPING_BAR_TRAILING_GUTTER } as const;
/** Focused, the tool row's mic / Send sits as near the card's bottom edge as its right. */
const CARD_STYLE = {
  ...FIELD_STYLE,
  paddingBottom: TYPING_BAR_CARD_PADDING_BOTTOM,
} as const;
const FIELD_METRICS: ComposerFieldMetrics = {
  lineHeight: TYPING_BAR_LINE_HEIGHT,
  maxLines: TYPING_BAR_MAX_LINES,
};
/**
 * On iOS the card is the header's glass (Liquid Glass where the device draws
 * it). Android's glass blurs only what sits in a `BlurTarget`, so there the
 * card keeps the glass's colour, solid.
 */
const CARD_IS_GLASS = Platform.OS === 'ios';
/**
 * The card draws the edge and shadow; the field inside it and the schedule
 * host around it are bare. Over glass the field is clear too.
 */
const PILL_CLASS = CARD_IS_GLASS ? 'shadow-none bg-transparent dark:bg-transparent' : 'shadow-none';
/**
 * The field is filled with the card's own colour, not left clear: the same
 * class backs the blurred draft's one-line preview, which has to hide the
 * native text under it or both show, a pixel apart, and the draft reads bold.
 * The dark one is `CONVERSATION_CHROME_COLOR.dark`, spelt out as a class must be.
 */
const FIELD_SURFACE_CLASS = 'bg-spaces-background dark:bg-[#2a2a2b]';
const FIELD_HOST_CLASS = 'bg-transparent shadow-none';
/**
 * The card is the header glass in the typing bar: the conversation's chrome colour,
 * the glass's rim along the top and bottom only (the sides clear, so it thins
 * away round the ends), and its shadow. Over glass, `ChromeGlass` draws the
 * colour and rim, and the card keeps the rim's room.
 */
const CARD_STYLE_BY_SCHEME = {
  light: cardStyle('light'),
  dark: cardStyle('dark'),
} as const;
function cardStyle(scheme: 'light' | 'dark'): ViewStyle {
  const rim = CONVERSATION_HEADER_RIM[scheme];
  const shape = { borderRadius: TYPING_BAR_CARD_RADIUS, boxShadow: rim.shadow };
  if (CARD_IS_GLASS) return { ...shape, padding: TYPING_BAR_CARD_BORDER };
  return {
    ...shape,
    backgroundColor: CONVERSATION_CHROME_COLOR[scheme],
    borderWidth: TYPING_BAR_CARD_BORDER,
    borderTopColor: rim.top,
    borderBottomColor: rim.bottom,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  };
}
/** "+" (a tool, larger than mic / Send) on the card's single line, centred on the text as mic / Send is. */
const PLUS_SLOT_STYLE = {
  paddingLeft: TYPING_BAR_PLUS_INSET,
  paddingBottom: TYPING_BAR_FIELD_PADDING_Y - (TYPING_BAR_TOOL_SIZE - TYPING_BAR_LINE_HEIGHT) / 2,
} as const;
const CARD_LAYOUT = LinearTransition.duration(TYPING_BAR_CARD_MORPH_MS).easing(Easing.linear);
const PLUS_IN = FadeIn.duration(TYPING_BAR_TOOLS_SWAP_MS);
const PLUS_OUT = FadeOut.duration(TYPING_BAR_TOOLS_SWAP_MS);
/** The draft's attachments, as tiles inside the field. */
const ATTACHMENTS = <ComposerAttachmentStrip />;

type MessageInputProps = ComponentProps<typeof ConversationInput>;

/**
 * Whether the field keeps its focus while the tray holds the keyboard. Only
 * iOS can bring a kept field's keyboard back; Android lets go of the field and
 * focuses it again when the tray closes.
 */
const TRAY_KEEPS_FIELD_FOCUS = Platform.OS === 'ios';

type PlusTrayControls = {
  tray: PlusTrayState;
  open: () => void;
  handleClosed: () => void;
};

/**
 * The "+" tray. Opening it puts the keyboard away (on iOS keeping the field's
 * focus and caret), so closing the tray can bring the keyboard straight back.
 * The field shows unfocused while the tray is up, on both platforms, and the
 * formatting strip goes, as a blur closes it. Held by the bar row, not the
 * button, since "+" moves between the card's line and its tool row.
 */
function usePlusTray(): PlusTrayControls {
  const { interrupt } = useComposerDictationControls();
  const { setIsMentionOpenState, setIsFormattingVisibleState } = useChatInputActions();
  const [tray, setTray] = useState<PlusTrayState>(PLUS_TRAY_CLOSED);
  // Set at the tap, before the render: a second quick tap must not reopen it
  // and record the keyboard as gone, losing it when the tray closes.
  const trayOpenRef = useRef(false);

  const open = useCallback((): void => {
    if (trayOpenRef.current) return;
    trayOpenRef.current = true;
    interrupt();
    // On iOS the field keeps focus under the tray, which would leave open suggestions behind it.
    setIsMentionOpenState(false);
    setIsFormattingVisibleState(false);
    const keyboardVisible = KeyboardController.isVisible();
    // Not awaited: the tray rises while the keyboard goes.
    if (keyboardVisible) void KeyboardController.dismiss({ keepFocus: TRAY_KEEPS_FIELD_FOCUS });
    setTray(openPlusTray(keyboardVisible));
  }, [interrupt, setIsFormattingVisibleState, setIsMentionOpenState]);
  const handleClosed = useCallback((): void => {
    trayOpenRef.current = false;
    setTray(PLUS_TRAY_CLOSED);
  }, []);

  return { tray, open, handleClosed };
}

/** The "+" tool: a bare glyph like the tool row's, on the card's line or first in its tool row. */
function PlusButton({
  expanded,
  onPress,
}: {
  expanded: boolean;
  onPress: () => void;
}): ReactElement {
  const color = colorOf(useCSSVariable('--color-spaces-muted'));
  return (
    <IconButton
      label='Add to conversation'
      size={TYPING_BAR_TOOL_SIZE}
      hitSlop={TYPING_BAR_TOOL_HIT_SLOP}
      expanded={expanded}
      onPress={onPress}
    >
      <Plus size={TYPING_BAR_ICON_SIZE} color={color} />
    </IconButton>
  );
}

type ComposerFieldProps = {
  disabled: boolean;
  onFocus: ((e: FocusEvent) => void) | undefined;
  onBlur: ((e: BlurEvent) => void) | undefined;
  /** Editing, where the caret goes when the field first takes focus: the end of the text. */
  editCaretEnd: number | null;
};

type ComposerFieldOwnProps = ComposerFieldProps & {
  /** The field reads as unfocused (the "+" tray is up, or it has no focus). */
  isOpen: boolean;
  /** "+", or null while editing: on the card's line it sits before the text, open it leads the tool row. */
  plus: ReactElement | null;
};

/**
 * The focus that opening an edit gives the field. The caret goes to the end:
 * Android puts it back at the start once the field attaches, which also
 * cancels the shared composer's move to the end. On Android, while no keyboard
 * is up yet, it is asked for again once the window has focus back: a thread's
 * hold menu is a modal still holding the window as the field takes focus, so
 * no keyboard shows then. The retry ends when a keyboard shows or the field
 * lets go. The bar mounts afresh for each edit, so this runs once per edit.
 */
function useEditOpenFocus(editCaretEnd: number | null): {
  onFocus: () => void;
  onBlur: () => void;
} {
  const { inputRef } = useChatInputHandlers();
  const handled = useRef(false);
  const keyboardRetry = useRef<(() => void) | null>(null);
  const stopKeyboardRetry = useCallback((): void => {
    keyboardRetry.current?.();
    keyboardRetry.current = null;
  }, []);
  useEffect(() => stopKeyboardRetry, [stopKeyboardRetry]);

  const onFocus = useCallback((): void => {
    if (editCaretEnd === null || handled.current) return;
    handled.current = true;
    inputRef.current?.setSelection(editCaretEnd, editCaretEnd);
    if (Platform.OS !== 'android' || KeyboardController.isVisible()) return;
    const windowBack = AppState.addEventListener('focus', () => {
      stopKeyboardRetry();
      inputRef.current?.focus();
    });
    const shown = KeyboardEvents.addListener('keyboardDidShow', stopKeyboardRetry);
    keyboardRetry.current = (): void => {
      windowBack.remove();
      shown.remove();
    };
  }, [editCaretEnd, inputRef, stopKeyboardRetry]);

  return { onFocus, onBlur: stopKeyboardRetry };
}

/**
 * The field: the classic input restyled through its seams, bare inside the
 * card. Unfocused it is one line with mic / Send at its end; focused its text
 * spans the width, over a tool row that holds "+", the tools, the formatting
 * strip and mic / Send. Re-renders when focus, content, the edit mode or the
 * dictation status changes, since each can move the trailing control or its inset.
 */
function ComposerField({
  disabled,
  onFocus,
  onBlur,
  editCaretEnd,
  isOpen,
  plus,
}: ComposerFieldOwnProps): ReactElement {
  const { onFocus: onEditFocus, onBlur: onEditBlur } = useEditOpenFocus(editCaretEnd);
  const { isEditing, isTwinEditing } = useChatInputConversation();
  const { hasComposerContent } = useChatInputText();
  const { isLinkModalOpen } = useChatInputPanelState();
  const { setIsFormattingVisibleState } = useChatInputActions();
  const status = useComposerDictationStatus();
  const { onNativeText } = useComposerDictationControls();
  const placeholderColor = colorOf(useCSSVariable('--color-spaces-subtle'));

  const action = typingBarAction({
    hasContent: hasComposerContent,
    isEditing: isEditing || isTwinEditing,
    listening: status === 'listening',
  });

  const trailing = useMemo(() => <ComposerTrailing disabled={disabled} />, [disabled]);
  const toolRow = useMemo(
    () => <ComposerToolRow disabled={disabled} leadingTool={plus} />,
    [disabled, plus],
  );

  // The next focus opens on the tools, not on a strip left showing;
  // the link tray only borrows the focus, so the strip waits for its return.
  const handleBlur = useCallback(
    (e: BlurEvent): void => {
      onEditBlur();
      if (!isLinkModalOpen) setIsFormattingVisibleState(false);
      onBlur?.(e);
    },
    [isLinkModalOpen, onBlur, onEditBlur, setIsFormattingVisibleState],
  );

  const handleFocus = useCallback(
    (e: FocusEvent): void => {
      onEditFocus();
      onFocus?.(e);
    },
    [onEditFocus, onFocus],
  );

  const handleChangeText = useCallback(
    (e: NativeSyntheticEvent<OnChangeTextEvent>): void => {
      onNativeText(e.nativeEvent.value);
    },
    [onNativeText],
  );

  return (
    <ChatInput.Input
      onFocus={handleFocus}
      onBlur={handleBlur}
      disabled={disabled}
      surfaceClassName={FIELD_SURFACE_CLASS}
      className={PILL_CLASS}
      shellStyle={isOpen ? CARD_STYLE : plus ? FIELD_AFTER_PLUS_STYLE : FIELD_STYLE}
      fieldMetrics={FIELD_METRICS}
      placeholderColor={placeholderColor}
      hideLeadingAttach
      channelMentionChips
      trailingSlot={isOpen ? null : trailing}
      trailingInset={fieldTrailingInset(action, isOpen)}
      trailingAlign='end'
      footerSlot={isOpen ? toolRow : null}
      attachmentsSlot={ATTACHMENTS}
      onChangeText={handleChangeText}
    />
  );
}

/**
 * The card, under one dictation session "+" and the field can both reach.
 * Unfocused it is one line, "+" then the field; focused it opens, with a linear
 * layout transition, into the text over the tool row, "+" moving to lead it.
 * The mentions card floats above, drawn in its own layer from the row's window
 * rect, so the dock keeps the bar's height.
 */
function ComposerRow(props: ComposerFieldProps): ReactElement {
  return (
    <ComposerDictationProvider>
      <ComposerCard {...props} />
    </ComposerDictationProvider>
  );
}

function ComposerCard({
  disabled,
  onFocus,
  onBlur,
  editCaretEnd,
}: ComposerFieldProps): ReactElement {
  const mentionsAnchor = useBarAnchor();
  const { isEditing } = useChatInputConversation();
  const { isInputFocused: hasFocus } = useChatInputPanelState();
  const { tray, open, handleClosed } = usePlusTray();
  const isDark = useIsDark();
  const isOpen = hasFocus && !tray.open;
  const plus = useMemo(
    () => (isEditing ? null : <PlusButton expanded={tray.open} onPress={open} />),
    [isEditing, open, tray.open],
  );

  return (
    <>
      <ComposerMentions anchor={mentionsAnchor} />
      <View
        ref={mentionsAnchor.ref}
        collapsable={false}
        onLayout={mentionsAnchor.measure}
        className='w-full flex-col gap-2 px-4'
      >
        <ComposerEditStrip />
        {/* The host draws the scheduled pill before its children, so it sits above the card
            and leaves the card's top corner and border clear. */}
        <ComposerScheduleHost
          className={FIELD_HOST_CLASS}
          SchedulePicker={ScheduleTray}
          ScheduledBannerView={ScheduledPill}
        >
          <Animated.View
            layout={CARD_LAYOUT}
            style={CARD_STYLE_BY_SCHEME[isDark ? 'dark' : 'light']}
          >
            {CARD_IS_GLASS ? <ChromeGlass radius={TYPING_BAR_CARD_RADIUS} /> : null}
            <View className='w-full flex-row items-end'>
              {plus && !isOpen ? (
                <Animated.View entering={PLUS_IN} exiting={PLUS_OUT} style={PLUS_SLOT_STYLE}>
                  {plus}
                </Animated.View>
              ) : null}
              <View className='min-w-0 flex-1'>
                <ComposerTwinAssistHost>
                  <ComposerField
                    disabled={disabled}
                    onFocus={onFocus}
                    onBlur={onBlur}
                    editCaretEnd={editCaretEnd}
                    isOpen={isOpen}
                    plus={plus}
                  />
                </ComposerTwinAssistHost>
              </View>
            </View>
          </Animated.View>
        </ComposerScheduleHost>
      </View>
      {tray.open ? <PlusTray heldKeyboard={tray.heldKeyboard} onClosed={handleClosed} /> : null}
    </>
  );
}

/**
 * Figma "Room / Typing bar": a bare "+" and a rounded field with a mic that
 * becomes Send once there is something to send. Drafts, attachments, mentions,
 * schedule, edit, also-send, offline and twin assist are the shared composer,
 * restyled. Attachments and scheduling open from the "+" tray; formatting,
 * emoji, mentions and links from the focused card's tool row.
 */
function MessageInputComponent({
  conversationId,
  threadId,
  onSend,
  disabled = false,
  placeholder,
  editingMessage = null,
  onCancelEdit,
  onFocus,
  onBlur,
  includeBottomSafeArea = true,
}: MessageInputProps): ReactElement {
  const insets = useSafeAreaInsets();
  const isEditing = editingMessage !== null;
  const editSession = useEditComposerSession(editingMessage);
  const editCaretEnd = useMemo(
    () =>
      editingMessage ? getEditComposerInitialContent(editingMessage.content).text.length : null,
    [editingMessage],
  );
  const composerKey = getConversationInputComposerKey(conversationId, threadId, editSession);
  const agentSessionId = threadId?.trim() ? threadId.trim() : undefined;
  const resolvedPlaceholder = typingBarPlaceholder(placeholder, threadId) ?? 'Type a message...';

  return (
    <ChatInput.Root
      key={composerKey}
      conversationId={conversationId}
      onSend={onSend}
      placeholder={isEditing ? EDIT_PLACEHOLDER : resolvedPlaceholder}
      suppressDraftSync={isEditing}
      editingMessage={editingMessage}
      threadId={threadId ?? ''}
      onCancelEdit={onCancelEdit ?? noopCancelEdit}
      paintDraftOnMount
    >
      <View
        className='shrink-0'
        style={{
          paddingBottom: getChatComposerBottomPadding(insets.bottom, includeBottomSafeArea),
          paddingTop: TYPING_BAR_PADDING_TOP,
        }}
      >
        <ChromeFade edge='bottom' />
        <ChatInput.KeyboardLifecycle />

        <ComposerAlsoSendRow />
        <ChatInput.EmojiPicker />
        <LinkTray />
        {agentSessionId ? (
          <AgentProgressIndicator
            sessionId={agentSessionId}
            conversationId={agentSessionId}
            channelId={conversationId}
          />
        ) : null}
        <OfflineComposerBanner isEditing={isEditing} View={ConversationOfflineBanner} />

        <ComposerRow
          disabled={disabled}
          onFocus={onFocus}
          onBlur={onBlur}
          editCaretEnd={editCaretEnd}
        />
      </View>
    </ChatInput.Root>
  );
}

export const MessageInput = memo(MessageInputComponent);
MessageInput.displayName = 'MessageInput';

/**
 * A thread's reply bar: the conversation bar with the thread placeholder ("Reply…"),
 * clear of the home indicator like the conversation's.
 */
export function ThreadMessageInput({
  placeholder: _classicPlaceholder,
  ...props
}: MessageInputProps): ReactElement {
  return <MessageInput {...props} />;
}
