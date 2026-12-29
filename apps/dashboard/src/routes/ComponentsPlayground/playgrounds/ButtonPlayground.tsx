import { ReactElement, useState } from 'react';
import { Button } from '@xyne/ui/components/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { cn } from '@/utils/classNames';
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
import {
  CompareMatrix,
  ComparePreview,
  Comparison,
  XyneLooks,
  useComparison,
} from './buttonCompare';
import { ButtonTokens } from './buttonTokens';
import {
  ButtonSettings,
  DASH_DEFAULTS,
  DEFAULTS,
  DashSettings,
  ELEMENTS,
  ICONS,
  PlaygroundButton,
  SIZES,
  VARIANTS,
  isDashIconSize,
  isIconSize,
  toCode,
} from './buttonModel';

const SINGLE_SECTIONS = [
  { id: 'grid', label: 'Variants and sizes' },
  { id: 'tokens', label: 'Color tokens' },
  { id: 'notes', label: 'Notes' },
];
const COMPARE_SECTIONS = [
  { id: 'comparison', label: 'Comparison' },
  { id: 'tokens', label: 'Color tokens' },
  { id: 'heights', label: 'Every height' },
  { id: 'looks', label: 'Xyne looks' },
  { id: 'notes', label: 'Notes' },
];

export const ButtonPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<ButtonSettings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof ButtonSettings>(key: K, value: ButtonSettings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));
  const iconOnly = isIconSize(s.size);
  const [d, setD] = useState<DashSettings>(DASH_DEFAULTS);
  const setDash = <K extends keyof DashSettings>(key: K, value: DashSettings[K]): void =>
    setD(prev => ({ ...prev, [key]: value }));
  const dashIconOnly = isDashIconSize(d.size);
  const measured = useComparison(s, d);

  return (
    <div className='grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_300px]'>
      <div className='flex min-w-0 flex-col gap-6'>
        {compare && (
          <Note>
            The dashboard side here is the Button as it was on main, with its old size names (sm 32,
            default 36, lg 40, iconSm, icon, iconLg) drawn on the package. Since e20d869448
            ui/Button takes the package size names as they are, so today both sides use the same
            names; the current data per group is in the review workbench.
          </Note>
        )}
        {compare ? (
          <ComparePreview
            ui={s}
            dash={d}
            canvas={canvas}
            onUi={patch => setS(prev => ({ ...prev, ...patch }))}
            onDash={patch => setD(prev => ({ ...prev, ...patch }))}
            uiRef={measured.uiRef}
            dashRef={measured.dashRef}
          />
        ) : (
          <section className='flex flex-col gap-3'>
            <PreviewCanvas canvas={canvas}>
              <PlaygroundButton s={s} />
            </PreviewCanvas>
            <CodeBlock code={toCode(s)} />
          </section>
        )}

        {/* Everything below the preview lives in one tabbed section, so nothing needs a long scroll */}
        <Tabs key={compare ? 'compare' : 'single'} defaultValue={compare ? 'comparison' : 'grid'}>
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
          <TabsContent value='grid' className='pt-3'>
            <section className='flex flex-col gap-3'>
              <div>
                <h2 className='text-sm font-semibold text-foreground'>Every variant and size</h2>
                <p className='text-xs text-muted-foreground'>
                  Uses the label, icon and states from the settings. Click a cell to load it into
                  the preview.
                </p>
              </div>
              <div data-inspect-root className='overflow-x-auto rounded-lg border border-border'>
                <table className='w-full border-collapse text-xs'>
                  <thead>
                    <tr className='bg-muted/50 text-muted-foreground'>
                      <th className='px-3 py-2 text-left font-medium'>variant</th>
                      {SIZES.map(size => (
                        <th key={size} className='px-3 py-2 text-center font-mono font-medium'>
                          {size}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {VARIANTS.map(variant => (
                      <tr key={variant} className='border-t border-border'>
                        <th
                          scope='row'
                          className='px-3 py-3 text-left font-mono font-medium text-foreground'
                        >
                          {variant}
                        </th>
                        {SIZES.map(size => {
                          const selected = s.variant === variant && s.size === size;
                          return (
                            <td
                              key={size}
                              className={cn(
                                'cursor-pointer px-3 py-3 text-center transition-colors hover:bg-muted/40',
                                selected &&
                                  'bg-primary/5 outline-2 -outline-offset-2 outline-primary/40',
                              )}
                              onClickCapture={e => {
                                e.preventDefault();
                                e.stopPropagation();
                                setS(prev => ({ ...prev, variant, size }));
                              }}
                            >
                              <PlaygroundButton s={s} variant={variant} size={size} />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </TabsContent>
          <TabsContent value='comparison' className='pt-3'>
            <Comparison ui={s} dash={d} rows={measured.rows} />
          </TabsContent>
          <TabsContent value='tokens' className='pt-3'>
            <ButtonTokens />
          </TabsContent>
          <TabsContent value='heights' className='pt-3'>
            <CompareMatrix
              ui={s}
              dash={d}
              onPickUi={(variant, size) => setS(prev => ({ ...prev, variant, size }))}
              onPickDash={(variant, size) => setD(prev => ({ ...prev, variant, size }))}
            />
          </TabsContent>
          <TabsContent value='looks' className='pt-3'>
            <XyneLooks />
          </TabsContent>
          <TabsContent value='notes' className='pt-3'>
            <Note>
              The @xyne/ui Button is shadcn&apos;s base-nova Button with a few edits. Classes that
              read a token use <code>--theme()</code> instead of <code>var()</code>, which keeps the{' '}
              <code>secondary</code> hover and the <code>xs</code>/<code>sm</code> corners working
              in the dashboard, whose tokens are bare numbers and whose <code>--radius-md</code>{' '}
              only exists while Tailwind builds the CSS. And Xyne adds a 40px <code>xl</code> size
              with its icon-only pair <code>icon-xl</code>, continuing shadcn&apos;s steps above{' '}
              <code>lg</code>. It also has an <code>inline</code> size (no height or padding, the
              text of its context), keeps the open-menu fill for popup triggers only, and sets the
              text at rest to the foreground colour (620673eb71).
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
                Variant and size are above the @xyne/ui preview.
              </p>
            ) : (
              <>
                <SelectControl
                  label='variant'
                  value={s.variant}
                  options={VARIANTS}
                  onChange={v => set('variant', v)}
                />
                <SelectControl
                  label='size'
                  value={s.size}
                  options={SIZES}
                  onChange={v => set('size', v)}
                  hint='icon-* sizes render the icon only'
                />
              </>
            )}
            <ToggleControl
              label='disabled'
              checked={s.disabled}
              onChange={v => set('disabled', v)}
            />
            <ToggleControl
              label='focusableWhenDisabled'
              checked={s.focusableWhenDisabled}
              onChange={v => set('focusableWhenDisabled', v)}
              disabled={!s.disabled}
              hint='Base UI: stays in the tab order while disabled'
            />
            <SelectControl
              label='render as'
              value={s.element}
              options={ELEMENTS}
              onChange={v => set('element', v)}
              hint='Base UI render prop, with nativeButton={false}'
            />
          </ControlGroup>
          <ControlGroup title='Content'>
            <TextControl
              label={iconOnly ? 'aria-label' : 'label'}
              value={s.label}
              onChange={v => set('label', v)}
            />
            <SelectControl
              label='icon'
              value={s.icon}
              options={ICONS}
              onChange={v => set('icon', v)}
              hint={
                iconOnly
                  ? 'Ignored at icon sizes'
                  : 'Sets data-icon, which tightens padding on that side'
              }
            />
          </ControlGroup>
          <ControlGroup title='States'>
            <ToggleControl
              label='aria-invalid'
              checked={s.invalid}
              onChange={v => set('invalid', v)}
              hint='Red border and ring'
            />
            <ToggleControl
              label='aria-expanded'
              checked={s.expanded}
              onChange={v => set('expanded', v)}
              hint='"Open" fill on outline, ghost and secondary'
            />
            <ToggleControl
              label='aria-haspopup'
              checked={s.hasPopup}
              onChange={v => set('hasPopup', v)}
              hint='Turns off the 1px press-down'
            />
          </ControlGroup>
          <ControlGroup title='Styling'>
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              placeholder='e.g. rounded-full px-4'
              hint='Merged last, so it wins over the variant and size'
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
                Variant and size are above the dashboard preview.
              </p>
              <ToggleControl
                label='disabled'
                checked={d.disabled}
                onChange={v => setDash('disabled', v)}
              />
              <ToggleControl
                label='loading'
                checked={d.loading}
                onChange={v => setDash('loading', v)}
                hint='Spinner before the label; also disables the button'
              />
              <ToggleControl
                label='trackAction'
                checked={d.trackAction}
                onChange={v => setDash('trackAction', v)}
                hint='Click the preview: runs a 1.5s action with the pending spinner'
              />
              <TextControl
                label='trackId'
                value={d.trackId}
                onChange={v => setDash('trackId', v)}
                placeholder='e.g. save_settings'
                hint='Added as data-ph-capture-attribute-track-id (PostHog)'
                mono
              />
            </ControlGroup>
            <ControlGroup title='Content'>
              <TextControl
                label={dashIconOnly ? 'aria-label' : 'label'}
                value={d.label}
                onChange={v => setDash('label', v)}
              />
              <SelectControl
                label='icon'
                value={d.icon}
                options={ICONS}
                onChange={v => setDash('icon', v)}
                hint={
                  dashIconOnly
                    ? 'Ignored at icon sizes'
                    : 'Any icon next to the text tightens padding on both sides'
                }
              />
            </ControlGroup>
            <ControlGroup title='States'>
              <ToggleControl
                label='aria-invalid'
                checked={d.invalid}
                onChange={v => setDash('invalid', v)}
                hint='The dashboard Button draws the package Button, so this is the package invalid style'
              />
              <ToggleControl
                label='aria-expanded'
                checked={d.expanded}
                onChange={v => setDash('expanded', v)}
                hint='Open fill is popup-only, as on the package (620673eb71)'
              />
              <ToggleControl
                label='aria-haspopup'
                checked={d.hasPopup}
                onChange={v => setDash('hasPopup', v)}
              />
            </ControlGroup>
            <ControlGroup title='Styling'>
              <TextControl
                label='className'
                value={d.className}
                onChange={v => setDash('className', v)}
                placeholder='e.g. h-7 text-xs'
                hint='Merged last; callers use it for heights outside the size set'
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
