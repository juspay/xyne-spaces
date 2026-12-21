import type { ReactElement } from 'react';
import { Dialog } from '../../ui/Dialog/Dialog';
import { ReactArtifactView } from './ReactArtifactView';
import type { ReactArtifactRef } from './ReactArtifact.types';

/**
 * Full-screen surface for an artifact, matching how FileViewerModal presents a
 * file: a centred 95vw/95vh dialog rather than a docked side panel, so the app
 * gets the whole viewport instead of a column.
 *
 * The view is rendered with `fill`, which makes the Sandpack frame take all the
 * remaining height under the header.
 */
export function ReactArtifactDialog({
  artifact,
  onClose,
}: {
  artifact: ReactArtifactRef | null;
  onClose: () => void;
}): ReactElement | null {
  if (!artifact) return null;

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
      // Screen-reader title only; the visible one lives in the view's own header.
      title={artifact.manifest.title}
      // Keep the centred 95vw/95vh card on small screens too, as before.
      mobileVariant='dialog'
      zIndexClassName='z-56'
      className='flex h-[95vh] w-[95vw] max-w-none flex-col overflow-hidden rounded-2xl border border-border bg-card'
    >
      <ReactArtifactView artifact={artifact} fill onClose={onClose} />
    </Dialog>
  );
}
