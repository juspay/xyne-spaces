import {
  Fragment,
  ReactElement,
  ReactNode,
  RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button as UiButton } from '@xyne/ui/components/button';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  EqualIcon,
  EqualNotIcon,
  HandIcon,
  Loader2Icon,
  MicIcon,
  PlayIcon,
} from 'lucide-react';
import { Button as DashButton } from '@/components/ui/Button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { cn } from '@/utils/classNames';
import { Canvas, CodeBlock, PreviewCanvas } from '../controls';
import {
  ButtonSettings,
  DASH_HEIGHT,
  DASH_SIZES,
  DASH_VARIANTS,
  DashSettings,
  DashSize,
  DashVariant,
  PlaygroundButton,
  Size,
  UI_HEIGHT,
  VARIANTS,
  Variant,
  buttonContent,
  isDashIconSize,
  isIconSize,
  toCode,
  toDashCode,
} from './buttonModel';

/**
 * Dashboard comparison for the Button playground. The @xyne/ui Button and the dashboard's own
 * Button (apps/dashboard/src/components/ui/Button) each render with their own settings and only
 * their own real sizes. One badge language marks, everywhere on the page, whether a side has a
 * real size, has none, or got there by hand on main, and which measured values differ.
 */

// ---------------------------------------------------------------------------------------------
// Badges: icon + words + colour, never colour alone

type Tone = 'real' | 'none' | 'hand' | 'differs' | 'same';
const TONES: Record<Tone, { Icon: typeof CircleCheckIcon; box: string; icon: string }> = {
  real: {
    Icon: CircleCheckIcon,
    box: 'border-emerald-500/50 bg-emerald-500/10',
    icon: 'text-emerald-500',
  },
  none: {
    Icon: CircleSlashIcon,
    box: 'border-dashed border-amber-500/70 bg-amber-500/10',
    icon: 'text-amber-500',
  },
  hand: { Icon: HandIcon, box: 'border-border bg-muted/60', icon: 'text-muted-foreground' },
  differs: {
    Icon: EqualNotIcon,
    box: 'border-amber-500/50 bg-amber-500/10',
    icon: 'text-amber-500',
  },
  same: { Icon: EqualIcon, box: 'border-border bg-transparent', icon: 'text-muted-foreground' },
};

export const Badge = ({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: ReactNode;
  className?: string | undefined;
}): ReactElement => {
  const { Icon, box, icon } = TONES[tone];
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs leading-5 font-medium text-foreground',
        box,
        className,
      )}
    >
      <Icon className={cn('size-3.5 shrink-0', icon)} aria-hidden />
      <span className='min-w-0'>{children}</span>
    </span>
  );
};

/** One-line key for the badges, shown once at the top of the comparison. */
export const Legend = (): ReactElement => (
  <div className='flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground'>
    <span className='font-medium text-foreground'>Key</span>
    <Badge tone='real'>Real size</Badge>
    <Badge tone='none'>No size at this height</Badge>
    <Badge tone='hand'>By hand on main (not a size)</Badge>
    <Badge tone='differs'>Differs</Badge>
    <Badge tone='same'>Same</Badge>
  </div>
);

// ---------------------------------------------------------------------------------------------
// Counterparts by height (suggestions only; nothing here changes a setting)

interface ByHand {
  how: string;
  count: string;
  /** Badge wording; defaults to "By hand on main". */
  lead?: string;
}

/** How dashboard callers reach a height its Button has no size for (live-code scan counts). */
const dashByHand = (h: number, icon: boolean): ByHand | null => {
  if (h === 24)
    return icon
      ? { how: 'iconSm + size-6', count: '34 Buttons at 24px' }
      : { how: 'sm + h-6', count: '34 Buttons at 24px' };
  if (h === 28)
    return icon
      ? { how: 'icon + size-7', count: '112 Buttons at 28px' }
      : { how: 'sm + h-7', count: '112 Buttons at 28px' };
  return null;
};

export interface Counterpart<T> {
  /** A size on the other side with the same height. */
  match: T | null;
  /** The nearest size on the other side when there is no match. */
  closest: { size: T; height: number } | null;
  /** Short label for the missing size, e.g. "No 28px size". */
  missing: string | null;
  /** What callers did instead on main, when there is no size. */
  byHand: ByHand | null;
}

const DASH_BY_KIND: Record<'text' | 'icon', DashSize[]> = {
  text: ['sm', 'default', 'lg'],
  icon: ['iconSm', 'icon', 'iconLg'],
};
const UI_BY_KIND: Record<'text' | 'icon', Size[]> = {
  text: ['xs', 'sm', 'default', 'lg', 'xl'],
  icon: ['icon-xs', 'icon-sm', 'icon', 'icon-lg', 'icon-xl'],
};

const nearest = <T extends string>(
  sizes: T[],
  heightOf: (s: T) => number | null,
  h: number,
): { size: T; height: number } | null => {
  let best: { size: T; height: number } | null = null;
  for (const sz of sizes) {
    const sh = heightOf(sz);
    if (sh === null) continue;
    if (!best || Math.abs(sh - h) < Math.abs(best.height - h)) best = { size: sz, height: sh };
  }
  return best;
};

/** The dashboard size at the same height as an @xyne/ui size, or what callers do instead. */
/** The playground keeps the old dashboard size names; ui/Button now takes the package's. */
const DASH_TO_PACKAGE = {
  default: 'lg',
  sm: 'default',
  lg: 'xl',
  icon: 'icon-lg',
  iconSm: 'icon',
  iconLg: 'icon-xl',
  inline: 'inline',
} as const satisfies Record<DashSize, string>;

