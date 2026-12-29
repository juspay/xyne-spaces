import { ReactElement, ReactNode, useMemo } from 'react';
import { Button } from '@xyne/ui/components/button';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { InboxDefault } from '@xyne/icons';
import { REQUIRED_TOKENS } from '@xyne/ui/contract';
import { cn } from '@/utils/classNames';
import type { PlaygroundProps } from '../registry';
import {
  DataTable,
  PageSection,
  THEMES,
  Tag,
  Td,
  px,
  rawVar,
  resolveLength,
  useCurrentTheme,
  useMeasured,
  useThemeProbes,
} from './live';

/**
 * Foundations · Sizes. The control heights Button and Tabs share, with each one's padding, gap,
 * icon and corner per step; the radius tokens; the spacing steps in use; and focus rings. Every
 * number is measured from an element rendered on this page.
 */

const SIZES = ['xs', 'sm', 'default', 'lg', 'xl'] as const;
type Size = (typeof SIZES)[number];
const HEIGHT: Record<Size, number> = { xs: 24, sm: 28, default: 32, lg: 36, xl: 40 };

interface ControlBox {
  height: number;
  /** padding on the side away from the icon */
  padText: string;
  /** padding on the icon's side */
  padIcon: string;
  gap: string;
  icon: number;
  radius: string;
  text: string;
}

const readControl = (el: HTMLElement): ControlBox => {
  const cs = getComputedStyle(el);
  const svg = el.querySelector('svg');
  return {
    height: el.getBoundingClientRect().height,
    padIcon: cs.paddingLeft,
    padText: cs.paddingRight,
    gap: cs.columnGap,
    icon: svg ? svg.getBoundingClientRect().width : 0,
    radius: cs.borderTopLeftRadius,
    text: cs.fontSize,
  };
};

const pickButton = (root: HTMLElement): HTMLElement | null =>
  root.querySelector<HTMLElement>('[data-slot=button]');
const pickTab = (root: HTMLElement): HTMLElement | null =>
  root.querySelector<HTMLElement>('[data-slot=tabs-trigger]');

const ControlRow = ({
  size,
  component,
  first,
  children,
  select,
}: {
  size: Size;
  component: string;
  first: boolean;
  children: ReactNode;
  select: (root: HTMLElement) => HTMLElement | null;
}): ReactElement => {
  const [ref, m] = useMeasured(readControl, select);
  const offScale = m && Math.round(m.height) !== HEIGHT[size];
  return (
    <tr>
      {first && (
        <Td className='align-top' mono rowSpan={2}>
          <div className='flex flex-col gap-0.5'>
            <span className='text-sm font-semibold'>{size}</span>
            <span className='text-muted-foreground'>{HEIGHT[size]}px</span>
          </div>
        </Td>
      )}
      <Td className='whitespace-nowrap text-foreground'>{component}</Td>
      <Td>
        <div ref={ref} className='flex'>
          {children}
        </div>
      </Td>
      <Td mono className={cn(offScale && 'text-destructive')}>
        {m ? px(m.height) : '–'}
      </Td>
      <Td mono>
        {m ? (
          <>
            {px(m.padIcon)} <span className='text-muted-foreground'>/</span> {px(m.padText)}
          </>
        ) : (
          '–'
        )}
      </Td>
      <Td mono>{m ? px(m.gap) : '–'}</Td>
      <Td mono>{m ? px(m.icon) : '–'}</Td>
      <Td mono>{m ? px(m.radius) : '–'}</Td>
      <Td mono>{m ? px(m.text) : '–'}</Td>
    </tr>
  );
};

// ---- Radius -------------------------------------------------------------------------------------

