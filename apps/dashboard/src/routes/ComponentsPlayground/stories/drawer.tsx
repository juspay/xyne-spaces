import type { ReactElement } from 'react';
import {
  DECISIONS,
  DRAWER_TOKENS,
  SheetBody,
  TodaySheet,
  Viewport,
} from '../playgrounds/DrawerPlayground';
import type { ComponentStory, DecisionRef, StoryGroup } from './types';

/**
 * Drawer story, up to date with 3df96ae672. Before is the old vaul bottom sheet and the hand-built side sheets; now is the
 * dashboard's ui/Drawer (phone bottom sheet) and ui/SideSheet over the Base UI @xyne/ui Drawer.
 * Sheets are drawn inline in a viewport stand-in with the scrim inside.
 */

const ARTIFACT = 'https://claude.ai/artifact/WxiPPPwBXd2MXjTGmp62Nh';

/** ui/Drawer today: the package popup with the wrapper's background, 20px corners and handle. */
const NowBottom = ({ phone }: { phone: boolean }): ReactElement => (
  <Viewport scrim='bg-black/50 backdrop-blur-xs' width={phone ? 'max-w-[390px]' : undefined}>
    <div className='absolute inset-x-0 bottom-0 flex max-h-[96%] flex-col rounded-t-[20px] border-t-0 bg-background text-[1rem] leading-normal text-foreground'>
      <div className='mx-auto mt-4 h-2 w-[100px] shrink-0 rounded-full bg-muted-foreground/30' />
      <SheetBody stock={false} />
    </div>
  </Viewport>
);

/** ui/SideSheet today: the package popup as generated; the site sets the width. */
const NowSide = (): ReactElement => (
  <Viewport scrim='bg-black/50 backdrop-blur-xs'>
    <div className='absolute inset-y-0 right-0 flex w-3/5 flex-col rounded-l-xl border-l bg-popover text-sm text-popover-foreground'>
      <SheetBody stock={false} />
    </div>
  </Viewport>
);

const O3: DecisionRef = {
  id: 'O3',
  note: 'No separate Sheet component: the modal side sheets use the Drawer with a right swipe direction.',
  state: 'ruled',
};
const O4: DecisionRef = {
  id: 'O4',
  note: 'The Drawer comes from Base UI, not vaul; vaul was dropped.',
  state: 'ruled',
};
const O6: DecisionRef = {
  id: 'O6',
  note: 'The package Drawer stays as generated; the dashboard wrapper keeps today’s look.',
  state: 'ruled',
};

const groups: StoryGroup[] = [
  {
    id: 'bottom',
    name: 'Bottom sheet',
    category: 'Sheets',
    sites: '11 direct ui/Drawer sites in 10 files',
    where: [
      'ui/MessageBubble/MobileReactionDrawer.tsx:187',
      'ui/MobileProfileMenu/MobileProfileMenu.tsx:81',
      'Chat/AddReactionDrawerMobile/AddReactionDrawerMobile.tsx:71',
      'knowledgeBaseV2/components/CollectionStatusDrawer.tsx:127',
    ],
    before: <TodaySheet look='bottom' />,
    now: <NowBottom phone={false} />,
    kind: 'logic',
    what: 'Nearly the same: 20px top corners, background fill, 100×8 handle and the black/50 blurred scrim are kept. The sheet now closes by swiping down, and sheets sit about 20px taller than the vaul ones on a phone.',
    why: 'The wrapper keeps today’s look through className while the package Drawer stays stock (O6); vaul was dropped for the Base UI Drawer (O4, 30703620bf). ov10 asked for a check on a phone before merge.',
    decision: {
      id: 'ov10',
      note: 'Phone sheets replace vaul; check on a phone before merge (ruled 23 Dec, 30703620bf).',
      state: 'ruled',
    },
    mapping: '<Drawer> from the bottom; wrapper sets bg-background, rounded-t-[20px], border-t-0',
    stage: 'wide',
  },
  {
    id: 'phone',
    name: 'Dialog on a phone (390px)',
    category: 'Sheets',
    sites: '246 of 258 Dialog tags (12 keep the window with mobileVariant=dialog)',
    where: [
      'components/ui/Dialog/Dialog.tsx (the wrapper switches under 600px)',
      'Day tickets and Voice signature modals (ov1)',
    ],
    before: <TodaySheet look='phone' />,
    now: <NowBottom phone />,
    kind: 'logic',
    what: 'The same bottom sheet as before for the dialogs that already switched. Day tickets and Voice signature are new on phones (ov1, accepted): they now open as bottom sheets with a grab handle.',
    why: 'The Dialog wrapper renders the Drawer wrapper under 600px, so it follows the bottom sheet (O6).',
    decision: O6,
    mapping: 'Dialog wrapper renders ui/Drawer when window.innerWidth < 600',
    stage: 'wide',
  },
  {
    id: 'side',
    name: 'Side sheet',
    category: 'Sheets',
    sites: '7 SideSheet tags in 6 files',
    where: [
      'ClawAgents/metrics/MetricsDrillDrawer.tsx:47',
      'Chat/TranscriptCitationModal/TranscriptCitationModal.tsx:124',
      'xyne-desk/DeskSettings/DeskSettings.tsx:137',
      'xyne-desk/DeskInsights/DeskInsightsPanel.tsx:53',
      'AIScreen/environments/EnvironmentsView.tsx:698',
      'SdlcScreen/SdlcScreen.tsx:5330',
    ],
    before: <TodaySheet look='side' />,
    now: <NowSide />,
    kind: 'look',
    what: 'The panel takes the package fill (popover), 12px left corners and a left edge line instead of the plain background and a shadow. Position and width are unchanged. The transcript panel and the two Desk panels now slide in on every open and share the backdrop (the transcript panel had a black/25 one).',
    why: 'Side sheets were built five different ways; one SideSheet on the package Drawer replaces them (O3). ov4 moved the transcript panel and ov5 (pick B) the Desk panels onto it (926834d03e). The wrapper does not restyle it, so the stock look shows.',
    decision: {
      id: 'ov5',
      note: 'Desk panels move onto SideSheet, which slides in on every open (ruled 23 Dec, 926834d03e).',
      state: 'ruled',
    },
    mapping: "<SideSheet> = <Drawer swipeDirection='right'> with a width prop",
    stage: 'wide',
  },
];

