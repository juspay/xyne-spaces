import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Pressable,
  StyleSheet,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  type SharedValue,
} from 'react-native-reanimated';

import { haptics } from '@/src/utils/haptics';

/** The segmented control's spring, so the two move alike. */
const SPRING = { duration: 260, dampingRatio: 0.85 } as const satisfies Parameters<
  typeof withSpring
>[1];

/** Where a tab sits in the list's content, from its own layout. */
type TabLayout = { x: number; width: number };

type TabsContextValue = {
  value: string;
  select: (value: string) => void;
  /** The selection as the UI thread knows it: set on the press, before React renders. */
  selected: SharedValue<string>;
  layouts: SharedValue<Record<string, TabLayout>>;
};

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabs(): TabsContextValue {
  const context = useContext(TabsContext);
  if (context === null) throw new Error('Tabs parts must be inside <Tabs.Root>.');
  return context;
}

type RootProps = {
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
};

/**
 * Holds which tab is chosen. The tabs carry no look of their own: a screen
 * draws its triggers and its indicator, and the parts here measure, move and
 * announce them.
 */
function Root({ value, onValueChange, children }: RootProps): ReactElement {
  const selected = useSharedValue(value);
  const layouts = useSharedValue<Record<string, TabLayout>>({});

  // A change from outside (not a press) reaches the UI thread here.
  useEffect(() => {
    selected.set(value);
  }, [selected, value]);

  const context = useMemo(
    (): TabsContextValue => ({
      value,
      selected,
      layouts,
      select: (next): void => {
        if (next === value) return;
        void haptics.selection();
        // The indicator starts on this frame; React's render follows.
        selected.set(next);
        onValueChange(next);
      },
    }),
    [layouts, onValueChange, selected, value],
  );

  return <TabsContext.Provider value={context}>{children}</TabsContext.Provider>;
}

type ListProps = {
  /** The indicator first, then the triggers, each a direct child. */
  children: ReactNode;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
};

/**
 * The row of tabs. It scrolls sideways when they don't fit, and brings a
 * chosen tab fully into view, centred where the row allows.
 */
function List({
  children,
  accessibilityLabel,
  style,
  contentContainerStyle,
}: ListProps): ReactElement {
  const { selected, layouts } = useTabs();
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const viewport = useSharedValue(0);
  const content = useSharedValue(0);

  // Only layout and the selection move this, never a frame of scrolling.
  const target = useDerivedValue(() => {
    const layout = layouts.get()[selected.get()];
    if (layout === undefined || viewport.get() === 0) return -1;
    const centred = layout.x + layout.width / 2 - viewport.get() / 2;
    return Math.min(Math.max(centred, 0), Math.max(content.get() - viewport.get(), 0));
  });
  useAnimatedReaction(
    () => target.get(),
    (next, previous) => {
      if (next < 0 || next === previous) return;
      scrollTo(scrollRef, next, 0, previous !== null && previous >= 0);
    },
  );

  return (
    <Animated.ScrollView
      ref={scrollRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole='tablist'
      accessibilityLabel={accessibilityLabel}
      keyboardShouldPersistTaps='handled'
      onLayout={event => viewport.set(event.nativeEvent.layout.width)}
      onContentSizeChange={width => content.set(width)}
      style={style}
      contentContainerStyle={contentContainerStyle}
    >
      {children}
    </Animated.ScrollView>
  );
}

type IndicatorProps = {
  /** Its look: colour, radius, height. Position and width are set here. */
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
};

/**
 * What marks the chosen tab, laid under the triggers. It springs to the tab
 * and takes its width; the first time it knows where to go, it is simply
 * there.
 */
function Indicator({ style, children }: IndicatorProps): ReactElement {
  const { selected, layouts } = useTabs();
  const x = useSharedValue(0);
  const width = useSharedValue(0);

  // Primitives, so the reactions below run when a number changes, not every
  // time the layouts object is rebuilt.
  const targetX = useDerivedValue(() => layouts.get()[selected.get()]?.x ?? -1);
  const targetWidth = useDerivedValue(() => layouts.get()[selected.get()]?.width ?? -1);

  useAnimatedReaction(
    () => targetX.get(),
    (next, previous) => {
      if (next < 0) return;
      x.set(previous === null || previous < 0 ? next : withSpring(next, SPRING));
    },
  );
  useAnimatedReaction(
    () => targetWidth.get(),
    (next, previous) => {
      if (next < 0) return;
      width.set(previous === null || previous < 0 ? next : withSpring(next, SPRING));
    },
  );

  // Width is a layout property, but on this one view only.
  const indicatorAnimatedStyle = useAnimatedStyle(() => ({
    opacity: width.get() > 0 ? 1 : 0,
    width: width.get(),
    transform: [{ translateX: x.get() }],
  }));

  return (
    <Animated.View pointerEvents='none' style={[styles.indicator, style, indicatorAnimatedStyle]}>
      {children}
    </Animated.View>
  );
}

type TriggerProps = {
  value: string;
  /** Drawn by the screen; `selected` follows React's value. */
  children: ReactNode | ((state: { selected: boolean }) => ReactNode);
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
};

/** One tab. Measures itself, so the indicator and the scroll know where it is. */
function Trigger({ value, children, accessibilityLabel, style }: TriggerProps): ReactElement {
  const { value: current, select, layouts } = useTabs();
  const selected = value === current;

  const onLayout = (event: LayoutChangeEvent): void => {
    const { x, width } = event.nativeEvent.layout;
    layouts.modify(all => {
      'worklet';
      all[value] = { x, width };
      return all;
    });
  };

  return (
    <Pressable
      accessibilityRole='tab'
      accessibilityState={{ selected }}
      {...(accessibilityLabel === undefined ? {} : { accessibilityLabel })}
      onPress={() => select(value)}
      onLayout={onLayout}
      style={style}
    >
      {typeof children === 'function' ? children({ selected }) : children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  indicator: { position: 'absolute', left: 0 },
});

/**
 * Headless tabs, by composition:
 *
 * ```tsx
 * <Tabs.Root value={tab} onValueChange={setTab}>
 *   <Tabs.List>
 *     <Tabs.Indicator style={pill} />
 *     <Tabs.Trigger value='all'>{({ selected }) => <Label selected={selected}>All</Label>}</Tabs.Trigger>
 *   </Tabs.List>
 * </Tabs.Root>
 * ```
 */
export const Tabs = { Root, List, Indicator, Trigger };
