import { useMemo, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { Tray, useTray } from '@/src/ui/tray';
import { WheelPicker } from '@/src/ui/wheel-picker';
import { haptics } from '@/src/utils/haptics';

import {
  MONTH_NAMES,
  birthYears,
  birthdayLimits,
  initialBirthday,
  shownBirthday,
  type BirthdayParts,
} from './utils/birthday';

const VIEW_ID = 'birthday';
/** Keeps the close button off the card's rounded corner; the card has no padding of its own. */
const HEADER_TOP_PADDING = 16;
const FOOTER_PADDING = 16;
const FOOTER_BUTTON_HEIGHT = 48;

/** Labels for 1…n, made once for the longest month and sliced. */
const DAY_LABELS = Array.from({ length: 31 }, (_, index) => String(index + 1));

type BirthdayTrayProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The saved birthday, which the wheels start on. */
  value: Date | null;
  onSave: (date: Date) => void;
};

/** A tray of day, month and year wheels for picking a birthday, with Save at the bottom. */
export function BirthdayTray({
  open,
  onOpenChange,
  value,
  onSave,
}: BirthdayTrayProps): ReactElement {
  return (
    <Tray.Root open={open} onOpenChange={onOpenChange}>
      {/*
        Not draggable: the card's drag-to-dismiss takes every vertical swipe
        that isn't over a native scroller, and the wheels are not one. Close,
        the backdrop and Back still dismiss it.
      */}
      <Tray.Content draggable={false}>
        {/* Mounted per open, so the wheels start from the saved birthday each time. */}
        {open ? <BirthdayTrayView value={value} onSave={onSave} /> : null}
      </Tray.Content>
    </Tray.Root>
  );
}

function BirthdayTrayView({
  value,
  onSave,
}: Pick<BirthdayTrayProps, 'value' | 'onSave'>): ReactElement {
  const { close } = useTray();
  const foreground = useCSSVariable(cssVar('text-default')) as string;
  const surface = useCSSVariable(cssVar('container-surface')) as string;
  const accent = useCSSVariable(cssVar('accent-container-fill')) as string;
  const accentForeground = useCSSVariable(cssVar('text-on-accent')) as string;

  const [today] = useState(() => new Date());
  const [picked, setPicked] = useState<BirthdayParts>(() => initialBirthday(value, today));
  const shown = shownBirthday(picked, today);
  const { first: firstYear, last: lastYear } = birthYears(today);
  const { lastMonth, lastDay } = birthdayLimits(shown.year, shown.month, today);

  const years = useMemo(
    () => Array.from({ length: lastYear - firstYear + 1 }, (_, index) => String(firstYear + index)),
    [firstYear, lastYear],
  );
  const months = useMemo(() => MONTH_NAMES.slice(0, lastMonth + 1), [lastMonth]);
  const days = useMemo(() => DAY_LABELS.slice(0, lastDay), [lastDay]);

  const save = (): void => {
    void haptics.success();
    onSave(new Date(shown.year, shown.month, shown.day));
    close();
  };

  return (
    <>
      <Tray.Header style={styles.header}>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Cancel'
          hitSlop={8}
          onPress={() => {
            void haptics.buttonTap();
            close();
          }}
          style={[styles.close, { backgroundColor: surface }]}
        >
          <X size={18} color={foreground} />
        </Pressable>
        <Text style={[styles.title, { color: foreground }]}>Birthday</Text>
        {/* Balances the close button so the title stays optically centred. */}
        <View style={styles.close} />
      </Tray.Header>

      <Tray.Body>
        <Tray.View name={VIEW_ID}>
          <View style={styles.wheels}>
            <WheelPicker>
              <WheelPicker.Column
                accessibilityLabel='Day'
                items={days}
                value={shown.day - 1}
                onValueChange={index => setPicked(current => ({ ...current, day: index + 1 }))}
                flex={1}
                textOffset={10}
              />
              <WheelPicker.Column
                accessibilityLabel='Month'
                items={months}
                value={shown.month}
                onValueChange={index => setPicked(current => ({ ...current, month: index }))}
                flex={2}
                textOffset={-10}
              />
              <WheelPicker.Column
                accessibilityLabel='Year'
                items={years}
                value={shown.year - firstYear}
                onValueChange={index =>
                  setPicked(current => ({ ...current, year: firstYear + index }))
                }
                flex={1}
                textOffset={-24}
              />
            </WheelPicker>
          </View>
        </Tray.View>
      </Tray.Body>

      <Tray.Footer>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Save birthday'
          onPress={save}
          style={({ pressed }) => [
            styles.save,
            { backgroundColor: accent, transform: [{ scale: pressed ? 0.98 : 1 }] },
          ]}
        >
          <Text style={[styles.saveLabel, { color: accentForeground }]}>Save</Text>
        </Pressable>
      </Tray.Footer>
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: HEADER_TOP_PADDING,
    paddingBottom: 4,
  },
  close: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
  },
  wheels: {
    marginVertical: 12,
  },
  save: {
    marginHorizontal: 16,
    marginVertical: FOOTER_PADDING,
    height: FOOTER_BUTTON_HEIGHT,
    borderRadius: FOOTER_BUTTON_HEIGHT / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveLabel: {
    fontSize: 16,
    fontWeight: '600',
  },
});
