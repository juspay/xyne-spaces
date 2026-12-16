import * as React from 'react';
import { Skeleton as XyneSkeleton } from '@xyne/ui/components/skeleton';

type SkeletonTone = 'default' | 'strong';

type SkeletonProps = React.ComponentProps<typeof XyneSkeleton> & {
  /**
   * `strong` is the search palette's bar: a still gradient of `muted-foreground` (38% to 18%)
   * instead of the pulsing `muted` fill, which barely shows on the palette's white.
   */
  tone?: SkeletonTone;
};

const TONE_CLASS: Record<SkeletonTone, string> = {
  default: 'motion-reduce:animate-none',
  strong: 'search-skeleton-bar bg-transparent animate-none',
};

/**
 * The dashboard's loading placeholder, drawn by the @xyne/ui Skeleton (a muted pulsing block
 * with 6px corners). A call site's own radius or fill replaces the base one. Dashboard-only:
 * it holds still for people who ask for reduced motion, and `tone` picks the search look.
 */
function Skeleton({ className, tone = 'default', ...props }: SkeletonProps): React.JSX.Element {
  return (
    <XyneSkeleton
      className={className ? `${TONE_CLASS[tone]} ${className}` : TONE_CLASS[tone]}
      {...props}
    />
  );
}

export { Skeleton };
export type { SkeletonProps, SkeletonTone };
