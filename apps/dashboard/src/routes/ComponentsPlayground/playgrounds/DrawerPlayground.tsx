import { ReactElement, ReactNode, useState } from 'react';
import { Button } from '@xyne/ui/components/button';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@xyne/ui/components/drawer';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Drawer playground. Stock @xyne/ui Drawer (Base UI, shadcn base-nova): open it from the trigger
 * from any edge, with the swipe handle, modality and snap points as controls. With "Dashboard
 * usage" on, today's vaul bottom sheet (ui/Drawer, classes copied) sits beside it, and the
 * sections draw today and stock side by side for the bottom sheet, the side sheet and a 390px
 * phone (https://claude.ai/artifact/WxiPPPwBXd2MXjTGmp62Nh). The dashboard wrappers have not landed.
 */

const DIRECTIONS = ['down', 'up', 'left', 'right'] as const;
type Direction = (typeof DIRECTIONS)[number];
const MODALS = ['true', 'false', 'trap-focus'] as const;
type Modal = (typeof MODALS)[number];

interface Settings {
  direction: Direction;
  modal: Modal;
  showSwipeHandle: boolean;
  snapPoints: boolean;
  title: string;
  description: string;
  rows: string;
  className: string;
}

const DEFAULTS: Settings = {
  direction: 'down',
  modal: 'true',
  showSwipeHandle: false,
  snapPoints: false,
  title: 'Add reaction',
  description: 'Pick an emoji to react with.',
  rows: '4',
  className: '',
};

const modalProp = (m: Modal): boolean | 'trap-focus' =>
  m === 'true' ? true : m === 'false' ? false : m;
const num = (v: string): number => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);

const toCode = (s: Settings): string => {
  const root = [
    s.direction !== 'down' && `swipeDirection='${s.direction}'`,
    s.modal !== 'true' && (s.modal === 'false' ? 'modal={false}' : "modal='trap-focus'"),
    s.showSwipeHandle && 'showSwipeHandle',
    s.snapPoints && 'snapPoints={[0.5, 1]}',
  ].filter(Boolean);
  return [
    "import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle, DrawerTrigger } from '@xyne/ui/components/drawer';",
    '',
    `<Drawer${root.length ? ' ' + root.join(' ') : ''}>`,
    '  <DrawerTrigger>Open</DrawerTrigger>',
    `  <DrawerContent${s.className ? ` className='${s.className}'` : ''}>`,
    '    <DrawerHeader>',
    `      <DrawerTitle>${s.title}</DrawerTitle>`,
    s.description ? `      <DrawerDescription>${s.description}</DrawerDescription>` : '',
    '    </DrawerHeader>',
    '    …',
    '  </DrawerContent>',
    '</Drawer>',
  ]
    .filter(l => l !== '')
    .join('\n');
};

const EMOJI = ['👍', '❤️', '😂', '🎉', '👀', '🙏', '🔥', '✅'] as const;

const Rows = ({ n }: { n: number }): ReactElement => (
  <div className='flex flex-col gap-2 p-4'>
    {Array.from({ length: n }, (_, i) => (
      <div
        key={i}
        className='flex items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm'
      >
        <span>{EMOJI[i % EMOJI.length]}</span>
        <span>Row {i + 1}</span>
      </div>
    ))}
  </div>
);

// ---- Frames: today and stock drawn inline ----------------------------------------------------

type Look3 = 'bottom' | 'side' | 'phone';

/** A viewport stand-in the sheets are absolutely placed in. */
export const Viewport = ({
  scrim,
  width,
  children,
}: {
  scrim: string;
  width?: string | undefined;
  children: ReactNode;
}): ReactElement => (
  <div
    className={cn(
      'relative mx-auto h-[280px] w-full overflow-hidden rounded-lg border border-border bg-background',
      width,
    )}
  >
    <div className='pointer-events-none flex flex-col gap-2 p-3 text-[10px] text-muted-foreground'>
      <span>Page behind the scrim</span>
      <span className='h-2 w-2/3 rounded bg-muted' />
      <span className='h-2 w-1/2 rounded bg-muted' />
    </div>
    <div className={cn('absolute inset-0', scrim)} />
    {children}
  </div>
);

export const SheetBody = ({ stock }: { stock: boolean }): ReactElement => (
  <>
    {stock ? (
      <div className='flex shrink-0 flex-col gap-0.5 p-4 pb-0 text-center'>
        <div className='text-base font-medium text-foreground'>Add reaction</div>
        <div className='text-sm text-balance text-muted-foreground'>
          Pick an emoji to react with.
        </div>
      </div>
    ) : (
      <div className='px-4 pt-3 text-[15px] font-semibold text-foreground'>Add reaction</div>
    )}
    <div className='grid grid-cols-4 gap-1 p-3'>
      {EMOJI.map(e => (
        <span
          key={e}
          className='flex h-8 items-center justify-center rounded-md border border-border text-base'
        >
          {e}
        </span>
      ))}
    </div>
  </>
);

