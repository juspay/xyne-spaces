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
 * Drawer story. Before is the old vaul bottom sheet and the hand-built side sheets; now is the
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
    sites: 9,
    where: ['MobileReactionDrawer', 'profile menu', 'Xyne AI sheets'],
    before: <TodaySheet look='bottom' />,
    now: <NowBottom phone={false} />,
    kind: 'logic',
    what: 'Nothing visible: 20px top corners, background fill, 100×8 handle and the blurred scrim are all kept. The sheet now closes by swiping down.',
    why: 'The wrapper keeps today’s look through className while the package Drawer stays stock (O6); vaul was dropped for the Base UI Drawer (O4).',
    decision: O6,
    mapping: '<Drawer> from the bottom; wrapper sets bg-background, rounded-t-[20px], border-t-0',
    stage: 'wide',
  },
  {
    id: 'phone',
    name: 'Dialog on a phone (390px)',
    category: 'Sheets',
    sites: 'many',
    where: ['every ui/Dialog without mobileVariant="dialog" under 600px'],
    before: <TodaySheet look='phone' />,
    now: <NowBottom phone />,
    kind: 'logic',
    what: 'Nothing visible: the same bottom sheet. Behaviour moved to Base UI (swipe down, Escape guards).',
    why: 'The Dialog wrapper renders the Drawer wrapper under 600px, so it follows the bottom sheet (O6).',
    decision: O6,
    mapping: 'Dialog wrapper renders ui/Drawer when window.innerWidth < 600',
    stage: 'wide',
  },
  {
    id: 'side',
    name: 'Side sheet',
    category: 'Sheets',
    sites: 7,
    where: ['Claw metrics drill-down', 'AI-admin environment panel', 'SDLC artifact reader'],
    before: <TodaySheet look='side' />,
    now: <NowSide />,
    kind: 'look',
    what: 'The panel takes the package fill (popover), 12px left corners and a left edge line instead of the plain background and a shadow. Position and width are unchanged.',
    why: 'Side sheets were built five different ways; one SideSheet on the package Drawer replaces them (O3). The wrapper does not restyle it, so the stock look shows. No ruling on the fill itself was recorded.',
    decision: O3,
    mapping: "<SideSheet> = <Drawer swipeDirection='right'> with a width prop",
    stage: 'wide',
  },
];

export const DRAWER_STORY: ComponentStory = {
  id: 'drawer',
  status: 'migrated',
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
