import { ReactElement, ReactNode } from 'react';
import { Button } from '@xyne/ui/components/button';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { CheckTickSingle, MultipleCrossCancelDefault } from '@xyne/icons';
import { cn } from '@/utils/classNames';
import type { PlaygroundProps } from '../registry';
import { DataTable, PageSection, Tag, Td, px, useMeasured } from './live';

/**
 * Foundations · Typography. Font families from the dashboard's @theme, the type steps @xyne/ui
 * components use, and the type rules decided so far. Sizes, line heights, weights and tracking
 * are measured from elements rendered here, so they always match what the app draws.
 */

const PANGRAM = 'Spaces for every team, 0123456789';

interface TypeStyle {
  family: string;
  size: string;
  lineHeight: string;
  weight: string;
  tracking: string;
}

const readType = (el: HTMLElement): TypeStyle => {
  const cs = getComputedStyle(el);
  return {
    family: cs.fontFamily,
    size: cs.fontSize,
    lineHeight: cs.lineHeight,
    weight: cs.fontWeight,
    tracking: cs.letterSpacing,
  };
};

const tracking = (v: string): string => (v === 'normal' ? 'normal' : px(v));

// ---- Families -----------------------------------------------------------------------------------

const FAMILIES: {
  token: string;
  className: string;
  usedBy: ReactNode;
  packageUses: boolean;
}[] = [
  {
    token: '--font-sans',
    className: 'font-sans',
    usedBy: 'Every @xyne/ui component (inherited from body; Kbd sets it explicitly)',
    packageUses: true,
  },
  {
    token: '--font-mono',
    className: 'font-mono',
    usedBy: 'No @xyne/ui component yet. Dashboard: code and ids',
    packageUses: false,
  },
  {
    token: '--font-code',
    className: 'font-code',
    usedBy: 'Dashboard only: code blocks',
    packageUses: false,
  },
  {
    token: '--font-serif',
    className: 'font-serif',
    usedBy: 'Dashboard only: documents',
    packageUses: false,
  },
];

const FamilyRow = ({ f }: { f: (typeof FAMILIES)[number] }): ReactElement => {
  const [ref, t] = useMeasured(readType);
  return (
    <tr>
      <Td mono className='whitespace-nowrap'>
        <div className='flex flex-col gap-1'>
          {f.token}
          <span className='text-muted-foreground'>{f.className}</span>
        </div>
      </Td>
      <Td>
        <div ref={ref} className={cn('text-lg text-foreground', f.className)}>
          {PANGRAM}
        </div>
      </Td>
      <Td mono className='max-w-64 text-muted-foreground'>
        {t?.family}
      </Td>
      <Td className={f.packageUses ? 'text-foreground' : 'text-muted-foreground'}>{f.usedBy}</Td>
    </tr>
  );
};

// ---- Type scale ---------------------------------------------------------------------------------

const STEPS: { className: string; label: string; usedBy: string[] }[] = [
  {
    className: 'text-xs',
    label: 'text-xs',
    usedBy: [
      'Button xs',
      'Tabs xs',
      'Badge, Kbd, Tooltip, Avatar badge (stock)',
      'Playground captions and tables',
    ],
  },
  {
    className: 'text-[0.8rem]',
    label: 'text-[0.8rem]',
    usedBy: ['Button sm', 'Tabs sm', 'Toggle sm (stock)'],
  },
  {
    className: 'text-sm',
    label: 'text-sm',
    usedBy: [
      'Button default, lg, xl',
      'Tabs default, lg, xl, and panels',
      'Input and Textarea from md, Label, Avatar fallback (stock)',
    ],
  },
  {
    className: 'text-base',
    label: 'text-base',
    usedBy: ['Input and Textarea below md, so iOS does not zoom on focus (stock)'],
  },
  { className: 'text-lg', label: 'text-lg', usedBy: [] },
  { className: 'text-xl', label: 'text-xl', usedBy: [] },
  { className: 'text-2xl', label: 'text-2xl', usedBy: [] },
];

