import { useCallback, useMemo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';
import { X } from 'lucide-react-native';

import { ICON_SIZE, cssVar, FONTS, TEXT_STYLE } from '@/src/design-system';
import {
  fromDragOrder,
  peekTabLayout,
  saveTabLayout,
  toDragOrder,
} from '@/src/features/bottom-navigation';
import { Tray, useTray, useTrayBodySpace } from '@/src/ui/tray';
import { haptics } from '@/src/utils/haptics';

import { CustomizeList, type CustomizeListPalette } from './customize-list';

const VIEW_ID = 'customize';

/**
 * Taller than the button it holds by the top padding, which is what keeps the
 * close button off the card's rounded corner — Morphlet's card has no inner
 * padding of its own, so the corner would otherwise clip the circle.
 */
const HEADER_TOP_PADDING = 16;
const HEADER_HEIGHT = HEADER_TOP_PADDING + 36 + 12;
const FOOTER_BUTTON_HEIGHT = 48;
const FOOTER_PADDING = 16;
/** Header, plus the button and the even gap above and below it. */
const CHROME_HEIGHT = HEADER_HEIGHT + FOOTER_BUTTON_HEIGHT + FOOTER_PADDING * 2;

/**
 * Customize, as the tray's content: header, view, pinned footer.
 *
 * Exports the content rather than its own `<Tray.Root>`: the shell owns the
 * tray so the bar's menu button can open it, and so this feature never has to
 * import the navigation feature that imports it back.
 */
export function CustomizeTrayView(): ReactElement {
  const { close } = useTray();
  const accent = useCSSVariable(cssVar('accent')) as string;
  const accentForeground = useCSSVariable(cssVar('accent-foreground')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const separator = useCSSVariable(cssVar('separator')) as string;
  /**
   * Solid fills, not the foreground at an alpha: a resting row has to read as
   * a block against the sheet, and a lifted one as clearly picked up off it.
   * An alpha gave neither — the rows underneath showed through the lift.
   */
  const rowFill = useCSSVariable(cssVar('surface')) as string;
  const liftedFill = useCSSVariable(cssVar('surface-secondary')) as string;

  const palette: CustomizeListPalette = useMemo(
    () => ({
      groupBackground: rowFill,
      liftedBackground: liftedFill,
      separator,
      label: foreground,
      icon: foreground,
      handle: foreground,
      sectionLabel: muted,
      emptyGroupBackground: rowFill,
      emptyGroupLabel: muted,
    }),
    [foreground, liftedFill, muted, rowFill, separator],
  );

  /**
   * The working copy. A shared value so a drag mutates it on the UI thread
   * without a single React render, and read back once on Save.
   */
  const order = useSharedValue<string[]>(toDragOrder(peekTabLayout()));

  /**
   * The list is a scroller, so it needs a height — unbounded inside an
   * auto-sizing sheet it reports zero and collapses it. Asking the tray how much
   * room is left, rather than hardcoding one, is what keeps the footer on screen
   * when the catalog is long enough to hit the sheet's ceiling.
   */
  const listHeight = useTrayBodySpace(CHROME_HEIGHT);

  const cancel = useCallback(() => {
    void haptics.buttonTap();
    close();
  }, [close]);

  const save = useCallback(() => {
    void haptics.success();
    saveTabLayout(fromDragOrder(order.get()));
    close();
  }, [close, order]);

  return (
    <>
      <Tray.Header style={styles.header}>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Cancel'
          hitSlop={8}
          onPress={cancel}
          style={[styles.close, { backgroundColor: rowFill }]}
        >
          <X size={ICON_SIZE.md} color={foreground} />
        </Pressable>
        <Text style={[styles.title, { color: foreground }]}>Customize</Text>
        {/* Balances the close button so the title stays optically centred. */}
        <View style={styles.close} />
      </Tray.Header>

      <Tray.Body>
        <Tray.View name={VIEW_ID}>
          <View style={{ height: listHeight }}>
            <CustomizeList order={order} palette={palette} />
          </View>
        </Tray.View>
      </Tray.Body>

      <Tray.Footer>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Save'
          onPress={save}
          style={[styles.save, { backgroundColor: accent }]}
        >
          <Text style={[styles.saveLabel, { color: accentForeground }]}>Save</Text>
        </Pressable>
      </Tray.Footer>
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    // Stated, not implied by the 36pt button plus its padding: the space
    // reservation above reads this number, and the two must not drift.
    height: HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: HEADER_TOP_PADDING,
    paddingBottom: 12,
  },
  close: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...TEXT_STYLE.h3,
    fontFamily: FONTS.semibold,
  },
  save: {
    marginHorizontal: 16,
    // Even above and below. The sheet adds the safe-area inset outside this.
    marginVertical: FOOTER_PADDING,
    height: FOOTER_BUTTON_HEIGHT,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveLabel: {
    ...TEXT_STYLE.h4,
    fontFamily: FONTS.semibold,
  },
});
