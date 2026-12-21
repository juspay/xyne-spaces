import { ChevronLeft } from 'lucide-react-native';
import { type ReactElement, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE } from '@/src/design-system';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

/**
 * The pieces every tray list is built from, so each feature's views read as one
 * family without importing each other's.
 */
export const TRAY_ROW_HEIGHT = 52;

type OptionRowProps = {
  label: string;
  /** A muted second line under the label. */
  description?: string;
  /** Icon slot. Left out for a plain list of choices, which needs no icon column. */
  leading?: ReactNode;
  trailing?: ReactNode;
  highlighted?: boolean;
  /** Accent-coloured label, for the row that creates or destroys rather than chooses. */
  emphasis?: boolean;
  onPress: () => void;
};

/** One tappable line of a tray list. */
export function OptionRow({
  label,
  description,
  leading,
  trailing,
  highlighted = false,
  emphasis = false,
  onPress,
}: OptionRowProps): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityState={{ selected: highlighted }}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className={cn('flex-row items-center rounded-2xl px-3', highlighted && 'bg-spaces-surface')}
      style={{ height: TRAY_ROW_HEIGHT }}
    >
      {leading !== undefined ? (
        <View className='mr-3 w-6 items-center justify-center'>{leading}</View>
      ) : null}
      <View className='flex-1'>
        <Text
          numberOfLines={1}
          className={cn(
            'text-h4 font-spaces-medium',
            emphasis ? 'text-spaces-accent' : 'text-spaces-foreground',
          )}
        >
          {label}
        </Text>
        {description !== undefined ? (
          <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-muted'>
            {description}
          </Text>
        ) : null}
      </View>
      {trailing}
    </Pressable>
  );
}

/** The small muted line that opens a view: "Move #x to", "Native App". */
export function TrayTitle({ children }: { children: string }): ReactElement {
  return (
    <Text numberOfLines={1} className='px-3 pb-2 text-body-sm font-spaces-normal text-spaces-muted'>
      {children}
    </Text>
  );
}

/**
 * Back arrow and the view's title, for the views that sit one level in.
 */
export function BackHeader({ title, onBack }: { title: string; onBack: () => void }): ReactElement {
  const foreground = useCSSVariable('--color-spaces-foreground') as string;

  return (
    <View className='flex-row items-center pb-3'>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel='Back'
        hitSlop={8}
        onPress={() => {
          void haptics.buttonTap();
          onBack();
        }}
        className='h-9 w-9 items-center justify-center rounded-full bg-spaces-surface'
      >
        <ChevronLeft size={ICON_SIZE.md} color={foreground} strokeWidth={2} />
      </Pressable>
      <Text
        numberOfLines={1}
        className='flex-1 pl-3 text-body-sm font-spaces-normal text-spaces-muted'
      >
        {title}
      </Text>
    </View>
  );
}
