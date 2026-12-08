import { Moon, Smartphone, Sun, type LucideIcon } from 'lucide-react-native';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactElement,
  type RefObject,
} from 'react';
import { Pressable, ScrollView, Text, View, type LayoutChangeEvent } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { revealThemeChange } from '@/modules/xyne-theme-reveal';
import {
  THEMES,
  THEME_IDS,
  cssVar,
  resolveTheme,
  setThemeId,
  setThemeMode,
  theme$,
  useResolvedMode,
  useThemeId,
  useThemeMode,
  type ModePreference,
  type ThemeId,
  type ThemeMode,
  type TileGradient,
} from '@/src/design-system';
import { SETTINGS_ROW_INSET } from '@/src/features/settings/constants';
import {
  SettingsCard,
  SettingsIconTile,
  SettingsRow,
  SettingsSectionHeader,
} from '@/src/features/settings/settings-list';
import { SettingsScreen } from '@/src/features/settings/settings-screen';
import {
  releaseTabsAfterTransition,
  setTabsAside,
} from '@/src/features/settings/theme-screen-open';
import { Radio } from '@/src/ui/radio';
import { SelectionOutline } from '@/src/ui/selection-outline';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

// ─── Reveal ──────────────────────────────────────────────────────────────────

type Point = { x: number; y: number };

/** Where the last finger on this screen landed, in window coordinates. */
const LastTouchContext = createContext<RefObject<Point> | null>(null);

/**
 * Applies a theme change under a picture of the screen and reveals it in a
 * circle from the finger. Going light draws the dark picture back into the
 * finger; anything else grows the new look out from it.
 */
function useRevealChange(): (towardsLight: boolean, change: () => void) => void {
  const lastTouch = useContext(LastTouchContext);
  return (towardsLight: boolean, change: () => void): void => {
    void revealThemeChange(lastTouch?.current ?? { x: 0, y: 0 }, !towardsLight, () => {
      setTabsAside();
      change();
    });
  };
}

// ─── Theme cards ─────────────────────────────────────────────────────────────

/** The preview inside the outline. */
const CARD_WIDTH = 76;
const CARD_HEIGHT = 92;
const CARD_RADIUS = 10;
/** The outline sits this far outside the preview, and grows in from it. */
const OUTLINE_GAP = 4;
const OUTLINE_STROKE = 2;
const OUTLINE_RADIUS = CARD_RADIUS + OUTLINE_GAP;
const CELL_WIDTH = CARD_WIDTH + OUTLINE_GAP * 2;
const CELL_GAP = 6;
/** The first preview lines up with the rows' tiles; its outline takes the rest. */
const LIST_PADDING = SETTINGS_ROW_INSET - OUTLINE_GAP;

/**
 * One theme, as a little screen in it: a message of yours in the accent, one
 * from someone else in grey, and accent words on an accent plate — the three
 * places a theme shows.
 */
function ThemePreview({ id, mode }: { id: ThemeId; mode: ThemeMode }): ReactElement {
  const { roles } = useMemo(() => resolveTheme(id, mode), [id, mode]);

  return (
    <View
      style={{
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
        borderRadius: CARD_RADIUS,
        borderCurve: 'continuous',
        backgroundColor: roles['surface-default'],
        borderColor: roles['outline-low'],
        borderWidth: 1,
        padding: 8,
        justifyContent: 'space-between',
      }}
    >
      <View
        style={{
          alignSelf: 'flex-end',
          width: 40,
          height: 18,
          borderRadius: 9,
          backgroundColor: roles['accent-container-fill'],
        }}
      />
      <View
        style={{
          alignSelf: 'flex-start',
          width: 46,
          height: 18,
          borderRadius: 9,
          backgroundColor: roles['container-surface-high'],
        }}
      />
      <View
        style={{
          alignSelf: 'center',
          paddingHorizontal: 8,
          height: 22,
          borderRadius: 6,
          justifyContent: 'center',
          backgroundColor: roles['accent-container-low'],
        }}
      >
        <Text style={{ fontSize: 13, fontWeight: '600', color: roles['accent-text'] }}>Aa</Text>
      </View>
    </View>
  );
}

