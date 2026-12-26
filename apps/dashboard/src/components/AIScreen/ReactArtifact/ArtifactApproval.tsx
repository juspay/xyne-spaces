/**
 * The chat's own step for approving this browser for Claw, over the foot of a running app: when
 * the app's agent run couldn't be signed here, or its answer opened, the card a failed chat turn
 * shows, which starts the run again or opens the answer once approved. An answer that couldn't be
 * loaded can be tried again.
 *
 * It is the host's, not the app's: the app gets no part of the approval. Its state is its own, so
 * showing it never re-renders the sandbox (as ArtifactErrorOverlay).
 */

import { useEffect, useState, type MutableRefObject, type ReactElement } from 'react';
import { X } from 'lucide-react';
import { getAskAIErrorInfo } from '../../../utils/askAIErrorMapping';
import { TurnErrorCard } from '../../Chat/XyneAISidebar/components/TurnErrorCard';
import { SealedNote } from '../../ClawDeviceApproval/ClawDeviceApproval';
import { THIS } from '../../ClawDeviceApproval/ClawDeviceApproval.utils';
import { Button } from '../../ui/Button';
import type { ArtifactApprovalNeed } from './useArtifactAgentBridge';

export const ArtifactApproval = ({
  approvalRef,
}: {
  /** Set while mounted: the agent bridge says what is needed, or null when nothing is any more. */
  approvalRef: MutableRefObject<((need: ArtifactApprovalNeed | null) => void) | null>;
}): ReactElement | null => {
  const [need, setNeed] = useState<ArtifactApprovalNeed | null>(null);

  useEffect(() => {
    approvalRef.current = setNeed;
    return (): void => {
      approvalRef.current = null;
    };
  }, [approvalRef]);

  if (!need) return null;
  const { kind, round, go, dismiss } = need;
  const info = getAskAIErrorInfo('approval-required');
  return (
    <div className='absolute inset-x-0 bottom-0 z-30 flex max-h-full items-start gap-1 overflow-y-auto border-t border-border bg-background p-3'>
      <div className='min-w-0 flex-1'>
        {/* One card for both, so an approval under way goes on when what waits for it changes. */}
        {kind === 'send' || kind === 'unapproved' ? (
          <TurnErrorCard
            key={round}
            errorInfo={
              kind === 'send'
                ? info
                : { ...info, message: `Approve this ${THIS} to see the agent's answer.` }
            }
            onApproveAndResend={go}
            {...(kind === 'send' ? {} : { approveLabel: `Approve this ${THIS}` })}
          />
        ) : kind === 'unavailable' ? (
          <div className='flex flex-wrap items-center gap-3 text-xs text-muted-foreground'>
            The agent&apos;s answer couldn&apos;t be loaded.
            <Button
              size='sm'
              variant='outline'
              onClick={() => void go()}
              data-track-category='AskAI'
              data-track-name='ReactArtifactRetryAnswer'
            >
              Try again
            </Button>
          </div>
        ) : (
          <SealedNote />
        )}
      </div>
      <button
        type='button'
        onClick={dismiss}
        className='shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
        aria-label='Dismiss'
        data-track-category='AskAI'
        data-track-name='ReactArtifactDismissApproval'
      >
        <X className='h-4 w-4' aria-hidden='true' />
      </button>
    </div>
  );
};