// `expr` is what the class compiles to in the dashboard (its @theme inline reference inlines it).
const RADII: {
  token: string;
  className: string;
  derived: string;
  expr: string;
  usedBy: string[];
}[] = [
  {
    token: '--radius-sm',
    className: 'rounded-sm',
    derived: 'calc(var(--radius) - 4px)',
    expr: 'calc(var(--radius) - 4px)',
    usedBy: ['Kbd, Tooltip arrow (stock)'],
  },
  {
    token: '--radius-md',
    className: 'rounded-md',
    derived: 'calc(var(--radius) - 2px)',
    expr: 'calc(var(--radius) - 2px)',
    usedBy: [
      'Button xs and sm: min(radius-md, 10px / 12px)',
      'Tabs xs and sm',
      'Tabs enclosed: tab inside the track',
      'Skeleton, Tooltip (stock)',
    ],
  },
  {
    token: '--radius-lg',
    className: 'rounded-lg',
    derived: 'var(--radius)',
    expr: 'var(--radius)',
    usedBy: [
      'Button default, lg, xl, icon',
      'Tabs default, lg, xl',
      'Input, Textarea, Toggle (stock)',
    ],
  },
  {
    token: '--radius-xl',
    className: 'rounded-xl',
    derived: 'Tailwind default, not tied to --radius',
    expr: 'var(--radius-xl)',
    usedBy: [],
  },
];

const RadiusSample = ({ className }: { className: string }): ReactElement => {
  const [ref, r] = useMeasured(el => getComputedStyle(el).borderTopLeftRadius);
  return (
    <div className='flex flex-col items-center gap-1.5'>
      <div
        ref={ref}
        className={cn('size-14 border-2 border-primary/70 bg-primary/10', className)}
      />
      <span className='font-mono text-[11px] text-foreground'>{r ? px(r) : '–'}</span>
    </div>
  );
};

const RadiusSection = (): ReactElement => {
  const { probes, probeEl } = useThemeProbes();
  const current = useCurrentTheme();
  const perTheme = useMemo(
    () =>
      probes
        ? THEMES.map(t => {
            const probe = probes[t.id];
            return {
              theme: t,
              radius: probe ? rawVar(probe, '--radius') : '',
              steps: RADII.map(r => (probe ? resolveLength(probe, r.expr) : null)),
            };
          })
        : [],
    [probes],
  );

  return (
    <PageSection
      title='Radius'
      description={
        <>
          Each theme sets <code>--radius</code>; the dashboard derives <code>radius-sm</code>,{' '}
          <code>-md</code> and <code>-lg</code> from it. Rows tagged <em>contract</em> are names
          @xyne/ui requires (<code>contract.ts</code>). Samples are drawn with the real classes in
          the current theme.
        </>
      }
    >
      {probeEl}
      <div className='flex flex-wrap items-end gap-6 rounded-lg border border-border p-5'>
        {RADII.map(r => (
          <div key={r.token} className='flex flex-col items-center gap-1'>
            <RadiusSample className={r.className} />
            <span className='font-mono text-[11px] text-muted-foreground'>{r.className}</span>
          </div>
        ))}
      </div>
      <DataTable
        head={[
          'Token',
          'Derived as',
          ...THEMES.map(t => `${t.label}${t.id === current ? ' · current' : ''}`),
          'Used by',
        ]}
      >
        <tr>
          <Td mono>--radius</Td>
          <Td className='text-muted-foreground'>set by each theme</Td>
          {perTheme.map(p => (
            <Td key={p.theme.id} mono className={cn(p.theme.id === current && 'bg-primary/5')}>
              {p.radius || 'not set'}
            </Td>
          ))}
          <Td className='text-muted-foreground'>The base the others derive from</Td>
        </tr>
        {RADII.map((r, i) => (
          <tr key={r.token}>
            <Td mono>
              {r.token}
              {r.token in REQUIRED_TOKENS && (
                <span className='ml-1.5'>
                  <Tag>contract</Tag>
                </span>
              )}
            </Td>
            <Td mono className='text-muted-foreground'>
              {r.derived}
            </Td>
            {perTheme.map(p => (
              <Td key={p.theme.id} mono className={cn(p.theme.id === current && 'bg-primary/5')}>
                {px(p.steps[i])}
              </Td>
            ))}
            <Td>
              {r.usedBy.length ? (
                <div className='flex flex-wrap gap-1'>
                  {r.usedBy.map(u => (
                    <Tag key={u}>{u}</Tag>
                  ))}
                </div>
              ) : (
                <span className='text-muted-foreground'>Not used by @xyne/ui</span>
              )}
            </Td>
          </tr>
        ))}
      </DataTable>
    </PageSection>
  );
};

// ---- Spacing ------------------------------------------------------------------------------------

