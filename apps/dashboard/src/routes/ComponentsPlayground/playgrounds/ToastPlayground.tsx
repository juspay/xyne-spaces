import { ReactElement, useEffect, useState } from 'react';
import { Button } from '@xyne/ui/components/button';
import { Toaster } from '@xyne/ui/components/toast';
import { MultipleCrossCancelDefault } from '@xyne/icons';
import { showCanvasCommentMentionAccessToast } from '@/components/Canvas/canvasCommentMentionToast';
import { toast } from '@/utils/toast';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Block, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Toast playground. The stock @xyne/ui Toaster (Base UI toast) is mounted on this page and the
 * buttons fire the dashboard's own calls, `toast` from @/utils/toast (Sonner's call shape over the
 * Base UI manager). With "Dashboard usage" on, the app's AppToaster is shown too: one click shows
 * the same toast in both, today's top-right, stock bottom-right. With it off, AppToaster is hidden
 * so only the stock toasts show (https://claude.ai/artifact/79i6596HimABmDkGDVEBB6).
 */

const KINDS = [
  'default',
  'success',
  'error',
  'info',
  'warning',
  'loading',
  'message',
  'custom',
] as const;
type Kind = (typeof KINDS)[number];
const DURATIONS = ['4000 (default)', '10000', '0 (stays)', '60000'] as const;
type Duration = (typeof DURATIONS)[number];
const LIMITS = ['3', '1', '5'] as const;

interface Settings {
  kind: Kind;
  title: string;
  description: string;
  duration: Duration;
  withAction: boolean;
  withId: boolean;
  limit: (typeof LIMITS)[number];
  look: string;
}

const DEFAULTS: Settings = {
  kind: 'success',
  title: 'Transcript copied',
  description: '',
  duration: '60000',
  withAction: false,
  withId: false,
  limit: '3',
  look: 'success',
};

const noop = (): void => undefined;
const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
const LONG = 60000;
const durationOf = (d: Duration): number => Number.parseInt(d, 10);

// ---- The call shapes, one per look --------------------------------------------------------------

const GateToast = ({ id }: { id: string | number }): ReactElement => (
  <div className='relative flex w-full flex-col gap-2'>
    <button
      type='button'
      aria-label='Close'
      onClick={() => toast.dismiss(id)}
      data-track-category='ComponentsPlayground'
      data-track-name='Close gate toast'
      className='absolute top-0 right-0 rounded p-0.5 text-muted-foreground hover:text-foreground'
    >
      <MultipleCrossCancelDefault size={14} />
    </button>
    <div className='pr-6 text-sm text-popover-foreground'>
      <span className='font-semibold'>Alex Chen</span> isn’t in #ui-test-alpha
    </div>
    <div className='text-xs text-popover-foreground/80'>
      Add them to the channel to assign this ticket.
    </div>
    <div className='mt-1 flex items-center justify-end gap-2'>
      <Button
        variant='ghost'
        size='xs'
        onClick={() => toast.dismiss(id)}
        data-track-category='ComponentsPlayground'
        data-track-name='Dismiss gate toast'
      >
        Dismiss
      </Button>
      <Button
        size='xs'
        onClick={noop}
        data-track-category='ComponentsPlayground'
        data-track-name='Add and assign'
      >
        Add &amp; assign
      </Button>
    </div>
  </div>
);

const FIRE: Record<string, () => void> = {
  success: () => toast.success('Transcript copied', { duration: LONG }),
  error: () =>
    toast.error('Failed to forward message', { description: 'Please try again.', duration: LONG }),
  errorLong: () =>
    toast.error(
      'Request failed with status code 422: The ticket could not be moved because the destination stage requires an assignee and a due date.',
      { duration: LONG },
    ),
  info: () =>
    toast.info('That template is not available', {
      description: 'It may have been deleted, or your access to it was removed.',
      duration: LONG,
    }),
  warning: () =>
    toast.warning('Transcription turned off', {
      description: 'Priya turned off transcription — nothing said from here on is captured.',
      duration: LONG,
    }),
  action: () =>
    toast.success('Removed Alex Chen', {
      duration: LONG,
      action: { label: 'Undo', onClick: noop },
    }),
  actionDesc: () =>
    toast.error('Screen recording permission denied', {
      description: 'Allow access in System Settings → Privacy & Security → Screen Recording.',
      duration: LONG,
      action: { label: 'Open Settings', onClick: noop },
    }),
  hubInline: () =>
    toast.success('“Q3 roadmap” archived', {
      duration: LONG,
      action: { label: 'Undo', onClick: noop },
    }),
  neutral: () => toast('You can still find this under New section.', { duration: LONG }),
  message: () =>
    toast.message('Note', {
      description:
        'Bulk migration jobs run sequentially on the server. If the server restarts mid-run, you may need to re-run the remaining boards.',
      duration: LONG,
    }),
  neutralAction: () =>
    toast('Transcription off', {
      description: 'Everyone in the call was notified. You can add Xyne Automatic back anytime.',
      duration: LONG,
      action: { label: 'Undo', onClick: noop },
    }),
  aiDone: () =>
    toast('Ask AI finished replying', {
      description:
        'Here is a summary of the three open incidents and who owns each one, with links to the tickets…',
      duration: LONG,
      action: { label: 'View', onClick: noop },
    }),
  notify: () =>
    toast.warning('Priya Shah mentioned you in #ui-test-alpha', {
      description: (
        <>
          UI Test Desk
          <br />
          @Xyne can you check the release notes before 5?
        </>
      ),
      duration: LONG,
      action: { label: 'View', onClick: noop },
    }),
  update: () => {
    const id = toast.loading('Unmerging ticket...', { duration: LONG });
    void wait(1200).then(() =>
      toast.success('Ticket unmerged successfully', {
        id,
        description: 'PLAT-9102 is now a separate ticket',
        duration: LONG,
      }),
    );
  },
  canvas: () => showCanvasCommentMentionAccessToast('Alex Chen', noop),
  gate: () => toast.custom(id => <GateToast id={id} />, { duration: LONG }),
  stack: () => {
    toast.success('Transcript copied', { duration: LONG });
    void wait(250).then(() => {
      toast.error('Failed to forward message', {
        description: 'Please try again.',
        duration: LONG,
      });
      void wait(250).then(() => toast.info('That template is not available', { duration: LONG }));
    });
  },
};
const LOOK_NAMES = Object.keys(FIRE);

const Fire = ({ id, label = 'Show' }: { id: string; label?: string }): ReactElement => (
  <Button
    variant='outline'
    size='sm'
    onClick={() => FIRE[id]?.()}
    data-track-category='ComponentsPlayground'
    data-track-name='Fire toast'
  >
    {label}
  </Button>
);

/** Fires the toast the controls describe, through the same `toast` the sites call. */
const fireCustom = (s: Settings): void => {
  const options = {
    duration: durationOf(s.duration),
    ...(s.withId && { id: 'playground-toast' }),
    ...(s.withAction && { action: { label: 'Undo', onClick: noop } }),
    ...(s.description && { description: s.description }),
  };
  if (s.kind === 'custom') {
    toast.custom(id => <GateToast id={id} />, {
      duration: options.duration,
      ...(s.withId && { id: 'playground-toast' }),
    });
    return;
  }
  const call = s.kind === 'default' ? toast : toast[s.kind];
  call(s.title, options);
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Toast reads (packages/xyne-ui/src/components/toast/index.tsx) and AppToaster adds. */
export const TOAST_TOKENS: readonly TokenUse[] = [
  { token: 'popover', uses: ['toast fill'] },
  { token: 'popover-foreground', uses: ['toast text'] },
  { token: 'border', uses: ['toast edge'] },
  { token: 'muted-foreground', uses: ['description text', 'close button'] },
  { token: 'destructive', uses: ['error icon (stock)'] },
  { token: 'ring', uses: ['focus ring'] },
  {
    token: 'status-success',
    uses: [],
    dormant: 'AppToaster icon tints (also status-failure, -pending, -scheduled): wrapper only',
  },
  {
    token: 'primary',
    uses: [],
    dormant: 'AppToaster’s action button (the Button default): wrapper only',
  },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const row = (
  id: string,
  name: string,
  where: string,
  fire: string,
  planned: string,
  mapping: string,
  note?: string,
): Look => ({
  id,
  name,
  where,
  today: <Fire id={fire} label='Show in both' />,
  planned: <span className='text-muted-foreground'>{planned}</span>,
  mapping,
  ...(note ? { note } : {}),
});

const LOOKS: readonly Look[] = [
  row(
    'status',
    'Status, title only',
    '1,367 calls: success / error / info / warning, plus long server messages',
    'errorLong',
    'Stock: 16px icons, 2xl corners, bottom-right, a close button. AppToaster: 20px tinted icons, 8px corners, top-right, 356px.',
    "toast.success('…') from @/utils/toast — unchanged call",
  ),
  row(
    'status-desc',
    'Status with description',
    '384 calls',
    'info',
    'AppToaster sets the description to popover-foreground/80; stock uses muted-foreground.',
    "toast.info('…', { description })",
  ),
  row(
    'status-action',
    'Status with action button',
    '18 calls: Undo, View, Open Settings, Retry',
    'actionDesc',
    'Stock: an outline small button. AppToaster: the primary xs Button, on the title line clear of the close button, or on its own row under a description.',
    "toast.error('…', { action: { label, onClick } })",
  ),
  row(
    'neutral',
    'Neutral toast() and toast.message',
    '7 calls, no icon',
    'message',
    'No icon either way',
    "toast('…') / toast.message('…', { description })",
  ),
  row(
    'neutral-action',
    'Neutral with action',
    '6 calls: Ask AI finished replying, transcription off',
    'aiDone',
    'A toast with a description moves its action onto its own row, at the right, in AppToaster.',
    "toast('…', { description, action: { label, onClick } })",
  ),
  row(
    'notify',
    'Notification toast',
    'NotificationHandler.tsx:349: type picks warning / info / success / error; JSX description; View',
    'notify',
    'Same call; the stock icon is untinted',
    'toast[type](title, { description: <…/>, action })',
  ),
  row(
    'loading',
    'Loading, then updated in place',
    '20 calls, 6 flows (toast.loading then toast.success({ id }))',
    'update',
    'Both draw the same spinner swap; the id keeps it one toast',
    'const id = toast.loading(…); toast.success(…, { id })',
  ),
  row(
    'canvas',
    'Custom card: canvas mention access',
    'canvasCommentMentionToast.ts:9 (the real helper fires here)',
    'canvas',
    'toast.custom draws its own card on the toast surface',
    'toast.custom(id => …)',
  ),
  row(
    'gate',
    'Custom card: GateToast',
    'useChannelAssignGate.tsx:130: popover-foreground text and the package Button',
    'gate',
    'The playground copy follows the shipped one',
    'toast.custom(id => <GateToast />)',
  ),
  row(
    'stack',
    'Stacked toasts',
    'Hover the stack to expand it; AppToaster shows 3',
    'stack',
    'Stock stacks upward from the bottom; AppToaster mirrors the transforms to grow downward from the top',
    '—',
  ),
];

// ---- Page ---------------------------------------------------------------------------------------

const toCode = (s: Settings): string => {
  const opts = [
    s.duration !== '4000 (default)' && `duration: ${durationOf(s.duration)}`,
    s.withId && "id: 'playground-toast'",
    s.withAction && "action: { label: 'Undo', onClick }",
    s.description && `description: '${s.description}'`,
  ].filter(Boolean);
  const call =
    s.kind === 'custom'
      ? 'toast.custom(id => <MyCard id={id} />)'
      : `${s.kind === 'default' ? 'toast' : `toast.${s.kind}`}('${s.title}'${opts.length ? `, { ${opts.join(', ')} }` : ''})`;
  return [
    "import { Toaster } from '@xyne/ui/components/toast';",
    "import { toast } from '@/utils/toast';",
    '',
    `<Toaster${s.limit !== '3' ? ` limit={${s.limit}}` : ''} />`,
    '',
    call,
  ].join('\n');
};

export const ToastPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  // Leave no toast behind when leaving the page
  useEffect(() => (): void => void toast.dismiss(), []);

  const tokens = <TokensTable component='Toast' tokens={TOAST_TOKENS} />;
  const notes = (
    <Note>
      The package toast is stock shadcn base-nova on Base UI: a <code>createToastManager()</code>{' '}
      called <code>toast</code>, a <code>Toaster</code> that mounts the list, and parts for the
      viewport, toast, title, description, action and close. Stock draws a bottom-right stack,{' '}
      <code>rounded-2xl</code> toasts with a <code>bg-popover</code> fill, 16px status icons from{' '}
      <code>@xyne/icons</code> and a close button. The dashboard calls <code>toast</code> from{' '}
      <code>@/utils/toast</code>, Sonner’s call shape (success, error, info, warning, loading,
      message, custom, dismiss; description, duration, id, action) over that manager, so the ~1,900
      call sites did not change. <code>AppToaster</code> (components/AppShell/AppToaster.tsx) draws
      them top-right at 356px with tinted 20px icons, 8px corners, a close button at the top right,
      and an action that sits on the title line or, with a description, on its own row. It is
      mounted once in App.tsx; this page hides it unless Dashboard usage is on. Plan:{' '}
      <code>https://claude.ai/artifact/79i6596HimABmDkGDVEBB6</code>.
    </Note>
  );

  return (
    <>
      {/* Hide the app's own toaster unless comparing; the stock one has no data-above-dialogs */}
      {!compare && (
        <style>{'[data-slot="toast-viewport"][data-above-dialogs]{display:none!important}'}</style>
      )}
      <Toaster limit={Number(s.limit)} />
      <PlaygroundShell
        compare={compare}
        canvas={canvas}
        onCanvas={setCanvas}
        preview={
          <div className='flex flex-col items-center gap-3'>
            <div className='flex gap-2'>
              <Button
                variant='outline'
                size='sm'
                onClick={() => fireCustom(s)}
                data-track-category='ComponentsPlayground'
                data-track-name='Fire configured toast'
              >
                Show toast
              </Button>
              <Button
                variant='ghost'
                size='sm'
                onClick={() => toast.dismiss()}
                data-track-category='ComponentsPlayground'
                data-track-name='Dismiss toasts'
              >
                Dismiss all
              </Button>
            </div>
            <span className='text-xs text-muted-foreground'>
              Stock toaster: bottom-right{compare && ' · AppToaster: top-right'}
            </span>
          </div>
        }
        code={toCode(s)}
        dashboardLabel='Dashboard now · AppToaster (components/AppShell/AppToaster.tsx), top-right of the window'
        dashboardPreview={
          <span className='max-w-64 text-center text-xs text-muted-foreground'>
            Every toast fired on this page also shows in AppToaster, top-right.
          </span>
        }
        onReset={() => setS(DEFAULTS)}
        settings={
          <>
            <ControlGroup title='toast(…) call'>
              <SelectControl
                label='kind'
                value={s.kind}
                options={KINDS}
                onChange={v => set('kind', v)}
                hint='toast, success, error, info, warning, loading, message, custom'
              />
              <TextControl label='title' value={s.title} onChange={v => set('title', v)} />
              <TextControl
                label='description'
                value={s.description}
                onChange={v => set('description', v)}
              />
              <SelectControl
                label='duration (ms)'
                value={s.duration}
                options={DURATIONS}
                onChange={v => set('duration', v)}
                hint='Loading toasts never close on their own'
              />
              <ToggleControl
                label='action'
                checked={s.withAction}
                onChange={v => set('withAction', v)}
                hint='An Undo action'
              />
              <ToggleControl
                label='id'
                checked={s.withId}
                onChange={v => set('withId', v)}
                hint='A fixed id: firing again replaces the toast in place'
              />
            </ControlGroup>
            <ControlGroup title='Toaster props'>
              <SelectControl
                label='limit'
                value={s.limit}
                options={LIMITS}
                onChange={v => set('limit', v)}
                hint='Stock: 3 toasts at once'
              />
            </ControlGroup>
            <ControlGroup title='Call shapes from the sites'>
              <SelectControl
                label='call shape'
                value={s.look}
                options={LOOK_NAMES}
                onChange={v => set('look', v)}
                hint='Copied from real call sites'
              />
              <Fire id={s.look} label={`Show “${s.look}”`} />
            </ControlGroup>
          </>
        }
        sections={[
          {
            id: 'shapes',
            label: 'Call shapes',
            content: (
              <div className='flex flex-wrap gap-2'>
                {LOOK_NAMES.map(id => (
                  <Fire key={id} id={id} label={id} />
                ))}
              </div>
            ),
          },
          { id: 'tokens', label: 'Color tokens', content: tokens },
          { id: 'notes', label: 'Notes', content: notes },
        ]}
        compareSections={[
          {
            id: 'looks',
            label: 'Dashboard usage',
            content: (
              <Block
                title='The dashboard’s toast looks'
                description='Every toast renders through AppToaster, built on the @xyne/ui toast parts. Each button fires the call shape the sites use; it shows in AppToaster (top-right) and the bare stock Toaster (bottom-right) at once.'
              >
                <LooksTable looks={LOOKS} plannedLabel='On the stock Toaster' />
              </Block>
            ),
          },
          { id: 'tokens', label: 'Color tokens', content: tokens },
          { id: 'notes', label: 'Notes', content: notes },
        ]}
      />
    </>
  );
};
