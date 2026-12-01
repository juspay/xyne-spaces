import type { ReactElement } from 'react';
import { ClipboardCheck, MultipleCrossCancelDefault } from '@xyne/icons';

export const PLAN_BUILD_MESSAGE = 'Approved. Build it, following the plan.';

export function ComposerPlanReady({
  onBuild,
  onDismiss,
}: {
  onBuild: () => void;
  onDismiss: () => void;
}): ReactElement {
  return (
    <div
      className='flex min-w-0 items-center gap-2 py-1 ps-2.5 pe-1 text-sm'
      data-composer-plan-ready=''
      role='status'
    >
      <ClipboardCheck className='size-4 shrink-0 text-muted-foreground' aria-hidden />
      <span className='min-w-0 flex-1 truncate text-muted-foreground'>
        Plan ready. Approve it, or reply to change it
      </span>
      <button
        type='button'
        onClick={onBuild}
        className='flex h-7 shrink-0 items-center rounded-full bg-foreground px-3 text-xs font-medium text-background transition-[opacity,scale] duration-150 ease-out active:scale-[0.97] [@media(hover:hover)]:hover:opacity-90'
        title='Turn plan mode off and build the plan'
        data-track-category='XyneAI'
        data-track-name='APPROVE_PLAN'
      >
        Approve and build
      </button>
      <button
        type='button'
        onClick={onDismiss}
        aria-label='Keep planning'
        title='Keep planning'
        className='grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-background/75 [@media(hover:hover)]:hover:text-foreground'
        data-track-category='XyneAI'
        data-track-name='DISMISS_PLAN'
      >
        <MultipleCrossCancelDefault className='size-4' aria-hidden />
      </button>
    </div>
  );
}
