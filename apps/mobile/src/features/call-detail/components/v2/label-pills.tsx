import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { CheckGlyph, CloseGlyph } from '@/src/ui/icons';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

/** A label on the call; with `onRemove`, a cross to take it off. */
export function LabelPill({
  name,
  onRemove,
}: {
  name: string;
  onRemove?: () => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <View
      className={cn(
        'h-7 flex-row items-center rounded-full bg-spaces-fill pl-2.5',
        onRemove ? 'pr-0.5' : 'pr-2.5',
      )}
    >
      <Text numberOfLines={1} className='text-body-xs font-spaces-medium text-spaces-foreground'>
        {name}
      </Text>
      {onRemove ? (
        <Pressable
          accessibilityRole='button'
          accessibilityLabel={`Remove the label ${name}`}
          hitSlop={6}
          onPress={() => {
            void haptics.selection();
            onRemove();
          }}
          className='size-6 items-center justify-center rounded-full active:opacity-pressed'
        >
          <CloseGlyph size={ICON_SIZE.xs} color={muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** A label AI suggests: dashed, with a tick to keep it and a cross to dismiss it. */
export function SuggestedLabelPill({
  name,
  onKeep,
  onDismiss,
}: {
  name: string;
  onKeep: () => void;
  onDismiss: () => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accentSoftForeground = useCSSVariable(cssVar('accent-soft-foreground')) as string;
  return (
    <View
      accessibilityLabel={`Suggested label ${name}`}
      className='h-7 flex-row items-center rounded-full border border-dashed border-spaces-border pl-2.5 pr-0.5'
    >
      <Text numberOfLines={1} className='text-body-xs font-spaces-medium text-spaces-muted'>
        {name}
      </Text>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`Add the suggested label ${name}`}
        hitSlop={6}
        onPress={() => {
          void haptics.selection();
          onKeep();
        }}
        className='size-6 items-center justify-center rounded-full active:opacity-pressed'
      >
        <CheckGlyph size={ICON_SIZE.xs} color={accentSoftForeground} />
      </Pressable>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`Dismiss the suggested label ${name}`}
        hitSlop={6}
        onPress={() => {
          void haptics.selection();
          onDismiss();
        }}
        className='size-6 items-center justify-center rounded-full active:opacity-pressed'
      >
        <CloseGlyph size={ICON_SIZE.xs} color={muted} />
      </Pressable>
    </View>
  );
}
