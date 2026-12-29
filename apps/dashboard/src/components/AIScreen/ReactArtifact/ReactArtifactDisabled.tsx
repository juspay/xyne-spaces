import type { ReactElement } from 'react';
import { X } from 'lucide-react';
import type { ReactArtifactViewProps } from './ReactArtifact.types';

/**
 * Stands in for `ReactArtifactView` while artifact apps are off: no app code
 * runs, no bundler frame is loaded and no data is handed to one. Import
 * `./ReactArtifactView` again wherever this is imported to turn apps back on,
 * once the findings on the app frame are fixed (third-party bundler, outbound
 * requests, the viewer's authority).
 */
export const ReactArtifactView = ({
  fill = false,
  onClose,
}: ReactArtifactViewProps): ReactElement => (
  <div
    className={`relative flex flex-col items-center justify-center gap-1 p-6 text-center ${
      fill ? 'h-full min-h-0 flex-1' : 'my-3 rounded-lg border border-border bg-card'
    }`}
  >
    <p className='text-sm font-medium text-foreground'>Apps are turned off</p>
    <p className='text-xs text-muted-foreground'>
      This app can&apos;t be opened right now. It hasn&apos;t been deleted.
    </p>
    {onClose && (
      <button
        type='button'
        onClick={onClose}
        className='absolute right-2 top-2 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
        aria-label='Close'
        data-track-category='AskAI'
        data-track-name='ReactArtifactClose'
      >
        <X className='h-4 w-4' aria-hidden='true' />
      </button>
    )}
  </div>
);
