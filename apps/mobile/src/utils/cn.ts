import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

import { OPACITY } from '@/src/design-system/tokens/motion';
import { RADIUS_STEPS, SHADOW_NAMES } from '@/src/design-system/tokens/shape';
import { TEXT_STEPS } from '@/src/design-system/tokens/typography';

/**
 * tailwind-merge told about the design system's own theme keys. Without it,
 * `text-body` reads as a colour and is dropped next to `text-spaces-muted`,
 * and `shadow-spaces-overlay` as a shadow colour.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: Object.keys(TEXT_STEPS),
      radius: Object.keys(RADIUS_STEPS),
      shadow: SHADOW_NAMES.map(name => `spaces-${name}`),
    },
    classGroups: {
      opacity: [{ opacity: Object.keys(OPACITY) }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
