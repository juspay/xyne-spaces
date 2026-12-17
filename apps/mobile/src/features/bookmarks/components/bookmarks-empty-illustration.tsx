import type { ComponentType, ReactElement } from 'react';
import { View } from 'react-native';
import Svg, { Defs, Ellipse, G, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useUniwind } from 'uniwind';

import { ICON_SIZE, coral, neutral } from '@/src/design-system';
import { EMPTY_ILLUSTRATION_WIDTH } from '@/src/features/conversation/components/channel-lists/empty-illustration';
import type { GlyphProps } from '@/src/ui/icons';

/** Drawn at 176 × 136, and shown as wide as the channel lists' picture. */
const VIEW_WIDTH = 176;
const VIEW_HEIGHT = 136;
const SCALE = EMPTY_ILLUSTRATION_WIDTH / VIEW_WIDTH;
/** The card leans back by this much, about its middle. */
const CARD_TILT = -5;
/** The glyph's slot on the card, in the drawing's units, after the card's lean. */
const GLYPH = { centreX: 59.3, centreY: 40.9, size: ICON_SIZE.lg } as const;

type Palette = {
  /** The tray, and the card in dark. */
  tray: string;
  /** The tray's well, and the line where its front meets it. */
  well: string;
  card: string;
  /** The edges of the card and the tray. */
  line: string;
  /** The text bars on the card. */
  bar: string;
  glyph: string;
  /** How strong the coral glow under the tray is. */
  glow: number;
};

/** Greys off the neutral ramp; in dark the card is a surface, as the screen's cards are. */
const PALETTE: Readonly<Record<'light' | 'dark', Palette>> = {
  light: {
    tray: neutral[100],
    well: neutral[200],
    card: neutral[0],
    line: neutral[300],
    bar: neutral[200],
    glyph: neutral[400],
    glow: 0.12,
  },
  dark: {
    tray: neutral[800],
    well: neutral[900],
    card: neutral[800],
    line: neutral[700],
    bar: neutral[700],
    glyph: neutral[500],
    glow: 0.16,
  },
};

/**
 * Bookmarks' empty picture: the channel lists' card in a tray, redrawn
 * plainer — flat shapes, one tilt, the tab's glyph and two text bars on the
 * card, and a soft coral glow under the tray. The channel lists keep their own.
 */
export function BookmarksEmptyIllustration({
  icon,
}: {
  icon: ComponentType<GlyphProps>;
}): ReactElement {
  const Icon = icon;
  const { theme } = useUniwind();
  const palette = PALETTE[theme === 'dark' ? 'dark' : 'light'];

  return (
    <View>
      <Svg
        width={EMPTY_ILLUSTRATION_WIDTH}
        height={VIEW_HEIGHT * SCALE}
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        fill='none'
      >
        <Defs>
          <RadialGradient id='glow' cx='0.5' cy='0.5' r='0.5'>
            <Stop offset='0' stopColor={coral[500]} stopOpacity={palette.glow} />
            <Stop offset='1' stopColor={coral[500]} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Ellipse cx={88} cy={122} rx={84} ry={14} fill='url(#glow)' />
        <Rect
          x={8.5}
          y={62.5}
          width={159}
          height={58}
          rx={15.5}
          fill={palette.tray}
          stroke={palette.line}
        />
        <Rect x={20} y={70} width={136} height={30} rx={9} fill={palette.well} />
        <G transform={`rotate(${CARD_TILT} 88 52)`}>
          <Rect
            x={38.5}
            y={12.5}
            width={99}
            height={74}
            rx={13.5}
            fill={palette.card}
            stroke={palette.line}
          />
          <Rect x={82} y={31} width={42} height={7} rx={3.5} fill={palette.bar} />
          <Rect x={82} y={44} width={28} height={7} rx={3.5} fill={palette.bar} />
        </G>
        {/* The tray's front, over the card's foot. */}
        <Path
          d='M8.5 92V105a15.5 15.5 0 0 0 15.5 15.5h128a15.5 15.5 0 0 0 15.5-15.5V92z'
          fill={palette.tray}
        />
        <Path d='M8.5 92h159' stroke={palette.well} />
        <Path
          d='M8.5 92V105a15.5 15.5 0 0 0 15.5 15.5h128a15.5 15.5 0 0 0 15.5-15.5V92'
          stroke={palette.line}
        />
      </Svg>
      {/* Laid over the drawing, leaning with the card. */}
      <View
        pointerEvents='none'
        className='absolute'
        style={{
          left: GLYPH.centreX * SCALE - GLYPH.size / 2,
          top: GLYPH.centreY * SCALE - GLYPH.size / 2,
          transform: [{ rotate: `${CARD_TILT}deg` }],
        }}
      >
        <Icon size={GLYPH.size} color={palette.glyph} />
      </View>
    </View>
  );
}
