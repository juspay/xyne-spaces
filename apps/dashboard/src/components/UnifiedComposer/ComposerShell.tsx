import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { cn } from '@/utils/classNames';
import { ComposerLatticeWave, latticeInk } from './ComposerLatticeWave';

/** Height of an element's layout box, kept current; unaffected by CSS transforms. */
function useLayoutHeight(): [React.RefObject<HTMLDivElement | null>, number | null] {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    // Fires once on observe, then on every resize, so no synchronous read is needed.
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight));
    observer.observe(el);
    return (): void => observer.disconnect();
  }, []);
  return [ref, height];
}

/**
 * The lip springs to the height of whatever it holds, with a small bounce, so a
 * new component growing or shrinking it reads as one physical card moving.
 */
function ComposerLip({
  compact,
  tone,
  tinted,
  flush,
  open,
  wave,
  children,
}: {
  compact: boolean;
  tone: 'muted' | 'surface';
  tinted: boolean;
  flush: boolean;
  wave: { count: number; ink: string | null } | null;
  /** Closed: springs shut behind the frame, its content kept mounted but hidden and inert. */
  open: boolean;
  children: ReactNode;
}): ReactElement {
  const [innerRef, height] = useLayoutHeight();
  return (
    <motion.div
      data-composer-slot='lip'
      data-state={open ? 'open' : 'closed'}
      initial={{ height: 0 }}
      animate={{ height: open ? (height ?? 'auto') : 0 }}
      exit={{ height: 0 }}
      transition={{ type: 'spring', duration: 0.45, bounce: 0.15 }}
      className={cn(
        // Narrower than the frame and pulled under it, so its bottom hides behind the frame's top edge.
        'relative z-0 overflow-hidden text-sm text-muted-foreground',
        // muted: a grey card behind the frame. surface: the frame's own white, with a
        // hairline so it still separates from the page.
        'transition-[background-color] duration-[620ms] ease-in-out',
        tone === 'surface'
          ? 'border border-border/70 bg-background'
          : tinted
            ? 'bg-[color-mix(in_oklab,var(--composer-tint)_14%,hsl(var(--background)))]'
            : 'bg-secondary/50',
        compact
          ? cn('-mb-3 rounded-2xl', flush ? 'mx-0' : 'mx-3')
          : cn('-mb-4', flush ? 'mx-0 rounded-t-[24px]' : 'mx-[15px] rounded-[20px]'),
      )}
    >
      {wave && <ComposerLatticeWave wave={wave.count} ink={wave.ink} centreY={flush ? 18 : 24} />}
      <div
        ref={innerRef}
        inert={!open}
        aria-hidden={!open || undefined}
        className={cn(
          'relative',
          flush ? 'pt-1' : 'pt-1.5',
          flush ? 'px-2.5' : 'px-1.5',
          compact
            ? flush
              ? 'pb-[calc(0.25rem+0.75rem)]'
              : 'pb-[calc(0.375rem+0.75rem)]'
            : flush
              ? 'pb-[calc(0.25rem+1rem)]'
              : 'pb-[calc(0.375rem+1rem)]',
        )}
      >
        {children}
      </div>
    </motion.div>
  );
}

/**
 * The frame every composer is built in: AI chats, channel messages, threads, DMs
 * and comments. It owns layout only. Each slot is optional, so a surface fills in
 * just the parts it needs.
 *
 *       ╭───────────────────────────────╮
 *       │ lip  (tucked behind the frame) │
 *   ┌───────────────────────────────────────┐
 *   │ header    (context pills, attachments)│
 *   │ children  (the editor)                │
 *   │ footerStart …………………………… footerEnd     │
 *   └───────────────────────────────────────┘
 *     below     (project / branch strip)
 */
export interface ComposerShellProps {
  /**
   * A narrower card tucked behind the frame's top edge; only its top shows. Holds
   * anything: a reply-to line, an approval, a pending question.
   */
  lip?: ReactNode;
  /** The lip's fill: a grey card (default) or the frame's white with a hairline. */
  lipTone?: 'muted' | 'surface';
  /**
   * False closes the lip but keeps `lip` mounted, so content that is costly to build
   * (a search) survives being closed. Defaults to open whenever there is a lip.
   */
  lipOpen?: boolean;
  lipFlush?: boolean;
  tint?: string | null;
  /** Inside the frame, above the editor. */
  header?: ReactNode;
  /** The editor. */
  children?: ReactNode;
  /** Footer, left: attach, formatting, the "+" menu. */
  footerStart?: ReactNode;
  /** Footer, right: model, send. */
  footerEnd?: ReactNode;
  /** Outside the frame, directly under it. */
  below?: ReactNode;
  /** Compact for threads and comments; comfortable for the AI page and channels. */
  density?: 'comfortable' | 'compact';
  /** Highlights the frame while files are dragged over it. */
  dragActive?: boolean;
  disabled?: boolean;
  className?: string;
}

