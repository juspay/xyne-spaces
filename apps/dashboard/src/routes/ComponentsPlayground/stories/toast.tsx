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
  /** A Sonner `cancel` button / the package secondary xs Button, drawn before the action. */
  cancel?: string;
}

/** One toast, 356px wide. Same content on both sides so an overlay diff lines up. */
const Draw = ({ side, type, title, description, action, cancel }: DrawProps): ReactElement => {
  const before = side === 'before';
  const hasButton = action !== undefined || cancel !== undefined;
  const wraps = description !== undefined && hasButton;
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
      {cancel &&
        (before ? (
          <span
            className={cn(
              'ml-auto inline-flex h-6 items-center rounded bg-secondary px-2 text-xs font-medium text-secondary-foreground',
              wraps && 'mt-2',
              !wraps && action === undefined && 'mr-7',
            )}
          >
            {cancel}
          </span>
        ) : (
          <Button
            size='xs'
            variant='secondary'
            className={cn('ml-auto', wraps && 'mt-2', !wraps && action === undefined && 'mr-7')}
          >
            {cancel}
          </Button>
        ))}
      {action &&
        (before ? (
          <span
            className={cn(
              'inline-flex h-6 items-center rounded bg-primary px-2 text-xs font-medium text-primary-foreground',
              cancel ? 'ml-1.5' : 'ml-auto',
              wraps ? 'mt-2' : 'mr-7',
            )}
          >
            {action}
          </span>
        ) : (
          <Button size='xs' className={cn(cancel ? 'ml-1.5' : 'ml-auto', wraps ? 'mt-2' : 'mr-7')}>
            {action}
          </Button>
        ))}
      <span className={cn('absolute z-10 text-popover-foreground', 'top-[15px] right-[20px]')}>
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
const T11: DecisionRef = {
  id: 'T11',
  note: 'Errors keep today’s polite announcement. Assertive errors were considered and left for the user to decide later.',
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
    sites: '1,461',
    where: [
      'AIScreen/AIComposer.tsx:394',
      'AIScreen/AIComposer.tsx:403',
      'toast.success / error / info / warning',
    ],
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
    sites: 402,
    where: ['AnalyticsDashboard/QueryResults.tsx:308', 'AppSidebar/WorkspaceInviteDialog.tsx:366'],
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
    sites: 16,
    where: [
      'BarCustomize/useChannelAppPublishing.ts:78',
      'Canvas/CanvasShareModal/CanvasShareModal.tsx:351',
      'Chat/ChatDirectory/ChatDirectory.tsx:800',
    ],
    ...draw({ type: 'success', title: 'Removed Alex Chen', action: 'Undo' }),
    kind: 'look',
    what: 'The action is now the package Button (primary, size xs) on the title line, clear of the close button. It draws the same as the old coral button; the only visible change is the card-to-popover fill, as on every toast (Midnight only).',
    why: 'T10, confirmed 23 Dec: the action stays coral primary at size xs, as before.',
    decision: T10,
    mapping: "toast.success('…', { action: { label, onClick } })",
  },
  {
    id: 'action-cancel',
    name: 'Action and Stop (cancel)',
    category: 'Actions',
    sites: 1,
    where: ['CallHistoryScreen/MeetNotetakerDialog.tsx:60 (the Meet “Stop” toast, from main)'],
    ...draw({
      type: 'success',
      title: 'Xyne Automatic is joining the meeting',
      action: 'View call',
      cancel: 'Stop',
    }),
    kind: 'none',
    what: 'Nothing visible: a cancel button, new on main since the Sonner move began, draws as the package secondary Button at size xs, before the action, as Sonner’s cancel did.',
    why: 'The adapter now supports cancel (the one option that gained a live caller); a click runs its handler and closes the toast, as in Sonner. The other unsupported options still have no caller.',
    mapping: "toast.success('…', { action, cancel: { label: 'Stop', onClick } })",
  },
  {
    id: 'action-desc',
    name: 'Description and action',
    category: 'Actions',
    sites: 12,
    where: [
      'Call/hooks/useAgentLeftWarning.ts:13',
      'Call/hooks/useTranscriptionHostToast.ts:19',
      'ErrorReportModal/ErrorReportModal.tsx:160',
    ],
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
    sites: 10,
    where: ['Assistant/buddy/tryBuddy.ts:18', 'Chat/ChatDirectory/ChatDirectory.tsx:566'],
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
    sites: 6,
    where: [
      'Chat/ForwardMessageModal/ForwardMessageModal.tsx:258',
      'xyne-desk/CallThread/CallTranscriptControls.tsx:356',
      'xyne-desk/DeskSettings/tabs/AIFeaturesTab.tsx:541',
    ],
    ...draw({ type: 'loading', title: 'Unmerging ticket...' }),
    kind: 'look',
    what: 'A spinning pika icon replaces Sonner’s grey bar spinner. A title-only loading toast is about 3px taller than before (accepted).',
    why: 'T4. Recorded on the review page as one of three accepted small differences; the same id keeps loading and its success one toast.',
    decision: T4,
    mapping: 'const id = toast.loading(…); toast.success(…, { id })',
  },
  {
    id: 'custom',
    name: 'Custom JSX toasts',
    category: 'Custom',
    sites: 2,
    where: ['Canvas/canvasCommentMentionToast.ts:9', 'hooks/useChannelAssignGate.tsx:134'],
    ...draw({ type: 'none', title: 'Custom content, drawn by the call site' }),
    kind: 'none',
    what: 'Nothing visible: toast.custom(render) keeps each call’s own markup and analytics attributes, on the same surface with no icon or default close.',
    why: 'T3, ruled: the render function is stored as toast data and AppToaster draws it.',
    mapping: 'toast.custom(id => <Markup />, { duration })',
  },
  {
    id: 'assertive',
    name: 'Assertive error announcements',
    category: 'Left for later',
    sites: 1193,
    where: ['every toast.error(…) call'],
    ...draw({ type: 'error', title: 'Failed to forward message' }),
    kind: 'none',
    what: 'Not changed: errors stay polite, as under Sonner. Announcing them at once would help screen-reader users but changes behaviour on every error call.',
    why: 'T11, ruled: left as follow-up for the user.',
    decision: T11,
    later: true,
  },
];

