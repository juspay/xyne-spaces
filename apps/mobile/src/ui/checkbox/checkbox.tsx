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

import { CheckboxMark } from '@/modules/xyne-checkbox';
import { withAlpha } from '@/src/utils/color';
import { haptics } from '@/src/utils/haptics';

/** Row and indicator geometry, shared with the radio so the two sit side by side. */
const ROW_HEIGHT = 50;
const ROW_PADDING_LEFT = 21;
const ROW_PADDING_RIGHT = 22;
const MARK_SIZE = 20;
/** The mark's view is a little larger than its box, so the edge is never clipped. */
const MARK_BOX = MARK_SIZE + 2;
const MARK_GAP = 14;
/** The rounded square's corner at the default size: a soft square, not a pill. */
const ROUNDED_CORNER = 6;
const LABEL_FONT_SIZE = 16;
/** Under a leading indicator, the separator starts where the text does. */
const TEXT_INSET = ROW_PADDING_LEFT + MARK_BOX + MARK_GAP;
const SEPARATOR_INSET = 20;
const HEADER_FONT_SIZE = 15;
const HEADER_PADDING_TOP = 15;
const HEADER_HEIGHT = 46;
const DISABLED_OPACITY = 0.5;

/** The resting ring: a neutral grey that reads on either theme. */
const MARK_COLOR = { light: '#B3B3B3', dark: '#606060' } as const;

/**
 * `'circle'` is round. `'rounded'` is a square with soft corners; its corner
 * scales with the size unless `cornerRadius` says otherwise.
 */
export type CheckboxShape = 'circle' | 'rounded';

type CheckboxPalette = {
  mark: string;
  markChecked: string;
  check: string;
  label: string;
  header: string;
  separator: string;
  pressed: string;
};

function useCheckboxPalette(): CheckboxPalette {
  const { theme } = useUniwind();
  const isDark = theme === 'dark';
  const accent = useCSSVariable('--color-spaces-accent') as string;
  const accentForeground = useCSSVariable('--color-spaces-accent-foreground') as string | undefined;
  const foreground = useCSSVariable('--color-spaces-foreground') as string;

  return useMemo(
    () => ({
      mark: isDark ? MARK_COLOR.dark : MARK_COLOR.light,
      markChecked: accent,
      check: accentForeground ?? '#FFFFFF',
      label: foreground,
      header: accent,
      separator: withAlpha(foreground, isDark ? 0.1 : 0.12),
      pressed: withAlpha(foreground, isDark ? 0.08 : 0.06),
    }),
    [accent, accentForeground, foreground, isDark],
  );
}

// ─── Contexts ────────────────────────────────────────────────────────────────

type GroupContextValue = {
  values: readonly string[];
  toggle: (value: string) => void;
  setAll: (checked: boolean) => void;
  /** Every item's value that can be toggled, in order: what Select all covers. */
  selectableValues: readonly string[];
  /** Whether `max` is reached, which holds the unchecked items back. */
  atLimit: boolean;
  disabled: boolean;
  shape: CheckboxShape;
};

const GroupContext = createContext<GroupContextValue | null>(null);

function useGroup(part: string): GroupContextValue {
  const group = useContext(GroupContext);
  if (!group) throw new Error(`<Checkbox.${part}> must be inside <Checkbox.Group>`);
  return group;
}

type ItemContextValue = {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  shape: CheckboxShape;
};

const ItemContext = createContext<ItemContextValue | null>(null);

function useItem(part: string): ItemContextValue {
  const item = useContext(ItemContext);
  if (!item) throw new Error(`<Checkbox.${part}> must be inside <Checkbox.Item>`);
  return item;
}

/** Whether a row is its group's last, which draws no separator under it. */
const IsLastItemContext = createContext(false);

// ─── Group ───────────────────────────────────────────────────────────────────

