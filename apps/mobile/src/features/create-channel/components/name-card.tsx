import { Check } from 'lucide-react-native';
import { type ReactElement, type Ref } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import Animated from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar, FONTS, TEXT_STYLE, tileGradient } from '@/src/design-system';
import { SettingsCard } from '@/src/features/settings/settings-list';
import { HashIcon } from '@/src/ui/icons';

import type { HandleStatus } from '../hooks/use-handle-check';
import type { ShakeAnimatedStyle } from '../hooks/use-shake';
import { CHANNEL_NAME_MIN_LENGTH } from '../model/channel-fields';

const TILE_SIZE = 56;
/** The server's cap on the handle; the name may run a little longer before it is cut. */
const NAME_MAX_LENGTH = 100;
const AVAILABLE_COLOR = tileGradient.green[1];

type NameCardProps = {
  inputRef: Ref<TextInputInstance>;
  name: string;
  onChangeName: (name: string) => void;
  onSubmit: () => void;
  handle: string;
  status: HandleStatus;
  shakeAnimatedStyle: ShakeAnimatedStyle;
};

/**
 * The channel's name, typed freely, with the handle it becomes shown under it
 * as you type — `#design-review` — and whether that handle is free.
 */
export function NameCard({
  inputRef,
  name,
  onChangeName,
  onSubmit,
  handle,
  status,
  shakeAnimatedStyle,
}: NameCardProps): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const onAccent = useCSSVariable(cssVar('accent-foreground')) as string;

  return (
    <SettingsCard>
      <View style={styles.row}>
        <View style={[styles.tile, { backgroundColor: accent }]}>
          <HashIcon size={ICON_SIZE.xl} color={onAccent} strokeWidth={2.2} />
        </View>
        <Animated.View style={[styles.field, shakeAnimatedStyle]}>
          <TextInput
            ref={inputRef}
            value={name}
            onChangeText={onChangeName}
            onSubmitEditing={onSubmit}
            placeholder='Channel name'
            placeholderTextColor={muted}
            selectionColor={accent}
            cursorColor={accent}
            maxLength={NAME_MAX_LENGTH}
            autoCorrect={false}
            returnKeyType='next'
            submitBehavior='submit'
            accessibilityLabel='Channel name'
            style={[styles.input, { color: foreground }]}
          />
          <HandleLine name={name} handle={handle} status={status} />
        </Animated.View>
      </View>
    </SettingsCard>
  );
}

function HandleLine({
  name,
  handle,
  status,
}: {
  name: string;
  handle: string;
  status: HandleStatus;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;

  const note = handleNote(name, handle, status);

  return (
    <View style={styles.handleLine} accessibilityLiveRegion='polite'>
      <Text numberOfLines={1} style={[styles.handle, { color: muted }]}>
        {`#${handle.length > 0 ? handle : 'channel-name'}`}
      </Text>
      {status === 'checking' ? <ActivityIndicator size='small' color={muted} /> : null}
      {status === 'available' ? (
        <Check size={ICON_SIZE.sm} color={AVAILABLE_COLOR} strokeWidth={2.6} />
      ) : null}
      {note !== null ? (
        <Text
          numberOfLines={1}
          style={[styles.note, { color: note.tone === 'error' ? accent : muted }]}
        >
          {note.text}
        </Text>
      ) : null}
    </View>
  );
}

type HandleNote = { text: string; tone: 'muted' | 'error' };

function handleNote(name: string, handle: string, status: HandleStatus): HandleNote | null {
  if (status === 'taken') return { text: 'Already taken', tone: 'error' };
  if (name.trim().length === 0) return null;
  if (handle.length === 0) return { text: 'Use letters or numbers', tone: 'error' };
  if (handle.length < CHANNEL_NAME_MIN_LENGTH) return { text: 'Too short', tone: 'muted' };
  return null;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    gap: 14,
  },
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: TILE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  field: {
    flex: 1,
    minWidth: 0,
  },
  input: {
    ...TEXT_STYLE.h3,
    fontFamily: FONTS.normal,
    paddingVertical: 4,
  },
  handleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
    minHeight: 18,
  },
  handle: {
    flexShrink: 1,
    ...TEXT_STYLE['body-xs'],
    fontFamily: FONTS.normal,
  },
  note: {
    ...TEXT_STYLE['body-xs'],
    fontFamily: FONTS.normal,
  },
});
