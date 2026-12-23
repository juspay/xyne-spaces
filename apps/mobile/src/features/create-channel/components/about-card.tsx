import { useValue } from '@legendapp/state/react';
import { X } from 'lucide-react-native';
import { useState, type ReactElement, type Ref } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native';
import Animated, {
  LinearTransition,
  ZoomIn,
  ZoomOut,
  LayoutAnimationConfig,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { DURATION, ICON_SIZE, cssVar, FONTS, TEXT_STYLE } from '@/src/design-system';
import { SettingsCard, SettingsTextField } from '@/src/features/settings/settings-list';
import { SETTINGS_TEXT_INSET } from '@/src/features/settings/constants';
import { haptics } from '@/src/utils/haptics';

import { normalizeTag } from '../model/channel-fields';
import { addTag, createChannelDraft$, removeTag } from '../state/draft-store';

const DESCRIPTION_MAX_LENGTH = 250;
const TAG_MAX_LENGTH = 30;
const TAG_HEIGHT = 28;
/** Typing one of these ends a tag, as Enter does. */
const TAG_SEPARATOR = /[,\s]$/;

const TAG_ENTER = ZoomIn.duration(DURATION.fast);
const TAG_EXIT = ZoomOut.duration(DURATION.fast);
const TAG_LAYOUT = LinearTransition.duration(DURATION.fast);

type AboutCardProps = {
  descriptionRef: Ref<TextInputInstance>;
  description: string;
  onChangeDescription: (description: string) => void;
};

/**
 * What the channel is for: a description, and tags to find it by. Both
 * optional, and together, so the card reads as one thing to skip.
 */
export function AboutCard({
  descriptionRef,
  description,
  onChangeDescription,
}: AboutCardProps): ReactElement {
  return (
    <SettingsCard>
      <SettingsTextField
        ref={descriptionRef}
        value={description}
        onChangeText={onChangeDescription}
        placeholder='Description (optional)'
        maxLength={DESCRIPTION_MAX_LENGTH}
        accessibilityLabel='Description'
      />
      <TagsField />
    </SettingsCard>
  );
}

/**
 * Tags as chips with a field after them. Enter, a comma or a space ends a
 * tag; tapping a tag removes it, and so does backspace in the empty field.
 */
function TagsField(): ReactElement {
  const tags = useValue(createChannelDraft$.tags);
  const [draft, setDraft] = useState('');
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;

  const commit = (raw: string): void => {
    addTag(normalizeTag(raw));
    setDraft('');
  };

  return (
    // Tags animate as they are added and removed, not when the screen opens or
    // closes. The config gets one child, the row: given several, it wraps each
    // in its own config, which remounts the first tag when a second arrives.
    <LayoutAnimationConfig skipEntering skipExiting>
      <View style={styles.tags}>
        {tags.map(tag => (
          <Animated.View key={tag} entering={TAG_ENTER} exiting={TAG_EXIT} layout={TAG_LAYOUT}>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={`Remove tag ${tag}`}
              onPress={() => {
                void haptics.selection();
                removeTag(tag);
              }}
              className='flex-row items-center rounded-full bg-spaces-surface'
              style={styles.tag}
            >
              <Text className='text-body-xs font-spaces-normal text-spaces-foreground'>{tag}</Text>
              <X size={ICON_SIZE.xs} color={muted} strokeWidth={2.4} />
            </Pressable>
          </Animated.View>
        ))}
        <TextInput
          value={draft}
          onChangeText={text => {
            if (TAG_SEPARATOR.test(text)) commit(text.slice(0, -1));
            else setDraft(text);
          }}
          onSubmitEditing={() => commit(draft)}
          onKeyPress={event => {
            const last = tags[tags.length - 1];
            if (event.nativeEvent.key === 'Backspace' && draft.length === 0 && last !== undefined) {
              void haptics.selection();
              removeTag(last);
            }
          }}
          placeholder={tags.length === 0 ? 'Tags (optional)' : 'Add a tag'}
          placeholderTextColor={muted}
          selectionColor={accent}
          cursorColor={accent}
          maxLength={TAG_MAX_LENGTH}
          autoCapitalize='none'
          autoCorrect={false}
          returnKeyType='done'
          submitBehavior='submit'
          accessibilityLabel='Add a tag'
          style={[styles.tagInput, { color: foreground }]}
        />
      </View>
    </LayoutAnimationConfig>
  );
}

const styles = StyleSheet.create({
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: SETTINGS_TEXT_INSET,
    paddingTop: 4,
    paddingBottom: 14,
  },
  tag: {
    height: TAG_HEIGHT,
    paddingHorizontal: 10,
    gap: 6,
  },
  tagInput: {
    flexGrow: 1,
    minWidth: 120,
    height: TAG_HEIGHT,
    ...TEXT_STYLE.body,
    fontFamily: FONTS.normal,
    paddingVertical: 0,
  },
});
