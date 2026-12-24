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
 * Dialog story. Before is the old ui/Dialog (Radix) drawn from its classes; now is the dashboard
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

const O6: DecisionRef = {
  id: 'O6',
  note: 'The package Dialog stays as shadcn generates it; the dashboard wrapper keeps today’s look through className.',
  state: 'ruled',
};

const group = (
  kind: Kind,
  name: string,
  sites: number,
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

export const DIALOG_STORY: ComponentStory = {
  id: 'dialog',
  status: 'migrated',
  summary:
    'Every centred dialog now sits on the Base UI Dialog: same size and scrim, a ring instead of a shadow, and new keyboard and focus handling in the wrapper.',
  artifact: ARTIFACT,
  groups: [
    group(
      'confirm',
      'Confirmation',
      94,
      ['ConfirmDialog', 'useConfirmDialog'],
      "<Dialog> + role='alertdialog' (ConfirmDialog in the dashboard)",
    ),
    group(
      'form',
      'Form',
      110,
      ['create, rename, share, settings dialogs'],
      '<Dialog> with the wrapper’s classes',
    ),
    group(
      'picker',
      'Picker',
      45,
      ['choose a channel, project, person, icon'],
      '<Dialog> with the wrapper’s classes',
    ),
    group(
      'viewer',
      'Viewer',
      49,
      ['file previews, transcripts, diagrams'],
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
      why: 'Unchanged behaviour, new parts.',
    },
  ],
  decisions: DECISIONS,
  tokens: DIALOG_TOKENS,
};