export const dashCounterpart = (size: Size): Counterpart<DashSize> => {
  const icon = isIconSize(size);
  const kind = icon ? 'icon' : 'text';
  const h = UI_HEIGHT[size];
  const match = DASH_BY_KIND[kind].find(d => DASH_HEIGHT[d] === h) ?? null;
  if (match) return { match, closest: null, missing: null, byHand: null };
  return {
    match: null,
    closest: nearest(DASH_BY_KIND[kind], d => DASH_HEIGHT[d], h),
    missing: `No ${h}px ${icon ? 'icon ' : ''}size`,
    byHand: dashByHand(h, icon),
  };
};

/** The @xyne/ui size at the same height as a dashboard size, or what it would need. */
export const uiCounterpart = (size: DashSize): Counterpart<Size> => {
  if (size === 'inline')
    return {
      match: null,
      closest: null,
      missing: 'No auto-height size',
      byHand: {
        how: 'any size + h-auto justify-start',
        count: 'to replace 13 inline uses',
        lead: 'Would need',
      },
    };
  const icon = isDashIconSize(size);
  const kind = icon ? 'icon' : 'text';
  const h = DASH_HEIGHT[size] as number;
  const match = UI_BY_KIND[kind].find(u => UI_HEIGHT[u] === h) ?? null;
  if (match) return { match, closest: null, missing: null, byHand: null };
  return {
    match: null,
    closest: nearest(UI_BY_KIND[kind], u => UI_HEIGHT[u], h),
    missing: `No ${h}px ${icon ? 'icon ' : ''}size`,
    byHand: null,
  };
};

// ---------------------------------------------------------------------------------------------
// The dashboard Button with its own settings

/** Stand-in for a real `trackAction`: resolves after 1.5s so the pending spinner shows. */
const simulatedAction = (): Promise<void> =>
  new Promise<void>(resolve => {
    setTimeout(resolve, 1500);
  });

/** The dashboard Button with the dashboard settings applied (optionally at another variant/size). */
export const DashboardButton = ({
  d,
  variant = d.variant,
  size = d.size,
}: {
  d: DashSettings;
  variant?: DashVariant;
  size?: DashSize;
}): ReactElement => {
  const iconOnly = isDashIconSize(size);
  return (
    <DashButton
      variant={variant}
      size={DASH_TO_PACKAGE[size]}
      disabled={d.disabled}
      loading={d.loading}
      aria-invalid={d.invalid || undefined}
      aria-expanded={d.expanded || undefined}
      aria-haspopup={d.hasPopup || undefined}
      aria-label={d.label || 'Button'}
      className={d.className || undefined}
      {...(d.trackId ? { trackId: d.trackId } : {})}
      {...(d.trackAction ? { trackAction: simulatedAction } : {})}
    >
      {buttonContent(d, iconOnly, false)}
    </DashButton>
  );
};

// ---------------------------------------------------------------------------------------------
// Side-by-side preview with measured differences

const MEASURES: { label: string; read: (b: HTMLElement) => string }[] = [
  { label: 'Height', read: b => getComputedStyle(b).height },
  { label: 'Width', read: b => `${Math.round(parseFloat(getComputedStyle(b).width) * 10) / 10}px` },
  {
    label: 'Padding (left / right)',
    read: b => `${getComputedStyle(b).paddingLeft} / ${getComputedStyle(b).paddingRight}`,
  },
  { label: 'Corners', read: b => getComputedStyle(b).borderTopLeftRadius },
  {
    label: 'Text (size · weight)',
    read: b => `${getComputedStyle(b).fontSize} · ${getComputedStyle(b).fontWeight}`,
  },
  { label: 'Gap', read: b => getComputedStyle(b).columnGap },
  {
    label: 'Icon size',
    read: (b): string => {
      const svg = b.querySelector('svg');
      return svg ? getComputedStyle(svg).width : 'no icon';
    },
  },
  { label: 'Fill', read: b => getComputedStyle(b).backgroundColor },
  { label: 'Text colour', read: b => getComputedStyle(b).color },
  {
    label: 'Border',
    read: (b): string => {
      const cs = getComputedStyle(b);
      if (cs.borderTopWidth === '0px') return 'none';
      const clear = /rgba\([^)]*,\s*0\)$|transparent/.test(cs.borderTopColor);
      return `${cs.borderTopWidth} ${clear ? 'transparent' : cs.borderTopColor}`;
    },
  },
  { label: 'Opacity', read: b => getComputedStyle(b).opacity },
  {
    label: 'type attribute',
    read: b => b.getAttribute('type') ?? 'none (submits a form)',
  },
  {
    label: 'Analytics attribute',
    read: b => b.getAttribute('data-ph-capture-attribute-track-id') ?? 'none',
  },
];

const isColor = (v: string): boolean => /^(rgb|hsl|oklch|oklab|lab|color)/.test(v);
const Swatch = ({ value }: { value: string }): ReactElement => (
  <span
    className='mr-1.5 inline-block size-3 rounded-sm border border-border align-middle'
    style={{ background: value }}
  />
);

/** Re-renders when the theme attribute on <html> changes, so measurements follow the theme. */
const useThemeTick = (): number => {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const obs = new MutationObserver(() => setTick(t => t + 1));
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    return (): void => obs.disconnect();
  }, []);
  return tick;
};

