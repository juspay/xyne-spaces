import { useEffect, useId, type ComponentType, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { OPACITY, FONTS, TEXT_STYLE, cssVar } from '@/src/design-system';
import { useGlassColors } from '@/src/ui/glass-button';

import {
  MENU_ITEM_HEIGHT,
  MENU_ITEM_ICON_GAP,
  MENU_ITEM_ICON_SIZE,
  MENU_ITEM_PADDING_X,
  MENU_SEPARATOR_HEIGHT,
} from './constants';
import { useDropdownMenu } from './context';

type MenuIcon = ComponentType<{ size?: number; color?: string }>;

type DropdownMenuItemProps = {
  /** The row's label. */
  children: string;
  onSelect: () => void;
  /** An icon component, drawn at the row's start (a Lucide icon, for one). */
  icon?: MenuIcon;
  /** Marks an action that removes or resets something. */
  destructive?: boolean;
  disabled?: boolean;
};

/** A row of the menu. Picking it closes the menu and runs `onSelect`. */
function DropdownMenuItem(props: DropdownMenuItemProps): ReactElement {
  const { children, onSelect, icon: Icon, destructive = false, disabled = false } = props;
  const { motion, select, registerItem } = useDropdownMenu('DropdownMenu.Item');
  const { highlighted, itemSpans } = motion;
  const id = useId();
  const colors = useGlassColors();
  const accent = useCSSVariable(cssVar('accent')) as string;
  const color = destructive ? accent : colors.foreground;

  useEffect(() => {
    if (disabled) return;
    registerItem(id, onSelect);
    return (): void => registerItem(id, null);
  }, [disabled, id, onSelect, registerItem]);

  // A disabled row has no span, so a dragging finger never lands on it.
  useEffect(() => {
    if (disabled) return;
    return (): void => {
      itemSpans.modify(spans => {
        'worklet';
        delete spans[id];
        return spans;
      });
    };
  }, [disabled, id, itemSpans]);

  const onLayout = (event: LayoutChangeEvent): void => {
    if (disabled) return;
    const { y, height } = event.nativeEvent.layout;
    itemSpans.modify(spans => {
      'worklet';
      spans[id] = { top: y, bottom: y + height };
      return spans;
    });
  };

  const dragHighlightAnimatedStyle = useAnimatedStyle(() => ({
    opacity: highlighted.get() === id ? 1 : 0,
  }));

  return (
    <Pressable
      onPress={() => select(id)}
      onLayout={onLayout}
      disabled={disabled}
      accessibilityRole='menuitem'
      accessibilityState={{ disabled }}
      style={disabled ? styles.disabled : undefined}
    >
      {({ pressed }) => (
        <>
          <Animated.View
            pointerEvents='none'
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: colors.highlight },
              dragHighlightAnimatedStyle,
            ]}
          />
          {pressed ? (
            <View
              pointerEvents='none'
              style={[StyleSheet.absoluteFill, { backgroundColor: colors.highlight }]}
            />
          ) : null}
          <View style={styles.row}>
            {Icon ? (
              <View style={styles.icon}>
                <Icon size={MENU_ITEM_ICON_SIZE} color={color} />
              </View>
            ) : null}
            <Text style={[styles.label, { color }]} numberOfLines={1}>
              {children}
            </Text>
          </View>
        </>
      )}
    </Pressable>
  );
}

/** A gap between groups of rows. */
function DropdownMenuSeparator(): ReactElement {
  const colors = useGlassColors();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility='no'
      style={[styles.separator, { backgroundColor: colors.highlight }]}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    height: MENU_ITEM_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: MENU_ITEM_PADDING_X,
  },
  icon: {
    width: MENU_ITEM_ICON_SIZE,
    marginRight: MENU_ITEM_ICON_GAP,
    alignItems: 'center',
  },
  label: {
    flexShrink: 1,
    ...TEXT_STYLE.body,
    fontFamily: FONTS.normal,
  },
  separator: {
    height: MENU_SEPARATOR_HEIGHT,
  },
  disabled: {
    opacity: OPACITY.disabled,
  },
});

export { DropdownMenuItem, DropdownMenuSeparator };