function ThemeCard({
  id,
  mode,
  selected,
  onSelect,
}: {
  id: ThemeId;
  mode: ThemeMode;
  selected: boolean;
  onSelect: (id: ThemeId) => void;
}): ReactElement {
  const outlineColor = useCSSVariable(cssVar('accent-container-fill')) as string;
  const label = THEMES[id].label;

  return (
    <Pressable
      accessibilityRole='radio'
      accessibilityState={{ checked: selected }}
      accessibilityLabel={`${label} theme`}
      onPress={() => onSelect(id)}
      style={({ pressed }) => ({
        width: CELL_WIDTH,
        alignItems: 'center',
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <View style={{ padding: OUTLINE_GAP }}>
        <ThemePreview id={id} mode={mode} />
        <SelectionOutline
          selected={selected}
          color={outlineColor}
          strokeWidth={OUTLINE_STROKE}
          cornerRadius={OUTLINE_RADIUS}
          gap={OUTLINE_GAP}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        />
      </View>
      <Text
        numberOfLines={1}
        className={cn(
          'mt-1.5 text-[13px]',
          selected ? 'font-semibold text-spaces-accent-text' : 'text-spaces-text-low',
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * The themes side by side, scrolling sideways. Choosing one applies it at
 * once — the whole app recolours behind the list — and brings it into view,
 * so a card half off the edge is never the selected one.
 */
function ColorThemeList(): ReactElement {
  const selected = useThemeId();
  const mode = useResolvedMode();
  const scrollRef = useRef<ScrollView>(null);
  const viewportWidth = useRef(0);

  const cellX = (index: number): number => LIST_PADDING + index * (CELL_WIDTH + CELL_GAP);

  const revealChange = useRevealChange();

  const reveal = useCallback((id: ThemeId, animated: boolean) => {
    const index = THEME_IDS.indexOf(id);
    if (index < 0 || viewportWidth.current === 0) return;
    const centred = cellX(index) - (viewportWidth.current - CELL_WIDTH) / 2;
    scrollRef.current?.scrollTo({ x: Math.max(0, centred), animated });
  }, []);

  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const first = viewportWidth.current === 0;
      viewportWidth.current = event.nativeEvent.layout.width;
      if (first) reveal(selected, false);
    },
    [reveal, selected],
  );

  const onSelect = useCallback(
    (id: ThemeId) => {
      if (id === selected) return;
      void haptics.selection();
      revealChange(false, () => setThemeId(id));
      reveal(id, true);
    },
    [reveal, revealChange, selected],
  );

  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      onLayout={onLayout}
      contentContainerStyle={{ paddingHorizontal: LIST_PADDING, paddingBottom: 14, gap: CELL_GAP }}
      accessibilityRole='radiogroup'
      accessibilityLabel='Color theme'
    >
      {THEME_IDS.map(id => (
        <ThemeCard key={id} id={id} mode={mode} selected={id === selected} onSelect={onSelect} />
      ))}
    </ScrollView>
  );
}

// ─── Appearance ──────────────────────────────────────────────────────────────

const MODES: readonly {
  value: ModePreference;
  label: string;
  description: string;
  icon: LucideIcon;
  tile: TileGradient;
}[] = [
  {
    value: 'system',
    label: 'System',
    description: 'Match your device',
    icon: Smartphone,
    tile: 'gray',
  },
  { value: 'light', label: 'Light', description: 'Always light', icon: Sun, tile: 'orange' },
  { value: 'dark', label: 'Dark', description: 'Always dark', icon: Moon, tile: 'blueDeep' },
];

/**
 * Settings › Theme: the accent, and light or dark.
 *
 * Both apply as they are tapped, with nothing to save — the screen recolours
 * under the finger, which is the preview.
 */
/** The mode a preference puts on screen. */
function resolvePreference(preference: ModePreference): ThemeMode {
  return preference === 'system' ? theme$.systemScheme.peek() : preference;
}

function AppearanceRows(): ReactElement {
  const selectedMode = useThemeMode();
  const revealChange = useRevealChange();

  return (
    <>
      {MODES.map(option => {
        const isSelected = selectedMode === option.value;
        return (
          <SettingsRow
            key={option.value}
            leading={<SettingsIconTile icon={option.icon} color={option.tile} />}
            title={option.label}
            subtitle={option.description}
            checked={isSelected}
            onPress={() => {
              // No haptic here: the row plays its own on press-in.
              if (isSelected) return;
              const from = theme$.mode.peek();
              const to = resolvePreference(option.value);
              // The same mode on screen (System while the device matches):
              // nothing to reveal or set aside.
              if (from === to) {
                setThemeMode(option.value);
                return;
              }
              revealChange(to === 'light', () => setThemeMode(option.value));
            }}
            trailing={<Radio checked={isSelected} />}
          />
        );
      })}
    </>
  );
}

export default function ThemeSettingsScreen(): ReactElement {
  const lastTouch = useRef<Point>({ x: 0, y: 0 });

  // Only a theme change sets the tabs aside; they come back once this
  // screen's closing animation is over, so their catch-up never holds up Back.
  useEffect(() => releaseTabsAfterTransition, []);

  return (
    <LastTouchContext.Provider value={lastTouch}>
      <View
        style={{ flex: 1 }}
        onTouchStart={event => {
          lastTouch.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
        }}
      >
        <SettingsScreen title='Theme'>
          <SettingsCard>
            <SettingsSectionHeader>Color theme</SettingsSectionHeader>
            <ColorThemeList />
          </SettingsCard>

          <SettingsCard>
            <SettingsSectionHeader>Appearance</SettingsSectionHeader>
            <AppearanceRows />
          </SettingsCard>
        </SettingsScreen>
      </View>
    </LastTouchContext.Provider>
  );
}