export const ComposerShell = forwardRef<HTMLDivElement, ComposerShellProps>(function ComposerShell(
  {
    lip,
    lipTone = 'muted',
    lipOpen = true,
    lipFlush = false,
    tint = null,
    header,
    children,
    footerStart,
    footerEnd,
    below,
    density = 'comfortable',
    dragActive = false,
    disabled = false,
    className,
  },
  ref,
) {
  const compact = density === 'compact';
  const hasFooter = Boolean(footerStart || footerEnd);
  const [wave, setWave] = useState<{ count: number; ink: string | null }>({ count: 0, ink: null });
  const lastTint = useRef(tint);
  useEffect(() => {
    if (lastTint.current === tint) return;
    lastTint.current = tint;
    setWave(prev => ({ count: prev.count + 1, ink: latticeInk(tint) }));
  }, [tint]);

  return (
    <div
      ref={ref}
      className={cn('relative w-full', className)}
      data-composer-shell=''
      data-tinted={tint ? '' : undefined}
      style={tint ? ({ '--composer-tint': tint } as CSSProperties) : undefined}
    >
      {/* No lip content, no lip: it springs closed behind the frame and unmounts. */}
      <AnimatePresence initial={false}>
        {lip ? (
          <ComposerLip
            key='lip'
            compact={compact}
            tone={lipTone}
            tinted={Boolean(tint)}
            flush={lipFlush}
            open={lipOpen}
            wave={lipFlush && lipTone === 'muted' ? wave : null}
          >
            {lip}
          </ComposerLip>
        ) : null}
      </AnimatePresence>
      <div
        data-composer-frame=''
        data-density={density}
        aria-disabled={disabled || undefined}
        className={cn(
          'relative z-10 flex flex-col border bg-background text-foreground',
          'shadow-[0_2px_6px_-2px_rgba(0,0,0,0.06),0_12px_32px_-12px_rgba(0,0,0,0.10)] transition-[border-color,box-shadow,background-color] duration-[620ms,150ms,150ms] ease-in-out',
          tint
            ? 'border-[color-mix(in_oklab,var(--composer-tint)_28%,hsl(var(--border)))] focus-within:border-[color-mix(in_oklab,var(--composer-tint)_45%,hsl(var(--border)))]'
            : 'border-border/70 focus-within:border-border',
          compact ? 'rounded-2xl' : 'rounded-[22px]',
          dragActive && 'border-primary/60 bg-primary/5',
          disabled && 'pointer-events-none opacity-60',
        )}
      >
        {header && (
          <div
            data-composer-slot='header'
            className={cn('flex flex-wrap gap-1.5', compact ? 'px-2.5 pt-2' : 'px-3.5 pt-3')}
          >
            {header}
          </div>
        )}

        <div
          data-composer-slot='body'
          className={cn(
            'min-w-0',
            compact ? 'px-3 py-2' : 'px-4 pt-3.5 pb-2',
            !hasFooter && (compact ? 'pb-2' : 'pb-3.5'),
          )}
        >
          {children}
        </div>

        {hasFooter && (
          <div
            data-composer-slot='footer'
            className={cn(
              'flex min-w-0 items-center gap-2',
              compact ? 'px-1.5 pb-1.5' : 'px-2 pb-2',
            )}
          >
            <div data-composer-slot='footer-start' className='flex min-w-0 items-center gap-0.5'>
              {footerStart}
            </div>
            <div
              data-composer-slot='footer-end'
              className='ms-auto flex min-w-0 items-center justify-end gap-1'
            >
              {footerEnd}
            </div>
          </div>
        )}
      </div>

      {below && (
        <div
          data-composer-slot='below'
          className='flex min-w-0 items-center gap-1 px-2 pt-2 text-xs text-muted-foreground'
        >
          {below}
        </div>
      )}
    </div>
  );
});
