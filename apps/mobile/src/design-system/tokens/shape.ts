/**
 * Shadows, named by what they lift. Each theme sets their values per mode in
 * `palettes.ts` (dark ones are light edges, since a drop shadow barely shows
 * on a dark page).
 */
export const SHADOW_NAMES = ['surface', 'overlay', 'field', 'glass'] as const;

export type ShadowName = (typeof SHADOW_NAMES)[number];
export type ShadowValues = Record<ShadowName, string>;

/** `--shadow-spaces-overlay` → the `shadow-spaces-overlay` class. Namespaced like the colours. */
export function shadowVar(name: ShadowName): string {
  return `--shadow-spaces-${name}`;
}