export const DRAWER_STORY: ComponentStory = {
  id: 'drawer',
  status: 'migrated',
  migration: {
    from: 'vaul bottom sheets and hand-built side panels',
    wrapper:
      '@/components/ui/Drawer and ui/SideSheet (logic only: analytics on the backdrop, keyboard claim, Escape guards, phone back button)',
    to: '@xyne/ui/components/drawer',
    removed: ['vaul', 'hand-built side-panel backdrops'],
    note: 'Dialogs and side sheets under 600px render the same bottom sheet.',
  },
  summary:
    'Phone bottom sheets and modal side sheets sit on the Base UI Drawer (vaul dropped): bottom sheets look the same, side sheets take the package look.',
  artifact: ARTIFACT,
  groups,
  behaviour: [
    {
      id: 'swipe',
      title: 'Swipe to close',
      before:
        'vaul closed the bottom sheet by drag; the hand-built side sheets had no shared swipe.',
      now: 'Base UI closes any sheet by touch swipe in its direction. A mouse drag does not move it.',
      why: 'O4: Base UI ships swipe-to-dismiss, so vaul could go.',
      decision: O4,
    },
    {
      id: 'scroll-lock',
      title: 'Page scroll locks while a side sheet is open',
      before: 'Hand-built side panels left the page scrollable.',
      now: 'A modal sheet locks page scroll, traps Tab and closes on Escape even when focus is on the page.',
      why: 'Comes with the Base UI modal Drawer (O3).',
      decision: O3,
    },
    {
      id: 'escape-layers',
      title: 'Escape and outside press respect popups',
      before: 'Radix popups and tooltips closed first.',
      now: 'The wrapper cancels the sheet’s dismiss when a tooltip or popup is open on top, so only that closes.',
      why: 'Base UI’s Escape would close both layers at once.',
    },
    {
      id: 'slide-every-open',
      title: 'Side sheets slide in on every open',
      before: 'A panel mounted already open appeared in place, with no slide.',
      now: 'SideSheet renders closed for one frame and then opens, so the slide plays each time. Desk panels keep keyboard shortcuts quiet with claimKeyboard and turn into a bottom sheet on phones with mobileVariant=drawer.',
      why: 'ov5 pick B (926834d03e).',
      decision: { id: 'ov5', note: 'Desk panels on SideSheet (ruled 23 Dec).', state: 'ruled' },
    },
    {
      id: 'native-back',
      title: 'Phone shell back button',
      before: 'vaul’s own handling.',
      now: 'useNativeDrawerBridge closes the sheet on the React Native shell’s back button.',
      why: 'Keeps the app’s back behaviour after vaul was dropped.',
    },
    {
      id: 'backdrop-tracking',
      title: 'Backdrop taps are still tracked',
      before: 'The tracking attribute sat on the vaul overlay.',
      now: 'overlayProps puts data-track-* on the Base UI backdrop (the reader still sends ArtifactReaderDismissed).',
      why: 'Analytics unchanged.',
    },
  ],
  decisions: DECISIONS,
  tokens: DRAWER_TOKENS,
};