// Literal classes so Tailwind generates them; widths are measured.
const SPACING: { step: string; className: string; usedBy: string[] }[] = [
  { step: '0.5', className: 'w-0.5', usedBy: ['Tabs default list gap', 'line bar thickness'] },
  { step: '[3px]', className: 'w-[3px]', usedBy: ['Tabs enclosed track padding'] },
  {
    step: '1',
    className: 'w-1',
    usedBy: ['Button xs/sm gap', 'Tabs line list gap', 'Tabs xs gap'],
  },
  {
    step: '1.5',
    className: 'w-1.5',
    usedBy: ['Button default/lg gap', 'Button xs/sm icon-side padding', 'Tabs sm gap'],
  },
  {
    step: '2',
    className: 'w-2',
    usedBy: ['Button xl gap', 'Button xs padding', 'Tabs default–xl gap', 'Tabs xs padding'],
  },
  {
    step: '[9px]',
    className: 'w-[9px]',
    usedBy: ['Tabs default padding (10px to the content with the border)'],
  },
  { step: '2.5', className: 'w-2.5', usedBy: ['Button sm/default/lg padding', 'Tabs sm padding'] },
  { step: '3', className: 'w-3', usedBy: ['Button xl icon-side padding'] },
  { step: '[14px]', className: 'w-[14px]', usedBy: ['Tabs lg padding'] },
  { step: '4', className: 'w-4', usedBy: ['Button xl padding', 'Tabs xl padding'] },
  { step: '6', className: 'w-6', usedBy: [] },
  { step: '8', className: 'w-8', usedBy: [] },
];

const SpacingRow = ({ s }: { s: (typeof SPACING)[number] }): ReactElement => {
  const [ref, w] = useMeasured(el => el.getBoundingClientRect().width);
  return (
    <tr className={cn(!s.usedBy.length && 'opacity-60')}>
      <Td mono>{s.step}</Td>
      <Td mono>{w !== null ? px(w) : '–'}</Td>
      <Td>
        <div ref={ref} className={cn('h-3 rounded-[2px] bg-primary/60', s.className)} />
      </Td>
      <Td>
        {s.usedBy.length ? (
          <div className='flex flex-wrap gap-1'>
            {s.usedBy.map(u => (
              <Tag key={u}>{u}</Tag>
            ))}
          </div>
        ) : (
          <span className='text-muted-foreground'>Page layout only</span>
        )}
      </Td>
    </tr>
  );
};

const SpacingSection = (): ReactElement => {
  const [ref, unit] = useMeasured(el => getComputedStyle(el).getPropertyValue('--spacing').trim());
  return (
    <PageSection
      title='Spacing'
      description={
        <>
          Tailwind&apos;s scale: step <em>n</em> is <em>n</em> × <code>--spacing</code> (
          <span ref={ref}>{unit || '…'}</span>). Bracketed steps are fixed values the components set
          outside the scale. Faded rows are steps no @xyne/ui component uses.
        </>
      }
    >
      <DataTable head={['Step', 'Measured', 'Bar', 'Used by']}>
        {SPACING.map(s => (
          <SpacingRow key={s.step} s={s} />
        ))}
      </DataTable>
    </PageSection>
  );
};

// ---- Focus rings --------------------------------------------------------------------------------

interface RingBox {
  ring: string;
  outline: string;
  border: string;
}

