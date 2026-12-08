import type { ComponentType, ReactElement, ReactNode, Ref } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type TextInputProps,
  type TextInputInstance,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useCSSVariable } from 'uniwind';

import { cssVar, tileGlyph, tileGradient, type TileGradient } from '@/src/design-system';
import { haptics } from '@/src/utils/haptics';

import {
  SETTINGS_FOOTNOTE_SIZE,
  SETTINGS_FOOTNOTE_TOP,
  SETTINGS_INPUT_HEIGHT,
  SETTINGS_SECTION_HEADER_HEIGHT,
  SETTINGS_SECTION_HEADER_SIZE,
  SETTINGS_SECTION_HEADER_TOP,
  SETTINGS_TEXT_INSET,
  SETTINGS_CARD_GAP,
  SETTINGS_CARD_RADIUS,
  SETTINGS_ROW_END_INSET,
  SETTINGS_ROW_HEIGHT,
  SETTINGS_ROW_HEIGHT_SINGLE,
  SETTINGS_ROW_INSET,
  SETTINGS_SUBTITLE_GAP,
  SETTINGS_SUBTITLE_SIZE,
  SETTINGS_TILE_GLYPH,
  SETTINGS_TILE_RADIUS,
  SETTINGS_TILE_SIZE,
  SETTINGS_TITLE_SIZE,
} from './constants';

/** A group of rows on a rounded card. Rows sit flush with its edges, with no dividers between them. */
export function SettingsCard({ children }: { children: ReactNode }): ReactElement {
  const surface = useCSSVariable(cssVar('background')) as string;
  return <View style={[styles.card, { backgroundColor: surface }]}>{children}</View>;
}

type SettingsIconTileProps = {
  /** A lucide icon, or one of the app's own glyphs (which keep their own line width). */
  icon: ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
  color: TileGradient;
};

/** A row's icon: a white glyph on a small rounded tile of one hue, lighter at the top. */
export function SettingsIconTile(props: SettingsIconTileProps): ReactElement {
  const { icon: Icon, color } = props;
  const [top, bottom] = tileGradient[color];
  return (
    <LinearGradient colors={[top, bottom]} style={styles.tile}>
      <Icon size={SETTINGS_TILE_GLYPH} color={tileGlyph} strokeWidth={2.2} />
    </LinearGradient>
  );
}

type SettingsRowProps = {
  title: string;
  subtitle?: string | undefined;
  /** The row's tile, or anything else 28dp wide in its place. */
  leading: ReactNode;
  /** At the row's end: a switch, a button. Rows open a screen without a chevron. */
  trailing?: ReactNode;
  /** Leave it out for a row that only shows something. */
  onPress?: (() => void) | undefined;
  /** In place of the title and subtitle: an input, while the row is being edited. */
  content?: ReactNode;
  destructive?: boolean;
  accessibilityLabel?: string;
  /**
   * Set on a row that is one option of several, with a radio mark as its
   * `trailing`: it is then read out as a radio, checked or not.
   */
  checked?: boolean | undefined;
};

