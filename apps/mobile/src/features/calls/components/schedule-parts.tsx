import { useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, Minus, Plus, X } from 'lucide-react-native';
import type { ReactElement, ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { STEP_BUTTON_CLEARANCE } from '@/src/features/people-picker';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';
import { Radio } from '@/src/ui/radio';
import { Switch } from '@/src/ui/switch';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { useCallsSurface } from '../hooks/use-calls-surface';

/**
 * A screen of the Schedule flow: its cards scroll under New channel's header,
 * a round back button and the title centred. `footer` sits over the content,
 * for the flow's round step button.
 */
export function SchedulePage({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isDark, page } = useCallsSurface();
  const pageColor = useCSSVariable(
    cssVar(isDark ? 'background' : 'background-secondary'),
  ) as string;
  const glass = useGlassColors();
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll } = useGlassHeaderReveal(0);

  return (
    <View className={cn('flex-1', page)}>
      {/* The header blurs the content, so the content sits in a target and the header outside it. */}
      <BlurTarget style={{ flex: 1 }}>
        <Animated.ScrollView
          onScroll={onScroll}
          keyboardShouldPersistTaps='handled'
          keyboardDismissMode='on-drag'
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingTop: headerHeight + 8,
            paddingBottom: insets.bottom + (footer ? STEP_BUTTON_CLEARANCE : 28),
          }}
        >
          {children}
        </Animated.ScrollView>
      </BlurTarget>

      <GlassHeader reveal={reveal} backgroundColor={pageColor}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeft size={24} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title alwaysVisible>{title}</GlassHeader.Title>
      </GlassHeader>

      {footer}
    </View>
  );
}

