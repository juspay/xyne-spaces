import { useObserveEffect, useValue } from '@legendapp/state/react';
import type { Observable } from '@legendapp/state';
import {
  memo,
  useCallback,
  useRef,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
} from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import type { GlyphProps } from '@/src/ui/icons';

import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

export type FilterBarOption<Id extends string> = {
  readonly id: Id;
  readonly label: string;
  /**
   * Whether the chip shows how many items it would show. Off for "All", where
   * the number is the length of the list the user is already looking at.
   */
  readonly showsCount: boolean;
  /**
   * A small warning dot after the count, for something in the filter that
   * needs attention; screen readers hear this text as part of the chip's label.
   */
  readonly alert?: string | undefined;
  /** Drawn before the label, in the label's colour. */
  readonly icon?: ComponentType<GlyphProps>;
};

export type FilterBarProps<Id extends string> = {
  filters: readonly FilterBarOption<Id>[];
  /** The active chip. */
  active$: Observable<Id>;
  /** How many items each chip would show, keyed by chip. */
  counts$: Observable<Record<Id, number>>;
  onSelect: (id: Id) => void;
  /**
   * Pinned at the row's left end, outside the scrolling chips, which then
   * take the rest of the width.
   */
  leading?: ReactNode;
};

/**
 * How many items this chip would show, or nothing.
 *
 * A separate component so it owns its own subscription: one number changing
 * re-renders that number, not the chip around it and not the other chips. Zero
 * renders nothing rather than "0" — an empty filter says that better by being
 * empty.
 */
const ChipCount = memo(function ChipCount({
  count$,
  isActive,
}: {
  count$: Observable<number>;
  isActive: boolean;
}): ReactElement | null {
  const count = useValue(count$);
  if (!count) return null;

  return (
    <Text
      className={cn(
        'text-body-xs font-spaces-medium',
        isActive ? 'text-spaces-foreground' : 'text-spaces-muted',
      )}
    >
      {count}
    </Text>
  );
});

type ChipProps = {
  id: string;
  label: string;
  active$: Observable<string>;
  count$: Observable<number> | null;
  alert: string | undefined;
  icon: ComponentType<GlyphProps> | undefined;
  onSelect: (id: string) => void;
  onLayout: (id: string, event: LayoutChangeEvent) => void;
};

function ChipIcon({
  icon,
  isActive,
}: {
  icon: ComponentType<GlyphProps>;
  isActive: boolean;
}): ReactElement {
  const Icon = icon;
  const value = useCSSVariable(cssVar(isActive ? 'foreground' : 'muted'));
  const color = typeof value === 'string' ? value : 'currentColor';
  return <Icon size={ICON_SIZE.sm} color={color} />;
}

/**
 * One chip, subscribed to the comparison rather than to the filter.
 *
 * `useValue` returns a boolean, so switching chips re-renders the two whose
 * answer changed and leaves the rest alone.
 */
const Chip = memo(function Chip({
  id,
  label,
  active$,
  count$,
  alert,
  icon,
  onSelect,
  onLayout,
}: ChipProps): ReactElement {
  const isActive = useValue(() => active$.get() === id);
  // Only a chip with an alert reads its count here, so the rest keep their count's own subscription.
  const alertCount = useValue(() => (alert && count$ ? count$.get() : 0));
  /*
   * With an alert, one description for the whole chip ("Reminders, 8,
   * Overdue"), so the alert is not read apart from it. Without one, the chip
   * reads its texts as it always has.
   */
  const alertLabel = alert
    ? [label, alertCount ? String(alertCount) : null, alert].filter(Boolean).join(', ')
    : undefined;

  return (
    <Pressable
      accessibilityRole='tab'
      accessibilityState={{ selected: isActive }}
      {...(alertLabel ? { accessibilityLabel: alertLabel } : {})}
      onPress={() => {
        if (active$.peek() === id) return;
        void haptics.buttonTap();
        onSelect(id);
      }}
      onLayout={event => onLayout(id, event)}
      className={cn(
        'flex-row items-center gap-1.5 px-3 py-2 rounded-xl',
        isActive ? 'bg-spaces-surface' : '',
      )}
    >
      {icon ? <ChipIcon icon={icon} isActive={isActive} /> : null}
      <Text
        className={cn(
          'text-body-sm font-spaces-medium',
          isActive ? 'text-spaces-foreground' : 'text-spaces-muted',
        )}
      >
        {label}
      </Text>
      {count$ !== null ? <ChipCount count$={count$} isActive={isActive} /> : null}
      {alert ? <View className='size-1.5 rounded-full bg-spaces-warning' /> : null}
    </Pressable>
  );
});

/**
 * The row of filter chips under a list screen's header.
 *
 * Shared by the DMs and Channels screens so the two are the same control, not
 * two copies kept alike by hand. State lives in each screen's own store; this
 * only subscribes.
 */
export function FilterBar<Id extends string>({
  filters,
  active$,
  counts$,
  onSelect,
  leading,
}: FilterBarProps<Id>): ReactElement {
  // `Id` is only a label for the caller; the chips treat ids as plain strings.
  const countNodes = counts$ as unknown as Record<string, Observable<number>>;
  const scrollRef = useRef<ScrollViewInstance>(null);
  const chips = useRef<Record<string, { x: number; width: number }>>({});
  const viewport = useRef(0);
  const content = useRef(0);
  const hasRevealed = useRef(false);

  // As the new tabs do: the chosen chip fully in view, centred where the row allows. Arriving, it is there already.
  const reveal = useCallback((): void => {
    const chip = chips.current[active$.peek()];
    if (chip === undefined || viewport.current === 0 || content.current === 0) return;
    const centred = chip.x + chip.width / 2 - viewport.current / 2;
    const x = Math.min(Math.max(centred, 0), Math.max(content.current - viewport.current, 0));
    scrollRef.current?.scrollTo({ x, animated: hasRevealed.current });
    hasRevealed.current = true;
  }, [active$]);

  useObserveEffect(() => active$.get(), reveal);

  const handleChipLayout = useCallback(
    (id: string, event: LayoutChangeEvent): void => {
      const { x, width } = event.nativeEvent.layout;
      chips.current[id] = { x, width };
      if (id === active$.peek()) reveal();
    },
    [active$, reveal],
  );

  const row = (
    <ScrollView
      ref={scrollRef}
      horizontal
      onLayout={event => {
        viewport.current = event.nativeEvent.layout.width;
        reveal();
      }}
      onContentSizeChange={width => {
        content.current = width;
        reveal();
      }}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps='handled'
      // Padded inside the content, so a row too wide for the screen still ends 16 pt short of its edge.
      // Beside a leading control the chips start closer, the control's own gap taking the rest.
      contentContainerClassName={cn('gap-1 py-3 pr-4', leading === undefined ? 'pl-4' : 'pl-2')}
      className='bg-spaces-background'
    >
      {filters.map(filter => (
        <Chip
          key={filter.id}
          id={filter.id}
          label={filter.label}
          active$={active$ as unknown as Observable<string>}
          count$={filter.showsCount ? (countNodes[filter.id] ?? null) : null}
          alert={filter.alert}
          icon={filter.icon}
          onSelect={onSelect as (id: string) => void}
          onLayout={handleChipLayout}
        />
      ))}
    </ScrollView>
  );

  if (leading === undefined) return row;

  return (
    <View className='flex-row items-center bg-spaces-background'>
      <View className='pl-4 pr-1'>{leading}</View>
      <View className='flex-1'>{row}</View>
    </View>
  );
}
