import {
  useLayoutEffect,
  useRef,
  useState,
  type DependencyList,
  type ReactElement,
  type ReactNode,
} from 'react';
import { cn } from '@/utils/classNames';
import { ClawSealedText } from '@/components/ClawDeviceApproval/ClawDeviceApproval';

export const PROSE_BOX_HEIGHT = 298;

const FIT_MIN_HEIGHT = 96;

interface ScrollFadeBoxProps {
  children: ReactNode;
  height?: number;
  className?: string;
  fit?: boolean;
  /** Re-measures when the content behind these changes. */
  resetKeys?: DependencyList;
}

/**
 */
export function ScrollFadeBox({
  children,
  height = PROSE_BOX_HEIGHT,
  className,
  fit = false,
  resetKeys = [],
}: ScrollFadeBoxProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showFade, setShowFade] = useState(false);

  const sync = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    setShowFade(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(sync, [height, ...resetKeys]);

  return (
    <div className='relative w-full' style={fit ? undefined : { height }}>
      <div
        ref={scrollRef}
        onScroll={sync}
        className={cn(
          'w-full overflow-y-auto rounded-2xl border-[0.8px] border-border bg-muted/30 p-4',
          fit ? '' : 'h-full',
          className,
        )}
        style={fit ? { maxHeight: height, minHeight: FIT_MIN_HEIGHT } : undefined}
      >
        {children}
      </div>
      {showFade && (
        <span
          className='pointer-events-none absolute inset-x-px bottom-px h-16 rounded-b-2xl bg-linear-to-t from-card to-transparent'
          aria-hidden
        />
      )}
    </div>
  );
}

export function ProseBox({
  children,
  height = PROSE_BOX_HEIGHT,
  className,
  fit = false,
}: {
  children: string;
  height?: number;
  className?: string;
  fit?: boolean;
}): ReactElement {
  return (
    <ScrollFadeBox
      height={height}
      fit={fit}
      {...(className ? { className } : {})}
      resetKeys={[children]}
    >
      <ClawSealedText value={children}>
        <p className='whitespace-pre-wrap wrap-break-word text-sm font-normal leading-5 tracking-[-0.28px] text-foreground'>
          {children}
        </p>
      </ClawSealedText>
    </ScrollFadeBox>
  );
}
