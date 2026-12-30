/**
 * The chat's own step for approving this browser for Claw, over the foot of a running app: when
 * the app's agent run couldn't be signed here, the card a failed chat turn shows, which starts the
 * run again once approved; when a finished answer couldn't be opened here, the note sealed texts show.
 *
 * It is the host's, not the app's: the app gets no part of the approval. Its state is its own, so
 * showing it never re-renders the sandbox (as ArtifactErrorOverlay).
 */

import { useEffect, useState, type MutableRefObject, type ReactElement } from 'react';
import { X } from 'lucide-react';
import { getAskAIErrorInfo } from '../../../utils/askAIErrorMapping';
import { TurnErrorCard } from '../../Chat/XyneAISidebar/components/TurnErrorCard';
import { ClawSealedText } from '../../ClawDeviceApproval/ClawDeviceApproval';
import { REF_MARKER_START } from '../../../../../../packages/xyne-claw-shared/src/text-refs';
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
  return (
    <div className='absolute inset-x-0 bottom-0 z-30 flex max-h-full items-start gap-1 overflow-y-auto border-t border-border bg-background p-3'>
      <div className='min-w-0 flex-1'>
        {need.kind === 'send' ? (
          <TurnErrorCard
            errorInfo={getAskAIErrorInfo('approval-required')}
            onApproveAndResend={need.send}
          />
        ) : (
          <ClawSealedText value={REF_MARKER_START} />
        )}
      </div>
      <button
        type='button'
        onClick={() => setNeed(null)}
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
