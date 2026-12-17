import {
  ReactElement,
  ReactNode,
  RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { cn } from '@/utils/classNames';
import { THEMES, useCurrentTheme } from '../playgrounds/tokensTable';

/**
 * Helpers the foundations pages share. Everything is read from the running app: computed styles
 * of real elements, and hidden probes carrying data-theme="…" so all three themes resolve at once
 * whichever one is on.
 */

export { THEMES, useCurrentTheme };
export type ThemeId = (typeof THEMES)[number]['id'];

// ---- Colors -------------------------------------------------------------------------------------

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

let ctx: CanvasRenderingContext2D | null = null;
/** Any CSS color (rgb, oklab, color-mix result, hex) to sRGB bytes, via a 1px canvas. */
export const toRgba = (color: string): Rgba | null => {
  if (!color || color === 'none') return null;
  ctx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = 'rgba(0,0,0,0)';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
  return { r, g, b, a: Math.round((a / 255) * 100) / 100 };
};

const hex2 = (n: number): string => n.toString(16).padStart(2, '0');
export const toHex = (c: Rgba): string =>
  `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${c.a < 1 ? hex2(Math.round(c.a * 255)) : ''}`;

/** `top` painted over an opaque `bottom`. */
export const over = (top: Rgba, bottom: Rgba): Rgba => ({
  r: Math.round(top.r * top.a + bottom.r * (1 - top.a)),
  g: Math.round(top.g * top.a + bottom.g * (1 - top.a)),
  b: Math.round(top.b * top.a + bottom.b * (1 - top.a)),
  a: 1,
});

const luminance = ({ r, g, b }: Rgba): number => {
  const ch = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};

/** WCAG 2 contrast ratio between two opaque colors. */
export const contrast = (a: Rgba, b: Rgba): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

// ---- Theme probes -------------------------------------------------------------------------------

export type ThemeProbes = Record<ThemeId, HTMLElement | null>;

/**
 * Three hidden elements, one per theme, to resolve any CSS expression in every theme. Returns the
 * probes once they're mounted (null before) and the element to render anywhere on the page.
 */
export const useThemeProbes = (): { probes: ThemeProbes | null; probeEl: ReactElement } => {
  const refs = useRef<Partial<ThemeProbes>>({});
  const [probes, setProbes] = useState<ThemeProbes | null>(null);
  useLayoutEffect(() => {
    setProbes(
      Object.fromEntries(THEMES.map(t => [t.id, refs.current[t.id] ?? null])) as ThemeProbes,
    );
  }, []);
  const probeEl = (
    <div aria-hidden className='pointer-events-none invisible absolute size-0 overflow-hidden'>
      {THEMES.map(t => (
        <div
          key={t.id}
          data-theme={t.id}
          ref={el => {
            refs.current[t.id] = el;
          }}
        />
      ))}
    </div>
  );
  return { probes, probeEl };
};

/** Resolves a color expression (`hsl(var(--border))`) on a probe; null when it paints nothing. */
export const resolveColor = (probe: HTMLElement, expr: string): Rgba | null => {
  probe.style.color = '';
  probe.style.color = expr;
  if (!probe.style.color) return null;
  const c = toRgba(getComputedStyle(probe).color);
  probe.style.color = '';
  return c;
};

/** A custom property's raw value as the theme sets it (`240 5.9% 90%`). */
export const rawVar = (probe: HTMLElement, name: string): string =>
  getComputedStyle(probe).getPropertyValue(name).trim();

/** Resolves a length expression (`var(--radius)`, `calc(…)`) to px on a probe. */
export const resolveLength = (probe: HTMLElement, expr: string): number | null => {
  probe.style.width = expr;
  if (!probe.style.width) return null;
  probe.style.display = 'block';
  const px = parseFloat(getComputedStyle(probe).width);
  probe.style.width = '';
  probe.style.display = '';
  return Number.isNaN(px) ? null : px;
};

// ---- Measuring real elements --------------------------------------------------------------------

/**
 * Reads computed styles from an element (or a descendant picked by `select`) after layout, and
 * again when the theme changes or the window resizes. `read` turns the element into display data.
 */
export const useMeasured = <T,>(
  read: (el: HTMLElement) => T,
  select?: (root: HTMLElement) => HTMLElement | null,
): [RefObject<HTMLDivElement | null>, T | null] => {
  const ref = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState<T | null>(null);
  const theme = useCurrentTheme();
  const readRef = useRef(read);
  readRef.current = read;
  const selectRef = useRef(select);
  selectRef.current = select;
  const measure = useCallback(() => {
    const root = ref.current;
    if (!root) return;
    const el = selectRef.current ? selectRef.current(root) : root;
    if (el) setValue(readRef.current(el));
  }, []);
  useLayoutEffect(measure, [measure, theme]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    void document.fonts.ready.then(measure);
    // Re-measure when the measured subtree changes (a control flips a prop, a class or the
    // children), and after its CSS transitions settle. Equal primitives don't re-render.
    const root = ref.current;
    const mutations = new MutationObserver(measure);
    const sizes = new ResizeObserver(measure);
    if (root) {
      mutations.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      sizes.observe(root);
      root.addEventListener('transitionend', measure);
    }
    return (): void => {
      window.removeEventListener('resize', measure);
      mutations.disconnect();
      sizes.disconnect();
      root?.removeEventListener('transitionend', measure);
    };
  }, [measure]);
  return [ref, value];
};

export const px = (v: string | number | undefined | null): string => {
  if (v === undefined || v === null || v === '') return '–';
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (Number.isNaN(n)) return String(v);
  return `${Math.round(n * 100) / 100}px`;
};

// ---- Layout pieces -------------------------------------------------------------------------------

export const PageSection = ({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}): ReactElement => (
  <section className={cn('flex flex-col gap-3', className)}>
    <div className='flex flex-col gap-0.5'>
      <h2 className='text-sm font-semibold text-foreground'>{title}</h2>
      {description && (
        <p className='max-w-3xl text-xs leading-relaxed text-muted-foreground'>{description}</p>
      )}
    </div>
    {children}
  </section>
);

/** A bordered, scrollable table shell with the playground's header style. */
export const DataTable = ({
  head,
  children,
}: {
  head: ReactNode[];
  children: ReactNode;
}): ReactElement => (
  <div className='overflow-x-auto rounded-lg border border-border'>
    <table className='w-full border-collapse text-xs'>
      <thead>
        <tr className='bg-muted/50 text-muted-foreground'>
          {head.map((h, i) => (
            <th key={i} className='px-3 py-2 text-left font-medium whitespace-nowrap'>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

export const Td = ({
  children,
  className,
  mono,
  rowSpan,
}: {
  children?: ReactNode;
  className?: string;
  mono?: boolean;
  rowSpan?: number;
}): ReactElement => (
  <td
    rowSpan={rowSpan}
    className={cn(
      'border-t border-border px-3 py-2.5 align-middle',
      mono && 'font-mono text-[11px] text-foreground',
      className,
    )}
  >
    {children}
  </td>
);

export const Tag = ({ children }: { children: ReactNode }): ReactElement => (
  <span className='inline-flex items-center rounded-full bg-muted px-1.5 py-px text-[10px] whitespace-nowrap text-muted-foreground'>
    {children}
  </span>
);
