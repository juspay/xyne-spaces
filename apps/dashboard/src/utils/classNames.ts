import { clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge({
  extend: { theme: { container: ['ai-content', 'chat-card'] } },
});

/**
 * Utility function to merge Tailwind classes
 * Combines clsx for conditional classes and tailwind-merge for deduplication
 */
export function cn(...inputs: (string | undefined | null | boolean)[]): string {
  return twMerge(clsx(inputs));
}
