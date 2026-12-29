import type { ReactElement } from 'react';
import { Button } from '@xyne/ui/components/button';
import { cn } from '@/utils/classNames';
import {
  ACTIONS,
  Body,
  COPY,
  DECISIONS,
  DIALOG_TOKENS,
  Frame,
  TodayFrame,
  type Kind,
} from '../playgrounds/DialogPlayground';
import type { ComponentStory, DecisionRef, Knob, KnobValues, StoryGroup } from './types';

/**
 * Dialog story, up to date with 3df96ae672. Before is the old ui/Dialog (Radix) drawn from its classes; now is the dashboard
 * wrapper over the @xyne/ui Dialog: the package popup with `p-0 text-[1rem]` so the sites keep drawing
 * their own padding, and no close X (showCloseButton={false}). Both are drawn inline in a frame.
 */

const ARTIFACT = 'https://claude.ai/artifact/WxiPPPwBXd2MXjTGmp62Nh';

const CLOSE_KNOB: Knob = {
  id: 'close',
  label: 'Close X',
  options: ['hidden', 'shown'],
  default: 'hidden',
};

/** The dashboard Dialog as it draws now: the package popup, sites own the padding inside. */
const NowFrame = ({ kind, closeShown }: { kind: Kind; closeShown: boolean }): ReactElement => {
  const [title, description] = COPY[kind];
  const [cancel, action] = ACTIONS[kind];
  return (
    <Frame scrim='bg-black/50 backdrop-blur-xs'>
      <div
        className={cn(
          'relative block w-full max-w-md rounded-lg bg-popover p-0 text-[1rem] leading-normal text-popover-foreground ring-1 ring-foreground/10',
        )}
      >
        <div className='p-6'>
          <h2 className='mb-2 text-[18px] font-semibold text-foreground'>{title}</h2>
          <p className='mb-6 text-[14px] leading-6 text-muted-foreground'>{description}</p>
          {kind !== 'confirm' && (
            <div className='mb-6'>
              <Body kind={kind} />
            </div>
          )}
          <div className='flex justify-end gap-3'>
            <Button variant='secondary'>{cancel}</Button>
            <Button variant={kind === 'confirm' ? 'destructive' : 'default'}>{action}</Button>
          </div>
        </div>
        {closeShown && (
          <span className='absolute top-2 right-2 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground'>
            ×
          </span>
        )}
      </div>
    </Frame>
  );
};

/** A viewer-style frame: a nearly full-screen box inside the stand-in page. */
const ViewerBox = ({ scrim, shell }: { scrim: string; shell: string }): ReactElement => (
  <Frame scrim={scrim}>
    <div className={cn('flex h-40 w-full max-w-2xl items-center justify-center text-sm', shell)}>
      File, gallery, widget, agent or PR viewer
    </div>
  </Frame>
);

/** The flow popup card: a bordered card on a transparent shell. */
const FlowCard = ({ scrim }: { scrim: string }): ReactElement => (
  <Frame scrim={scrim}>
    <div className='w-full max-w-sm overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl'>
      <div className='border-b border-border p-3 text-xs font-semibold uppercase'>PR popup</div>
      <div className='p-4 text-sm'>UI-101 Move the label chips onto the package Badge</div>
      <div className='bg-muted/50 p-3'>
        <Button variant='outline' size='sm'>
          View Details
        </Button>
      </div>
    </div>
  </Frame>
);

/** The browser's own box, drawn to stand for it: the OS draws the real one, so this is an illustration. */
const NativeBox = (): ReactElement => (
  <div className='flex w-full flex-col items-center gap-2'>
    <div className='w-full max-w-sm rounded-xl bg-white p-4 text-[13px] text-neutral-900 shadow-xl ring-1 ring-black/10'>
      <div className='mb-2 text-[15px] font-semibold'>localhost:5199 says</div>
      <div className='mb-4'>Delete this memory permanently? Recall history is kept.</div>
      <div className='flex justify-end gap-2'>
        <span className='rounded-full border border-neutral-400 px-4 py-1.5 text-blue-700'>
          Cancel
        </span>
        <span className='rounded-full bg-blue-700 px-5 py-1.5 text-white'>OK</span>
      </div>
    </div>
    <p className='text-[11px] text-muted-foreground'>
      Drawn to stand for the browser box: the OS draws the real one, so it cannot be captured here.
    </p>
  </div>
);

const O6: DecisionRef = {
  id: 'O6',
  note: 'The package Dialog stays as shadcn generates it; the dashboard wrapper keeps today’s look through className.',
  state: 'ruled',
};

const ruled = (id: string, note: string): DecisionRef => ({ id, note, state: 'ruled' });

