/**
 * Corners and shadows: how a thing is outlined and how far it lifts off the
 * page. The generator turns them into `rounded-*` and `shadow-spaces-*`.
 */

/**
 * Corners, as multiples of one base. A theme that wants sharper or softer
 * corners changes `RADIUS_BASE`. The steps match Tailwind's own names, so
 * `rounded-xl` keeps meaning what it does today.
 */
export const RADIUS_BASE = 8;

export const RADIUS_STEPS = {
  xs: 0.25,
  sm: 0.5,
  md: 0.75,
  lg: 1,
  xl: 1.5,
  '2xl': 2,
  '3xl': 3,
  /** Trays and the largest floating cards. */
  '4xl': 4,
  /** Text inputs and search bars: its own step, so fields can change without touching cards. */
  field: 1.5,
} as const;

export type RadiusStep = keyof typeof RADIUS_STEPS;

/** The steps in points, for a `borderRadius` a class can't reach. */
export const RADIUS = Object.fromEntries(
  Object.entries(RADIUS_STEPS).map(([name, multiple]) => [name, RADIUS_BASE * multiple]),
) as Record<RadiusStep, number>;

/**
 * Shadows, named by what they lift. Each theme sets their values per mode in
 * `palettes.ts` (dark ones are light edges, since a drop shadow barely shows
 * on a dark page).
 */
export const SHADOW_NAMES = ['surface', 'overlay', 'field', 'glass'] as const;

export type ShadowName = (typeof SHADOW_NAMES)[number];
export type ShadowValues = Record<ShadowName, string>;

/**
 * The variable each theme sets, for reading a shadow in JS. The
 * `shadow-spaces-overlay` class reads it through `--shadow-spaces-overlay`
 * in `@theme`: Tailwind only builds a shadow class from a theme key, and a
 * theme key can't change between light and dark.
 */
export function shadowVar(name: ShadowName): string {
  return `--spaces-shadow-${name}`;
}
