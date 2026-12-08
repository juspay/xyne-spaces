import { useEffect, useState, type ReactElement } from 'react';
import { CircleCheck, Loader2 } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox/Checkbox';
import { useDesktopHandoff } from '@/hooks/useDesktopHandoff';
import { cn } from '@/utils/classNames';
import type { HandoffCopyByPhase, HandoffStatusIconProps } from './OpenInDesktopApp.types';
import {
  getDesktopDeepLink,
  markDesktopHandoffAttempted,
  saveOpenInBrowserPreference,
} from './OpenInDesktopApp.utils';

const COPY: HandoffCopyByPhase = {
  opening: {
    title: 'Opening Xyne Spaces…',
    description: 'This should open in your desktop app.',
  },
  soft: {
    title: 'Xyne Spaces should be open',
    description: "Didn't open? Open it again, or continue in your browser.",
  },
  opened: {
    title: 'Opened in Xyne Spaces',
    description: "Don't see it? Reopen it, or continue in your browser.",
  },
};

function HandoffStatusIcon({ phase }: HandoffStatusIconProps): ReactElement {
  if (phase === 'opening') {
    return <Loader2 className='size-4 animate-spin text-foreground motion-reduce:animate-none' />;
  }
  return (
    <CircleCheck
      className={cn(
        'size-5 text-popover animate-in zoom-in-50 fade-in-0 duration-200',
        phase === 'opened' ? 'fill-green-600' : 'fill-muted-foreground',
      )}
    />
  );
}

export function OpenInDesktopApp(): ReactElement | null {
  const [deepLink] = useState(getDesktopDeepLink);
  const [open, setOpen] = useState(true);
  const [alwaysInBrowser, setAlwaysInBrowser] = useState(false);
  const { phase, openApp } = useDesktopHandoff(open ? deepLink : null);

  useEffect(() => {
    if (deepLink) markDesktopHandoffAttempted();
  }, [deepLink]);

  if (!deepLink) return null;

  const dismiss = (): void => setOpen(false);
  const toggleAlwaysInBrowser = (checked: boolean): void => {
    setAlwaysInBrowser(checked);
    saveOpenInBrowserPreference(checked);
  };

  const continueInBrowser = { label: 'Continue in browser', onClick: dismiss };
  const [primary, secondary] =
    phase === 'opened'
      ? [continueInBrowser, { label: 'Reopen in app', onClick: openApp }]
      : [{ label: 'Open Xyne Spaces', onClick: openApp }, continueInBrowser];
  const { title, description } = COPY[phase];

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onPointerDownOutside={event => event.preventDefault()}
      title={title}
      description={description}
      zIndexClassName='z-10000'
      mobileVariant='dialog'
      testId='open-in-desktop-app'
      className='w-[calc(100%-2rem)] max-w-[380px] rounded-2xl border px-6 pt-8 pb-5 text-center data-[state=open]:animate-none'
    >
      <div className='relative mx-auto mb-5 flex size-14 items-center justify-center rounded-[14px] border bg-white'>
        <img src='/images/xyne_logo.png' alt='' className='size-[46px]' />
        <span
          aria-hidden='true'
          className='absolute -right-1.5 -bottom-1.5 flex size-6 items-center justify-center rounded-full bg-popover'
        >
          <HandoffStatusIcon phase={phase} />
        </span>
      </div>

      <h2 className='mb-1.5 text-[17px] leading-6 font-semibold tracking-tight text-balance text-foreground'>
        {title}
      </h2>
      <p aria-live='polite' className='mb-6 text-sm text-pretty text-muted-foreground'>
        {description}
      </p>

      <div className='flex flex-col gap-2'>
        <Button size='lg' className='w-full' onClick={primary.onClick}>
          {primary.label}
        </Button>
        <Button size='lg' variant='outline' className='w-full' onClick={secondary.onClick}>
          {secondary.label}
        </Button>
      </div>

      <div className='mt-4 flex justify-center text-muted-foreground'>
        <Checkbox
          size='sm'
          checked={alwaysInBrowser}
          onChange={toggleAlwaysInBrowser}
          label='Always continue in browser'
        />
      </div>
    </Dialog>
  );
}
