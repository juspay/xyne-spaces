import { ReactElement, useState } from 'react';
import { Button } from '@xyne/ui/components/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import {
  CANVASES,
  Canvas,
  CodeBlock,
  ControlGroup,
  Note,
  PreviewCanvas,
  SelectControl,
  TextControl,
  ToggleControl,
} from '../controls';
import type { PlaygroundProps } from '../registry';
import { CapabilityTable, ComparePreview, SizeMatrix, VariantMatrix } from './tabsCompare';
import { XyneTabLooks } from './tabsLooks';
import { TabsTokens } from './tabsTokens';
import {
  DASH_DEFAULTS,
  DEFAULTS,
  DashSettings,
  ICONS,
  MODES,
  ORIENTATIONS,
  PlaygroundTabs,
  SIZES,
  SIZE_PX,
  TabsSettings,
  VARIANTS,
  tabsOf,
  toCode,
} from './tabsModel';

const COUNTS = ['2', '3', '4'] as const;

const SINGLE_SECTIONS = [
  { id: 'variants', label: 'Variants' },
  { id: 'sizes', label: 'Sizes' },
  { id: 'tokens', label: 'Color tokens' },
  { id: 'notes', label: 'Notes' },
];
const COMPARE_SECTIONS = [
  { id: 'tokens', label: 'Color tokens' },
  { id: 'capabilities', label: 'What each side can do' },
  { id: 'looks', label: 'Xyne looks' },
  { id: 'notes', label: 'Notes' },
];