const group = (
  kind: Kind,
  name: string,
  sites: number | string,
  where: string[],
  mapping: string,
): StoryGroup => ({
  id: kind,
  name,
  category: 'Content looks',
  sites,
  where,
  before: <TodayFrame kind={kind} />,
  now: (k: KnobValues) => <NowFrame kind={kind} closeShown={k['close'] === 'shown'} />,
  kind: 'look',
  what: 'The panel edge changes from a drop shadow to a thin ring. Corners (8px), width (448px) and the blurred black scrim are the same, and the site still draws its own padding and buttons.',
  why: 'The package popup is stock, with p-0 added by the wrapper so sites keep their own padding (O6, O7). The ring comes with the stock popup; no ruling asked for the shadow back.',
  decision: O6,
  mapping,
  knobs: [CLOSE_KNOB],
  stage: 'wide',
});

const extraGroups: StoryGroup[] = [
  {
    id: 'fullscreen-viewers',
    name: 'Full-screen viewers',
    category: 'Viewers and popups',
    sites: '5 (4 PreviewSplitDialog + the gallery Dialog in FileViewerModal)',
    where: [
      'FileViewer/FileViewerModal.tsx:888',
      'FileViewer/FileViewerModal.tsx:1754',
      'flowUI/nodes/PrPreview.tsx:167',
      'flowUI/nodes/WidgetPreview.tsx:106',
      'flowUI/nodes/agent/AgentPreview.tsx:244',
    ],
    before: (
      <ViewerBox scrim='bg-black/80 backdrop-blur-md' shell='rounded-2xl bg-black text-white' />
    ),
    now: <ViewerBox scrim='bg-black/50 backdrop-blur-xs' shell='rounded-2xl bg-black text-white' />,
    kind: 'look',
    what: 'The backdrop was black/80 with a heavy blur on the viewer box itself; it is now the one shared backdrop (black/50, small blur). The box keeps its 95vw by 95vh size, its find bar and its resize guard.',
    why: 'ov6: the viewers moved onto ui/Dialog (51b5ab4166) so they share the backdrop, Escape and focus rules; ov8 chose one dimmed backdrop.',
    decision: ruled('ov6', 'Viewers move onto ui/Dialog (ruled 23 Dec, 51b5ab4166).'),
    mapping: "<PreviewSplitDialog> over <Dialog mobileVariant='dialog' backdropClassName=…>",
    stage: 'wide',
  },
  {
    id: 'flow-popup',
    name: 'Flow action popup',
    category: 'Viewers and popups',
    sites: 1,
    where: ['flowUI/FlowScreenManager.tsx:170'],
    before: <FlowCard scrim='bg-black/40 backdrop-blur-[2px]' />,
    now: <FlowCard scrim='bg-black/50 backdrop-blur-xs' />,
    kind: 'look',
    what: 'The card is the same. The backdrop goes from black/40 with a 2px blur to the shared black/50 with the small blur, and the popup now fades and zooms in like every dialog.',
    why: 'ov6 pick B: a viewer opened from the popup closed the popup too, because Radix and Base UI do not see each other. On one library, Escape closes the viewer only and Tab stays inside (34f4422d22).',
    decision: ruled('ov6', 'Move the flow popup onto ui/Dialog (ruled 23 Dec, 34f4422d22).'),
    mapping:
      "<Dialog mobileVariant='dialog' className='block w-full max-w-sm gap-0 rounded-none bg-transparent p-0 shadow-none ring-0'>",
    stage: 'wide',
  },
  {
    id: 'native-confirms',
    name: 'Browser confirm boxes',
    category: 'Browser boxes',
    sites: '8 delete and purge confirms (plus 2 that were always native)',
    where: [
      'XyneAISidebar/components/ConversationHistory.tsx:278',
      'XyneAISidebar/components/SettingsModal.tsx:157',
      'XyneAISidebar/components/SettingsModal.tsx:284',
      'knowledgeBaseV2/KnowledgeBaseV2Screen.tsx:790',
      'knowledgeBaseV2/KnowledgeBaseV2Screen.tsx:807',
      'agents/detail/knowledge/MemoryManageDialog.tsx:277',
      'WorkspaceManagementScreen/RepositoryCredentialsTab.tsx:166',
      'WhatsAppBulkMigrationScreen/WhatsAppBulkMigrationScreen.tsx:493',
      'JiraMigrationScreen/WhatsAppMigrationPanel.tsx:316 (not rendered anywhere)',
      'Call/ParticipantsSidebar/ParticipantsSidebar.tsx:603',
    ],
    before: <NativeBox />,
    now: <NativeBox />,
    kind: 'none',
    what: 'Nothing against main: these confirms use the browser’s own window.confirm again, with the same text and logic. They had been moved to the in-app dialog in 314b66f153 and went back in 3df96ae672.',
    why: 'ov9 pick B, ruled 27 Dec: keep the browser’s own boxes. useWalkthrough’s skip confirm and the editor’s link prompt were never moved. The 76 helper sites keep the in-app confirm.',
    decision: ruled(
      'ov9',
      'Keep the browser’s own boxes for these confirms (ruled 27 Dec, 3df96ae672).',
    ),
    mapping: 'window.confirm(text)',
    stage: 'wide',
  },
  {
    id: 'radix-removed',
    name: 'Radix dialogs removed',
    category: 'Moved',
    sites: 6,
    where: [
      'IncomingCallCard (modal={false} when floating, no backdrop; fade + zoom entry)',
      'ChannelCommandMenu (Cmd+K: placement top, no backdrop)',
      'AttachmentCitationPreview (non-modal, light dim)',
      'TabSwitcher (placement top)',
      'AutomationBuilderScreen (plain <aside>, Escape through the shortcuts layer)',
      'SdlcHubSwitcher (placement top)',
    ],
    before: <p className='text-sm text-muted-foreground'>Radix dialog, as on main.</p>,
    now: (
      <p className='text-sm text-muted-foreground'>
        Now ui/Dialog with size, dismissible, modal, backdrop, placement and container props.
        @radix-ui/react-dialog has no import left in the dashboard.
      </p>
    ),
    kind: 'none',
    what: 'The six raw Radix dialogs moved; the call card is 384px wide (was 400) and fades and zooms in.',
    why: 'ovp1–ovp9 all took option A (28 Dec).',
    stage: 'wide',
  },
  {
    id: 'size-left-viewport',
    name: 'Sizes left for later: viewport-wide',
    category: 'Left for later',
    sites: 9,
    where: [
      'ReactArtifactDialog, RelatedContextDialog, DatabaseVisualizerDialog, DynamicDashboardPanel (max-w-none)',
      'D2Block, MermaidBlock (95vw x 95vh), CallSummaryConfig (85vw), AddAgentModal (90vw)',
      'TemplateAttachmentsField (1440px)',
      'DigitalTwinModal, FileViewerModal, CreateAppDialog, CreateTicketModal, IconPicker: className is not a plain string',
    ],
    before: (
      <p className='text-sm text-muted-foreground'>Sized to the screen by their own classes.</p>
    ),
    now: <p className='text-sm text-muted-foreground'>Unchanged: `full` would change them.</p>,
    kind: 'none',
    later: true,
    what: 'These size to the viewport, not to a ladder step, so they keep their own classes in this PR.',
    why: 'Ruled 28 Dec: leave viewport-wide and non-string className sites as they are.',
    stage: 'wide',
  },
  {
    id: 'size-left-responsive',
    name: 'Sizes left for later: responsive',
    category: 'Left for later',
    sites: 26,
    where: ['26 classNames with sm:max-w-*, md:max-w-* or lg:max-w-* (git grep "sm:max-w-")'],
    before: <p className='text-sm text-muted-foreground'>Hand-written responsive widths.</p>,
    now: <p className='text-sm text-muted-foreground'>Unchanged.</p>,
    kind: 'none',
    later: true,
    what: 'Responsive max-width classes stay for now.',
    why: 'Ruled 28 Dec: leave them; they move to a step in a later pass.',
    stage: 'wide',
  },
];

