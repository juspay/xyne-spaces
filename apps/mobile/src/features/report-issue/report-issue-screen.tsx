import { useNavigation, useRouter } from 'expo-router';
import { useEffect, useState, type ReactElement } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { STEP_BUTTON_CLEARANCE, StepButton } from '@/src/features/people-picker';
import {
  SETTINGS_CARD_GAP,
  SETTINGS_INPUT_HEIGHT,
  SETTINGS_TEXT_INSET,
  SETTINGS_TITLE_SIZE,
} from '@/src/features/settings/constants';
import {
  SettingsCard,
  SettingsFootnote,
  SettingsIconTile,
  SettingsRow,
  SettingsSectionHeader,
} from '@/src/features/settings/settings-list';
import { SettingsScreen } from '@/src/features/settings/settings-screen';
import { useReportIssue, type ReportAttachment } from '@/src/hooks/useReportIssue';
import { CheckGlyph, CloseGlyph, FileGlyph, FileTextGlyph, ImageGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

const TITLE_MAX_LENGTH = 120;
const DESCRIPTION_MIN_HEIGHT = 132;
const THUMB_SIZE = 64;
const THUMB_RADIUS = 12;
const REMOVE_SIZE = 22;
const DONE_MARK_SIZE = 72;

/** Only the push-transition event this screen listens to. */
type TransitionNavigation = {
  addListener: (
    type: 'transitionEnd',
    listener: (event: { data: { closing: boolean } }) => void,
  ) => () => void;
};

/**
 * Report an issue, drawn like the other redesigned forms: a card with the
 * title and what happened, a card of attachments, and the round button at the
 * bottom right that sends it. Once sent, a short thank-you in its place.
 */
export function ReportIssueScreen(): ReactElement {
  const router = useRouter();
  const navigation = useNavigation<TransitionNavigation>();
  const insets = useSafeAreaInsets();
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const hairline = useCSSVariable(cssVar('fill')) as string;

  const report = useReportIssue();
  const {
    titleInputRef,
    descriptionInputRef,
    title,
    setTitle,
    description,
    setDescription,
    attachments,
    isSubmitting,
    isSubmitted,
    canAddMore,
  } = report;
  const [missingTitle, setMissingTitle] = useState(false);

  // The keyboard comes up once the screen has finished sliding in, not
  // during the slide, where it would fight the transition for frames.
  useEffect(
    () =>
      navigation.addListener('transitionEnd', event => {
        if (!event.data.closing) titleInputRef.current?.focus();
      }),
    [navigation, titleInputRef],
  );

  const send = (): void => {
    if (title.trim().length === 0) {
      void haptics.error();
      setMissingTitle(true);
      titleInputRef.current?.focus();
      return;
    }
    void report.submit();
  };

  if (isSubmitted) {
    return (
      <SettingsScreen title='Report an issue' layout='fixed'>
        <View className='flex-1 items-center justify-center' style={styles.done}>
          <View
            className='items-center justify-center rounded-full bg-spaces-accent-soft'
            style={styles.doneMark}
          >
            <CheckGlyph size={ICON_SIZE.xl} color={accent} />
          </View>
          <Text className='mt-5 text-h2 font-spaces-semibold text-spaces-foreground'>
            Report sent
          </Text>
          <Text className='mt-1.5 text-center text-body font-spaces-normal text-spaces-muted'>
            Thanks for letting us know. We&apos;ll look into it.
          </Text>
          <Pressable
            accessibilityRole='button'
            onPress={() => {
              void haptics.buttonTap();
              report.reset();
              router.back();
            }}
            className='mt-8 items-center justify-center rounded-full bg-spaces-accent px-10 active:opacity-pressed'
            style={styles.doneButton}
          >
            <Text className='text-body font-spaces-semibold text-spaces-accent-foreground'>
              Done
            </Text>
          </Pressable>
        </View>
      </SettingsScreen>
    );
  }

  return (
    <View style={styles.fill}>
      <SettingsScreen
        title='Report an issue'
        contentContainerStyle={{ paddingBottom: insets.bottom + STEP_BUTTON_CLEARANCE }}
      >
        <SettingsCard>
          <View style={styles.titleRow}>
            <TextInput
              ref={titleInputRef}
              value={title}
              onChangeText={next => {
                setTitle(next);
                if (missingTitle && next.trim().length > 0) setMissingTitle(false);
              }}
              onSubmitEditing={() => descriptionInputRef.current?.focus()}
              placeholder='Title'
              placeholderTextColor={muted}
              selectionColor={accent}
              cursorColor={accent}
              maxLength={TITLE_MAX_LENGTH}
              returnKeyType='next'
              submitBehavior='submit'
              accessibilityLabel='Title'
              style={[styles.input, { color: foreground }]}
            />
          </View>
          <View style={[styles.divider, { backgroundColor: hairline }]} />
          <TextInput
            ref={descriptionInputRef}
            value={description}
            onChangeText={setDescription}
            placeholder='What happened, what you expected, and the steps that led there'
            placeholderTextColor={muted}
            selectionColor={accent}
            cursorColor={accent}
            multiline
            textAlignVertical='top'
            accessibilityLabel='What happened'
            style={[styles.input, styles.description, { color: foreground }]}
          />
        </SettingsCard>
        {missingTitle ? (
          <SettingsFootnote tone='error'>
            Add a short title so we know where to look.
          </SettingsFootnote>
        ) : (
          <SettingsFootnote>
            Your platform, app version and the time are added to the report.
          </SettingsFootnote>
        )}

        <SettingsCard>
          <SettingsSectionHeader>Attachments</SettingsSectionHeader>
          {attachments.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.thumbs}
            >
              {attachments.map(attachment => (
                <Thumbnail
                  key={attachment.id}
                  attachment={attachment}
                  onRemove={() => {
                    void haptics.selection();
                    report.removeAttachment(attachment.id);
                  }}
                />
              ))}
            </ScrollView>
          ) : null}
          {canAddMore ? (
            <>
              <SettingsRow
                leading={<SettingsIconTile icon={ImageGlyph} color='blue' />}
                title='Add photos or videos'
                onPress={() => void report.addFromGallery()}
              />
              <SettingsRow
                leading={<SettingsIconTile icon={FileTextGlyph} color='purple' />}
                title='Add a file'
                onPress={() => void report.addFromFiles()}
              />
            </>
          ) : null}
        </SettingsCard>
        <SettingsFootnote>
          {canAddMore
            ? 'A screenshot or a screen recording helps most. Up to 9 files.'
            : 'That is the most a report can carry. Remove one to add another.'}
        </SettingsFootnote>
      </SettingsScreen>

      <StepButton icon='done' accessibilityLabel='Send report' busy={isSubmitting} onPress={send} />
    </View>
  );
}

