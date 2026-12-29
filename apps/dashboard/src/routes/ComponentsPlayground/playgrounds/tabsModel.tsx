import { ReactElement, ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { ActivityIcon, FileTextIcon, LayoutGridIcon, SettingsIcon } from 'lucide-react';
import { cn } from '@/utils/classNames';

/** Settings model for the @xyne/ui Tabs playground and its dashboard counterpart. */

// ---------------------------------------------------------------------------------------------
// @xyne/ui Tabs: every option the package component really has

export const VARIANTS = ['default', 'enclosed', 'line'] as const;
export const ORIENTATIONS = ['horizontal', 'vertical'] as const;
export const ICONS = ['none', 'start', 'end', 'only'] as const;
export const SIZES = ['xs', 'sm', 'default', 'lg', 'xl'] as const;
export type Size = (typeof SIZES)[number];
/** Height of each size: the tab itself (default, line) or the track (enclosed). Same as the Button. */
export const SIZE_PX: Record<Size, number> = { xs: 24, sm: 28, default: 32, lg: 36, xl: 40 };
export const MODES = ['uncontrolled', 'controlled'] as const;

export type Variant = (typeof VARIANTS)[number];
export type Orientation = (typeof ORIENTATIONS)[number];
export type IconSlot = (typeof ICONS)[number];
export type Mode = (typeof MODES)[number];

export interface TabDef {
  value: string;
  label: string;
  Icon: typeof FileTextIcon;
  count: number;
}

export const ALL_TABS: TabDef[] = [
  { value: 'overview', label: 'Overview', Icon: LayoutGridIcon, count: 12 },
  { value: 'activity', label: 'Activity', Icon: ActivityIcon, count: 3 },
  { value: 'files', label: 'Files', Icon: FileTextIcon, count: 48 },
  { value: 'settings', label: 'Settings', Icon: SettingsIcon, count: 0 },
];

export interface TabsSettings {
  variant: Variant;
  size: Size;
  animated: boolean;
  orientation: Orientation;
  tabCount: number;
  mode: Mode;
  value: string;
  activateOnFocus: boolean;
  loopFocus: boolean;
  keepMounted: boolean;
  disabledTab: boolean;
  icon: IconSlot;
  counts: boolean;
  panels: boolean;
  listClassName: string;
  triggerClassName: string;
  indicatorClassName: string;
}

export const DEFAULTS: TabsSettings = {
  variant: 'default',
  size: 'default',
  animated: true,
  orientation: 'horizontal',
  tabCount: 3,
  mode: 'uncontrolled',
  value: 'overview',
  activateOnFocus: false,
  loopFocus: true,
  keepMounted: false,
  disabledTab: false,
  icon: 'none',
  counts: false,
  panels: true,
  listClassName: '',
  triggerClassName: '',
  indicatorClassName: '',
};

export const tabsOf = (n: number): TabDef[] => ALL_TABS.slice(0, Math.max(2, Math.min(4, n)));

const CountBadge = ({ n }: { n: number }): ReactElement => (
  <span className='rounded-full bg-muted px-1.5 text-xs leading-4 tabular-nums text-muted-foreground'>
    {n}
  </span>
);

const triggerBody = (t: TabDef, s: Pick<TabsSettings, 'icon' | 'counts'>): ReactNode => {
  if (s.icon === 'only') return <t.Icon aria-hidden />;
  return (
    <>
      {s.icon === 'start' && <t.Icon data-icon='inline-start' aria-hidden />}
      {t.label}
      {s.counts && <CountBadge n={t.count} />}
      {s.icon === 'end' && <t.Icon data-icon='inline-end' aria-hidden />}
    </>
  );
};

/** The package Tabs with the playground settings applied. */
export const PlaygroundTabs = ({
  s,
  onValue,
  variant = s.variant,
  size = s.size,
  orientation = s.orientation,
  panels = s.panels,
}: {
  s: TabsSettings;
  onValue?: ((value: string) => void) | undefined;
  variant?: Variant;
  size?: Size;
  orientation?: Orientation;
  panels?: boolean;
}): ReactElement => {
  const tabs = tabsOf(s.tabCount);
  const valueProps =
    s.mode === 'controlled'
      ? { value: s.value, onValueChange: (v: unknown): void => onValue?.(String(v)) }
      : { defaultValue: s.value };
  return (
    <Tabs
      // remount when the uncontrolled default changes, so the preview follows the setting
      key={s.mode === 'uncontrolled' ? `u-${s.value}-${s.tabCount}` : 'c'}
      orientation={orientation}
      animated={s.animated}
      {...valueProps}
      className={cn(orientation === 'vertical' && 'items-start')}
    >
      <TabsList
        variant={variant}
        size={size}
        activateOnFocus={s.activateOnFocus}
        loopFocus={s.loopFocus}
        className={s.listClassName || undefined}
        {...(s.indicatorClassName ? { indicatorClassName: s.indicatorClassName } : {})}
      >
        {tabs.map((t, i) => (
          <TabsTrigger
            key={t.value}
            value={t.value}
            disabled={s.disabledTab && i === tabs.length - 1}
            aria-label={s.icon === 'only' ? t.label : undefined}
            className={s.triggerClassName || undefined}
          >
            {triggerBody(t, s)}
          </TabsTrigger>
        ))}
      </TabsList>
      {panels &&
        tabs.map(t => (
          <TabsContent
            key={t.value}
            value={t.value}
            keepMounted={s.keepMounted}
            className='min-w-48 rounded-lg border border-dashed border-border px-4 py-3 text-muted-foreground'
          >
            {t.label} panel
          </TabsContent>
        ))}
    </Tabs>
  );
};

export const toCode = (s: TabsSettings): string => {
  const tabs = tabsOf(s.tabCount);
  const root: string[] = [];
  if (s.mode === 'controlled') root.push(`value={value}`, `onValueChange={setValue}`);
  else root.push(`defaultValue='${s.value}'`);
  if (s.orientation !== 'horizontal') root.push(`orientation='${s.orientation}'`);
  if (!s.animated) root.push('animated={false}');
  const list: string[] = [];
  if (s.variant !== 'default') list.push(`variant='${s.variant}'`);
  if (s.size !== 'default') list.push(`size='${s.size}'`);
  if (s.activateOnFocus) list.push('activateOnFocus');
  if (!s.loopFocus) list.push('loopFocus={false}');
  if (s.listClassName) list.push(`className='${s.listClassName}'`);
  if (s.indicatorClassName) list.push(`indicatorClassName='${s.indicatorClassName}'`);
  const attrs = (a: string[]): string => (a.length ? ' ' + a.join(' ') : '');
  const lines = [
    `import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';`,
    '',
    `<Tabs${attrs(root)}>`,
    `  <TabsList${attrs(list)}>`,
  ];
  tabs.forEach((t, i) => {
    const a = [`value='${t.value}'`];
    if (s.disabledTab && i === tabs.length - 1) a.push('disabled');
    if (s.icon === 'only') a.push(`aria-label='${t.label}'`);
    if (s.triggerClassName) a.push(`className='${s.triggerClassName}'`);
    const icon = `<${t.Icon.displayName ?? 'Icon'}`;
    const body =
      s.icon === 'only'
        ? `${icon} />`
        : [
            s.icon === 'start' ? `${icon} data-icon='inline-start' />` : '',
            t.label,
            s.counts ? `<Count n={${t.count}} />` : '',
            s.icon === 'end' ? `${icon} data-icon='inline-end' />` : '',
          ]
            .filter(Boolean)
            .join('');
    lines.push(`    <TabsTrigger ${a.join(' ')}>${body}</TabsTrigger>`);
  });
  lines.push('  </TabsList>');
  if (s.panels)
    tabs.forEach(t =>
      lines.push(
        `  <TabsContent value='${t.value}'${s.keepMounted ? ' keepMounted' : ''}>…</TabsContent>`,
      ),
    );
  lines.push('</Tabs>');
  return lines.join('\n');
};

// ---------------------------------------------------------------------------------------------
// Dashboard Tabs (apps/dashboard/src/components/ui/Tabs): its own, smaller set of options

export interface DashSettings {
  tabCount: number;
  activeId: string;
  trackCategory: string;
  trackPrefix: string;
  idPrefix: string;
  className: string;
}

export const DASH_DEFAULTS: DashSettings = {
  tabCount: 3,
  activeId: 'overview',
  trackCategory: '',
  trackPrefix: '',
  idPrefix: '',
  className: '',
};

export const toDashCode = (d: DashSettings): string => {
  const tabs = tabsOf(d.tabCount);
  const a = ['items={TABS}', 'activeId={activeId}', 'onSelect={setActiveId}'];
  if (d.trackCategory) a.push(`trackCategory='${d.trackCategory}'`);
  if (d.trackPrefix) a.push(`trackPrefix='${d.trackPrefix}'`);
  if (d.idPrefix) a.push(`idPrefix='${d.idPrefix}'`);
  if (d.className) a.push(`className='${d.className}'`);
  return [
    `import { Tabs } from '@/components/ui/Tabs';`,
    '',
    `const TABS = [${tabs.map(t => `{ id: '${t.value}', label: '${t.label}' }`).join(', ')}];`,
    '',
    `<Tabs ${a.join(' ')} />`,
    d.idPrefix
      ? `{/* panels are yours to render, with id='${d.idPrefix}-panel-<id>' and role='tabpanel' */}`
      : `{/* panels are yours to render */}`,
  ].join('\n');
};