export const TOAST_STORY: ComponentStory = {
  id: 'toast',
  status: 'migrated',
  summary:
    'Toasts moved from Sonner to the Base UI toast: the same top-right 356px look, drawn by AppToaster from the package parts, with calls unchanged through one adapter.',
  artifact: ARTIFACT,
  migration: {
    from: 'Sonner 1.7.4 in AppToaster (AppShell.tsx), themed through next-themes',
    wrapper: '@/utils/toast (Sonner’s call shape) and AppToaster (the dashboard’s look)',
    to: '@xyne/ui/components/toast',
    removed: [
      'sonner (package and dashboard)',
      'next-themes (package)',
      'packages/xyne-ui sonner/ component',
      'styles/sonner-overrides.css',
      'data-sonner-* dialog selectors',
    ],
    note: 'The ~1,900 call sites kept their calls; only the import path changed in 400 files. Commits b9c85e2e75 to 27fc8ea393.',
  },
  groups: groups.map(g => ({ ...g, stage: g.stage ?? 'center' })),
  decisions: [
    {
      title: 'T4: keep today’s look, or take the stock toast',
      state: 'ruled',
      picked: 'Keep today’s look',
      options: [
        {
          label: 'Keep today’s look',
          note: 'AppToaster composes the stock parts: top right, 356px, padding, icons, close position. Chosen.',
        },
        {
          label: 'Take the stock look',
          note: 'Bottom-right stack with rounded-2xl toasts. Not chosen.',
        },
      ],
    },
    {
      title: 'T5: stack, hover, swipe and timers',
      state: 'ruled',
      picked: 'Mirror Sonner, with shots as evidence',
      options: [
        {
          label: 'Mirror Sonner, with shots as evidence',
          note: 'Grows downward, 4s timers, three visible, swipe right or up. Three small differences accepted. Chosen.',
        },
        { label: 'Take Base UI’s defaults', note: 'Upward stack and 5s timers. Not chosen.' },
      ],
    },
    {
      title: 'T10: the action button colour',
      activeColor: true,
      state: 'ruled',
      picked: 'Coral primary',
      detail: 'An active colour: confirmed by the user on 23 Dec.',
      options: [
        { label: 'Coral primary', note: 'The package Button at size xs, as before. Chosen.' },
        { label: 'Neutral', note: 'Not chosen.' },
      ],
    },
    {
      title: 'T11: error announcements',
      state: 'ruled',
      picked: 'Stay polite',
      options: [
        { label: 'Stay polite', note: 'Same as Sonner. Chosen.' },
        { label: 'Assertive errors', note: 'Left for later.' },
      ],
    },
  ],
  behaviour: [
    {
      id: 'engine',
      title: 'Sonner replaced by the Base UI toast manager',
      before: 'Sonner 1.7.4 drew and timed the toasts.',
      now: 'A package toast manager draws them. One adapter (utils/toast.ts) keeps Sonner’s call shape, so the ~1,900 calls did not change.',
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
      now: 'Same as before. Assertive errors were considered and left for later.',
      why: 'T11: changing 1,183 error calls would be a behaviour change with no bug behind it.',
    },
    {
      id: 'unsupported',
      title: 'Sonner options no call uses are not supported',
      before:
        'Sonner accepted position, classNames, richColors and toast.promise as well as cancel.',
      now: 'The adapter supports cancel (the Meet “Stop” toast uses it) but not position, classNames, richColors or toast.promise.',
      why: 'No live call passes those four (T2).',
    },
  ],
  tokens: TOAST_TOKENS,
};