export type CheckboxGroupProps = {
  /** The checked items' values. Pass it to control the group. */
  value?: readonly string[] | undefined;
  /** The checked items' values at first, when the group is not controlled. */
  defaultValue?: readonly string[] | undefined;
  /** Called with every checked value, in the order the items are written. */
  onValueChange?: ((value: string[]) => void) | undefined;
  /**
   * The most that can be checked at once. Once reached, the unchecked items
   * are held back until one is unchecked.
   */
  max?: number | undefined;
  disabled?: boolean;
  /** Default `'circle'`. */
  shape?: CheckboxShape;
  accessibilityLabel?: string | undefined;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

/**
 * A set of options of which any number are checked.
 *
 *   <Checkbox.Group value={value} onValueChange={setValue} shape='rounded'>
 *     <Checkbox.Header>Notify me about</Checkbox.Header>
 *     <Checkbox.SelectAll>Everything</Checkbox.SelectAll>
 *     <Checkbox.Item value='mentions'>Mentions</Checkbox.Item>
 *     <Checkbox.Item value='replies'>
 *       <Checkbox.Indicator />
 *       <Checkbox.Label>Replies</Checkbox.Label>
 *     </Checkbox.Item>
 *   </Checkbox.Group>
 *
 * Items must be the group's own children, written out or from a `map`, so
 * the group can tell which is last, and which values Select all covers.
 */
function Group({
  value: controlledValue,
  defaultValue,
  onValueChange,
  max,
  disabled = false,
  shape = 'circle',
  accessibilityLabel,
  style,
  children,
}: CheckboxGroupProps): ReactElement {
  const [uncontrolledValue, setUncontrolledValue] = useState<readonly string[]>(defaultValue ?? []);
  const isControlled = controlledValue !== undefined;
  const values = isControlled ? controlledValue : uncontrolledValue;

  const nodes = Children.toArray(children);
  let lastRowIndex = -1;
  const itemValues: string[] = [];
  const selectable: string[] = [];
  nodes.forEach((node, index) => {
    if (!isValidElement(node)) return;
    if (node.type === Item || node.type === SelectAll) lastRowIndex = index;
    if (node.type === Item) {
      const props = node.props as CheckboxItemProps;
      if (props.value !== undefined) {
        itemValues.push(props.value);
        if (props.disabled !== true) selectable.push(props.value);
      }
    }
  });
  const itemKey = itemValues.join('\u0000');
  const selectableKey = selectable.join('\u0000');
  // Stable across renders while the items are the same.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const orderedValues = useMemo(() => itemValues, [itemKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const selectableValues = useMemo(() => selectable, [selectableKey]);

  const commit = useCallback(
    (next: Set<string>) => {
      // In the order the items are written, then anything checked but not
      // (or no longer) rendered, so a controlled value is never dropped.
      const ordered = [
        ...orderedValues.filter(item => next.has(item)),
        ...[...next].filter(item => !orderedValues.includes(item)),
      ];
      if (!isControlled) setUncontrolledValue(ordered);
      onValueChange?.(ordered);
    },
    [isControlled, onValueChange, orderedValues],
  );

  const atLimit = max !== undefined && values.length >= max;

  const toggle = useCallback(
    (item: string) => {
      const next = new Set(values);
      if (next.has(item)) {
        next.delete(item);
      } else {
        if (max !== undefined && next.size >= max) return;
        next.add(item);
      }
      void haptics.selection();
      commit(next);
    },
    [commit, max, values],
  );

  const setAll = useCallback(
    (checked: boolean) => {
      const next = new Set(values);
      if (checked) {
        for (const item of selectableValues) {
          if (max !== undefined && next.size >= max) break;
          next.add(item);
        }
      } else {
        // Only what Select all covers: disabled items keep their state.
        selectableValues.forEach(item => next.delete(item));
      }
      void haptics.selection();
      commit(next);
    },
    [commit, max, selectableValues, values],
  );

  const context = useMemo(
    () => ({ values, toggle, setAll, selectableValues, atLimit, disabled, shape }),
    [atLimit, disabled, selectableValues, setAll, shape, toggle, values],
  );

  return (
    <GroupContext.Provider value={context}>
      <View {...(accessibilityLabel ? { accessibilityLabel } : {})} style={style}>
        {/*
          Every node is wrapped the same way, last or not: a wrapper that came
          and went with position would remount the row — and its mark —
          whenever an item was added after it.
        */}
        {nodes.map((node, index) => (
          <IsLastItemContext.Provider
            key={isValidElement(node) && node.key !== null ? node.key : index}
            value={index === lastRowIndex}
          >
            {node}
          </IsLastItemContext.Provider>
        ))}
      </View>
    </GroupContext.Provider>
  );
}

// ─── Rows ────────────────────────────────────────────────────────────────────

type RowProps = {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  shape: CheckboxShape;
  onPress: () => void;
  children: ReactNode;
  separator: boolean | undefined;
  style: StyleProp<ViewStyle> | undefined;
};

/** The pressable row both `Item` and `SelectAll` are. */
function Row({
  checked,
  indeterminate,
  disabled,
  shape,
  onPress,
  children,
  separator,
  style,
}: RowProps): ReactElement {
  const palette = useCheckboxPalette();
  const isLast = useContext(IsLastItemContext);
  const inGroup = useContext(GroupContext) !== null;
  const showSeparator = separator ?? (inGroup && !isLast);
  const isShorthand = typeof children === 'string';

  const item = useMemo(
    () => ({ checked, indeterminate, disabled, shape }),
    [checked, disabled, indeterminate, shape],
  );

  const content = isShorthand ? (
    <>
      <Indicator />
      <Label>{children}</Label>
    </>
  ) : (
    children
  );

  return (
    <ItemContext.Provider value={item}>
      <Pressable
        accessibilityRole='checkbox'
        accessibilityState={{ checked: indeterminate ? 'mixed' : checked, disabled }}
        disabled={disabled}
        onPress={onPress}
        android_ripple={{ color: palette.pressed }}
        style={({ pressed }) => [
          styles.row,
          Platform.OS === 'ios' && pressed ? { backgroundColor: palette.pressed } : null,
          style,
        ]}
      >
        <View style={[styles.content, disabled ? styles.disabled : null]}>{content}</View>
        {showSeparator ? (
          <View
            pointerEvents='none'
            style={[
              styles.separator,
              {
                left: isShorthand ? TEXT_INSET : SEPARATOR_INSET,
                backgroundColor: palette.separator,
              },
            ]}
          />
        ) : null}
      </Pressable>
    </ItemContext.Provider>
  );
}

export type CheckboxItemProps = {
  /** Its value in the group. Inside a group, required. */
  value?: string;
  /** Outside a group: whether it is checked. Pass it to control the item. */
  checked?: boolean | undefined;
  /** Outside a group: whether it starts checked, when not controlled. */
  defaultChecked?: boolean | undefined;
  /** Outside a group: called with the new state when pressed. */
  onCheckedChange?: ((checked: boolean) => void) | undefined;
  /** Shows a dash: "some of these". Pressing it checks it. */
  indeterminate?: boolean | undefined;
  disabled?: boolean;
  /** Outside a group, default `'circle'`; inside, the group's. */
  shape?: CheckboxShape;
  /**
   * The row's content. A string is shorthand for the indicator with a label
   * after it; anything else is laid out as given, so a row can put the
   * indicator at the end, or carry an icon or a second line.
   */
  children: ReactNode;
  /** Draw the separator under this row. Default: in a group, every row but the last. */
  separator?: boolean;
  style?: StyleProp<ViewStyle>;
};

/**
 * One option: a full-width row that toggles itself when pressed.
 *
 * Inside a `Checkbox.Group` it is one of the group's values. On its own it is
 * a single setting — "Mute notifications" — with its own `checked`.
 */
function Item({
  value,
  checked: controlledChecked,
  defaultChecked,
  onCheckedChange,
  indeterminate = false,
  disabled,
  shape,
  children,
  separator,
  style,
}: CheckboxItemProps): ReactElement {
  const group = useContext(GroupContext);
  const [uncontrolledChecked, setUncontrolledChecked] = useState(defaultChecked ?? false);

  if (group !== null && value === undefined) {
    throw new Error('<Checkbox.Item> inside <Checkbox.Group> needs a `value`');
  }

  const standaloneChecked = controlledChecked ?? uncontrolledChecked;
  const checked =
    group !== null && value !== undefined ? group.values.includes(value) : standaloneChecked;
  const heldBack = group !== null && group.atLimit && !checked;
  const isDisabled = (group?.disabled ?? false) || disabled === true || heldBack;

  const onPress = useCallback(() => {
    if (group !== null && value !== undefined) {
      group.toggle(value);
      return;
    }
    // An indeterminate box becomes checked, as on every platform.
    const next = indeterminate ? true : !standaloneChecked;
    void haptics.selection();
    if (controlledChecked === undefined) setUncontrolledChecked(next);
    onCheckedChange?.(next);
  }, [controlledChecked, group, indeterminate, onCheckedChange, standaloneChecked, value]);

  return (
    <Row
      checked={checked}
      indeterminate={indeterminate}
      disabled={isDisabled}
      shape={shape ?? group?.shape ?? 'circle'}
      onPress={onPress}
      separator={separator}
      style={style}
    >
      {children}
    </Row>
  );
}

export type CheckboxSelectAllProps = {
  disabled?: boolean;
  children: ReactNode;
  separator?: boolean;
  style?: StyleProp<ViewStyle>;
};

/**
 * A row that checks or clears every item in the group.
 *
 * Checked when all are, a dash when some are. Pressing it checks them all —
 * or, when all are already checked, clears them. Disabled items are left as
 * they are, and `max` is respected, in the order the items are written.
 */
function SelectAll({ disabled, children, separator, style }: CheckboxSelectAllProps): ReactElement {
  const group = useGroup('SelectAll');
  const checkedCount = group.selectableValues.filter(item => group.values.includes(item)).length;
  const total = group.selectableValues.length;
  const all = total > 0 && checkedCount === total;
  const some = checkedCount > 0 && !all;

  const onPress = useCallback(() => group.setAll(!all), [all, group]);

  return (
    <Row
      checked={all}
      indeterminate={some}
      disabled={group.disabled || disabled === true || total === 0}
      shape={group.shape}
      onPress={onPress}
      separator={separator}
      style={style}
    >
      {children}
    </Row>
  );
}

// ─── Parts ───────────────────────────────────────────────────────────────────

export type CheckboxLabelProps = {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
};

/** The option's text: one line, ellipsized, filling the space beside the indicator. */
function Label({ children, style }: CheckboxLabelProps): ReactElement {
  const palette = useCheckboxPalette();
  useItem('Label');
  return (
    <Text numberOfLines={1} style={[styles.label, { color: palette.label }, style]}>
      {children}
    </Text>
  );
}

export type CheckboxIndicatorProps = {
  /** Override the resting ring colour. */
  color?: ColorValue;
  /** Override the fill. Default: the theme accent. */
  checkedColor?: ColorValue;
  /** Override the check. Default: the accent's foreground. */
  checkColor?: ColorValue;
  /** Override the corner of a rounded checkbox. */
  cornerRadius?: number;
  style?: StyleProp<ViewStyle>;
};

/**
 * The animated checkbox, inside a row. Where it is written decides where it
 * sits: before the label for the leading edge, after it for the trailing one.
 */
function Indicator({ style, ...props }: CheckboxIndicatorProps): ReactElement {
  const { checked, indeterminate, shape } = useItem('Indicator');
  return (
    <Mark
      checked={checked}
      indeterminate={indeterminate}
      shape={shape}
      {...props}
      style={[styles.indicator, style]}
    />
  );
}

export type CheckboxMarkProps = CheckboxIndicatorProps & {
  checked: boolean;
  indeterminate?: boolean;
  /** Default `'circle'`. */
  shape?: CheckboxShape;
  /** The box's side. Default 20. */
  size?: number;
  /**
   * Makes it a badge on an avatar's corner: the colour around the avatar,
   * swept in as a ring that cuts the badge out of the picture. Unchecked, it
   * draws nothing at all.
   */
  cutoutColor?: ColorValue;
};

/** How much wider than its box a badge's view is, so its ring is not clipped: 24 for 21. */
const CUTOUT_VIEW_RATIO = 24 / 21;

/**
 * The checkbox alone, themed, for a list whose rows are not `Checkbox.Item`s —
 * a tray's option rows, say. The row owns the press and the accessibility
 * state; this only draws, and animates when `checked` changes.
 */
function Mark({
  checked,
  indeterminate = false,
  shape = 'circle',
  size = MARK_SIZE,
  cornerRadius,
  color,
  checkedColor,
  checkColor,
  cutoutColor,
  style,
}: CheckboxMarkProps): ReactElement {
  const palette = useCheckboxPalette();
  const corner =
    shape === 'rounded' ? (cornerRadius ?? (ROUNDED_CORNER * size) / MARK_SIZE) : undefined;
  const side = cutoutColor === undefined ? size + 2 : Math.ceil(size * CUTOUT_VIEW_RATIO);
  return (
    <CheckboxMark
      checked={checked}
      indeterminate={indeterminate}
      size={size}
      {...(corner !== undefined ? { cornerRadius: corner } : {})}
      color={color ?? palette.mark}
      checkedColor={checkedColor ?? palette.markChecked}
      checkColor={checkColor ?? palette.check}
      {...(cutoutColor !== undefined ? { cutoutColor } : {})}
      style={[{ width: side, height: side }, style]}
    />
  );
}

export type CheckboxHeaderProps = {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
};

/** The group's title, in the accent colour, above its options. */
function Header({ children, style }: CheckboxHeaderProps): ReactElement {
  useGroup('Header');
  const palette = useCheckboxPalette();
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

export const Checkbox = {
  Group,
  Item,
  SelectAll,
  Label,
  Indicator,
  Header,
  Mark,
} as const;

const styles = StyleSheet.create({
  row: {
    minHeight: ROW_HEIGHT,
    justifyContent: 'center',
  },
  content: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: ROW_PADDING_LEFT,
    paddingRight: ROW_PADDING_RIGHT,
    gap: MARK_GAP,
  },
  disabled: {
    opacity: DISABLED_OPACITY,
  },
  label: {
    flex: 1,
    fontSize: LABEL_FONT_SIZE,
  },
  indicator: {
    flexShrink: 0,
  },
  separator: {
    position: 'absolute',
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
