import { useValue } from '@legendapp/state/react';
import type { ReactElement } from 'react';
import { StyleSheet, TextInput } from 'react-native';
import { MAX_MESSAGE_CONTENT_LENGTH } from '@xyne/shared';
import { useCSSVariable } from 'uniwind';

import { cssVar, FONTS, TEXT_STYLE } from '@/src/design-system';
import { SETTINGS_TEXT_INSET } from '@/src/features/settings/constants';
import { SettingsCard } from '@/src/features/settings/settings-list';

import { groupMessage$ } from '../state/group-draft';

const MIN_HEIGHT = 52;
/** About five lines; past that the field scrolls. */
const MAX_HEIGHT = 132;

/**
 * The first message, if any, sent as the group is made. A plain field for
 * now, until the new composer can take its place.
 */
export function MessageCard(): ReactElement {
  const message = useValue(groupMessage$);
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;

  return (
    <SettingsCard>
      <TextInput
        value={message}
        onChangeText={next => groupMessage$.set(next)}
        placeholder='Write a message (optional)'
        placeholderTextColor={muted}
        selectionColor={accent}
        cursorColor={accent}
        multiline
        // The server's own limit on a message, so it is never refused for length.
        maxLength={MAX_MESSAGE_CONTENT_LENGTH}
        textAlignVertical='top'
        accessibilityLabel='First message, optional'
        style={[styles.input, { color: foreground }]}
      />
    </SettingsCard>
  );
}

const styles = StyleSheet.create({
  input: {
    minHeight: MIN_HEIGHT,
    maxHeight: MAX_HEIGHT,
    paddingHorizontal: SETTINGS_TEXT_INSET,
    paddingTop: 15,
    paddingBottom: 15,
    ...TEXT_STYLE.body,
    fontFamily: FONTS.normal,
  },
});
