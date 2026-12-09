import { useCallback, useEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { CircleX, Search } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import {
  createDebouncedCommitter,
  SEARCH_COMMIT_MAX_WAIT_MS,
  SEARCH_COMMIT_WAIT_MS,
} from '@/src/features/global-search/utils/debounced-commit';
import { cn } from '@/src/utils/cn';

import { MESSAGE_BODY_LINE_HEIGHT } from '../../constants/message-rows';
import { HeaderGlass } from '../conversation-header';
import {
  FIND_ANDROID_FOCUS_DELAY_MS,
  FIND_FIELD_FONT_SIZE,
  FIND_FIELD_GAP,
  FIND_FIELD_HEIGHT,
  FIND_FIELD_ICON_SIZE,
  FIND_FIELD_LETTER_SPACING,
  FIND_FIELD_PADDING_X,
  FIND_HEADER_ICON_SIZE,
  CONVERSATION_HEADER_CAPSULE_PADDING_X,
} from '../../constants/conversation';
import { FIXED_ROW_MAX_FONT_SCALE } from '../../constants/interaction';
import { colorOf } from '../../model/token-color';

type SearchPillProps = {
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  maxLength?: number | undefined;
  inputRef?: RefObject<TextInput | null> | undefined;
  onSubmitEditing?: (() => void) | undefined;
  /** For the pill's place in its parent. */
  className?: string | undefined;
};

/** Find in channel's search pill, which the tool trays' lists share. */
export function SearchPill({
  value,
  onChangeText,
  placeholder,
  maxLength,
  inputRef,
  onSubmitEditing,
  className,
}: SearchPillProps): ReactElement {
  const [foreground, subtle, accent] = useCSSVariable([
    '--color-spaces-foreground',
    '--color-spaces-subtle',
    '--color-spaces-accent',
  ]);
  return (
    <View
      className={cn(
        'flex-row items-center overflow-hidden rounded-full bg-spaces-surface',
        className,
      )}
      style={styles.pill}
    >
      <Search size={FIND_FIELD_ICON_SIZE} color={colorOf(subtle)} />
      <TextInput
        {...(inputRef === undefined ? {} : { ref: inputRef })}
        value={value}
        onChangeText={onChangeText}
        {...(onSubmitEditing === undefined ? {} : { onSubmitEditing })}
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={colorOf(subtle)}
        selectionColor={colorOf(accent)}
        returnKeyType='search'
        autoCorrect={false}
        autoCapitalize='none'
        clearButtonMode='while-editing'
        {...(maxLength === undefined ? {} : { maxLength })}
        // The field is a fixed 36 tall, so the largest text sizes would clip its words.
        maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
        style={[styles.input, { color: colorOf(foreground) }]}
      />
    </View>
  );
}

type FindFieldProps = {
  placeholder: string;
  /** Read once, when the field mounts: the debounce holds on to it. */
  onQueryCommit: (query: string) => void;
};

/**
 * The header's find field, on the title's capsule of glass; the header's back
 * closes it. What is being typed stays here, and reaches the conversation only
 * through the global search's debounce (a quiet period with a ceiling), so a
 * keystroke never re-renders the conversation and its list.
 */
export function FindField({ placeholder, onQueryCommit }: FindFieldProps): ReactElement {
  const [foreground, subtle, accent] = useCSSVariable([
    '--color-spaces-foreground',
    '--color-spaces-subtle',
    '--color-spaces-accent',
  ]);
  const inputRef = useRef<TextInput>(null);
  const [text, setText] = useState('');
  const [committer] = useState(() =>
    createDebouncedCommitter(onQueryCommit, {
      waitMs: SEARCH_COMMIT_WAIT_MS,
      maxWaitMs: SEARCH_COMMIT_MAX_WAIT_MS,
    }),
  );

  useEffect(() => (): void => committer.cancel(), [committer]);
  // Find opens to type into, so the keyboard comes up with the field. Android
  // drops the keyboard of a focus asked for before the window settles, so it
  // waits as global search's field does.
  useEffect(() => {
    if (Platform.OS !== 'android') {
      inputRef.current?.focus();
      return undefined;
    }
    const timer = setTimeout(() => inputRef.current?.focus(), FIND_ANDROID_FOCUS_DELAY_MS);
    return (): void => clearTimeout(timer);
  }, []);
  const handleChangeText = useCallback(
    (next: string): void => {
      setText(next);
      // Cleared: the results go at once rather than after the quiet period.
      if (next.trim().length === 0) {
        committer.cancel();
        onQueryCommit('');
        return;
      }
      committer.push(next);
    },
    [committer, onQueryCommit],
  );

  return (
    <HeaderGlass width='100%' style={styles.capsule}>
      {/* As Telegram's: the glass hint's grey, the clear button the header's white. */}
      <Search size={FIND_HEADER_ICON_SIZE} color={colorOf(subtle)} />
      <TextInput
        ref={inputRef}
        value={text}
        onChangeText={handleChangeText}
        onSubmitEditing={committer.flush}
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={colorOf(subtle)}
        selectionColor={colorOf(accent)}
        returnKeyType='search'
        autoCorrect={false}
        autoCapitalize='none'
        maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
        style={[styles.input, { color: colorOf(foreground) }]}
      />
      {text.length > 0 ? (
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Clear'
          onPress={() => handleChangeText('')}
          hitSlop={10}
          className='active:opacity-60'
        >
          <CircleX size={FIND_HEADER_ICON_SIZE} color={colorOf(foreground)} />
        </Pressable>
      ) : null}
    </HeaderGlass>
  );
}

const styles = StyleSheet.create({
  // On the header's glass, as the title's capsule.
  capsule: {
    justifyContent: 'flex-start',
    paddingHorizontal: CONVERSATION_HEADER_CAPSULE_PADDING_X,
    columnGap: FIND_FIELD_GAP,
  },
  pill: {
    height: FIND_FIELD_HEIGHT,
    paddingHorizontal: FIND_FIELD_PADDING_X,
    columnGap: FIND_FIELD_GAP,
  },
  // Figma Type/Body. A line height on a one-line iOS field shifts the words off
  // centre, so only Android, which needs it to drop its font padding, gets one.
  input: {
    flex: 1,
    height: '100%',
    padding: 0,
    fontSize: FIND_FIELD_FONT_SIZE,
    letterSpacing: FIND_FIELD_LETTER_SPACING,
    ...Platform.select({
      android: {
        includeFontPadding: false,
        lineHeight: MESSAGE_BODY_LINE_HEIGHT,
        textAlignVertical: 'center',
      },
      default: {},
    }),
  },
});