export function Card({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactElement {
  const { card } = useCallsSurface();
  return (
    <View className={cn('mx-4 overflow-hidden rounded-2xl', card, className)}>{children}</View>
  );
}

export function SectionLabel({
  children,
  trailing,
}: {
  children: string;
  trailing?: number | undefined;
}): ReactElement {
  return (
    <View className='flex-row items-center px-8 pb-2 pt-[18px]'>
      <Text
        accessibilityRole='header'
        className='flex-1 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'
      >
        {children}
      </Text>
      {trailing !== undefined ? (
        <Text className='text-body-xs font-spaces-semibold text-spaces-muted'>{trailing}</Text>
      ) : null}
    </View>
  );
}

/** A note under a card. */
export function Footnote({
  children,
  tone = 'muted',
}: {
  children: ReactNode;
  tone?: 'muted' | 'danger';
}): ReactElement {
  return (
    <Text
      className={cn(
        'px-8 pt-2 text-body-xs font-spaces-normal',
        tone === 'danger' ? 'text-spaces-danger' : 'text-spaces-muted',
      )}
    >
      {children}
    </Text>
  );
}

export function InviteeRow({
  leading,
  name,
  detail,
  onRemove,
}: {
  leading: ReactNode;
  name: string;
  detail?: string | undefined;
  onRemove: () => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <View className='min-h-[56px] flex-row items-center gap-3 border-b border-spaces-separator pl-4'>
      {leading}
      <View className='flex-1'>
        <Text numberOfLines={1} className='text-body font-spaces-medium text-spaces-foreground'>
          {name}
        </Text>
        {detail ? (
          <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-muted'>
            {detail}
          </Text>
        ) : null}
      </View>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`Remove ${name}`}
        onPress={() => {
          void haptics.selection();
          onRemove();
        }}
        className='h-11 w-11 items-center justify-center active:opacity-pressed'
      >
        <X size={ICON_SIZE.md} color={muted} strokeWidth={2} />
      </Pressable>
    </View>
  );
}

export function ToggleRow({
  label,
  detail,
  value,
  onValueChange,
  divided = false,
}: {
  label: string;
  detail: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  divided?: boolean;
}): ReactElement {
  const { isDark } = useCallsSurface();
  return (
    <View
      className={cn(
        'min-h-[60px] flex-row items-center gap-3 px-4 py-2',
        divided ? 'border-t border-spaces-separator' : null,
      )}
    >
      <View className='flex-1 gap-0.5'>
        <Text className='text-body font-spaces-normal text-spaces-foreground'>{label}</Text>
        <Text className='text-body-xs font-spaces-normal text-spaces-muted'>{detail}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        accessibilityLabel={label}
        // A dark card is the surface colour, which the default off track would vanish into.
        offTrack={isDark ? 'outline' : 'surface'}
      />
    </View>
  );
}

/** A row that opens a screen: its name, and what it's set to. */
export function NavRow({
  label,
  value,
  placeholder = false,
  onPress,
  divided = true,
}: {
  label: string;
  value: string;
  /** The value is a prompt, not a setting. */
  placeholder?: boolean;
  onPress: () => void;
  divided?: boolean;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={`${label}, ${value}`}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className={cn(
        'min-h-[52px] flex-row items-center gap-3 pl-4 pr-3 active:bg-spaces-fill',
        divided ? 'border-t border-spaces-separator' : null,
      )}
    >
      <Text className='text-body font-spaces-normal text-spaces-foreground'>{label}</Text>
      <Text
        numberOfLines={2}
        className={cn(
          'flex-1 py-2 text-right text-body font-spaces-normal',
          placeholder ? 'text-spaces-link' : 'text-spaces-muted',
        )}
      >
        {value}
      </Text>
      <ChevronRight size={ICON_SIZE.md} color={muted} strokeWidth={2} />
    </Pressable>
  );
}

/** One choice of several, with a radio at its end. */
export function OptionRow({
  label,
  detail,
  checked,
  onPress,
  trailing,
  divided = true,
}: {
  label: string;
  detail?: string | undefined;
  checked: boolean;
  onPress: () => void;
  /** In place of the radio: a chevron for a choice that opens a screen. */
  trailing?: ReactNode;
  divided?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='radio'
      accessibilityState={{ checked }}
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      onPress={() => {
        void haptics.selection();
        onPress();
      }}
      className={cn(
        'min-h-[52px] flex-row items-center gap-3 px-4 py-2 active:bg-spaces-fill',
        divided ? 'border-t border-spaces-separator' : null,
      )}
    >
      <View className='flex-1 gap-0.5'>
        <Text className='text-body font-spaces-normal text-spaces-foreground'>{label}</Text>
        {detail ? (
          <Text className='text-body-xs font-spaces-normal text-spaces-muted'>{detail}</Text>
        ) : null}
      </View>
      {trailing ?? <Radio checked={checked} />}
    </Pressable>
  );
}

/** A small number with − and + either side. */
export function Stepper({
  value,
  min,
  max,
  onChange,
  accessibilityLabel,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  accessibilityLabel: string;
}): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const step = (by: number): void => {
    const next = Math.min(max, Math.max(min, value + by));
    if (next === value) return;
    void haptics.selection();
    onChange(next);
  };
  return (
    <View
      accessible
      accessibilityRole='adjustable'
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min, max, now: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={event => step(event.nativeEvent.actionName === 'increment' ? 1 : -1)}
      className='h-9 flex-row items-center rounded-full bg-spaces-fill'
    >
      <Pressable
        onPress={() => step(-1)}
        disabled={value <= min}
        hitSlop={6}
        className='h-9 w-9 items-center justify-center active:opacity-pressed'
      >
        <Minus size={ICON_SIZE.sm} color={value <= min ? muted : foreground} strokeWidth={2.2} />
      </Pressable>
      <Text className='min-w-[28px] text-center text-body font-spaces-semibold text-spaces-foreground'>
        {value}
      </Text>
      <Pressable
        onPress={() => step(1)}
        disabled={value >= max}
        hitSlop={6}
        className='h-9 w-9 items-center justify-center active:opacity-pressed'
      >
        <Plus size={ICON_SIZE.sm} color={value >= max ? muted : foreground} strokeWidth={2.2} />
      </Pressable>
    </View>
  );
}
