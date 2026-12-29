import { useEffect, useRef, useSyncExternalStore, type MouseEvent, type ReactElement } from 'react';
import { Button } from '../../ui/Button/Button';
import {
  answerPageAction,
  pageActionRequests,
  subscribeToPageActionRequests,
} from './pageActionGrants';

/** How long a question is on screen before it can be answered. */
const READ_MS = 500;

/** Asks the person before an agent acts on a page in their browser (pageActionGrants.ts). */
export function PageActionApproval(): ReactElement | null {
  const [request] = useSyncExternalStore(subscribeToPageActionRequests, pageActionRequests);
  const askedAt = useRef(0);
  useEffect(() => {
    askedAt.current = performance.now();
  }, [request?.key]);
  if (!request) return null;
  const { key, site } = request;
  // A question that just appeared, or took the last one's place, takes no click meant for something else.
  const answer = (event: MouseEvent, allow: boolean): void => {
    if (event.detail > 1 || performance.now() - askedAt.current < READ_MS) return;
    answerPageAction(key, allow);
  };

  return (
    // data-person-only: the agent's app tools can't see or use it (appControlTools.ts).
    <div
      data-person-only
      role='alertdialog'
      aria-labelledby='page-action-title'
      aria-describedby='page-action-text'
      // Answering is not a click outside an open dialog.
      onPointerDown={event => event.stopPropagation()}
      onFocus={event => event.stopPropagation()}
      className='pointer-events-auto fixed bottom-4 right-4 z-100 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-background p-4 text-sm text-foreground shadow-lg'
    >
      <p id='page-action-title' className='font-medium'>
        Let the agent click and type on this site?
      </p>
      <p id='page-action-text' className='mt-1 break-all text-muted-foreground'>
        {site}. It acts as you there, until it finishes this answer.
      </p>
      <div className='mt-3 flex justify-end gap-2'>
        <Button
          variant='ghost'
          size='default'
          onClick={event => answer(event, false)}
          data-track-category='AskAI'
          data-track-name='page-action-decline'
        >
          Don&apos;t allow
        </Button>
        <Button
          size='default'
          onClick={event => answer(event, true)}
          data-track-category='AskAI'
          data-track-name='page-action-allow'
        >
          Allow
        </Button>
      </div>
    </div>
  );
}
