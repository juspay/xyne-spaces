import { ChevronRight, type LucideIcon } from 'lucide-react-native';
import { type ReactElement, type ReactNode, type Ref } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type AccessibilityRole,
  type AccessibilityState,
  type TextInputProps,
  type TextInputInstance,
} from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE } from '@/src/design-system';
import { cn } from '@/src/utils/cn';

import {
  TRAY_NOTE_PADDING_X,
  TRAY_ROW_GAP,
  TRAY_ROW_MIN_HEIGHT,
  TRAY_ROW_PADDING_X,
  TRAY_ROW_PADDING_Y,
  TRAY_ROW_WORDS_GAP,
  TRAY_TEXT_FIELD_MAX_HEIGHT,
} from '../../constants/trays';
import { colorOf } from '../../model/token-color';
import type { TrayRow } from '../../model/tray-row';

type TrayRowButtonProps<Id extends string> = (
  { icon: LucideIcon; leading?: never } | { icon?: never; leading: ReactNode }
) & {
  row: TrayRow<Id>;
  /** The chevron by default. */
  trailing?: ReactNode;
  /** A button by default. */
  accessibilityRole?: AccessibilityRole;
  /** Joined to the row's disabled state. */
  accessibilityState?: AccessibilityState;
  onPress: (id: Id) => void;
};

/**
 * Figma "Plus tray" row: an icon (or a face), the title over an optional
 * subtitle, and a chevron. A disabled row keeps its place, its words in Text/Lowest.
 */
export function TrayRowButton<Id extends string>({
  row,
  icon,
  leading,
  trailing,
  accessibilityRole = 'button',
  accessibilityState,
  onPress,
}: TrayRowButtonProps<Id>): ReactElement {
  // Text/Default for the icon; Text/Lowest for the chevron and a disabled row's icon.
  const [foregroundToken, subtleToken] = useCSSVariable([
    '--color-spaces-foreground',
    '--color-spaces-subtle',
  ]);
  const lowestColor = colorOf(subtleToken);
  const Icon = icon;
  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      // The subtitle is the row's state ("You're offline", a time), so it is read with the title.
      accessibilityLabel={row.subtitle === null ? row.title : `${row.title}, ${row.subtitle}`}
      accessibilityState={{ disabled: row.disabled, ...accessibilityState }}
      disabled={row.disabled}
      onPress={() => onPress(row.id)}
      className='flex-row items-center active:opacity-pressed'
      style={styles.row}
    >
      {Icon ? (
        <Icon size={ICON_SIZE.md} color={row.disabled ? lowestColor : colorOf(foregroundToken)} />
      ) : (
        leading
      )}
      <View className='min-w-0 flex-1' style={styles.words}>
        <Text
          numberOfLines={1}
          className={cn(
            'text-h4 font-spaces-medium',
            row.disabled ? 'text-spaces-subtle' : 'text-spaces-foreground',
          )}
        >
          {row.title}
        </Text>
        {row.subtitle === null ? null : (
          <Text
            numberOfLines={1}
            className={cn(
              'text-body-sm font-spaces-normal',
              row.disabled ? 'text-spaces-subtle' : 'text-spaces-muted',
            )}
          >
            {row.subtitle}
          </Text>
        )}
      </View>
      {trailing ?? <ChevronRight size={ICON_SIZE.sm} color={lowestColor} />}
    </Pressable>
  );
}

/** A line of the tray's own words (counts, empty notes), off the cards. */
export function TrayNote({ children }: { children: ReactNode }): ReactElement {
  return (
    <Text className='text-body-sm font-spaces-normal text-spaces-muted' style={styles.note}>
      {children}
    </Text>
  );
}

type TrayTextFieldProps = Omit<TextInputProps, 'style' | 'accessibilityLabel'> & {
  /** What screen readers call the field. */
  label: string;
  inputRef?: Ref<TextInputInstance> | undefined;
};

/** A text field as a row of a tray's section card, a row's padding around its words. */
export function TrayTextField({ label, inputRef, ...props }: TrayTextFieldProps): ReactElement {
  const [foreground, subtle, accent] = useCSSVariable([
    '--color-spaces-foreground',
    '--color-spaces-subtle',
    '--color-spaces-accent',
  ]);
  return (
    <TextInput
      {...props}
      {...(inputRef === undefined ? {} : { ref: inputRef })}
      accessibilityLabel={label}
      placeholderTextColor={colorOf(subtle)}
      selectionColor={colorOf(accent)}
      className='text-body font-spaces-normal'
      style={[styles.field, { color: colorOf(foreground) }]}
    />
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: TRAY_NOTE_PADDING_X },
  field: {
    minHeight: TRAY_ROW_MIN_HEIGHT,
    maxHeight: TRAY_TEXT_FIELD_MAX_HEIGHT,
    paddingHorizontal: TRAY_ROW_PADDING_X,
    paddingVertical: TRAY_ROW_PADDING_Y,
    textAlignVertical: 'center',
    ...Platform.select({ android: { includeFontPadding: false }, default: {} }),
  },
  row: {
    minHeight: TRAY_ROW_MIN_HEIGHT,
    paddingHorizontal: TRAY_ROW_PADDING_X,
    paddingVertical: TRAY_ROW_PADDING_Y,
    columnGap: TRAY_ROW_GAP,
  },
  words: { rowGap: TRAY_ROW_WORDS_GAP },
});
