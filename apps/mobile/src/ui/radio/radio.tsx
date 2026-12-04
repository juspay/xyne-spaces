import {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ColorValue,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useCSSVariable, useUniwind } from 'uniwind';

import { RadioMark } from '@/modules/xyne-radio';
import { withAlpha } from '@/src/utils/color';
import { haptics } from '@/src/utils/haptics';

/** Row and indicator geometry. */
const ROW_HEIGHT = 50;
const ROW_PADDING_LEFT = 21;
const ROW_PADDING_RIGHT = 22;
const MARK_SIZE = 20;
/** The mark's view is a little larger than its ring, so the edge is never clipped. */
const MARK_BOX = MARK_SIZE + 2;
const MARK_GAP = 11;
const LABEL_FONT_SIZE = 16;
/** The separator starts under the text, not at the card's edge. */
const SEPARATOR_INSET = 20;
const HEADER_FONT_SIZE = 15;
const HEADER_PADDING_TOP = 15;
const HEADER_HEIGHT = 46;
const DISABLED_OPACITY = 0.5;

/** The resting ring: a neutral grey that reads on either theme. */
const MARK_COLOR = { light: '#B3B3B3', dark: '#606060' } as const;

type RadioPalette = {
  mark: string;
  markChecked: string;
  label: string;
  header: string;
  separator: string;
  pressed: string;
};

function useRadioPalette(): RadioPalette {
  const { theme } = useUniwind();
  const isDark = theme === 'dark';
  const accent = useCSSVariable('--color-spaces-accent') as string;
  const foreground = useCSSVariable('--color-spaces-foreground') as string;

  return useMemo(
    () => ({
      mark: isDark ? MARK_COLOR.dark : MARK_COLOR.light,
      markChecked: accent,
      label: foreground,
      header: accent,
      separator: withAlpha(foreground, isDark ? 0.1 : 0.12),
      pressed: withAlpha(foreground, isDark ? 0.08 : 0.06),
    }),
    [accent, foreground, isDark],
  );
}

// ─── Contexts ────────────────────────────────────────────────────────────────

type GroupContextValue = {
  value: string | undefined;
  select: (value: string) => void;
  disabled: boolean;
  palette: RadioPalette;
};

const GroupContext = createContext<GroupContextValue | null>(null);

function useGroup(part: string): GroupContextValue {
  const group = useContext(GroupContext);
  if (!group) throw new Error(`<Radio.${part}> must be inside <Radio.Group>`);
  return group;
}

type ItemContextValue = {
  checked: boolean;
  disabled: boolean;
};

const ItemContext = createContext<ItemContextValue | null>(null);

function useItem(part: string): ItemContextValue {
  const item = useContext(ItemContext);
  if (!item) throw new Error(`<Radio.${part}> must be inside <Radio.Item>`);
  return item;
}

/** Whether an item is the group's last, which draws no separator under it. */
const IsLastItemContext = createContext(false);

// ─── Group ───────────────────────────────────────────────────────────────────

export type RadioGroupProps = {
  /** The selected item's value. Pass it to control the group. */
  value?: string | undefined;
  /** The selected item's value at first, when the group is not controlled. */
  defaultValue?: string | undefined;
  /** Called when the user picks a different item. Not called for the one already picked. */
  onValueChange?: ((value: string) => void) | undefined;
  disabled?: boolean;
  accessibilityLabel?: string | undefined;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

/**
 * A set of options of which exactly one is picked.
 *
 *   <Radio.Group value={value} onValueChange={setValue}>
 *     <Radio.Header>Who can see my phone number?</Radio.Header>
 *     <Radio.Item value='everybody'>Everybody</Radio.Item>
 *     <Radio.Item value='contacts'>
 *       <Radio.Label>My Contacts</Radio.Label>
 *       <Radio.Indicator />
 *     </Radio.Item>
 *   </Radio.Group>
 *
 * Picking an item moves the selection in one change: the old indicator
 * empties while the new one fills, both in the same frame.
 *
 * Items must be the group's own children, written out or from a `map`, so
 * the group can tell which is last and leave the separator off it.
 */
function Group({
  value: controlledValue,
  defaultValue,
  onValueChange,
  disabled = false,
  accessibilityLabel,
  style,
  children,
}: RadioGroupProps): ReactElement {
  const palette = useRadioPalette();
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue);
  const isControlled = controlledValue !== undefined;
  const value = isControlled ? controlledValue : uncontrolledValue;

  const select = useCallback(
    (next: string) => {
      if (next === value) return;
      void haptics.selection();
      if (!isControlled) setUncontrolledValue(next);
      onValueChange?.(next);
    },
    [isControlled, onValueChange, value],
  );

  const context = useMemo(
    () => ({ value, select, disabled, palette }),
    [disabled, palette, select, value],
  );

  const nodes = Children.toArray(children);
  let lastItemIndex = -1;
  nodes.forEach((node, index) => {
    if (isValidElement(node) && node.type === Item) lastItemIndex = index;
  });

  return (
    <GroupContext.Provider value={context}>
      <View
        accessibilityRole='radiogroup'
        {...(accessibilityLabel ? { accessibilityLabel } : {})}
        style={style}
      >
        {/*
          Every node is wrapped the same way, last or not: a wrapper that came
          and went with position would remount the row — and its indicator —
          whenever an item was added after it.
        */}
        {nodes.map((node, index) => (
          <IsLastItemContext.Provider
            key={isValidElement(node) && node.key !== null ? node.key : index}
            value={index === lastItemIndex}
          >
            {node}
          </IsLastItemContext.Provider>
        ))}
      </View>
    </GroupContext.Provider>
  );
}

