import type { ComponentType, ReactElement } from 'react';
import { Pressable, Text } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import type { GlyphProps } from '@/src/ui/icons';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

/**
 * One of a call's actions, as a tile in a row of them: its icon over its
 * name, on a card, or on the accent for the main one.
 */
export function ActionTile(props: {
  icon: ComponentType<GlyphProps>;
  label: string;
  primary?: boolean;
  onPress: () => void;
}): ReactElement {
  const { icon: Icon, label, primary = false, onPress } = props;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const onAccent = useCSSVariable(cssVar('accent-foreground')) as string;
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className={cn(
        'h-16 flex-1 items-center justify-center gap-1 rounded-2xl active:opacity-pressed',
        primary ? 'bg-spaces-accent' : 'bg-spaces-background dark:bg-spaces-surface',
      )}
    >
      <Icon size={ICON_SIZE.md} color={primary ? onAccent : foreground} />
      <Text
        className={cn(
          'text-body-xs',
          primary
            ? 'font-spaces-semibold text-spaces-accent-foreground'
            : 'font-spaces-medium text-spaces-foreground',
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}