/** Today's ui/Drawer (vaul): classes copied from components/ui/Drawer/Drawer.tsx. */
export const TodaySheet = ({ look }: { look: Look3 }): ReactElement => (
  <Viewport
    scrim='bg-black/50 backdrop-blur-xs'
    width={look === 'phone' ? 'max-w-[390px]' : undefined}
  >
    {look === 'side' ? (
      <div className='absolute inset-y-0 right-0 flex w-3/5 flex-col bg-background shadow-lg'>
        <SheetBody stock={false} />
      </div>
    ) : (
      <div className='absolute inset-x-0 bottom-0 flex max-h-[96%] flex-col rounded-t-[20px] bg-background'>
        <div className='mx-auto mt-4 h-2 w-[100px] rounded-full bg-muted-foreground/30' />
        <SheetBody stock={false} />
      </div>
    )}
  </Viewport>
);

/** Stock Drawer drawn inline with the package popup's classes. */
export const StockSheet = ({ look }: { look: Look3 }): ReactElement => (
  <Viewport
    scrim='bg-black/50 backdrop-blur-xs'
    width={look === 'phone' ? 'max-w-[390px]' : undefined}
  >
    {look === 'side' ? (
      <div className='absolute inset-y-0 right-0 flex w-3/5 flex-col rounded-l-xl border-l bg-popover text-sm text-popover-foreground'>
        <SheetBody stock />
      </div>
    ) : (
      <div className='absolute inset-x-0 bottom-0 flex max-h-[96%] flex-col rounded-t-xl border-t bg-popover text-sm text-popover-foreground'>
        <SheetBody stock />
      </div>
    )}
  </Viewport>
);

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Drawer reads (packages/xyne-ui/src/components/drawer/index.tsx). */
export const DRAWER_TOKENS: readonly TokenUse[] = [
  { token: 'popover', uses: ['panel fill', 'bleed fill (the one --theme() edit)'] },
  { token: 'popover-foreground', uses: ['panel text'] },
  { token: 'foreground', uses: ['title'] },
  { token: 'muted', uses: ['swipe handle'] },
  { token: 'muted-foreground', uses: ['description text'] },
  { token: 'border', uses: ['edge facing the content'] },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const LOOKS: Look[] = [
  {
    id: 'bottom',
    name: 'Bottom sheet',
    where:
      '10 direct ui/Drawer sites in 9 files (reactions, add reaction, profile menu, collection status, Xyne AI) plus every ui/Dialog under 600px',
    today: <TodaySheet look='bottom' />,
    planned: <StockSheet look='bottom' />,
    mapping:
      '<Drawer> from the bottom (swipeDirection down); wrapper keeps the 20px corners, handle and blur scrim',
    note: 'Today: rounded-t-[20px], bg-background, 100×8 handle, black/50 blur. Package: 12px corners, popover fill, edge line; the scrim is now the same black/50 blur (O10). The wrapper still sets the 20px corners and background, pending a ruling.',
  },
  {
    id: 'side',
    name: 'Side sheet',
    where:
      '7 ui/SideSheet tags in 6 files: Desk settings and insights, claw metrics, environments, SDLC reader, transcript citation',
    today: <TodaySheet look='side' />,
    planned: <StockSheet look='side' />,
    mapping: "<Drawer swipeDirection='right'> in a SideSheet wrapper with a width prop",
    note: 'Built five different ways today; stock closes by touch swipe, a mouse drag does not move it.',
  },
  {
    id: 'phone',
    name: 'Dialog on a phone (390px)',
    where:
      'Every ui/Dialog without mobileVariant=dialog swaps to a bottom drawer under 600px (add channel, add DM, add people)',
    today: <TodaySheet look='phone' />,
    planned: <StockSheet look='phone' />,
    mapping: 'the Dialog wrapper renders the Drawer wrapper under 600px',
  },
];

/** The hub's applied rulings (decisions/overlays-O3, O4). */
export const DECISIONS: Decision[] = [
  {
    title: 'O3 · No separate Sheet — applied',
    options: [{ label: 'The 7 modal side sheets use Drawer with swipeDirection=right' }],
  },
  {
    title: 'O4 · Drawer from Base UI, not vaul — applied',
    detail:
      'Base UI 1.6.0 ships swipe-to-dismiss and snap points, so vaul can be dropped once the 5 vaul files move.',
    options: [{ label: 'Stock base-nova Drawer, with one --theme() edit on the bleed fill' }],
  },
  {
    title:
      'ov1 · Day tickets and Voice signature as bottom sheets on phones — ruled 23 Dec, b3182ac43a',
    options: [{ label: 'A · accept the bottom sheet' }],
  },
  {
    title: 'ov4 · Transcript panel on the side sheet — ruled 23 Dec, 926834d03e',
    options: [{ label: 'A · raise the layer, then move it onto SideSheet' }],
  },
  {
    title: 'ov5 · Desk panels slide in again — ruled 23 Dec, 926834d03e',
    options: [{ label: 'B · move onto SideSheet, which slides in on every open' }],
  },
  {
    title: 'ov10 · Phone sheets replacing vaul — ruled 23 Dec, 30703620bf',
    options: [{ label: 'A · check on a phone before merge' }],
  },
  {
    title: 'ov11 · Mobile keyboard test — ruled 23 Dec',
    options: [{ label: 'A · done for now, real-phone test later' }],
  },
  {
    title: 'O6 · Today’s look lives in the wrapper — applied',
    detail:
      'The Drawer wrapper keeps the 20px top corners, the handle and the black/50 blur scrim.',
    options: [{ label: 'Package stays as generated; the host keeps today’s look' }],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

export const DrawerPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const tokens = <TokensTable component='Drawer' tokens={DRAWER_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Drawer on Base UI 1.6.0 (not vaul): a popover-coloured panel that
      swipes in from any edge, with an optional swipe handle, snap points and a nested stack. The
      side drawers are 75% wide up to 24rem. It reads only tokens, plus one <code>--theme()</code>{' '}
      edit on the bleed fill. Touch swipe closes it; a mouse drag does not. The old ui/Drawer (vaul)
      had a 20px top radius, a 100×8 handle and a <code>black/50</code> blurred scrim, which the
      wrapper will keep. Plan: <code>https://claude.ai/artifact/WxiPPPwBXd2MXjTGmp62Nh</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <div className='flex w-full flex-col items-center gap-4'>
          <Drawer
            swipeDirection={s.direction}
            modal={modalProp(s.modal)}
            showSwipeHandle={s.showSwipeHandle}
            {...(s.snapPoints ? { snapPoints: [0.5, 1] } : {})}
          >
            <DrawerTrigger
              render={<Button variant='outline' />}
              data-track-category='ComponentsPlayground'
              data-track-name='Open stock Drawer'
            >
              Open drawer
            </DrawerTrigger>
            <DrawerContent className={s.className}>
              <DrawerHeader>
                <DrawerTitle>{s.title}</DrawerTitle>
                {s.description && <DrawerDescription>{s.description}</DrawerDescription>}
              </DrawerHeader>
              <div className='min-h-0 flex-1 overflow-auto'>
                <Rows n={num(s.rows)} />
              </div>
              <DrawerFooter>
                <DrawerClose render={<Button variant='outline' />}>Close</DrawerClose>
              </DrawerFooter>
            </DrawerContent>
          </Drawer>
          <StockSheet
            look={s.direction === 'left' || s.direction === 'right' ? 'side' : 'bottom'}
          />
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Before · the old ui/Drawer (vaul), classes copied; the wrapper is now on the package Drawer, vaul dropped'
      dashboardPreview={
        <TodaySheet look={s.direction === 'left' || s.direction === 'right' ? 'side' : 'bottom'} />
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Drawer props'>
            <SelectControl
              label='swipeDirection'
              value={s.direction}
              options={DIRECTIONS}
              onChange={v => set('direction', v)}
              hint='down = bottom sheet, right = side sheet (the 7 modal sheets)'
            />
            <SelectControl
              label='modal'
              value={s.modal}
              options={MODALS}
              onChange={v => set('modal', v)}
            />
            <ToggleControl
              label='showSwipeHandle'
              checked={s.showSwipeHandle}
              onChange={v => set('showSwipeHandle', v)}
            />
            <ToggleControl
              label='snapPoints'
              checked={s.snapPoints}
              onChange={v => set('snapPoints', v)}
              hint='[0.5, 1]: half height, then full'
            />
          </ControlGroup>
          <ControlGroup title='Content'>
            <TextControl label='DrawerTitle' value={s.title} onChange={v => set('title', v)} />
            <TextControl
              label='DrawerDescription'
              value={s.description}
              onChange={v => set('description', v)}
            />
            <TextControl
              label='rows (body length)'
              value={s.rows}
              onChange={v => set('rows', v)}
              mono
            />
            <TextControl
              label='className (DrawerContent)'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='rounded-t-[20px]'
            />
          </ControlGroup>
        </>
      }
      sections={[
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
      compareSections={[
        {
          id: 'looks',
          label: 'Dashboard usage',
          content: (
            <Block
              title='Today’s looks, from the plan'
              description='The three ways the dashboard draws a drawer. The old column copies the classes of ui/Drawer (vaul) onto plain markup; the stock column draws the package’s classes. The wrapper has landed on the package Drawer (vaul dropped), so the old column is the Before.'
            >
              <LooksTable looks={LOOKS} plannedLabel='Stock @xyne/ui Drawer' />
            </Block>
          ),
        },
        { id: 'decisions', label: 'Decisions', content: <DecisionList items={DECISIONS} /> },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
    />
  );
};