const StepRow = ({ step }: { step: (typeof STEPS)[number] }): ReactElement => {
  const [ref, t] = useMeasured(readType);
  const used = step.usedBy.length > 0;
  return (
    <tr className={cn(!used && 'opacity-60')}>
      <Td mono>{step.label}</Td>
      <Td mono>{px(t?.size)}</Td>
      <Td mono>
        {px(t?.lineHeight)}
        {step.className.startsWith('text-[') && (
          <div className='font-sans text-muted-foreground'>inherited, no step line height</div>
        )}
      </Td>
      <Td>
        <div
          ref={ref}
          className={cn('font-medium whitespace-nowrap text-foreground', step.className)}
        >
          {PANGRAM}
        </div>
      </Td>
      <Td>
        {used ? (
          <div className='flex flex-wrap gap-1'>
            {step.usedBy.map(u => (
              <Tag key={u}>{u}</Tag>
            ))}
          </div>
        ) : (
          <span className='text-muted-foreground'>Not used by @xyne/ui</span>
        )}
      </Td>
    </tr>
  );
};

const WEIGHTS: { className: string; usedBy: string }[] = [
  { className: 'font-normal', usedBy: 'Body text; Input and Textarea values' },
  { className: 'font-medium', usedBy: 'Button, Tabs, Badge, Kbd, Label, Toggle labels' },
  { className: 'font-semibold', usedBy: 'Not used by @xyne/ui yet. Dashboard headings' },
];

const WeightCell = ({ w }: { w: (typeof WEIGHTS)[number] }): ReactElement => {
  const [ref, t] = useMeasured(readType);
  return (
    <div className='flex flex-col gap-1 rounded-lg border border-border p-3'>
      <div ref={ref} className={cn('text-2xl text-foreground', w.className)}>
        Aa
      </div>
      <div className='font-mono text-[11px] text-foreground'>
        {w.className} · {t?.weight}
      </div>
      <div className='text-xs text-muted-foreground'>{w.usedBy}</div>
    </div>
  );
};

// ---- Components, measured -----------------------------------------------------------------------

const SIZES = ['xs', 'sm', 'default', 'lg', 'xl'] as const;

const ComponentTypeRow = ({
  component,
  size,
  children,
  select,
}: {
  component: string;
  size: string;
  children: ReactNode;
  select: (root: HTMLElement) => HTMLElement | null;
}): ReactElement => {
  const [ref, t] = useMeasured(readType, select);
  return (
    <tr>
      <Td className='whitespace-nowrap text-foreground'>{component}</Td>
      <Td mono>{size}</Td>
      <Td>
        <div ref={ref} className='flex'>
          {children}
        </div>
      </Td>
      <Td mono>{px(t?.size)}</Td>
      <Td mono>{px(t?.lineHeight)}</Td>
      <Td mono>{t?.weight}</Td>
      <Td mono>{t ? tracking(t.tracking) : '–'}</Td>
    </tr>
  );
};

const firstButton = (root: HTMLElement): HTMLElement | null =>
  root.querySelector<HTMLElement>('[data-slot=button]');
const firstTab = (root: HTMLElement): HTMLElement | null =>
  root.querySelector<HTMLElement>('[data-slot=tabs-trigger]');

// ---- Decided rules ------------------------------------------------------------------------------

const Rule = ({
  title,
  expected,
  children,
  select,
  check,
}: {
  title: string;
  expected: string;
  children: ReactNode;
  select: (root: HTMLElement) => HTMLElement | null;
  check: (t: TypeStyle) => boolean;
}): ReactElement => {
  const [ref, t] = useMeasured(readType, select);
  const ok = t ? check(t) : null;
  return (
    <div className='flex flex-col gap-3 rounded-lg border border-border p-4'>
      <div className='flex items-start justify-between gap-3'>
        <div className='flex flex-col gap-0.5'>
          <span className='text-sm font-medium text-foreground'>{title}</span>
          <span className='text-xs text-muted-foreground'>{expected}</span>
        </div>
        {ok !== null && (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
              ok
                ? 'bg-status-success/10 text-status-success'
                : 'bg-destructive/10 text-destructive',
            )}
          >
            {ok ? (
              <CheckTickSingle className='size-3' aria-hidden />
            ) : (
              <MultipleCrossCancelDefault className='size-3' aria-hidden />
            )}
            {ok ? 'Renders as decided' : 'Differs'}
          </span>
        )}
      </div>
      <div ref={ref} className='flex min-h-10 items-center'>
        {children}
      </div>
      {t && (
        <div className='font-mono text-[11px] text-muted-foreground'>
          measured: {px(t.size)} / {px(t.lineHeight)} · {t.weight} · tracking {tracking(t.tracking)}
        </div>
      )}
    </div>
  );
};

const near = (a: string, b: number): boolean => Math.abs(parseFloat(a) - b) < 0.05;