// ---------------------------------------------------------------------------------------------
// Per-side controls: a labelled dropdown with previous/next arrows, real options only

interface Option<T extends string> {
  value: T;
  label: string;
}

function Stepper<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}): ReactElement {
  const index = options.findIndex(o => o.value === value);
  const step = (delta: number): void => {
    const next = options[(index + delta + options.length) % options.length];
    if (next) onChange(next.value);
  };
  return (
    <div className='flex items-center gap-1.5'>
      <span className='w-14 shrink-0 text-xs font-medium text-muted-foreground'>{label}</span>
      <UiButton
        variant='outline'
        size='icon-sm'
        aria-label={`Previous ${label.toLowerCase()}`}
        onClick={() => step(-1)}
      >
        <ChevronLeftIcon />
      </UiButton>
      <Select value={value} onValueChange={v => onChange(v as T)}>
        <SelectTrigger size='sm' aria-label={label} className='h-7 min-w-0 flex-1 text-xs'>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(o => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <UiButton
        variant='outline'
        size='icon-sm'
        aria-label={`Next ${label.toLowerCase()}`}
        onClick={() => step(1)}
      >
        <ChevronRightIcon />
      </UiButton>
    </div>
  );
}

const UI_SIZE_OPTIONS: Option<Size>[] = (Object.keys(UI_HEIGHT) as Size[]).map(s => ({
  value: s,
  label: `${s} · ${UI_HEIGHT[s]}px${isIconSize(s) ? ' · icon only' : ''}`,
}));
const DASH_SIZE_OPTIONS: Option<DashSize>[] = DASH_SIZES.map(s => ({
  value: s,
  label: `${s} · ${DASH_HEIGHT[s] === null ? 'auto height' : `${DASH_HEIGHT[s]}px`}${isDashIconSize(s) ? ' · icon only' : ''}`,
}));
const UI_VARIANT_OPTIONS: Option<Variant>[] = VARIANTS.map(v => ({ value: v, label: v }));
const DASH_VARIANT_OPTIONS: Option<DashVariant>[] = DASH_VARIANTS.map(v => ({
  value: v,
  label: v === 'destructive' ? 'destructive (solid)' : v,
}));

// ---------------------------------------------------------------------------------------------
// Suggestions: always about the side they sit on, only applied when clicked

const SuggestionAction = ({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}): ReactElement => (
  <UiButton variant='outline' size='xs' onClick={onClick}>
    {label}
  </UiButton>
);

/** What this side has, at the height of the other side's selection. */
const SideSuggestions = <T extends string>({
  here,
  otherLabel,
  cp,
  current,
  onShow,
}: {
  /** Name of this side, for the buttons ("dashboard", "@xyne/ui"). */
  here: string;
  /** The other side's selection, e.g. "@xyne/ui sm (28px)". */
  otherLabel: string;
  cp: Counterpart<T>;
  current: T;
  onShow: (size: T) => void;
}): ReactElement => (
  <div className='flex flex-col gap-1.5 rounded-lg bg-muted/40 px-3 py-2'>
    <span className='text-[11px] font-medium text-muted-foreground'>
      Suggestion · to match {otherLabel}
    </span>
    {cp.match ? (
      <div className='flex flex-wrap items-center gap-2'>
        <Badge tone='real'>
          {cp.match === current ? 'Already matching: ' : 'Same height here: '}
          <code>{cp.match}</code>
        </Badge>
        {cp.match !== current && (
          <SuggestionAction
            label={`Show ${cp.match} on ${here}`}
            onClick={() => onShow(cp.match as T)}
          />
        )}
      </div>
    ) : (
      <>
        <div className='flex flex-wrap items-center gap-2'>
          <Badge tone='none'>{cp.missing} here</Badge>
          {cp.closest && cp.closest.size !== current && (
            <SuggestionAction
              label={`Show closest on ${here}: ${cp.closest.size} (${cp.closest.height}px)`}
              onClick={() => onShow(cp.closest?.size as T)}
            />
          )}
          {cp.closest && cp.closest.size === current && (
            <span className='text-xs text-muted-foreground'>
              Showing the closest: <code>{current}</code> ({cp.closest.height}px)
            </span>
          )}
        </div>
        {cp.byHand && (
          <div>
            <Badge tone='hand'>
              {cp.byHand.lead ?? 'Callers set by hand on main'}: <code>{cp.byHand.how}</code>{' '}
              <span className='text-muted-foreground'>({cp.byHand.count})</span>
            </Badge>
          </div>
        )}
      </>
    )}
  </div>
);

// ---------------------------------------------------------------------------------------------
// Side-by-side preview: each side with its own controls, one neutral comparison below

export interface MeasuredRow {
  label: string;
  ui: string;
  dash: string;
}

/** Measures both preview buttons. Pass the refs to ComparePreview and the rows to Comparison. */
export const useComparison = (
  ui: ButtonSettings,
  dash: DashSettings,
): {
  uiRef: RefObject<HTMLDivElement | null>;
  dashRef: RefObject<HTMLDivElement | null>;
  rows: MeasuredRow[];
} => {
  const uiRef = useRef<HTMLDivElement>(null);
  const dashRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<MeasuredRow[]>([]);
  const tick = useThemeTick();

  useLayoutEffect(() => {
    // Final values, not animation frames: the @xyne/ui Button uses transition-all, so a size change
    // animates for 150ms (and never finishes in a background tab). Switching transitions off for
    // the instant of the read jumps both buttons to their end state before measuring.
    const finalStyle = (el: HTMLElement, fn: () => string): string => {
      const prev = el.style.transition;
      el.style.transition = 'none';
      const value = fn();
      el.style.transition = prev;
      return value;
    };
    const read = (): void => {
      const u = uiRef.current?.querySelector<HTMLElement>('[data-slot=button]');
      const d = dashRef.current?.querySelector<HTMLElement>('[data-slot=button]');
      if (!u || !d) return;
      setRows(
        MEASURES.map(m => ({
          label: m.label,
          ui: finalStyle(u, () => m.read(u)),
          dash: finalStyle(d, () => m.read(d)),
        })),
      );
    };
    read();
    // trackAction's pending state disables the dashboard button and adds a spinner after a click
    const obs = new MutationObserver(read);
    if (dashRef.current)
      obs.observe(dashRef.current, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['disabled', 'class', 'aria-busy'],
      });
    return (): void => obs.disconnect();
  }, [ui, dash, tick]);

  return { uiRef, dashRef, rows };
};

