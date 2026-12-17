import { ReactElement, ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button as UiButton } from '@xyne/ui/components/button';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { Tabs as DashTabs } from '@/components/ui/Tabs';
import { cn } from '@/utils/classNames';
import { Canvas, CodeBlock, PreviewCanvas } from '../controls';
import { Badge } from './buttonCompare';
import {
  SIZES,
  SIZE_PX,
  Size,
  ORIENTATIONS,
  Orientation,
  PlaygroundTabs,
  TabsSettings,
  VARIANTS,
  Variant,
  DashSettings,
  tabsOf,
  toCode,
  toDashCode,
} from './tabsModel';

/**
 * Dashboard comparison for the Tabs playground. The @xyne/ui Tabs and the dashboard's own Tabs
 * (apps/dashboard/src/components/ui/Tabs) each render with their own settings and only the
 * options they really have. Badges come from the Button page (buttonCompare.tsx) so both pages
 * speak the same language: check = has it, slash = no equivalent, hand = callers do it by hand.
 */

// ---------------------------------------------------------------------------------------------
// Key for the badges, worded for Tabs

export const TabsLegend = (): ReactElement => (
  <div className='flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground'>
    <span className='font-medium text-foreground'>Key</span>
    <Badge tone='real'>Has it</Badge>
    <Badge tone='none'>No equivalent</Badge>
    <Badge tone='hand'>By hand (classes or caller code)</Badge>
    <Badge tone='differs'>Differs</Badge>
    <Badge tone='same'>Same</Badge>
  </div>
);

// ---------------------------------------------------------------------------------------------
// Per-side controls: same look as the Button page's stepper (labelled dropdown with arrows)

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
      <span className='w-20 shrink-0 text-xs font-medium text-muted-foreground'>{label}</span>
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

/** A control row for an option this side doesn't have: same height as a stepper, no input. */
const NoEquivalentRow = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement => (
  <div className='flex min-h-7 items-center gap-1.5'>
    <span className='w-20 shrink-0 text-xs font-medium text-muted-foreground'>{label}</span>
    <Badge tone='none'>{children}</Badge>
  </div>
);

const VARIANT_OPTIONS: Option<Variant>[] = [
  { value: 'default', label: 'default · soft pill' },
  { value: 'enclosed', label: 'enclosed · track' },
  { value: 'line', label: 'line · underline' },
];
const ORIENTATION_OPTIONS: Option<Orientation>[] = ORIENTATIONS.map(o => ({ value: o, label: o }));
const SIZE_OPTIONS: Option<Size>[] = SIZES.map(sz => ({
  value: sz,
  label: `${sz} · ${SIZE_PX[sz]}px`,
}));
const COUNT_OPTIONS: Option<string>[] = ['2', '3', '4'].map(n => ({
  value: n,
  label: `${n} tabs`,
}));

// ---------------------------------------------------------------------------------------------
// Measurements: what each side renders, read from the DOM in the current theme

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

interface Parts {
  list: HTMLElement;
  active: HTMLElement;
  inactive: HTMLElement | null;
}

const clear = (c: string): boolean => /rgba\([^)]*,\s*0\)$|transparent/.test(c);
const fill = (c: string): string => (clear(c) ? 'none' : c);

