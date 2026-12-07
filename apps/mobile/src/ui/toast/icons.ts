import type { NativeToastIcon } from '@/modules/xyne-toast';

/** Outline glyphs on a 24-unit grid, stroked 2 wide with round caps and joins. */
const CIRCLE = 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z';

const PRESET_PATHS = {
  check: ['M20 6 9 17l-5-5'],
  success: [CIRCLE, 'm9 12 2 2 4-4'],
  error: [CIRCLE, 'm15 9-6 6', 'm9 9 6 6'],
  warning: [
    'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
    'M12 9v4',
    'M12 17h.01',
  ],
  info: [CIRCLE, 'M12 16v-4', 'M12 8h.01'],
  star: [
    'M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z',
  ],
  lock: [
    'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z',
    'M7 11V7a5 5 0 0 1 10 0v4',
  ],
  copy: [
    'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z',
    'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
  ],
  link: [
    'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
    'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  ],
  trash: ['M3 6h18', 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6', 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11'],
  bell: [
    'M10.268 21a2 2 0 0 0 3.464 0',
    'M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326',
  ],
  pin: [
    'M12 17v5',
    'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
  ],
  archive: [
    'M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z',
    'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8',
    'M10 12h4',
  ],
  layers: [
    'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z',
    'm22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65',
    'm22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65',
  ],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
  offline: [
    'M12 20h.01',
    'M8.5 16.429a5 5 0 0 1 7 0',
    'M5 12.859a10 10 0 0 1 5.17-2.69',
    'M19 12.859a10 10 0 0 0-2.007-1.523',
    'M2 8.82a15 15 0 0 1 4.177-2.643',
    'M22 8.82a15 15 0 0 0-11.288-3.764',
    'm2 2 20 20',
  ],
} as const satisfies Record<string, readonly string[]>;

/** A glyph that ships with the toast. */
export type ToastIconName = keyof typeof PRESET_PATHS;

/** Every preset's name, for pickers and stories. */
export const TOAST_ICON_NAMES = Object.keys(PRESET_PATHS) as ToastIconName[];

/**
 * What a toast can show at its leading edge.
 *
 * - A preset's name.
 * - `{ paths }`: your own SVG path data, stroked or filled, on any square grid.
 * - `{ spinner: true }`: an activity indicator, for work under way.
 * - `{ uri }`: an image — an avatar, a file preview — optionally tinted.
 */
export type ToastIcon =
  | ToastIconName
  | {
      paths: readonly string[];
      /** Side of the square the paths are drawn in. Default 24. */
      viewBox?: number;
      /** Default `'stroke'`. */
      style?: 'stroke' | 'fill';
      /** In `viewBox` units. Default 2. */
      strokeWidth?: number;
    }
  | { spinner: true }
  | {
      uri: string;
      /** Draw the image in the icon colour, as a template. Default `false`. */
      tint?: boolean;
      /** Default `'circle'`. */
      shape?: 'circle' | 'rounded';
    };

export function resolveToastIcon(icon: ToastIcon): NativeToastIcon {
  if (typeof icon === 'string') {
    return {
      kind: 'vector',
      paths: PRESET_PATHS[icon],
      viewBox: 24,
      style: 'stroke',
      strokeWidth: 2,
    };
  }
  if ('spinner' in icon) {
    return { kind: 'spinner' };
  }
  if ('uri' in icon) {
    return {
      kind: 'image',
      uri: icon.uri,
      tint: icon.tint ?? false,
      shape: icon.shape ?? 'circle',
    };
  }
  return {
    kind: 'vector',
    paths: icon.paths,
    viewBox: icon.viewBox ?? 24,
    style: icon.style ?? 'stroke',
    strokeWidth: icon.strokeWidth ?? 2,
  };
}