// ─── Item ────────────────────────────────────────────────────────────────────

export type RadioItemProps = {
  value: string;
  disabled?: boolean;
  /**
   * The row's content. A string is shorthand for a label with the indicator
   * after it; anything else is laid out as given, so a row can carry an icon
   * or a second line beside `Radio.Label` and `Radio.Indicator`.
   */
  children: ReactNode;
  /** Draw the separator under this row. Default: every row but the last. */
  separator?: boolean;
  style?: StyleProp<ViewStyle>;
};

/** One option: a full-width row that picks itself when pressed. */
function Item({ value, disabled, children, separator, style }: RadioItemProps): ReactElement {
  const group = useGroup('Item');
  const isLast = useContext(IsLastItemContext);
  const checked = group.value === value;
  const isDisabled = group.disabled || disabled === true;
  const showSeparator = separator ?? !isLast;
  const { palette } = group;

  const item = useMemo(() => ({ checked, disabled: isDisabled }), [checked, isDisabled]);
  const onPress = useCallback(() => group.select(value), [group, value]);

  const content =
    typeof children === 'string' ? (
      <>
        <Label>{children}</Label>
        <Indicator />
      </>
    ) : (
      children
    );

  return (
    <ItemContext.Provider value={item}>
      <Pressable
        accessibilityRole='radio'
        accessibilityState={{ checked, disabled: isDisabled }}
        disabled={isDisabled}
        onPress={onPress}
        android_ripple={{ color: palette.pressed }}
        style={({ pressed }) => [
          styles.row,
          Platform.OS === 'ios' && pressed ? { backgroundColor: palette.pressed } : null,
          style,
        ]}
      >
        <View style={[styles.content, isDisabled ? styles.disabled : null]}>{content}</View>
        {showSeparator ? (
          <View
            pointerEvents='none'
            style={[styles.separator, { backgroundColor: palette.separator }]}
          />
        ) : null}
      </Pressable>
    </ItemContext.Provider>
  );
}

// ─── Parts ───────────────────────────────────────────────────────────────────

export type RadioLabelProps = {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
};

/** The option's text: one line, ellipsized, filling the space before the indicator. */
function Label({ children, style }: RadioLabelProps): ReactElement {
  const { palette } = useGroup('Label');
  useItem('Label');
  return (
    <Text numberOfLines={1} style={[styles.label, { color: palette.label }, style]}>
      {children}
    </Text>
  );
}

export type RadioIndicatorProps = {
  /** Override the resting ring colour. */
  color?: ColorValue;
  /** Override the checked colour. Default: the theme accent. */
  checkedColor?: ColorValue;
  style?: StyleProp<ViewStyle>;
};

/** The animated circle, at the row's trailing edge. */
function Indicator({ color, checkedColor, style }: RadioIndicatorProps): ReactElement {
  useGroup('Indicator');
  const { checked } = useItem('Indicator');
  return (
    <Mark
      checked={checked}
      {...(color !== undefined ? { color } : {})}
      {...(checkedColor !== undefined ? { checkedColor } : {})}
      style={[styles.indicator, style]}
    />
  );
}

export type RadioMarkProps = RadioIndicatorProps & {
  checked: boolean;
};

/**
 * The circle alone, themed, for a list whose rows are not `Radio.Item`s — a
 * tray's option rows, say. The row owns the press and the accessibility state;
 * this only draws, and animates when `checked` changes.
 */
function Mark({ checked, color, checkedColor, style }: RadioMarkProps): ReactElement {
  const palette = useRadioPalette();
  return (
    <RadioMark
      checked={checked}
      size={MARK_SIZE}
      color={color ?? palette.mark}
      checkedColor={checkedColor ?? palette.markChecked}
      style={[styles.mark, style]}
    />
  );
}

export type RadioHeaderProps = {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
};

/** The group's title, in the accent colour, above its options. */
function Header({ children, style }: RadioHeaderProps): ReactElement {
  const { palette } = useGroup('Header');
  return (
    <View style={styles.header}>
      <Text
        accessibilityRole='header'
        numberOfLines={1}
        style={[styles.headerText, { color: palette.header }, style]}
      >
        {children}
      </Text>
    </View>
  );
}

export const Radio = {
  Group,
  Item,
  Label,
  Indicator,
  Header,
  Mark,
} as const;

const styles = StyleSheet.create({
  row: {
    height: ROW_HEIGHT,
    justifyContent: 'center',
  },
  content: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: ROW_PADDING_LEFT,
    paddingRight: ROW_PADDING_RIGHT,
  },
  disabled: {
    opacity: DISABLED_OPACITY,
  },
  label: {
    flex: 1,
    fontSize: LABEL_FONT_SIZE,
  },
  mark: {
    width: MARK_BOX,
    height: MARK_BOX,
  },
  indicator: {
    marginLeft: MARK_GAP,
  },
  separator: {
    position: 'absolute',
    left: SEPARATOR_INSET,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
  header: {
    height: HEADER_HEIGHT,
    paddingTop: HEADER_PADDING_TOP,
    paddingHorizontal: ROW_PADDING_LEFT,
  },
  headerText: {
    fontSize: HEADER_FONT_SIZE,
    fontWeight: '500',
  },
});