/** A row of a `SettingsCard`: tile, title, and an optional subtitle under it. */
export function SettingsRow(props: SettingsRowProps): ReactElement {
  const {
    title,
    subtitle,
    leading,
    trailing,
    onPress,
    content,
    destructive = false,
    checked,
  } = props;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const highlight = useCSSVariable(cssVar('fill')) as string;

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      onPressIn={(): void => {
        void haptics.buttonTap();
      }}
      accessibilityRole={checked !== undefined ? 'radio' : onPress ? 'button' : 'text'}
      {...(checked !== undefined ? { accessibilityState: { checked } } : {})}
      accessibilityLabel={props.accessibilityLabel ?? (subtitle ? `${title}, ${subtitle}` : title)}
      style={({ pressed }) => [
        styles.row,
        { height: subtitle ? SETTINGS_ROW_HEIGHT : SETTINGS_ROW_HEIGHT_SINGLE },
        pressed ? { backgroundColor: highlight } : null,
      ]}
    >
      <View style={styles.leading}>{leading}</View>
      {content ? (
        <View style={styles.text}>{content}</View>
      ) : (
        <View style={styles.text}>
          <Text
            numberOfLines={1}
            style={[styles.title, { color: destructive ? accent : foreground }]}
          >
            {title}
          </Text>
          {subtitle ? (
            <Text numberOfLines={1} style={[styles.subtitle, { color: muted }]}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      )}
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </Pressable>
  );
}

/** A card's heading, inside the card above its rows, in the accent colour. */
export function SettingsSectionHeader({ children }: { children: string }): ReactElement {
  const accent = useCSSVariable(cssVar('accent')) as string;
  return (
    <Text accessibilityRole='header' style={[styles.sectionHeader, { color: accent }]}>
      {children}
    </Text>
  );
}

/** A note under a card: what its rows mean, or who sees them. */
export function SettingsFootnote({
  children,
  tone = 'muted',
}: {
  children: ReactNode;
  tone?: 'muted' | 'error';
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  return (
    <Text style={[styles.footnote, { color: tone === 'error' ? accent : muted }]}>{children}</Text>
  );
}

type SettingsInputProps = Pick<
  TextInputProps,
  | 'value'
  | 'onChangeText'
  | 'onBlur'
  | 'onFocus'
  | 'onSubmitEditing'
  | 'placeholder'
  | 'maxLength'
  | 'autoCapitalize'
> & {
  keyboardType?: KeyboardTypeOptions;
  ref?: Ref<TextInputInstance>;
  /** At the field's end, such as how many characters are left. */
  trailing?: ReactNode;
  accessibilityLabel: string;
};

/** A text field the width of its card, set in like the card's text. */
export function SettingsTextField(props: SettingsInputProps): ReactElement {
  const { trailing, ...input } = props;
  return (
    <View style={styles.inputRow}>
      <SettingsRowInput {...input} />
      {trailing}
    </View>
  );
}

/** A text field in a row's text slot, for editing the row in place. */
export function SettingsRowInput(props: Omit<SettingsInputProps, 'trailing'>): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  return (
    <TextInput
      {...props}
      placeholderTextColor={muted}
      selectionColor={accent}
      cursorColor={accent}
      returnKeyType='done'
      style={[styles.input, { color: foreground }]}
    />
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: SETTINGS_CARD_RADIUS,
    borderCurve: 'continuous',
    overflow: 'hidden',
    marginBottom: SETTINGS_CARD_GAP,
  },
  tile: {
    width: SETTINGS_TILE_SIZE,
    height: SETTINGS_TILE_SIZE,
    borderRadius: SETTINGS_TILE_RADIUS,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: SETTINGS_ROW_INSET,
  },
  leading: {
    width: SETTINGS_TILE_SIZE,
    height: SETTINGS_TILE_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
    minWidth: 0,
    marginLeft: SETTINGS_ROW_INSET,
    marginRight: SETTINGS_ROW_END_INSET,
  },
  title: {
    fontSize: SETTINGS_TITLE_SIZE,
  },
  subtitle: {
    marginTop: SETTINGS_SUBTITLE_GAP,
    fontSize: SETTINGS_SUBTITLE_SIZE,
  },
  trailing: {
    marginRight: SETTINGS_ROW_END_INSET,
  },
  sectionHeader: {
    height: SETTINGS_SECTION_HEADER_HEIGHT,
    paddingTop: SETTINGS_SECTION_HEADER_TOP,
    paddingHorizontal: SETTINGS_TEXT_INSET,
    fontSize: SETTINGS_SECTION_HEADER_SIZE,
    fontWeight: '600',
  },
  footnote: {
    marginTop: SETTINGS_FOOTNOTE_TOP - SETTINGS_CARD_GAP,
    marginBottom: SETTINGS_CARD_GAP + 4,
    paddingHorizontal: SETTINGS_TEXT_INSET,
    fontSize: SETTINGS_FOOTNOTE_SIZE,
  },
  inputRow: {
    height: SETTINGS_INPUT_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SETTINGS_TEXT_INSET,
    gap: 12,
  },
  input: {
    flex: 1,
    minWidth: 0,
    fontSize: SETTINGS_TITLE_SIZE,
    // Android pads inputs on every side; the text lines up with the rows' titles without it.
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
});