const MEASURES: { label: string; read: (p: Parts) => string }[] = [
  { label: 'Row height', read: p => getComputedStyle(p.list).height },
  { label: 'Track fill', read: p => fill(getComputedStyle(p.list).backgroundColor) },
  { label: 'Track padding', read: p => getComputedStyle(p.list).padding },
  { label: 'Track corners', read: p => getComputedStyle(p.list).borderTopLeftRadius },
  { label: 'Gap between tabs', read: p => getComputedStyle(p.list).columnGap },
  { label: 'Tab height', read: p => getComputedStyle(p.active).height },
  {
    label: 'Tab padding (left / right)',
    read: p =>
      `${getComputedStyle(p.active).paddingLeft} / ${getComputedStyle(p.active).paddingRight}`,
  },
  { label: 'Tab corners', read: p => getComputedStyle(p.active).borderTopLeftRadius },
  {
    label: 'Text (size · weight)',
    read: p => `${getComputedStyle(p.active).fontSize} · ${getComputedStyle(p.active).fontWeight}`,
  },
  { label: 'Active fill', read: p => fill(getComputedStyle(p.active).backgroundColor) },
  { label: 'Active text', read: p => getComputedStyle(p.active).color },
  {
    label: 'Active shadow',
    // Tailwind composes rings and shadows into one box-shadow, so look for a layer with colour
    read: (p): string => {
      const layers = getComputedStyle(p.active).boxShadow.split(/,(?![^(]*\))/);
      const visible = layers.filter(
        l => l.trim() !== 'none' && !clear(l.trim().match(/^(rgba?\([^)]*\)|\S+)/)?.[0] ?? ''),
      );
      return visible.length ? 'yes' : 'none';
    },
  },
  {
    label: 'Active underline',
    read: (p): string => {
      const a = getComputedStyle(p.active, '::after');
      return a.content !== 'none' && a.opacity !== '0' && a.height !== 'auto'
        ? `${a.height} ${a.backgroundColor}`
        : 'none';
    },
  },
  { label: 'Inactive text', read: p => (p.inactive ? getComputedStyle(p.inactive).color : 'n/a') },
  { label: 'Overflow', read: p => getComputedStyle(p.list).overflowX },
  {
    label: 'Active tab attributes',
    read: p =>
      ['aria-selected', 'aria-current', 'aria-controls', 'tabindex']
        .map(a => (p.active.hasAttribute(a) ? `${a}=${p.active.getAttribute(a)}` : null))
        .filter(Boolean)
        .join(' · ') || 'none',
  },
  {
    label: 'Analytics attributes',
    read: p =>
      ['data-track-category', 'data-track-name']
        .map(a => (p.active.hasAttribute(a) ? `${a}="${p.active.getAttribute(a)}"` : null))
        .filter(Boolean)
        .join(' · ') || 'none',
  },
];

const isColor = (v: string): boolean => /^(rgb|hsl|oklch|oklab|lab|color)/.test(v);
const Swatch = ({ value }: { value: string }): ReactElement => (
  <span
    className='mr-1.5 inline-block size-3 rounded-sm border border-border align-middle'
    style={{ background: value }}
  />
);
const Value = ({ v }: { v: string }): ReactElement => (
  <span className='font-mono text-[11px] break-all text-foreground'>
    {isColor(v) && <Swatch value={v} />}
    {v}
  </span>
);

const uiParts = (root: HTMLElement | null): Parts | null => {
  const list = root?.querySelector<HTMLElement>('[data-slot=tabs-list]');
  const active = root?.querySelector<HTMLElement>('[data-slot=tabs-trigger][data-active]');
  if (!list || !active) return null;
  const inactive =
    root?.querySelector<HTMLElement>('[data-slot=tabs-trigger]:not([data-active])') ?? null;
  return { list, active, inactive };
};
const dashParts = (root: HTMLElement | null): Parts | null => {
  const list = root?.querySelector<HTMLElement>('[role=tablist]');
  const active = root?.querySelector<HTMLElement>('[role=tab][aria-selected=true]');
  if (!list || !active) return null;
  const inactive = root?.querySelector<HTMLElement>('[role=tab][aria-selected=false]') ?? null;
  return { list, active, inactive };
};

/** Read with transitions paused, so values are end states, not animation frames. */
const settled = (els: HTMLElement[], fn: () => string): string => {
  const prev = els.map(e => e.style.transition);
  els.forEach(e => (e.style.transition = 'none'));
  const v = fn();
  els.forEach((e, i) => (e.style.transition = prev[i] ?? ''));
  return v;
};

// ---------------------------------------------------------------------------------------------
// The dashboard Tabs with its own settings and state

