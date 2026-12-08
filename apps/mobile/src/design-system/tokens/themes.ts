import { white } from './primitives';

/**
 * The themes: what the person picks in Settings › Theme.
 *
 * A theme is an accent and nothing else. Every other role is shared across
 * themes, so switching one recolours exactly the accent roles — the unread
 * badge, the main action, the person's own things — and leaves the page as
 * it was.
 *
 * Each accent has four values. The fill is the same in light and dark; the
 * others step with the mode.
 *
 * - `fill`: the solid accent — a button, a badge. Takes white words.
 * - `plate`: a quiet accent background that takes accent words — a #channel chip.
 * - `tint`: the faintest wash, behind a whole row — an unread row.
 * - `ink`: accent words on the page — a link.
 *
 * With `primitives.ts`, the only files allowed to hold a colour literal. The
 * coral values are the design file's; the other four follow them and are due
 * for its exact values.
 */
export type AccentValues = {
  label: string;
  fill: string;
  /** What goes on the fill. */
  onFill: string;
  plate: { light: string; dark: string };
  tint: { light: string; dark: string };
  ink: { light: string; dark: string };
};

export const THEMES = {
  coral: {
    label: 'Coral',
    fill: '#F0716A',
    onFill: white,
    plate: { light: '#FEF1F0', dark: '#2B1B1B' },
    tint: { light: '#FEF9F8', dark: '#201516' },
    ink: { light: '#C9524B', dark: '#FF9A94' },
  },
  blue: {
    label: 'Blue',
    fill: '#4F84EC',
    onFill: white,
    plate: { light: '#EBF1FD', dark: '#172034' },
    tint: { light: '#F7FAFF', dark: '#10151F' },
    ink: { light: '#2F68D9', dark: '#8AB0F7' },
  },
  tangerine: {
    label: 'Tangerine',
    fill: '#E8813F',
    onFill: white,
    plate: { light: '#FBEFE6', dark: '#2D1F14' },
    tint: { light: '#FEF8F3', dark: '#1E1610' },
    ink: { light: '#B95F22', dark: '#F3A66B' },
  },
  violet: {
    label: 'Violet',
    fill: '#7B5CF0',
    onFill: white,
    plate: { light: '#F0ECFE', dark: '#1D1931' },
    tint: { light: '#F9F7FF', dark: '#151322' },
    ink: { light: '#5B3FD6', dark: '#AE9CF8' },
  },
  teal: {
    label: 'Teal',
    fill: '#3F9E8A',
    onFill: white,
    plate: { light: '#E7F4F1', dark: '#12241F' },
    tint: { light: '#F5FBF9', dark: '#0D1916' },
    ink: { light: '#25806C', dark: '#6CCBB4' },
  },
} as const satisfies Record<string, AccentValues>;

export type ThemeId = keyof typeof THEMES;

export const DEFAULT_THEME_ID: ThemeId = 'coral';

/** In the order the picker shows them: the default first. */
export const THEME_IDS = Object.keys(THEMES) as readonly ThemeId[];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && Object.hasOwn(THEMES, value);
}
