/* eslint-disable @typescript-eslint/naming-convention -- token keys are the design file's names: ramp steps (`50`…`950`) and role paths (`text-low`). */
/**
 * The palette: the raw steps every role points to. Designs never use a step
 * directly — they use a role, and the role picks the step.
 *
 * With `themes.ts`, the only files in the app allowed to hold a colour
 * literal. A re-palette is a change here, not a sweep through every screen.
 *
 * Each hue has two ramps on the usual 50–950 scale. The light ramp runs from
 * near-white to near-black and serves the light mode; the dark ramp runs the
 * other way, from near-black to near-white, and serves the dark mode — so the
 * same step number means "about this far from the page" in either.
 *
 * Steps a role uses were read from the design file; the rest follow the ramp
 * and are due for the design file's exact values.
 */

type Ramp = {
  50: string;
  100: string;
  200: string;
  300: string;
  400: string;
  500: string;
  600: string;
  700: string;
  800: string;
  900: string;
  950: string;
};

type Hue = { light: Ramp; dark: Ramp };

/**
 * The neutral. Untinted in both modes. The dark ramp starts at the night page
 * and climbs from it, so its first steps are the plates, trays and fields that
 * sit just above the page.
 */
export const grey = {
  light: {
    50: '#FAFAFA',
    100: '#F6F6F6',
    200: '#F2F2F2',
    300: '#E9E9EA',
    350: '#D6D6D8',
    400: '#BCBCBF',
    500: '#A2A1A6',
    600: '#8A898F',
    700: '#706F74',
    800: '#4F4E54',
    900: '#3A393F',
    950: '#232229',
  },
  dark: {
    50: '#181819',
    100: '#1E1E1E',
    200: '#242426',
    300: '#2D2D2D',
    350: '#383838',
    400: '#3B3B3B',
    500: '#4B4B4B',
    600: '#656565',
    700: '#848484',
    800: '#A9A9A9',
    900: '#CACACA',
    950: '#E8E8E8',
  },
} as const satisfies { light: Ramp & { 350: string }; dark: Ramp & { 350: string } };

export const blue = {
  light: {
    50: '#F6F9FF',
    100: '#E6F0FC',
    200: '#DCE7FA',
    300: '#C6D8F8',
    400: '#9FBEF5',
    500: '#79A2F2',
    600: '#4F84EC',
    700: '#1A73E8',
    800: '#2557B3',
    900: '#1E3F86',
    950: '#13285A',
  },
  dark: {
    50: '#0A0E14',
    100: '#0F131A',
    200: '#121A2A',
    300: '#162134',
    400: '#1E2D4F',
    500: '#3A5591',
    600: '#4673CF',
    700: '#4D8DFA',
    800: '#82AAF6',
    900: '#B3CBF9',
    950: '#DCE7FC',
  },
} as const satisfies Hue;

export const orange = {
  light: {
    50: '#FEFBF7',
    100: '#FBF4EE',
    200: '#FCEEDE',
    300: '#F2E2D3',
    400: '#E8BE97',
    500: '#E38A48',
    600: '#C2610C',
    700: '#9E521F',
    800: '#82411B',
    900: '#683015',
    950: '#4A1F0D',
  },
  dark: {
    50: '#120D06',
    100: '#1A130B',
    200: '#231C13',
    300: '#2D2213',
    400: '#342716',
    500: '#6E5333',
    600: '#9C6E33',
    700: '#C88A3A',
    800: '#F0A03C',
    900: '#F3BE8A',
    950: '#F9DFCB',
  },
} as const satisfies Hue;

export const green = {
  light: {
    50: '#F4FBF5',
    100: '#E0F5E4',
    200: '#D0EBD5',
    300: '#B4DEBC',
    400: '#8DC895',
    500: '#3FA362',
    600: '#317A4A',
    700: '#346840',
    800: '#2B5735',
    900: '#22442A',
    950: '#1A3020',
  },
  dark: {
    50: '#0A140C',
    100: '#0D1C10',
    200: '#0F2714',
    300: '#1A3420',
    400: '#254A2E',
    500: '#3D7049',
    600: '#3FA362',
    700: '#7CC490',
    800: '#A7D7AD',
    900: '#C8E6CB',
    950: '#E2F2E3',
  },
} as const satisfies Hue;

