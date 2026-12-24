import type { ReactElement, ReactNode } from 'react';
import { Button } from '@xyne/ui/components/button';
import {
  AlertCircle,
  AlertTriangle,
  CheckTickCircle,
  InformationCircle,
  MultipleCrossCancelDefault,
  Spinner,
} from '@xyne/icons';
import { cn } from '@/utils/classNames';
import { TOAST_TOKENS } from '../playgrounds/ToastPlayground';
import type { ComponentStory, DecisionRef, KnobValues, StoryGroup } from './types';

/**
 * Toast story. Before is the Sonner toast as AppToaster dressed it (classes copied from the old
 * AppToaster, `git show main:apps/dashboard/src/components/AppShell/AppShell.tsx`); now is the
 * @xyne/ui toast surface with the layout of today's AppToaster, drawn statically (the real parts
 * need the Base UI toast context). Sonner to the Base UI toast manager is a behaviour change.
 */

const ARTIFACT = 'https://claude.ai/artifact/79i6596HimABmDkGDVEBB6';

type Type = 'success' | 'error' | 'info' | 'warning' | 'loading' | 'none';
type Side = 'before' | 'now';

const ICON_TONE: Record<Exclude<Type, 'none'>, string> = {
  success: 'text-status-success',
  error: 'text-status-failure',
  warning: 'text-status-pending',
  info: 'text-status-scheduled',
  loading: 'text-popover-foreground',
};

const Icon = ({ type }: { type: Type }): ReactElement | null => {
  if (type === 'none') return null;
  const cls = ICON_TONE[type];
  const el: ReactNode = {
    success: <CheckTickCircle size={20} className={cls} />,
    error: <AlertCircle size={20} className={cls} />,
    warning: <AlertTriangle size={20} className={cls} />,
    info: <InformationCircle size={20} className={cls} />,
    loading: <Spinner size={20} className={cn('animate-spin', cls)} />,
  }[type];
  return <span className='mt-1 -ml-[3px] shrink-0'>{el}</span>;
};

interface DrawProps {
  side: Side;
  type: Type;
  title: string;
  description?: string;
  action?: string;
}

/** One toast, 356px wide. Same content on both sides so an overlay diff lines up. */
const Draw = ({ side, type, title, description, action }: DrawProps): ReactElement => {
  const before = side === 'before';
  const wraps = description !== undefined && action !== undefined;
  return (
    <div
      className={cn(
        'relative flex w-[356px] items-start gap-x-[6.5px] rounded-lg border border-border pt-3 pr-3 pb-3 pl-4 shadow-[0_4px_12px_rgba(0,0,0,0.1)]',
        before ? 'bg-card text-card-foreground' : 'bg-popover text-popover-foreground',
        wraps && 'flex-wrap',
      )}
    >
      <Icon type={type} />
      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col gap-[3px]',
          wraps && 'min-w-[calc(100%-23.5px)] grow basis-0',
        )}
      >
        <div className='mr-8 max-w-[calc(100%-2rem)] text-[13px] leading-[1.5] font-semibold'>
          {title}
        </div>
        {description && <div className='text-[13px] leading-[1.4] opacity-80'>{description}</div>}
      </div>
      {action &&
        (before ? (
          <span
            className={cn(
              'ml-auto inline-flex h-6 items-center rounded bg-primary px-2 text-xs font-medium text-primary-foreground',
              wraps ? 'mt-2' : 'mr-7',
            )}
          >
            {action}
          </span>
        ) : (
          <Button size='xs' className={cn('ml-auto', wraps ? 'mt-2' : 'mr-7')}>
            {action}
          </Button>
        ))}
      <span
        className={cn(
          'absolute z-10 text-popover-foreground',
          before ? 'top-5 right-3' : 'top-[15px] right-[20px]',
        )}
      >
        <MultipleCrossCancelDefault size={16} />
      </span>
    </div>
  );
};

const draw = (props: Omit<DrawProps, 'side'>): { before: ReactElement; now: ReactElement } => ({
  before: <Draw side='before' {...props} />,
  now: <Draw side='now' {...props} />,
});

const T4: DecisionRef = {
  id: 'T4',
  note: 'The package toast stays stock; the dashboard’s AppToaster composes its parts to keep today’s look (top right, 356px, padding, icons, close position).',
  state: 'ruled',
};
const T5: DecisionRef = {
  id: 'T5',
  note: 'The stock stack grows upward; the host mirrors it to grow downward from the top right, with 4s timers and three visible.',
  state: 'ruled',
};
const T10: DecisionRef = {
  id: 'T10',
  note: 'The action stays the coral primary Button at size xs, as before. Confirmed 23 Dec.',
  state: 'ruled',
};

const SURFACE =
  'The surface moves from the card token to the popover token (the same white in Classic; #242629 instead of #22232a in Midnight). Size, padding, icons, title weight and close position were matched to Sonner’s own measurements.';

const nowWithType = (k: KnobValues): ReactElement => (
  <Draw side='now' type={(k['type'] as Type | undefined) ?? 'success'} title='Transcript copied' />
);

