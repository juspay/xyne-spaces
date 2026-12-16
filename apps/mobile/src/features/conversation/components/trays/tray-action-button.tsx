import { memo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { cn } from '@/src/utils/cn';

import { TRAY_ACTION_BUTTON_HEIGHT } from '../../constants/composer';
import { FIXED_ROW_MAX_FONT_SCALE } from '../../constants/interaction';

type TrayActionButtonProps = {
  label: string;
  /** `primary`: the accent pill that commits; `quiet`: a muted text button beside it. */
  tone: 'primary' | 'quiet';
  onPress: () => void;
  disabled?: boolean;
};

/** A full-width, 48 tall button at the foot of a tray step. */
export const TrayActionButton = memo(function TrayActionButton({
  label,
  tone,
  onPress,
  disabled = false,
}: TrayActionButtonProps): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={cn(
        'items-center justify-center rounded-full active:opacity-pressed',
        tone === 'primary' ? 'bg-spaces-accent' : '',
        disabled ? 'opacity-disabled' : '',
      )}
      style={styles.button}
    >
      <Text
        className={cn(
          'text-body font-spaces-normal',
          tone === 'primary'
            ? 'font-spaces-medium text-spaces-accent-foreground'
            : 'text-spaces-muted',
        )}
        maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
      >
        {label}
      </Text>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  button: { height: TRAY_ACTION_BUTTON_HEIGHT },
});