export const purple = {
  light: {
    50: '#FAF8FE',
    100: '#F3EFFD',
    200: '#EDE5FE',
    300: '#DCCFFA',
    400: '#C4ACF8',
    500: '#AD86F5',
    600: '#9668E2',
    700: '#7E55C4',
    800: '#673D9E',
    900: '#4B2C79',
    950: '#2F1E50',
  },
  dark: {
    50: '#100D18',
    100: '#151022',
    200: '#211633',
    300: '#2A1D44',
    400: '#3A2563',
    500: '#6B48A8',
    600: '#8C64D8',
    700: '#A982F5',
    800: '#C4A3FF',
    900: '#D8C8FA',
    950: '#EAE2FD',
  },
} as const satisfies Hue;

export const teal = {
  light: {
    50: '#F2FCFB',
    100: '#E2F9F7',
    200: '#D3EEEB',
    300: '#B7E2DE',
    400: '#8ECFC8',
    500: '#5FB8AE',
    600: '#3E9C94',
    700: '#36807A',
    800: '#0E6B66',
    900: '#1D4F4B',
    950: '#133432',
  },
  dark: {
    50: '#071412',
    100: '#0A1C19',
    200: '#01231F',
    300: '#0F2E2A',
    400: '#173F3A',
    500: '#2E6F6A',
    600: '#3E958F',
    700: '#4EB1AC',
    800: '#5DCCC6',
    900: '#A5DDD9',
    950: '#D2F2EF',
  },
} as const satisfies Hue;

export const yellow = {
  light: {
    50: '#FEFAEE',
    100: '#FDF3DA',
    200: '#FBE7BE',
    300: '#F4D493',
    400: '#F5B301',
    500: '#D59A2F',
    600: '#B47F2A',
    700: '#8F6722',
    800: '#6E501B',
    900: '#523B12',
    950: '#36270B',
  },
  dark: {
    50: '#120E04',
    100: '#1A1404',
    200: '#271B00',
    300: '#352400',
    400: '#3F2E0B',
    500: '#7B5C1E',
    600: '#A27A28',
    700: '#C8962F',
    800: '#DDA93A',
    900: '#F7C53F',
    950: '#F7E2A4',
  },
} as const satisfies Hue;

export const red = {
  light: {
    50: '#FDF9F9',
    100: '#FCF0F0',
    200: '#FFE8E8',
    300: '#F8D3D3',
    400: '#EFB0AD',
    500: '#E68A85',
    600: '#D9685F',
    700: '#D0453B',
    800: '#B5302A',
    900: '#8A2723',
    950: '#5C1A18',
  },
  dark: {
    50: '#170807',
    100: '#290C07',
    200: '#2E1110',
    300: '#3B1714',
    400: '#561D1A',
    500: '#9B3A33',
    600: '#C9534A',
    700: '#FF6B5E',
    800: '#EE9A92',
    900: '#F3BDB8',
    950: '#F9DEDB',
  },
} as const satisfies Hue;

export const coral = {
  light: {
    50: '#FEFAF9',
    100: '#FCF0EE',
    200: '#F8DFDC',
    300: '#F2C8C3',
    400: '#EAA39C',
    500: '#F0716A',
    600: '#C9524B',
    700: '#A44740',
    800: '#823A34',
    900: '#66302B',
    950: '#4A221F',
  },
  dark: {
    50: '#201516',
    100: '#2B1B1B',
    200: '#2F2324',
    300: '#3A2B2C',
    400: '#523334',
    500: '#8E4E4C',
    600: '#B95E5A',
    700: '#E0716A',
    800: '#FF9A94',
    900: '#F4C1BD',
    950: '#F9E1DF',
  },
} as const satisfies Hue;

export const amber = {
  light: {
    50: '#FEFAF5',
    100: '#FDF1E2',
    200: '#F9E4CB',
    300: '#F0D0A8',
    400: '#E4B57A',
    500: '#D2994A',
    600: '#B57B2D',
    700: '#976023',
    800: '#7A4C1C',
    900: '#5C3815',
    950: '#3E260D',
  },
  dark: {
    50: '#19130A',
    100: '#1F180C',
    200: '#2A1F0F',
    300: '#352712',
    400: '#4A3416',
    500: '#855A21',
    600: '#AC762A',
    700: '#CF9235',
    800: '#DDAA62',
    900: '#EBCA97',
    950: '#F8E3C6',
  },
} as const satisfies Hue;