const groups: StoryGroup[] = [
  {
    id: 'status',
    name: 'Status, title only',
    category: 'Status toasts',
    sites: '1,367',
    where: ['toast.success / error / info / warning calls'],
    ...draw({ type: 'success', title: 'Transcript copied' }),
    now: nowWithType,
    knobs: [
      {
        id: 'type',
        label: 'Type',
        options: ['success', 'error', 'info', 'warning', 'loading'],
        default: 'success',
      },
    ],
    kind: 'look',
    what: 'Almost nothing: same size, corners, padding and icons. Only the fill token changes (card to popover).',
    why: `T4: the host keeps today’s look. ${SURFACE}`,
    decision: T4,
    mapping: "toast.success('…') from @/utils/toast, call unchanged",
    stage: 'center',
  },
  {
    id: 'status-desc',
    name: 'Status with description',
    category: 'Status toasts',
    sites: 384,
    where: ['toast.error(title, { description })'],
    ...draw({
      type: 'error',
      title: 'Failed to forward message',
      description: 'Please try again.',
    }),
    kind: 'look',
    what: 'Same layout; the description is drawn at popover-foreground/80 as before.',
    why: 'T4. Setting the description colour explicitly also avoids the grey #3f3f3f that a second Sonner copy inside Blend injected.',
    decision: T4,
    mapping: "toast.error('…', { description })",
  },
  {
    id: 'status-action',
    name: 'Status with action',
    category: 'Actions',
    sites: 18,
    where: ['Undo, View, Open Settings, Retry'],
    ...draw({ type: 'success', title: 'Removed Alex Chen', action: 'Undo' }),
    kind: 'look',
    what: 'The action is now the package Button (primary, size xs) on the title line, clear of the close button.',
    why: 'T10, confirmed 23 Dec: the action stays coral primary at size xs, as before.',
    decision: T10,
    mapping: "toast.success('…', { action: { label, onClick } })",
  },
  {
    id: 'action-desc',
    name: 'Description and action',
    category: 'Actions',
    sites: 6,
    where: ['Ask AI finished replying', 'transcription off', 'Screen recording permission'],
    ...draw({
      type: 'error',
      title: 'Screen recording permission denied',
      description: 'Allow access in System Settings, Privacy and Security.',
      action: 'Open Settings',
    }),
    kind: 'look',
    what: 'With a description, the action moves onto its own row at the right, as in the old toast.',
    why: 'T4: the host carries the old layout rule forward. The fill token is the only visible change.',
    decision: T4,
    mapping: "toast('…', { description, action })",
  },
  {
    id: 'neutral',
    name: 'Neutral, no icon',
    category: 'Status toasts',
    sites: 7,
    where: ['toast(title)', 'toast.message(title, { description })'],
    ...draw({
      type: 'none',
      title: 'Note',
      description: 'Bulk migration jobs run sequentially on the server.',
    }),
    kind: 'look',
    what: 'No icon either way; the title starts at the left padding.',
    why: `T4. ${SURFACE}`,
    decision: T4,
    mapping: "toast('…') / toast.message('…', { description })",
  },
  {
    id: 'loading',
    name: 'Loading, then updated',
    category: 'Status toasts',
    sites: 20,
    where: ['6 flows: toast.loading, then toast.success({ id })'],
    ...draw({ type: 'loading', title: 'Unmerging ticket...' }),
    kind: 'look',
    what: 'A spinning pika icon replaces Sonner’s grey bar spinner. A title-only loading toast is about 3px taller than before (accepted).',
    why: 'Recorded in the review page as one of three accepted small differences; the id still keeps it one toast.',
    decision: T4,
    mapping: 'const id = toast.loading(…); toast.success(…, { id })',
  },
];

export const TOAST_STORY: ComponentStory = {
  id: 'toast',
  status: 'migrated',
  summary:
    'Toasts moved from Sonner to the Base UI toast: the same top-right 356px look, drawn by AppToaster from the package parts, with calls unchanged through one adapter.',
  artifact: ARTIFACT,
  groups: groups.map(g => ({ ...g, stage: g.stage ?? 'center' })),
  behaviour: [
    {
      id: 'engine',
      title: 'Sonner replaced by the Base UI toast manager',
      before: 'Sonner 1.7.4 drew and timed the toasts.',
      now: 'A package toast manager draws them. One adapter (utils/toast.ts) keeps Sonner’s call shape, so the 1,909 calls did not change.',
      why: 'T1, T2: one primitive for the package, and two dependencies (sonner, next-themes) go.',
    },
    {
      id: 'timer',
      title: 'Timers and stack',
      before: 'Sonner’s default 4s; stacks from the top.',
      now: 'The host sets 4000ms (Base UI’s is 5000), shows at most three, and mirrors the stack so it grows downward from the top right. Swipe right or up dismisses.',
      why: 'T5: matches Sonner’s measured behaviour; accepted differences are the stack lifting about 10px on hover and a 12.5px expanded gap.',
      decision: T5,
    },
    {
      id: 'dismiss',
      title: 'How a toast closed is recorded',
      before: 'Sonner called onDismiss or onAutoClose itself.',
      now: 'The adapter records the cause: the close button, a swipe, dismiss() and an action click call onDismiss; anything else calls onAutoClose.',
      why: 'T8: Base UI cannot tell a dismiss from an auto-close. The adapter also always sends type and timeout so a success replacing a loading toast closes properly.',
    },
    {
      id: 'outside-click',
      title: 'Clicks on a toast over a dialog',
      before: 'Dialogs read [data-sonner-toast] to ignore clicks on toasts.',
      now: 'They read [data-slot="toast"] and the viewport; clicking Undo or close leaves the dialog open.',
      why: 'T6: sonner-overrides.css and its selectors were deleted.',
    },
    {
      id: 'announce',
      title: 'Errors stay polite',
      before: 'All toasts announce politely.',
      now: 'Same; assertive errors were considered and left for the user.',
      why: 'T11: changing 1,183 error calls would be a behaviour change with no bug behind it.',
    },
    {
      id: 'unsupported',
      title: 'Options no call uses are not supported',
      before: 'Sonner accepted cancel, position, classNames, richColors and toast.promise.',
      now: 'The adapter does not.',
      why: 'No live call passes them (T2).',
    },
  ],
  tokens: TOAST_TOKENS,
};