type ThumbnailProps = { attachment: ReportAttachment; onRemove: () => void };

/** A picture of the attachment, or a file mark, with a button to take it off. */
function Thumbnail({ attachment, onRemove }: ThumbnailProps): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  const background = useCSSVariable(cssVar('background')) as string;
  const isImage = attachment.type.startsWith('image/');

  return (
    <View style={styles.thumb}>
      <View
        className='items-center justify-center overflow-hidden bg-spaces-surface'
        style={styles.thumbFace}
      >
        {isImage ? (
          <Image source={{ uri: attachment.uri }} style={styles.thumbImage} resizeMode='cover' />
        ) : (
          <FileGlyph size={ICON_SIZE.lg} color={muted} />
        )}
      </View>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`Remove ${attachment.name}`}
        hitSlop={8}
        onPress={onRemove}
        className='absolute items-center justify-center rounded-full bg-spaces-foreground active:opacity-pressed'
        style={[styles.remove, { borderColor: background }]}
      >
        <CloseGlyph size={ICON_SIZE.xs} color={background} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  titleRow: {
    height: SETTINGS_INPUT_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: SETTINGS_TEXT_INSET,
  },
  input: {
    fontSize: SETTINGS_TITLE_SIZE,
    // Android pads inputs on every side; the text lines up with the rows' titles without it.
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  description: {
    minHeight: DESCRIPTION_MIN_HEIGHT,
    marginHorizontal: SETTINGS_TEXT_INSET,
    paddingTop: 14,
    paddingBottom: 14,
    lineHeight: 22,
  },
  divider: { height: 1, marginLeft: SETTINGS_TEXT_INSET },
  thumbs: {
    paddingHorizontal: SETTINGS_TEXT_INSET,
    paddingTop: 8,
    paddingBottom: SETTINGS_CARD_GAP,
    gap: 12,
  },
  thumb: { paddingTop: REMOVE_SIZE / 3, paddingRight: REMOVE_SIZE / 3 },
  thumbFace: { width: THUMB_SIZE, height: THUMB_SIZE, borderRadius: THUMB_RADIUS },
  thumbImage: { width: '100%', height: '100%' },
  remove: {
    top: 0,
    right: 0,
    width: REMOVE_SIZE,
    height: REMOVE_SIZE,
    borderWidth: 2,
  },
  done: { paddingHorizontal: 24, paddingBottom: 80 },
  doneMark: { width: DONE_MARK_SIZE, height: DONE_MARK_SIZE },
  doneButton: { height: 48, minWidth: 160 },
});