export const TabsPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<TabsSettings>(DEFAULTS);
  const [d, setD] = useState<DashSettings>(DASH_DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof TabsSettings>(key: K, value: TabsSettings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));
  const setDash = <K extends keyof DashSettings>(key: K, value: DashSettings[K]): void =>
    setD(prev => ({ ...prev, [key]: value }));
  const values = tabsOf(s.tabCount).map(t => t.value);

  return (
    <div className='grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_300px]'>
      <div className='flex min-w-0 flex-col gap-6'>
        {compare ? (
          <ComparePreview
            ui={s}
            dash={d}
            canvas={canvas}
            onUi={patch => setS(prev => ({ ...prev, ...patch }))}
            onDash={patch => setD(prev => ({ ...prev, ...patch }))}
          />
        ) : (
          <section className='flex flex-col gap-3'>
            <PreviewCanvas canvas={canvas}>
              <PlaygroundTabs s={s} onValue={v => set('value', v)} />
            </PreviewCanvas>
            <CodeBlock code={toCode(s)} />
          </section>
        )}

        {/* Everything below the preview lives in one tabbed section, so nothing needs a long scroll */}
        <Tabs key={compare ? 'compare' : 'single'} defaultValue={compare ? 'tokens' : 'variants'}>
          <TabsList
            variant='line'
            className='w-full justify-start gap-4 shadow-[inset_0_-1px_0_0_--theme(--color-border)]'
          >
            {(compare ? COMPARE_SECTIONS : SINGLE_SECTIONS).map(sec => (
              <TabsTrigger key={sec.id} value={sec.id} className='flex-none px-0'>
                {sec.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value='variants' className='pt-3'>
            <VariantMatrix
              s={s}
              onPick={(variant, orientation) => setS(prev => ({ ...prev, variant, orientation }))}
            />
          </TabsContent>
          <TabsContent value='sizes' className='pt-3'>
            <SizeMatrix
              s={s}
              onPick={(variant, size) => setS(prev => ({ ...prev, variant, size }))}
            />
          </TabsContent>
          <TabsContent value='tokens' className='pt-3'>
            <TabsTokens />
          </TabsContent>
          <TabsContent value='capabilities' className='pt-3'>
            <CapabilityTable />
          </TabsContent>
          <TabsContent value='looks' className='pt-3'>
            <XyneTabLooks onLoad={patch => setS(prev => ({ ...prev, ...patch }))} />
          </TabsContent>
          <TabsContent value='notes' className='pt-3'>
            <Note>
              The @xyne/ui Tabs is shadcn&apos;s base-nova Tabs with Xyne edits:{' '}
              <code>default</code> is the soft pill with no track (Xyne&apos;s most used look),
              shadcn&apos;s original default is kept as <code>enclosed</code>, <code>line</code>{' '}
              draws its bar in <code>primary</code>, and <code>size</code> matches the Button (xs 24
              to xl 40, default 32, the same as the dashboard Tabs). Each size sets CSS variables on
              the list that tabs read through plain classes, so a <code>px-4</code> or{' '}
              <code>h-9</code> on a tab still wins. It reads no token through <code>var()</code>.
              Its <code>dark:</code> classes never apply in the dashboard, which themes with{' '}
              <code>data-theme</code> and never sets <code>.dark</code>.
            </Note>
          </TabsContent>
        </Tabs>
      </div>

      <div className='flex h-fit flex-col gap-4 xl:sticky xl:top-[calc(var(--playground-header-h,0px)+1rem)] xl:max-h-[calc(100vh-var(--playground-header-h,0px)-2rem)] xl:overflow-y-auto'>
        <aside className='shrink-0 overflow-hidden rounded-lg border border-border bg-background'>
          <div className='flex items-center justify-between border-b border-border px-4 py-3'>
            <span className='text-sm font-semibold text-foreground'>
              {compare ? '@xyne/ui · more settings' : 'Settings'}
            </span>
            <Button variant='ghost' onClick={() => setS(DEFAULTS)}>
              Reset
            </Button>
          </div>
          <ControlGroup title='Props'>
            {compare ? (
              <p className='text-xs text-muted-foreground'>
                Variant, size, orientation and tab count are above the @xyne/ui preview.
              </p>
            ) : (
              <>
                <SelectControl
                  label='variant (TabsList)'
                  value={s.variant}
                  options={VARIANTS}
                  onChange={v => set('variant', v)}
                />
                <SelectControl
                  label='size (TabsList)'
                  value={s.size}
                  options={SIZES}
                  onChange={v => set('size', v)}
                  hint={`${SIZE_PX[s.size]}px, the same heights as the Button`}
                />
                <SelectControl
                  label='orientation (Tabs)'
                  value={s.orientation}
                  options={ORIENTATIONS}
                  onChange={v => set('orientation', v)}
                  hint='vertical stacks the tabs and uses ↑/↓ keys'
                />
                <SelectControl
                  label='tabs'
                  value={String(s.tabCount) as (typeof COUNTS)[number]}
                  options={COUNTS}
                  onChange={v => set('tabCount', Number(v))}
                />
              </>
            )}
            <SelectControl
              label='state'
              value={s.mode}
              options={MODES}
              onChange={v => set('mode', v)}
              hint={s.mode === 'controlled' ? 'value + onValueChange' : 'defaultValue'}
            />
            <SelectControl
              label={s.mode === 'controlled' ? 'value' : 'defaultValue'}
              value={values.includes(s.value) ? s.value : (values[0] ?? 'overview')}
              options={values}
              onChange={v => set('value', v)}
            />
            <ToggleControl
              label='animated (Tabs)'
              checked={s.animated}
              onChange={v => set('animated', v)}
              hint='Slides the active indicator and the panels. Off under prefers-reduced-motion.'
            />
            <ToggleControl
              label='activateOnFocus (TabsList)'
              checked={s.activateOnFocus}
              onChange={v => set('activateOnFocus', v)}
              hint='Arrow keys select as they move; off = Enter/Space selects'
            />
            <ToggleControl
              label='loopFocus (TabsList)'
              checked={s.loopFocus}
              onChange={v => set('loopFocus', v)}
              hint='Arrow keys wrap from the last tab to the first'
            />
            <ToggleControl
              label='disabled (last tab)'
              checked={s.disabledTab}
              onChange={v => set('disabledTab', v)}
            />
          </ControlGroup>
          <ControlGroup title='Content'>
            <SelectControl
              label='icon'
              value={s.icon}
              options={ICONS}
              onChange={v => set('icon', v)}
              hint='start/end set data-icon, which tightens padding on that side'
            />
            <ToggleControl
              label='count in tab'
              checked={s.counts}
              onChange={v => set('counts', v)}
              disabled={s.icon === 'only'}
              hint='Plain child element; the package has no count style'
            />
            <ToggleControl
              label='panels (TabsContent)'
              checked={s.panels}
              onChange={v => set('panels', v)}
            />
            <ToggleControl
              label='keepMounted (TabsContent)'
              checked={s.keepMounted}
              onChange={v => set('keepMounted', v)}
              disabled={!s.panels}
              hint='Hidden panels stay in the DOM instead of unmounting'
            />
          </ControlGroup>
          <ControlGroup title='Styling'>
            <TextControl
              label='TabsList className'
              value={s.listClassName}
              onChange={v => set('listClassName', v)}
              placeholder='e.g. w-full'
              mono
            />
            <TextControl
              label='TabsList indicatorClassName'
              value={s.indicatorClassName}
              onChange={v => set('indicatorClassName', v)}
              placeholder='e.g. rounded-full bg-primary'
              hint='Restyles the sliding indicator (animated only)'
              mono
            />
            <TextControl
              label='TabsTrigger className'
              value={s.triggerClassName}
              onChange={v => set('triggerClassName', v)}
              placeholder='e.g. px-3'
              hint='Merged last, so it wins over the built-in classes'
              mono
            />
            {!compare && (
              <SelectControl
                label='canvas'
                value={canvas}
                options={CANVASES}
                onChange={setCanvas}
              />
            )}
          </ControlGroup>
        </aside>

        {compare && (
          <aside className='shrink-0 overflow-hidden rounded-lg border border-border bg-background'>
            <div className='flex items-center justify-between border-b border-border px-4 py-3'>
              <span className='text-sm font-semibold text-foreground'>
                Dashboard · more settings
              </span>
              <Button variant='ghost' onClick={() => setD(DASH_DEFAULTS)}>
                Reset
              </Button>
            </div>
            <ControlGroup title='Props'>
              <p className='text-xs text-muted-foreground'>
                Tab count is above the dashboard preview. It has no variant or orientation.
              </p>
              <SelectControl
                label='activeId'
                value={d.activeId}
                options={tabsOf(d.tabCount).map(t => t.value)}
                onChange={v => setDash('activeId', v)}
                hint='Always controlled: onSelect sets it'
              />
              <TextControl
                label='trackCategory'
                value={d.trackCategory}
                onChange={v => setDash('trackCategory', v)}
                placeholder='e.g. CLAW_SETTINGS'
                hint='Adds data-track-category to every tab'
                mono
              />
              <TextControl
                label='trackPrefix'
                value={d.trackPrefix}
                onChange={v => setDash('trackPrefix', v)}
                placeholder='e.g. Settings tab'
                hint='Adds data-track-name="prefix: label"'
                mono
              />
              <TextControl
                label='idPrefix'
                value={d.idPrefix}
                onChange={v => setDash('idPrefix', v)}
                placeholder='e.g. claw-settings'
                hint='Sets tab ids and aria-controls; your panels must use the matching ids'
                mono
              />
            </ControlGroup>
            <ControlGroup title='Styling'>
              <TextControl
                label='className'
                value={d.className}
                onChange={v => setDash('className', v)}
                placeholder='e.g. border-b border-border'
                hint='On the tab row only; tabs themselves take no class'
                mono
              />
            </ControlGroup>
          </aside>
        )}

        {compare && (
          <aside className='shrink-0 overflow-hidden rounded-lg border border-border bg-background'>
            <ControlGroup title='View'>
              <SelectControl
                label='canvas'
                value={canvas}
                options={CANVASES}
                onChange={setCanvas}
              />
            </ControlGroup>
          </aside>
        )}
      </div>
    </div>
  );
};