const heightOf = (
  ui: ButtonSettings,
  dash: DashSettings,
): { uiH: number; dashH: number | null } => ({
  uiH: UI_HEIGHT[ui.size],
  dashH: DASH_HEIGHT[dash.size],
});

export const ComparePreview = ({
  ui,
  dash,
  canvas,
  onUi,
  onDash,
  uiRef,
  dashRef,
}: {
  ui: ButtonSettings;
  dash: DashSettings;
  canvas: Canvas;
  onUi: (patch: Partial<ButtonSettings>) => void;
  onDash: (patch: Partial<DashSettings>) => void;
  uiRef: RefObject<HTMLDivElement | null>;
  dashRef: RefObject<HTMLDivElement | null>;
}): ReactElement => {
  const { uiH, dashH } = heightOf(ui, dash);
  const uiLabel = `@xyne/ui size ${ui.size} (${uiH}px)`;
  const dashLabel = `dashboard size ${dash.size} (${dashH === null ? 'auto height' : `${dashH}px`})`;

  return (
    <div className='flex flex-col gap-4'>
      <div className='grid grid-cols-1 gap-4 lg:grid-cols-2'>
        {/* @xyne/ui side: only its own options and state */}
        <section className='flex min-w-0 flex-col gap-2.5 rounded-xl border border-border p-3'>
          <h3 className='text-sm font-semibold text-foreground'>@xyne/ui Button</h3>
          <div className='flex flex-col gap-1.5'>
            <Stepper
              label='Variant'
              value={ui.variant}
              options={UI_VARIANT_OPTIONS}
              onChange={variant => onUi({ variant })}
            />
            <Stepper
              label='Size'
              value={ui.size}
              options={UI_SIZE_OPTIONS}
              onChange={size => onUi({ size })}
            />
          </div>
          <div ref={uiRef}>
            <PreviewCanvas canvas={canvas}>
              <PlaygroundButton s={ui} />
            </PreviewCanvas>
          </div>
          <SideSuggestions
            here='@xyne/ui'
            otherLabel={dashLabel}
            cp={uiCounterpart(dash.size)}
            current={ui.size}
            onShow={size => onUi({ size })}
          />
        </section>

        {/* Dashboard side: only its own options and state */}
        <section className='flex min-w-0 flex-col gap-2.5 rounded-xl border border-border p-3'>
          <h3 className='text-sm font-semibold text-foreground'>
            Dashboard Button on main (old size names)
          </h3>
          <div className='flex flex-col gap-1.5'>
            <Stepper
              label='Variant'
              value={dash.variant}
              options={DASH_VARIANT_OPTIONS}
              onChange={variant => onDash({ variant })}
            />
            <Stepper
              label='Size'
              value={dash.size}
              options={DASH_SIZE_OPTIONS}
              onChange={size => onDash({ size })}
            />
          </div>
          <div ref={dashRef}>
            <PreviewCanvas canvas={canvas}>
              <DashboardButton d={dash} />
            </PreviewCanvas>
          </div>
          <SideSuggestions
            here='the dashboard'
            otherLabel={uiLabel}
            cp={dashCounterpart(ui.size)}
            current={dash.size}
            onShow={size => onDash({ size })}
          />
        </section>
      </div>

      <div className='grid grid-cols-1 gap-3 lg:grid-cols-2'>
        <CodeBlock code={toCode(ui)} />
        <CodeBlock code={toDashCode(dash)} />
      </div>
    </div>
  );
};