export const DIALOG_STORY: ComponentStory = {
  id: 'dialog',
  status: 'migrating',
  migration: {
    from: 'Radix Dialog (@radix-ui/react-dialog) in ui/Dialog, the viewers, the flow popup and hand-built backdrops',
    wrapper:
      '@/components/ui/Dialog, ui/PreviewSplitDialog and useConfirmDialog (logic only: analytics on the backdrop, keyboard scope, nesting guard for Radix popups, phone switch to ui/Drawer)',
    to: '@xyne/ui/components/dialog',
    removed: ['hand-built viewer backdrops (black/80)', 'the flow popup’s own Radix overlay'],
    note: 'Six raw Radix dialogs are still in use, so @radix-ui/react-dialog stays until they move.',
  },
  summary:
    'Centred dialogs, the full-screen viewers and the flow popup sit on the Base UI Dialog with one shared backdrop. The 8 delete and purge confirms use the browser’s box again (ov9). Six raw Radix dialogs are left: IncomingCallCard, ChannelCommandMenu, AttachmentCitationPreview, TabSwitcher, AutomationBuilderScreen, SdlcHubSwitcher.',
  artifact: ARTIFACT,
  groups: [
    ...extraGroups,
    group(
      'confirm',
      'Confirmation',
      '76 (23 useConfirmDialog callers, 53 ConfirmDialog uses)',
      ['hooks/useConfirmDialog.tsx:22', 'ClawAgents/ConfirmDialog.tsx:26'],
      "<Dialog> + role='alertdialog' (ConfirmDialog in the dashboard)",
    ),
    group(
      'form',
      'Form',
      'part of 258 Dialog tags',
      ['create, rename, share, settings dialogs'],
      '<Dialog> with the wrapper’s classes',
    ),
    group(
      'picker',
      'Picker',
      'part of 258 Dialog tags',
      ['choose a channel, project, person, icon'],
      '<Dialog> with the wrapper’s classes',
    ),
    group(
      'viewer',
      'Viewer',
      'part of 258 Dialog tags',
      ['file previews, transcripts, diagrams (the full-screen ones are the next group)'],
      '<Dialog> with a wide className (max-w-6xl, 90vw)',
    ),
  ],
  behaviour: [
    {
      id: 'escape-layers',
      title: 'Escape closes the top layer only',
      before: 'Radix closed a dialog only when it was the top layer.',
      now: 'Base UI closes the dialog and a tooltip on the same Escape, so the wrapper steps aside when a tooltip, popover, select or menu is open on top, and Escape closes just that one.',
      why: 'Measured during the migration; the wrapper keeps the Radix behaviour.',
    },
    {
      id: 'outside-press',
      title: 'Clicks on toasts and Radix popups do not dismiss',
      before:
        'Radix popups were part of the dialog’s layer tree, so a click in them was never an outside click.',
      now: 'A click inside a Radix popup, select, menu, toast or an element marked data-above-dialogs is cancelled before it can dismiss; the toast guard reads the new data-slot attributes.',
      why: 'Those popups portal to the body, which Base UI reads as outside the dialog.',
    },
    {
      id: 'focus',
      title: 'Focus stays inside when the focused element is removed',
      before: 'Radix’s focus scope took focus back to the dialog.',
      now: 'The wrapper watches the popup and puts focus on it when focus falls to the page body.',
      why: 'Base UI does not do this; without it the next Tab leaves the dialog.',
    },
    {
      id: 'handlers',
      title: 'Radix-style dismiss handlers still work',
      before:
        'onEscapeKeyDown, onPointerDownOutside, onInteractOutside and onOpenAutoFocus came from Radix.',
      now: 'The wrapper turns Base UI’s dismiss into a cancelable event, so preventDefault() still keeps the dialog open; onOpenAutoFocus and focusRef become initialFocus.',
      why: 'Keeps the roughly 250 call sites unchanged.',
    },
    {
      id: 'backdrop-tracking',
      title: 'Backdrop clicks are still tracked',
      before: 'The tracking attributes sat on the Radix overlay.',
      now: 'overlayProps puts the same data-track-* attributes on the Base UI backdrop.',
      why: 'Analytics for a click outside the dialog stay as they were.',
    },
    {
      id: 'phone',
      title: 'Under 600px a dialog still becomes a bottom drawer',
      before:
        'ui/Dialog swapped to the Radix-era drawer on phones unless mobileVariant was dialog.',
      now: 'Same swap, now to the Base UI drawer; see the Drawer page.',
      why: 'Unchanged behaviour, new parts. 12 Dialog sites keep the centred window with mobileVariant=dialog; about 246 of 258 switch.',
    },
    {
      id: 'viewer-over-popup',
      title: 'A viewer opened from a popup closes on its own Escape',
      before:
        'The flow popup was raw Radix and the viewer Base UI: one Escape closed both, Tab left the popup and focus was lost on close.',
      now: 'Both sit on Base UI. First Escape closes the viewer only, Tab stays in the viewer, the second Escape closes the popup.',
      why: 'ov6, measured at 390px and desktop. Everything that can stack on another overlay must be on one library.',
      decision: ruled('ov6', 'Flow popup onto ui/Dialog (34f4422d22).'),
    },
    {
      id: 'native-confirm',
      title: 'Delete and purge confirms are the browser’s own box',
      before:
        'Main used window.confirm; batch 2 (314b66f153) moved 8 of them to the in-app dialog.',
      now: 'The 8 are back on window.confirm (3df96ae672): the box blocks the page, cannot be styled and Escape cancels it.',
      why: 'ov9 pick B, ruled 27 Dec.',
      decision: ruled('ov9', 'Keep the browser’s own boxes (ruled 27 Dec).'),
    },
    {
      id: 'shared-backdrop',
      title: 'One shared backdrop',
      before:
        'Dialogs used black/50 with a blur; viewers used black/80 and the flow popup black/40 with 2px blur; the side panels had their own.',
      now: 'Every Dialog, viewer, sheet and popup uses the package backdrop: black/50 with the small blur, fading in and out.',
      why: 'ov8 pick A. backdropClassName lets a raised popup put it on the same layer.',
      decision: ruled('ov8', 'One shared dimmed backdrop (ruled 23 Dec, 01d80d2a15).'),
    },
  ],
  decisions: DECISIONS,
  tokens: DIALOG_TOKENS,
};