const DashboardTabs = ({
  d,
  onSelect,
}: {
  d: DashSettings;
  onSelect: (id: string) => void;
}): ReactElement => {
  const items = tabsOf(d.tabCount).map(t => ({ id: t.value, label: t.label }));
  return (
    <div className='flex flex-col gap-2'>
      <DashTabs
        items={items}
        activeId={d.activeId}
        onSelect={onSelect}
        {...(d.trackCategory ? { trackCategory: d.trackCategory } : {})}
        {...(d.trackPrefix ? { trackPrefix: d.trackPrefix } : {})}
        {...(d.idPrefix ? { idPrefix: d.idPrefix } : {})}
        {...(d.className ? { className: d.className } : {})}
      />
      {/* The dashboard Tabs renders no panels; callers render their own. This one mimics that. */}
      <div
        role='tabpanel'
        id={d.idPrefix ? `${d.idPrefix}-panel-${d.activeId}` : undefined}
        aria-labelledby={d.idPrefix ? `${d.idPrefix}-tab-${d.activeId}` : undefined}
        className='min-w-48 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground'
      >
        {items.find(i => i.id === d.activeId)?.label ?? '—'} panel (caller-rendered)
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------------------------
// Side by side: each side's controls sit right above its own preview

export const ComparePreview = ({
  ui,
  dash,
  canvas,
  onUi,
  onDash,
}: {
  ui: TabsSettings;
  dash: DashSettings;
  canvas: Canvas;
  onUi: (patch: Partial<TabsSettings>) => void;
  onDash: (patch: Partial<DashSettings>) => void;
}): ReactElement => {
  const uiRef = useRef<HTMLDivElement>(null);
  const dashRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<{ label: string; ui: string; dash: string }[]>([]);
  const [onlyDiffs, setOnlyDiffs] = useState(false);
  const tick = useThemeTick();

  useLayoutEffect(() => {
    const read = (): void => {
      const u = uiParts(uiRef.current);
      const d = dashParts(dashRef.current);
      if (!u || !d) return;
      const els = [u.list, u.active, d.list, d.active, u.inactive, d.inactive].filter(
        (e): e is HTMLElement => e !== null,
      );
      setRows(
        MEASURES.map(m => ({
          label: m.label,
          ui: settled(els, () => m.read(u)),
          dash: settled(els, () => m.read(d)),
        })),
      );
    };
    read();
    // uncontrolled @xyne/ui tabs change their active tab without a React state change here
    const obs = new MutationObserver(read);
    if (uiRef.current)
      obs.observe(uiRef.current, {
        subtree: true,
        attributes: true,
        attributeFilter: ['data-active'],
      });
    return (): void => obs.disconnect();
  }, [ui, dash, tick]);

  const diffCount = rows.filter(r => r.ui !== r.dash).length;
  const shown = onlyDiffs ? rows.filter(r => r.ui !== r.dash) : rows;
  const dashLooksLike: Partial<TabsSettings> = {
    variant: 'default',
    size: 'default',
    orientation: 'horizontal',
    listClassName: '',
    triggerClassName: '',
  };
  const alreadyDashLook =
    ui.variant === 'default' &&
    ui.size === 'default' &&
    ui.orientation === 'horizontal' &&
    !ui.listClassName &&
    !ui.triggerClassName;

  return (
    <div className='flex flex-col gap-4'>
      <TabsLegend />
      <div className='grid grid-cols-1 gap-4 lg:grid-cols-2'>
        {/* @xyne/ui side: only its own options */}
        <section className='flex min-w-0 flex-col gap-2.5 rounded-xl border border-border p-3'>
          <h3 className='text-sm font-semibold text-foreground'>@xyne/ui Tabs</h3>
          <div className='flex flex-col gap-1.5'>
            <Stepper
              label='Variant'
              value={ui.variant}
              options={VARIANT_OPTIONS}
              onChange={variant => onUi({ variant })}
            />
            <Stepper
              label='Size'
              value={ui.size}
              options={SIZE_OPTIONS}
              onChange={size => onUi({ size })}
            />
            <Stepper
              label='Orientation'
              value={ui.orientation}
              options={ORIENTATION_OPTIONS}
              onChange={orientation => onUi({ orientation })}
            />
            <Stepper
              label='Tabs'
              value={String(ui.tabCount)}
              options={COUNT_OPTIONS}
              onChange={n => onUi({ tabCount: Number(n) })}
            />
          </div>
          <div ref={uiRef}>
            <PreviewCanvas canvas={canvas}>
              <PlaygroundTabs s={ui} onValue={value => onUi({ value })} />
            </PreviewCanvas>
          </div>
          <div className='flex flex-col gap-1.5 rounded-lg bg-muted/40 px-3 py-2'>
            <span className='text-[11px] font-medium text-muted-foreground'>
              Suggestion · to match the dashboard Tabs
            </span>
            <div className='flex flex-wrap items-center gap-2'>
              {alreadyDashLook ? (
                <Badge tone='real'>Matching: variant default, size default (32px)</Badge>
              ) : (
                <>
                  <Badge tone='real'>The dashboard look is default · default</Badge>
                  <UiButton variant='outline' size='xs' onClick={() => onUi(dashLooksLike)}>
                    Show default · default
                  </UiButton>
                </>
              )}
            </div>
          </div>
          <CodeBlock code={toCode(ui)} />
        </section>

        {/* Dashboard side: only its own options */}
        <section className='flex min-w-0 flex-col gap-2.5 rounded-xl border border-border p-3'>
          <h3 className='text-sm font-semibold text-foreground'>Dashboard Tabs</h3>
          <div className='flex flex-col gap-1.5'>
            <NoEquivalentRow label='Variant'>No variant prop: one look</NoEquivalentRow>
            <NoEquivalentRow label='Orientation'>Horizontal only</NoEquivalentRow>
            <NoEquivalentRow label='Size'>No size prop: 32px only</NoEquivalentRow>
            <Stepper
              label='Tabs'
              value={String(dash.tabCount)}
              options={COUNT_OPTIONS}
              onChange={n => {
                const ids = tabsOf(Number(n)).map(t => t.value);
                onDash({
                  tabCount: Number(n),
                  ...(ids.includes(dash.activeId) ? {} : { activeId: ids[0] ?? 'overview' }),
                });
              }}
            />
          </div>
          <div ref={dashRef}>
            <PreviewCanvas canvas={canvas}>
              <DashboardTabs d={dash} onSelect={activeId => onDash({ activeId })} />
            </PreviewCanvas>
          </div>
          <div className='flex flex-col gap-1.5 rounded-lg bg-muted/40 px-3 py-2'>
            <span className='text-[11px] font-medium text-muted-foreground'>This side</span>
            <div className='flex flex-wrap items-center gap-2'>
              <Badge tone='hand'>Panels are caller-rendered</Badge>
              <Badge tone='real'>Always controlled: activeId + onSelect</Badge>
            </div>
          </div>
          <CodeBlock code={toDashCode(dash)} />
        </section>
      </div>

      {/* Neutral strip: measured values side by side, nothing here changes a setting */}
      <section className='flex flex-col gap-2 rounded-xl border border-border p-3'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div>
            <h3 className='text-sm font-semibold text-foreground'>Rendered values, side by side</h3>
            <p className='text-xs text-muted-foreground'>
              Read from the two previews above in the current theme. {diffCount} of {rows.length}{' '}
              differ.
            </p>
          </div>
          <label className='flex items-center gap-2 text-xs text-muted-foreground'>
            <input
              type='checkbox'
              checked={onlyDiffs}
              onChange={e => setOnlyDiffs(e.target.checked)}
              data-track-category='ComponentsPlayground'
              data-track-name='Tabs only differences'
            />
            Only differences
          </label>
        </div>
        <div className='overflow-x-auto rounded-lg border border-border'>
          <table className='w-full border-collapse text-xs'>
            <thead>
              <tr className='bg-muted/50 text-muted-foreground'>
                <th className='px-3 py-2 text-left font-medium'>Value</th>
                <th className='px-3 py-2 text-left font-medium'>@xyne/ui</th>
                <th className='px-3 py-2 text-left font-medium'>Dashboard</th>
                <th className='px-3 py-2 text-left font-medium' />
              </tr>
            </thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.label} className='border-t border-border'>
                  <th scope='row' className='px-3 py-2 text-left font-medium text-foreground'>
                    {r.label}
                  </th>
                  <td className='px-3 py-2'>
                    <Value v={r.ui} />
                  </td>
                  <td className='px-3 py-2'>
                    <Value v={r.dash} />
                  </td>
                  <td className='px-3 py-2 text-right'>
                    {r.ui === r.dash ? (
                      <Badge tone='same'>Same</Badge>
                    ) : (
                      <Badge tone='differs'>Differs</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

// ---------------------------------------------------------------------------------------------
// What each side can do: one row per capability, each side described on its own

type Tone = 'real' | 'none' | 'hand';
interface Capability {
  name: string;
  ui: [Tone, string];
  dash: [Tone, string];
}

const CAPABILITIES: Capability[] = [
  {
    name: 'API shape',
    ui: ['real', 'Compound parts: Tabs, TabsList, TabsTrigger, TabsContent; any children in a tab'],
    dash: ['real', 'One component fed an items array of { id, label }; labels are strings'],
  },
  {
    name: 'Panels',
    ui: ['real', 'TabsContent; ids and aria-controls / aria-labelledby wired automatically'],
    dash: [
      'hand',
      'Renders the tab row only. Callers render panels; idPrefix sets ids they must match',
    ],
  },
  {
    name: 'Uncontrolled',
    ui: ['real', 'defaultValue'],
    dash: ['none', 'No equivalent: always controlled'],
  },
  {
    name: 'Controlled',
    ui: ['real', 'value + onValueChange (with change details, cancelable)'],
    dash: ['real', 'activeId + onSelect(id)'],
  },
  {
    name: 'Variants',
    ui: [
      'real',
      'default (soft pill, no track), enclosed (tinted track, raised tab), line (underline)',
    ],
    dash: ['none', 'No variant prop: one soft-pill look'],
  },
  {
    name: 'Sizes',
    ui: ['real', 'size: xs 24 · sm 28 · default 32 · lg 36 · xl 40 (same heights as Button)'],
    dash: ['none', 'No size prop: each tab is 32px tall (h-8)'],
  },
  {
    name: 'Vertical orientation',
    ui: ['real', 'orientation="vertical": stacked tabs, ↑/↓ keys, side marker on line'],
    dash: ['none', 'No equivalent: horizontal only, ↑/↓ do nothing'],
  },
  {
    name: 'Icons in tabs',
    ui: ['real', 'Any icon child; data-icon="inline-start|end" tightens that side'],
    dash: ['none', 'No equivalent: label must be a string'],
  },
  {
    name: 'Counts and badges',
    ui: ['hand', 'Any child, so a count element can sit in the tab; no built-in style'],
    dash: ['none', 'No equivalent: label must be a string'],
  },
  {
    name: 'Disabled tab',
    ui: ['real', 'disabled on TabsTrigger: skipped by keys, 50% opacity'],
    dash: ['none', 'No equivalent'],
  },
  {
    name: 'Keyboard',
    ui: ['real', '←/→ (↑/↓ vertical) move focus, Home/End, Enter/Space selects'],
    dash: ['real', '←/→ and Home/End select immediately and move focus'],
  },
  {
    name: 'Select on arrow key',
    ui: ['real', 'activateOnFocus (off by default)'],
    dash: ['real', 'Always on'],
  },
  {
    name: 'Wrap at the ends',
    ui: ['real', 'loopFocus (on by default)'],
    dash: ['real', 'Always wraps'],
  },
  {
    name: 'Lazy panels',
    ui: ['real', 'Hidden panels unmount by default; keepMounted keeps them'],
    dash: ['hand', 'Up to the caller'],
  },
  {
    name: 'Analytics',
    ui: ['none', 'No equivalent: a dashboard wrapper would add data-track-*'],
    dash: [
      'real',
      'trackCategory, trackPrefix → data-track-category, data-track-name="prefix: label"',
    ],
  },
  {
    name: 'Scroll when too wide',
    ui: ['hand', 'No: list is w-fit; add overflow-x-auto by hand'],
    dash: ['real', 'overflow-x-auto with a hidden scrollbar'],
  },
  {
    name: 'aria-current on active tab',
    ui: ['none', 'No (not part of the tabs pattern)'],
    dash: ['real', 'aria-current="page" on the active tab'],
  },
  {
    name: 'Focus ring',
    ui: ['real', '3px ring-ring/50 on keyboard focus'],
    dash: ['none', 'No focus style of its own'],
  },
  {
    name: 'Dark-mode classes',
    ui: [
      'hand',
      'Has dark: classes, but the dashboard never sets .dark, so Midnight uses the light recipe with Midnight values',
    ],
    dash: ['real', 'Tokens only, so it follows data-theme'],
  },
  {
    name: 'Routing / URL sync',
    ui: ['hand', 'None built in; controlled value from the router'],
    dash: ['hand', 'None built in; callers pass a value from the router'],
  },
];

export const CapabilityTable = (): ReactElement => (
  <section className='flex flex-col gap-3'>
    <div>
      <h2 className='text-sm font-semibold text-foreground'>What each side can do</h2>
      <p className='text-xs text-muted-foreground'>
        Each column describes only its own component. A slash means that side has nothing for it.
      </p>
    </div>
    <div data-inspect-root className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full border-collapse text-xs'>
        <thead>
          <tr className='bg-muted/50 text-muted-foreground'>
            <th className='px-3 py-2 text-left font-medium'>Capability</th>
            <th className='px-3 py-2 text-left font-medium'>@xyne/ui Tabs</th>
            <th className='px-3 py-2 text-left font-medium'>Dashboard Tabs</th>
          </tr>
        </thead>
        <tbody>
          {CAPABILITIES.map(c => (
            <tr key={c.name} className='border-t border-border align-top'>
              <th
                scope='row'
                className='px-3 py-2 text-left font-medium whitespace-nowrap text-foreground'
              >
                {c.name}
              </th>
              <td className='px-3 py-2'>
                <Badge tone={c.ui[0]} className='whitespace-normal'>
                  {c.ui[1]}
                </Badge>
              </td>
              <td className='px-3 py-2'>
                <Badge tone={c.dash[0]} className='whitespace-normal'>
                  {c.dash[1]}
                </Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </section>
);

export const VariantMatrix = ({
  s,
  onPick,
}: {
  s: TabsSettings;
  onPick: (variant: Variant, orientation: Orientation) => void;
}): ReactElement => (
  <section className='flex flex-col gap-3'>
    <div>
      <h2 className='text-sm font-semibold text-foreground'>Every variant and orientation</h2>
      <p className='text-xs text-muted-foreground'>
        Uses the content settings. Click a cell to load it into the preview.
      </p>
    </div>
    <div data-inspect-root className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full border-collapse text-xs'>
        <thead>
          <tr className='bg-muted/50 text-muted-foreground'>
            <th className='px-3 py-2 text-left font-medium'>variant</th>
            {ORIENTATIONS.map(o => (
              <th key={o} className='px-3 py-2 text-left font-mono font-medium'>
                {o}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {VARIANTS.map(variant => (
            <tr key={variant} className='border-t border-border'>
              <th scope='row' className='px-3 py-3 text-left font-mono font-medium text-foreground'>
                {variant}
              </th>
              {ORIENTATIONS.map(orientation => {
                const selected = s.variant === variant && s.orientation === orientation;
                return (
                  <td
                    key={orientation}
                    className={cn(
                      'cursor-pointer px-3 py-4 align-top transition-colors hover:bg-muted/40',
                      selected && 'bg-primary/5 outline-2 -outline-offset-2 outline-primary/40',
                    )}
                    onClickCapture={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      onPick(variant, orientation);
                    }}
                  >
                    <PlaygroundTabs
                      s={s}
                      variant={variant}
                      orientation={orientation}
                      panels={false}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </section>
);

export const SizeMatrix = ({
  s,
  onPick,
}: {
  s: TabsSettings;
  onPick: (variant: Variant, size: Size) => void;
}): ReactElement => (
  <section className='flex flex-col gap-3'>
    <div>
      <h2 className='text-sm font-semibold text-foreground'>Every variant and size</h2>
      <p className='text-xs text-muted-foreground'>
        Same heights as the Button. For default and line the height is the tab; for enclosed it is
        the track. Click a cell to load it into the preview.
      </p>
    </div>
    <div data-inspect-root className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full border-collapse text-xs'>
        <thead>
          <tr className='bg-muted/50 text-muted-foreground'>
            <th className='px-3 py-2 text-left font-medium'>variant</th>
            {SIZES.map(sz => (
              <th key={sz} className='px-3 py-2 text-left font-mono font-medium'>
                {sz} · {SIZE_PX[sz]}px
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {VARIANTS.map(variant => (
            <tr key={variant} className='border-t border-border'>
              <th scope='row' className='px-3 py-4 text-left font-mono font-medium text-foreground'>
                {variant}
              </th>
              {SIZES.map(size => {
                const selected = s.variant === variant && s.size === size;
                return (
                  <td
                    key={size}
                    className={cn(
                      'cursor-pointer px-3 py-4 align-middle transition-colors hover:bg-muted/40',
                      selected && 'bg-primary/5 outline-2 -outline-offset-2 outline-primary/40',
                    )}
                    onClickCapture={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      onPick(variant, size);
                    }}
                  >
                    <PlaygroundTabs
                      s={{ ...s, tabCount: 2 }}
                      variant={variant}
                      size={size}
                      orientation='horizontal'
                      panels={false}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </section>
);