const readRing = (el: HTMLElement): RingBox => {
  const cs = getComputedStyle(el);
  const spreads = cs.boxShadow
    .split(/,(?![^(]*\))/)
    .map(l => l.replace(/(?:rgba?|oklab|oklch|hsla?|color)\([^)]*\)|#[\da-f]+/gi, '').trim())
    .map(l => l.split(/\s+/).filter(Boolean))
    .filter(parts => parts.length >= 4)
    .map(parts => `${parts.includes('inset') ? 'inset ' : ''}${parts[3]}`)
    .filter(s => !s.endsWith(' 0px') && s !== '0px');
  return {
    ring: spreads.join(' + ') || 'none',
    outline: cs.outlineStyle === 'none' ? 'none' : `${cs.outlineWidth}, offset ${cs.outlineOffset}`,
    border: cs.borderTopWidth,
  };
};

const RingCard = ({
  title,
  classes,
  children,
}: {
  title: string;
  classes: string;
  children: ReactNode;
}): ReactElement => {
  const [ref, m] = useMeasured(readRing, root => root.firstElementChild as HTMLElement | null);
  return (
    <div className='flex flex-col gap-3 rounded-lg border border-border p-4'>
      <span className='text-sm font-medium text-foreground'>{title}</span>
      <div ref={ref} className='flex min-h-12 items-center'>
        {children}
      </div>
      <code className='text-[11px] break-words text-muted-foreground'>{classes}</code>
      {m && (
        <div className='font-mono text-[11px] text-foreground'>
          ring {m.ring} · outline {m.outline} · border {px(m.border)}
        </div>
      )}
    </div>
  );
};

export const SizesPage = (_props: PlaygroundProps): ReactElement => (
  <div className='flex max-w-6xl flex-col gap-10'>
    <PageSection
      title='Control heights'
      description={
        <>
          Button and Tabs share one height scale. Each row is the real component at that size with a
          leading icon; padding is shown icon side / text side. Tabs is the <code>default</code>{' '}
          variant (for <code>enclosed</code> the step is the track&apos;s height). A height in red
          is off its step.
        </>
      }
    >
      <DataTable
        head={[
          'Step',
          'Component',
          'Rendered',
          'Height',
          'Padding',
          'Gap',
          'Icon',
          'Corner',
          'Text',
        ]}
      >
        {SIZES.flatMap(size => [
          <ControlRow key={`b-${size}`} size={size} component='Button' first select={pickButton}>
            <Button size={size} variant='outline'>
              <InboxDefault data-icon='inline-start' />
              Inbox
            </Button>
          </ControlRow>,
          <ControlRow key={`t-${size}`} size={size} component='Tabs' first={false} select={pickTab}>
            <Tabs defaultValue='a'>
              <TabsList size={size}>
                <TabsTrigger value='a'>
                  <InboxDefault data-icon='inline-start' />
                  Inbox
                </TabsTrigger>
                <TabsTrigger value='b'>Files</TabsTrigger>
              </TabsList>
            </Tabs>
          </ControlRow>,
        ])}
      </DataTable>
      <p className='text-xs text-muted-foreground'>
        Icon-only Buttons are squares of the same heights: <code>icon-xs</code> 24,{' '}
        <code>icon-sm</code> 28, <code>icon</code> 32, <code>icon-lg</code> 36, <code>icon-xl</code>{' '}
        40 (20px icon).
      </p>
    </PageSection>

    <RadiusSection />

    <SpacingSection />

    <PageSection
      title='Focus rings'
      description={
        <>
          What keyboard focus draws, shown with the same classes the components add on{' '}
          <code>:focus-visible</code>. Tab into the live controls in each card to see the real
          thing.
        </>
      }
    >
      <div className='grid grid-cols-1 gap-3 md:grid-cols-3'>
        <RingCard
          title='Button'
          classes='focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'
        >
          <div className='inline-flex h-8 items-center rounded-lg border border-ring bg-background px-2.5 text-sm font-medium ring-3 ring-ring/50'>
            Focused
          </div>
          <Button variant='outline' className='ml-3'>
            Tab to me
          </Button>
        </RingCard>
        <RingCard
          title='Tabs (inset, stays inside a scrolling list)'
          classes='focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ring'
        >
          <div className='inline-flex h-8 items-center rounded-lg border border-ring px-[9px] text-sm font-medium tracking-[-0.0175rem] text-foreground ring-[3px] ring-ring/50 outline-1 -outline-offset-1 outline-ring ring-inset'>
            Focused
          </div>
          <Tabs defaultValue='a' className='ml-3'>
            <TabsList>
              <TabsTrigger value='a'>Tab</TabsTrigger>
              <TabsTrigger value='b'>to me</TabsTrigger>
            </TabsList>
          </Tabs>
        </RingCard>
        <RingCard
          title='Invalid (aria-invalid)'
          classes='aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20'
        >
          <Button variant='outline' aria-invalid>
            Invalid
          </Button>
        </RingCard>
      </div>
    </PageSection>
  </div>
);