export const indigo = {
  light: {
    50: '#F8F9FE',
    100: '#EEF0FD',
    200: '#E0E3FA',
    300: '#CCD2F7',
    400: '#ABB4F4',
    500: '#8C97F0',
    600: '#717CE4',
    700: '#5F66C8',
    800: '#4A4FA3',
    900: '#353A79',
    950: '#232755',
  },
  dark: {
    50: '#12141E',
    100: '#161A2A',
    200: '#1B2036',
    300: '#212844',
    400: '#2B3560',
    500: '#4A55A4',
    600: '#636ECC',
    700: '#7C86DA',
    800: '#9AA3EE',
    900: '#BEC5F7',
    950: '#DFE3FB',
  },
} as const satisfies Hue;

export const pink = {
  light: {
    50: '#FDF8FA',
    100: '#FBEEF3',
    200: '#F6DDE8',
    300: '#F1C4D8',
    400: '#EBA1C4',
    500: '#DE78AC',
    600: '#C8539A',
    700: '#A63F7E',
    800: '#852F63',
    900: '#66234C',
    950: '#461834',
  },
  dark: {
    50: '#1A1015',
    100: '#23141C',
    200: '#2E1824',
    300: '#3B1D2E',
    400: '#52223F',
    500: '#8F3367',
    600: '#C04B8E',
    700: '#DE65A6',
    800: '#EC8FBF',
    900: '#F3BCD7',
    950: '#F9E1EC',
  },
} as const satisfies Hue;

/** The opacity steps, in percent, both alpha ramps share. */
export const ALPHA_STEPS = [
  2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 26, 30, 40, 50, 60, 70, 78, 80,
  86, 90, 92,
] as const;

export type AlphaStep = (typeof ALPHA_STEPS)[number];

/** `#RRGGBB` at `percent` opacity, as `#RRGGBBAA`. */
export function withOpacity(hex: string, percent: number): string {
  const alpha = Math.round((percent / 100) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return `${hex.slice(0, 7).toUpperCase()}${alpha}`;
}

function alphaRamp(hex: string): Record<AlphaStep, string> {
  return Object.fromEntries(ALPHA_STEPS.map(step => [step, withOpacity(hex, step)])) as Record<
    AlphaStep,
    string
  >;
}

export const white = '#FFFFFF';
export const black = '#000000';

/** Black at each step: lines, washes and scrims over the light mode. */
export const alphaBlack = alphaRamp(black);

/** White at each step: lines and washes over the dark mode. */
export const alphaWhite = alphaRamp(white);

/** Translucent greys for frosted surfaces. */
export const alphaGrey = {
  'light-50-78': withOpacity(grey.light[50], 78),
  'dark-100-78': withOpacity(grey.dark[100], 78),
  'dark-100-86': withOpacity(grey.dark[100], 86),
} as const;

/**
 * The pages: a screen's own background, and the page under a screen of grouped
 * cards. Neutral and off the grey ramp on purpose: a charcoal night page rather
 * than the ramp's near-black ink, with the grouped page set apart from its
 * cards — greyer than them by day, black beneath them at night.
 */
export const page = {
  light: { default: '#FFFFFF', grouped: '#F1F1F3' },
  dark: { default: '#181819', grouped: '#000000' },
} as const;

/**
 * Two-stop fills for the small rounded icon tiles that mark a row's kind, as
 * [top, bottom]. Each is one hue, a touch lighter at the top. The same in
 * light and dark, because a tile carries its own white glyph.
 */
export const tileGradient = {
  blue: ['#1CA5ED', '#1488E1'],
  blueDeep: ['#4F85F6', '#3568E8'],
  cyan: ['#32C0CE', '#1D9CC6'],
  green: ['#55CA47', '#27B434'],
  orange: ['#F09F1B', '#E18A11'],
  orangeDeep: ['#F28B31', '#E26314'],
  red: ['#F45255', '#DF3955'],
  purple: ['#C46EF4', '#9F55DF'],
  gray: ['#8699AA', '#6E8397'],
} as const satisfies Record<string, readonly [string, string]>;

export type TileGradient = keyof typeof tileGradient;

/** The glyph on a `tileGradient` tile. */
export const tileGlyph = white;
