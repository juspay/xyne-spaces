import React, { useRef, useState, useEffect, useLayoutEffect, useCallback } from 'react';
import { cn } from '../../../utils/classNames';

export type SegmentedToggleOption<T extends string> = {
  value: T;
  icon?: React.ReactNode;
} & ({ label: string; title?: string } | { label?: undefined; title: string });

interface SegmentedToggleProps<T extends string> {
  options: SegmentedToggleOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  trackCategory?: string;
  trackPrefix?: string;
  /** Mount with the pill on this option and slide it to `value`, e.g. for a value that just changed
   *  in a list row that was remounted. Otherwise the pill mounts in place. */
  animateFrom?: T;
}

export function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
  className,
  trackCategory,
  trackPrefix,
  animateFrom,
}: SegmentedToggleProps<T>): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pillStyle, setPillStyle] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });

  // No transition until the pill has been placed once, so it never slides in from the left edge.
  const [animated, setAnimated] = useState(false);
  const target = animated ? value : (animateFrom ?? value);

  const updatePill = useCallback(() => {
    if (!containerRef.current) return;
    const activeIndex = options.findIndex(o => o.value === target);
    if (activeIndex < 0) return;
    const buttons = containerRef.current.querySelectorAll<HTMLButtonElement>(
      '[data-slot="segmented-toggle-item"]',
    );
    const btn = buttons[activeIndex];
    if (!btn) return;
    setPillStyle({ left: btn.offsetLeft, width: btn.offsetWidth });
  }, [options, target]);

  useLayoutEffect(() => {
    updatePill();
  }, [updatePill]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setAnimated(true));
    return (): void => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const observer = new ResizeObserver(() => updatePill());
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [updatePill]);

  return (
    <div
      ref={containerRef}
      data-slot='segmented-toggle'
      // Drawn like @xyne/ui Tabs, variant enclosed, size sm, so option pickers match the tab rows.
      // They stay toggle buttons (aria-pressed) until @xyne/ui has a ToggleGroup.
      className={cn(
        'relative inline-flex h-7 items-center rounded-lg bg-muted p-[3px] text-muted-foreground',
        className,
      )}
    >
      {/* Inline style required: pill position is dynamically measured from DOM via ResizeObserver */}
      <div
        className={cn(
          'absolute top-[3px] bottom-[3px] rounded-md bg-background shadow-sm dark:border dark:border-input dark:bg-input/30',
          animated &&
            'transition-[left,width] duration-200 ease-in-out motion-reduce:transition-none',
        )}
        style={{ left: pillStyle.left, width: pillStyle.width }}
      />

      {options.map(option => {
        const isActive = option.value === value;
        const hasLabel = !!option.label;
        return (
          <button
            key={option.value}
            type='button'
            data-slot='segmented-toggle-item'
            onClick={() => onChange(option.value)}
            data-track-category={trackCategory ?? 'SEGMENTED_TOGGLE'}
            data-track-name={
              trackPrefix ? `${trackPrefix}: ${option.label ?? option.value}` : 'CHANGE_SEGMENT'
            }
            data-track-metadata={JSON.stringify({ value: option.value })}
            title={option.title}
            aria-label={hasLabel ? undefined : option.title}
            aria-pressed={isActive}
            className={cn(
              'relative z-10 flex h-full items-center justify-center gap-1.5 rounded-md border border-transparent text-[0.8rem] font-medium whitespace-nowrap transition-colors outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset',
              hasLabel ? 'px-2.5' : 'aspect-square',
              isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
