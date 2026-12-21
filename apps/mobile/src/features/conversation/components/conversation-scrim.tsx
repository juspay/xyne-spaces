import { type ReactElement } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { OPACITY, cssVar } from '@/src/design-system';
import { withAlpha } from '@/src/utils/color';

type ConversationScrimProps = {
  /** What a tap does, for screen readers ("Close"). */
  label: string;
  onPress: () => void;
};

/** The backdrop, at scrim strength, under a tray or the bubble list; tapping it closes them. */
export function ConversationScrim({ label, onPress }: ConversationScrimProps): ReactElement {
  const backdrop = useCSSVariable(cssVar('backdrop')) as string | undefined;
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(backdrop, OPACITY.scrim) }]}
      onPress={onPress}
    />
  );
}