export const TypographyPage = (_props: PlaygroundProps): ReactElement => (
  <div className='flex max-w-6xl flex-col gap-10'>
    <PageSection
      title='Font families'
      description={
        <>
          From the dashboard&apos;s <code>@theme</code>. Hosts own the stacks; @xyne/ui components
          set no family of their own and inherit the host&apos;s sans. The stack shown is the one
          the browser resolved.
        </>
      }
    >
      <DataTable head={['Token', 'Specimen', 'Resolved stack', 'Used by']}>
        {FAMILIES.map(f => (
          <FamilyRow key={f.token} f={f} />
        ))}
      </DataTable>
    </PageSection>

    <PageSection
      title='Type scale'
      description={
        <>
          Tailwind&apos;s size steps with the dashboard&apos;s line heights (
          <code>--text-*--line-height</code> in <code>@theme</code>). Faded rows are steps no
          @xyne/ui component uses. <code>text-[0.8rem]</code> is shadcn&apos;s own in-between step
          for <code>sm</code> controls.
        </>
      }
    >
      <DataTable head={['Step', 'Size', 'Line height', 'Specimen (medium)', 'Used by']}>
        {STEPS.map(s => (
          <StepRow key={s.label} step={s} />
        ))}
      </DataTable>
    </PageSection>

    <PageSection title='Weights' description='Measured weights of the three in use.'>
      <div className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
        {WEIGHTS.map(w => (
          <WeightCell key={w.className} w={w} />
        ))}
      </div>
    </PageSection>

    <PageSection
      title='Type in each control size'
      description='The real Button and Tabs at every size, measured as they render here.'
    >
      <DataTable
        head={['Component', 'Size', 'Rendered', 'Size', 'Line height', 'Weight', 'Tracking']}
      >
        {SIZES.map(size => (
          <ComponentTypeRow
            key={`button-${size}`}
            component='Button'
            size={size}
            select={firstButton}
          >
            <Button size={size} variant='outline'>
              Button
            </Button>
          </ComponentTypeRow>
        ))}
        {SIZES.map(size => (
          <ComponentTypeRow key={`tabs-${size}`} component='Tabs' size={size} select={firstTab}>
            <Tabs defaultValue='a'>
              <TabsList size={size}>
                <TabsTrigger value='a'>Messages</TabsTrigger>
                <TabsTrigger value='b'>Files</TabsTrigger>
              </TabsList>
            </Tabs>
          </ComponentTypeRow>
        ))}
      </DataTable>
    </PageSection>

    <PageSection
      title='Type rules decided'
      description='Each card renders the real component and checks it against the decision.'
    >
      <div className='grid grid-cols-1 gap-3 lg:grid-cols-2'>
        <Rule
          title='Tabs default size'
          expected='14px medium, tracked -0.28px. Follows the channel header tabs (Messages, Files, Canvas…).'
          select={firstTab}
          check={t => near(t.size, 14) && t.weight === '500' && near(t.tracking, -0.28)}
        >
          <Tabs defaultValue='a'>
            <TabsList>
              <TabsTrigger value='a'>Messages</TabsTrigger>
              <TabsTrigger value='b'>Files</TabsTrigger>
              <TabsTrigger value='c'>Canvas</TabsTrigger>
            </TabsList>
          </Tabs>
        </Rule>
        <Rule
          title='Tabs, other sizes'
          expected='Normal tracking at xs, sm, lg and xl. Shown: lg, 14px medium.'
          select={firstTab}
          check={t => t.tracking === 'normal' || near(t.tracking, 0)}
        >
          <Tabs defaultValue='a'>
            <TabsList size='lg'>
              <TabsTrigger value='a'>Messages</TabsTrigger>
              <TabsTrigger value='b'>Files</TabsTrigger>
            </TabsList>
          </Tabs>
        </Rule>
        <Rule
          title='Button default size'
          expected='14px medium, normal tracking (shadcn text-sm font-medium).'
          select={firstButton}
          check={t => near(t.size, 14) && t.weight === '500'}
        >
          <Button>Save changes</Button>
        </Rule>
        <Rule
          title='Small controls'
          expected='sm is 12.8px (0.8rem), xs is 12px, both medium. Shown: Button sm.'
          select={firstButton}
          check={t => near(t.size, 12.8) && t.weight === '500'}
        >
          <Button size='sm' variant='secondary'>
            Small button
          </Button>
        </Rule>
      </div>
    </PageSection>
  </div>
);