/** The measured differences between the two preview buttons. Belongs to neither side. */
export const Comparison = ({
  ui,
  dash,
  rows,
}: {
  ui: ButtonSettings;
  dash: DashSettings;
  rows: MeasuredRow[];
}): ReactElement => {
  const [onlyDiffs, setOnlyDiffs] = useState(false);
  const { uiH, dashH } = heightOf(ui, dash);
  const diffCount = rows.filter(r => r.ui !== r.dash).length;
  const shown = onlyDiffs ? rows.filter(r => r.ui !== r.dash) : rows;
  const heightNote =
    dashH === null
      ? 'The dashboard button sizes to its content'
      : uiH === dashH
        ? `Same height: ${uiH}px`
        : `The dashboard button is ${Math.abs(dashH - uiH)}px ${dashH > uiH ? 'taller' : 'shorter'} (${dashH}px vs ${uiH}px)`;

  return (
    <section className='overflow-x-auto rounded-xl border border-border'>
      <div className='flex flex-col gap-2 border-b border-border bg-muted/40 px-3 py-2.5'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h3 className='text-sm font-semibold text-foreground'>Measured values</h3>
          <label className='flex cursor-pointer items-center gap-2 text-xs text-muted-foreground'>
            <input
              type='checkbox'
              checked={onlyDiffs}
              onChange={e => setOnlyDiffs(e.target.checked)}
              data-track-category='ComponentsPlayground'
              data-track-name='Toggle only differences'
            />
            Only differences
          </label>
        </div>
        <div className='flex flex-wrap items-center gap-2 text-xs text-foreground'>
          <span>
            <span className='font-medium'>@xyne/ui:</span> variant {ui.variant}, size {ui.size} (
            {uiH}px)
            <span className='mx-1.5 text-muted-foreground'>vs</span>
            <span className='font-medium'>Dashboard:</span> variant {dash.variant}, size {dash.size}{' '}
            ({dashH === null ? 'auto height' : `${dashH}px`})
          </span>
          <Badge tone={uiH === dashH ? 'same' : 'differs'}>{heightNote}</Badge>
          {diffCount > 0 ? (
            <Badge tone='differs'>
              {diffCount} of {rows.length} measured values differ
            </Badge>
          ) : (
            <Badge tone='same'>All {rows.length} measured values match</Badge>
          )}
          {(ui.variant === 'destructive' || dash.variant === 'destructive') && (
            <Badge tone='differs'>
              destructive: soft tint in @xyne/ui, solid red on the dashboard
            </Badge>
          )}
        </div>
      </div>
      <table className='w-full border-collapse text-xs'>
        <thead>
          <tr className='text-muted-foreground'>
            <th className='px-3 py-2 text-left font-medium'>Property</th>
            <th className='px-3 py-2 text-left font-medium'>Result</th>
            <th className='px-3 py-2 text-left font-medium'>@xyne/ui</th>
            <th className='px-3 py-2 text-left font-medium'>Dashboard</th>
          </tr>
        </thead>
        <tbody>
          {shown.map(r => {
            const differs = r.ui !== r.dash;
            return (
              <tr
                key={r.label}
                className={cn('border-t border-border', differs && 'bg-amber-500/5')}
              >
                <th scope='row' className='px-3 py-1.5 text-left font-medium text-foreground'>
                  {r.label}
                </th>
                <td className='px-3 py-1.5'>
                  {differs ? (
                    <Badge tone='differs'>Differs</Badge>
                  ) : (
                    <Badge tone='same'>Same</Badge>
                  )}
                </td>
                <td className='px-3 py-1.5 font-mono text-[11px] text-foreground'>
                  {isColor(r.ui) && <Swatch value={r.ui} />}
                  {r.ui}
                </td>
                <td className='px-3 py-1.5 font-mono text-[11px] text-foreground'>
                  {isColor(r.dash) && <Swatch value={r.dash} />}
                  {r.dash}
                </td>
              </tr>
            );
          })}
          <tr className='border-t border-border'>
            <th scope='row' className='px-3 py-2 text-left align-top font-medium text-foreground'>
              Not measurable here
            </th>
            <td className='px-3 py-2 align-top'>
              <Badge tone='differs'>Differs</Badge>
            </td>
            <td colSpan={2} className='px-3 py-2 text-xs leading-relaxed text-muted-foreground'>
              Hover: @xyne/ui fills darken to 80%, the dashboard&apos;s to 90%. Press: @xyne/ui
              moves down 1px. Open menu: @xyne/ui fills outline and ghost while{' '}
              <code>aria-expanded</code>. Loading and <code>trackAction</code>: dashboard only.
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
};

// ---------------------------------------------------------------------------------------------
// Every variant, each side at its own real sizes, lined up by height

interface Column {
  height: string;
  icon: boolean;
  ui: Size | null;
  dash: DashSize | null;
}
const COLUMNS: Column[] = [
  { height: '24px', icon: false, ui: 'xs', dash: null },
  { height: '28px', icon: false, ui: 'sm', dash: null },
  { height: '32px', icon: false, ui: 'default', dash: 'sm' },
  { height: '36px', icon: false, ui: 'lg', dash: 'default' },
  { height: '40px', icon: false, ui: 'xl', dash: 'lg' },
  { height: 'auto', icon: false, ui: null, dash: 'inline' },
  { height: '24px', icon: true, ui: 'icon-xs', dash: null },
  { height: '28px', icon: true, ui: 'icon-sm', dash: null },
  { height: '32px', icon: true, ui: 'icon', dash: 'iconSm' },
  { height: '36px', icon: true, ui: 'icon-lg', dash: 'icon' },
  { height: '40px', icon: true, ui: 'icon-xl', dash: 'iconLg' },
];
const TEXT_COLS = COLUMNS.filter(c => !c.icon).length;

/** A real button in the grid, with its size named under it; click loads it into its side. */
const GridCell = ({
  size,
  selected,
  onPick,
  children,
}: {
  size: string;
  selected: boolean;
  onPick: () => void;
  children: ReactNode;
}): ReactElement => (
  <div
    className={cn(
      'flex min-h-16 cursor-pointer flex-col items-center justify-center gap-1 rounded-md px-1 py-1.5 transition-colors hover:bg-muted/50',
      selected && 'bg-primary/5 outline-2 -outline-offset-2 outline-primary/50',
    )}
    onClickCapture={e => {
      e.preventDefault();
      e.stopPropagation();
      onPick();
    }}
  >
    {children}
    <span className='font-mono text-[10px] text-muted-foreground'>{size}</span>
  </div>
);

/** Empty-state card where a side has no size at this height. */
const NoSizeCell = ({
  height,
  byHand,
}: {
  height: string;
  byHand?: string | undefined;
}): ReactElement => (
  <div className='flex min-h-16 min-w-24 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-amber-500/60 bg-amber-500/5 px-2 py-1.5 text-center'>
    <span className='inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap text-foreground'>
      <CircleSlashIcon className='size-3 text-amber-500' aria-hidden />
      {height === 'auto' ? 'No auto size' : `No ${height}`}
    </span>
    {byHand && (
      <span className='inline-flex items-center gap-1 text-[10px] leading-tight whitespace-nowrap text-muted-foreground'>
        <HandIcon className='size-3 shrink-0' aria-hidden />
        <span className='sr-only'>By hand on main:</span>
        <code>{byHand}</code>
      </span>
    )}
  </div>
);

export const CompareMatrix = ({
  ui,
  dash,
  onPickUi,
  onPickDash,
}: {
  ui: ButtonSettings;
  dash: DashSettings;
  onPickUi: (variant: Variant, size: Size) => void;
  onPickDash: (variant: DashVariant, size: DashSize) => void;
}): ReactElement => (
  <div className='flex flex-col gap-3'>
    <div>
      <h2 className='text-sm font-semibold text-foreground'>Every variant, lined up by height</h2>
      <p className='text-xs text-muted-foreground'>
        Each variant has two rows: the @xyne/ui Button and the dashboard Button, at their own real
        sizes and settings. A dashed card means that side has no size at that height; for the
        dashboard it also shows what callers set by hand on main (the sizes are all on the ladder
        now). Click a button to load it into its side&apos;s preview.
      </p>
    </div>
    <div data-inspect-root className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full min-w-max border-collapse text-xs'>
        <thead>
          <tr className='bg-muted/50 text-muted-foreground'>
            <th className='px-3 py-2 text-left font-medium' rowSpan={2} colSpan={2}>
              Variant
            </th>
            <th
              className='border-l border-border px-3 py-1 text-center font-medium'
              colSpan={TEXT_COLS}
            >
              With text
            </th>
            <th
              className='border-l border-border px-3 py-1 text-center font-medium'
              colSpan={COLUMNS.length - TEXT_COLS}
            >
              Icon only
            </th>
          </tr>
          <tr className='bg-muted/50'>
            {COLUMNS.map((c, i) => (
              <th
                key={`${c.icon}-${c.height}`}
                className={cn(
                  'px-2 py-1.5 text-center text-xs font-semibold text-foreground',
                  (i === 0 || i === TEXT_COLS) && 'border-l border-border',
                )}
              >
                {c.height}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {VARIANTS.map(variant => (
            <Fragment key={variant}>
              <tr key={`${variant}-ui`} className='border-t border-border'>
                <th
                  scope='rowgroup'
                  rowSpan={2}
                  className='px-3 py-2 text-left align-middle font-mono font-medium text-foreground'
                >
                  {variant}
                  {variant === 'destructive' && (
                    <div className='mt-1 font-sans text-[10px] font-normal text-muted-foreground'>
                      soft vs solid
                    </div>
                  )}
                </th>
                <th
                  scope='row'
                  className='px-2 py-1 text-left align-middle text-[11px] font-medium whitespace-nowrap text-muted-foreground'
                >
                  @xyne/ui
                </th>
                {COLUMNS.map((c, i) => (
                  <td
                    key={`${c.icon}-${c.height}`}
                    className={cn(
                      'px-1 py-1 text-center align-middle',
                      (i === 0 || i === TEXT_COLS) && 'border-l border-border',
                    )}
                  >
                    {c.ui ? (
                      <GridCell
                        size={c.ui}
                        selected={ui.variant === variant && ui.size === c.ui}
                        onPick={() => onPickUi(variant, c.ui as Size)}
                      >
                        <PlaygroundButton s={ui} variant={variant} size={c.ui} />
                      </GridCell>
                    ) : (
                      <NoSizeCell height={c.height} />
                    )}
                  </td>
                ))}
              </tr>
              <tr key={`${variant}-dash`} className='border-t border-dashed border-border/60'>
                <th
                  scope='row'
                  className='px-2 py-1 text-left align-middle text-[11px] font-medium whitespace-nowrap text-muted-foreground'
                >
                  Dashboard
                </th>
                {COLUMNS.map((c, i) => (
                  <td
                    key={`${c.icon}-${c.height}`}
                    className={cn(
                      'px-1 py-1 text-center align-middle',
                      (i === 0 || i === TEXT_COLS) && 'border-l border-border',
                    )}
                  >
                    {c.dash ? (
                      <GridCell
                        size={c.dash}
                        selected={dash.variant === variant && dash.size === c.dash}
                        onPick={() => onPickDash(variant, c.dash as DashSize)}
                      >
                        <DashboardButton d={dash} variant={variant} size={c.dash} />
                      </GridCell>
                    ) : (
                      <NoSizeCell
                        height={c.height}
                        byHand={dashByHand(parseInt(c.height, 10), c.icon)?.how}
                      />
                    )}
                  </td>
                ))}
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);

// ---------------------------------------------------------------------------------------------
// Buttons used in Xyne: looks beyond the six shared variants

interface Look {
  name: string;
  count: string;
  where: string;
  today: ReactNode;
  proposed: ReactNode;
  how: string;
  media?: boolean;
}

const RAW = 'inline-flex items-center justify-center gap-2 text-sm font-medium whitespace-nowrap';

const LOOKS: Look[] = [
  {
    name: 'Destructive, solid',
    count: '86 (57 shared, 29 hand-built)',
    where: 'Confirm-delete dialogs: Automations, Jira migration, Tickets, Desk email, Secrets',
    today: <DashButton variant='destructive'>Delete</DashButton>,
    proposed: (
      <UiButton variant='destructive' className='bg-destructive text-white hover:bg-destructive/90'>
        Delete
      </UiButton>
    ),
    how: 'destructive + bg-destructive text-white hover:bg-destructive/90',
  },
  {
    name: 'Destructive, soft',
    count: '58 (25 shared, 33 hand-built)',
    where: 'Remove and delete in lists, menus and settings rows',
    today: (
      <DashButton
        variant='ghost'
        className='text-destructive hover:bg-destructive/10 hover:text-destructive'
      >
        Remove
      </DashButton>
    ),
    proposed: <UiButton variant='destructive'>Remove</UiButton>,
    how: 'destructive, as shadcn ships it',
  },
  {
    name: 'Inverted',
    count: '77 (32 shared, 45 hand-built)',
    where:
      'Call details, whiteboard, Tickets header, Jira migration, recording controls, chat Send',
    today: (
      <DashButton className='bg-foreground text-background hover:bg-foreground/90'>
        Create
      </DashButton>
    ),
    proposed: (
      <UiButton className='bg-foreground text-background hover:bg-foreground/90'>Create</UiButton>
    ),
    how: 'default + bg-foreground text-background hover:bg-foreground/90',
  },
  {
    name: 'Inverted, hardcoded black',
    count: '15 of the 77',
    where: 'Sign-in, error page, Dynamic Dashboard. Stays black on Midnight.',
    today: (
      <button type='button' className={cn(RAW, 'h-9 rounded-lg bg-black px-4 text-white')}>
        Sign in
      </button>
    ),
    proposed: (
      <UiButton size='lg' className='bg-foreground text-background hover:bg-foreground/90'>
        Sign in
      </UiButton>
    ),
    how: 'same as inverted; flips to light on Midnight',
  },
  {
    name: 'Green action',
    count: '23 (7 shared, 16 hand-built)',
    where:
      'Xyne AI settings, calendar call popup, update status, create channel / DM / section, report an issue',
    today: (
      <DashButton className='bg-action-primary text-action-primary-foreground hover:bg-action-primary/90'>
        Confirm
      </DashButton>
    ),
    proposed: <UiButton>Confirm</UiButton>,
    how: 'default (coral), like every other dialog confirm',
  },
  {
    name: 'Green link',
    count: '12 (1 shared, 11 hand-built)',
    where: 'Profile, report an issue, recordings, quick reactions',
    today: (
      <button type='button' className='text-sm font-medium text-action-primary hover:underline'>
        Details
      </button>
    ),
    proposed: <UiButton variant='link'>Details</UiButton>,
    how: 'link (coral)',
  },
  {
    name: 'Desk accent',
    count: '13 hand-built',
    where: 'Desk metrics, reports, AI classification, Desk settings, telephony',
    today: (
      <button
        type='button'
        className={cn(RAW, 'h-9 rounded-[10px] bg-desk-accent px-4 text-white')}
      >
        Apply
      </button>
    ),
    proposed: (
      <UiButton size='lg' className='bg-desk-accent text-white hover:bg-desk-accent/90'>
        Apply
      </UiButton>
    ),
    how: 'default + bg-desk-accent text-white',
  },
  {
    name: 'Board blue (hardcoded)',
    count: '16 (13 shared, 3 hand-built)',
    where: 'Board create, edit, stage, roles and copy screens; Flow builder; forms; SLA',
    today: <DashButton className='bg-[#6276BE] text-white hover:bg-[#6276BE]/90'>Save</DashButton>,
    proposed: (
      <UiButton size='lg' className='bg-desk-accent text-white hover:bg-desk-accent/90'>
        Save
      </UiButton>
    ),
    how: 'default + bg-desk-accent (same color as a token), or plain coral',
  },
  {
    name: 'Other blues (hardcoded)',
    count: '18 hand-built',
    where: 'File viewer, Links tab, recording stop dialog, recap settings, RCA panel, empty states',
    today: (
      <button
        type='button'
        className={cn(RAW, 'h-8 rounded-lg bg-blue-600 px-3 text-white hover:bg-blue-700')}
      >
        Open
      </button>
    ),
    proposed: <UiButton>Open</UiButton>,
    how: 'default, case by case',
  },
  {
    name: 'Success green (hardcoded)',
    count: '6 (1 shared, 5 hand-built)',
    where: 'Approve in control requests and pending actions, channel settings',
    today: (
      <button type='button' className={cn(RAW, 'h-8 rounded-lg bg-green-600 px-3 text-white')}>
        Approve
      </button>
    ),
    proposed: (
      <UiButton className='bg-status-success text-white hover:bg-status-success/90'>
        Approve
      </UiButton>
    ),
    how: 'default + bg-status-success text-white',
  },
  {
    name: 'Amber / warning',
    count: '5 (2 shared, 3 hand-built)',
    where:
      'Incident banner, flow decision panel, channel settings, calendar popup, recording status',
    today: (
      <button type='button' className={cn(RAW, 'h-8 rounded-lg bg-amber-500 px-3 text-white')}>
        Join
      </button>
    ),
    proposed: (
      <UiButton className='bg-warning text-warning-foreground hover:bg-warning/90'>Join</UiButton>
    ),
    how: 'default + bg-warning text-warning-foreground',
  },
  {
    name: 'Coral (hardcoded hex)',
    count: '5 hand-built',
    where: 'Workspace invite, onboarding invite and local harness steps',
    today: (
      <button type='button' className={cn(RAW, 'h-10 rounded-[10px] bg-[#ff6368] px-4 text-white')}>
        Invite
      </button>
    ),
    proposed: <UiButton size='lg'>Invite</UiButton>,
    how: 'default: it is primary coral typed by hand',
  },
  {
    name: 'Call controls (grey)',
    count: '8 hand-built',
    where: 'Call controls, full and mini call views, participants pill',
    today: (
      <button
        type='button'
        aria-label='Mute'
        className='inline-flex size-10 items-center justify-center rounded-full bg-[#333537] text-white'
      >
        <MicIcon className='size-5' />
      </button>
    ),
    proposed: (
      <UiButton
        variant='secondary'
        size='icon-xl'
        aria-label='Mute'
        className='rounded-full bg-[#333537] text-white hover:bg-[#333537]/90'
      >
        <MicIcon className='size-5' />
      </UiButton>
    ),
    how: 'secondary icon-xl + call-only classes (dark in every theme)',
  },
  {
    name: 'On media (overlay)',
    count: '24 hand-built, 7 recipes',
    where: 'Call fullscreen exits, attachment play buttons, file viewer arrows',
    media: true,
    today: (
      <button
        type='button'
        aria-label='Play'
        className='inline-flex size-9 items-center justify-center rounded-full border border-white/20 bg-black/50 text-white'
      >
        <PlayIcon className='size-4' />
      </button>
    ),
    proposed: (
      <UiButton
        variant='outline'
        size='icon-lg'
        aria-label='Play'
        className='rounded-full border-white/20 bg-black/50 text-white hover:bg-black/70 hover:text-white'
      >
        <PlayIcon />
      </UiButton>
    ),
    how: 'outline + translucent black and white classes',
  },
  {
    name: 'Pill',
    count: '302 (23 shared, 279 hand-built)',
    where: 'Round icon buttons (call controls, avatars, FABs) and capsules with text',
    today: (
      <DashButton variant='outline' size='sm' className='rounded-full'>
        Filter
      </DashButton>
    ),
    proposed: (
      <UiButton variant='outline' className='rounded-full'>
        Filter
      </UiButton>
    ),
    how: 'any variant + rounded-full',
  },
  {
    name: 'Loading',
    count: '168 shared',
    where: 'Save and submit buttons that pass loading or pending',
    today: <DashButton loading>Saving</DashButton>,
    proposed: (
      <UiButton disabled>
        <Loader2Icon className='animate-spin' data-icon='inline-start' />
        Saving
      </UiButton>
    ),
    how: 'any variant, disabled + spinner (dashboard wrapper)',
  },
];

const MEDIA_BG = 'bg-[linear-gradient(135deg,#5d6f7e,#2a3540_60%,#141a20)]';

export const XyneLooks = (): ReactElement => (
  <section className='flex flex-col gap-3'>
    <div>
      <h2 className='text-sm font-semibold text-foreground'>
        Buttons used in Xyne beyond the six variants
      </h2>
      <p className='text-xs text-muted-foreground'>
        Left: how the dashboard built each look on main, with its real classes. Right: how it is
        built on @xyne/ui now, using a package variant plus classes at the site. Counts are from
        main&apos;s inventory; the review workbench has the current numbers. The six shared variants
        themselves are on the Every height tab.
      </p>
    </div>
    <div data-inspect-root className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full border-collapse text-xs'>
        <thead>
          <tr className='bg-muted/50 text-muted-foreground'>
            <th className='px-3 py-2 text-left font-medium'>Look</th>
            <th className='px-3 py-2 text-center font-medium'>On main</th>
            <th className='px-3 py-2 text-center font-medium'>On @xyne/ui now</th>
            <th className='px-3 py-2 text-left font-medium'>How</th>
          </tr>
        </thead>
        <tbody>
          {LOOKS.map(l => (
            <tr key={l.name} className='border-t border-border'>
              <th scope='row' className='max-w-72 px-3 py-3 text-left align-top font-normal'>
                <div className='font-semibold text-foreground'>{l.name}</div>
                <div className='text-muted-foreground'>{l.count}</div>
                <div className='mt-1 text-[11px] leading-snug text-muted-foreground'>{l.where}</div>
              </th>
              <td className={cn('px-4 py-3 text-center align-middle', l.media && MEDIA_BG)}>
                {l.today}
              </td>
              <td className={cn('px-4 py-3 text-center align-middle', l.media && MEDIA_BG)}>
                {l.proposed}
              </td>
              <td className='max-w-64 px-3 py-3 align-middle font-mono text-[11px] leading-snug text-muted-foreground'>
                {l.how}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </section>
);
