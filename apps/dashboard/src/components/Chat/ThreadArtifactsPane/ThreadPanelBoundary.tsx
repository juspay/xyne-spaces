import { Component, Suspense, type ReactNode } from 'react';
import { Button } from '../../ui/Button';
import { logger, Logger } from '../../../utils/logger';

interface ThreadPanelBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
  onRetry: () => void;
  onClose?: (() => void) | undefined;
}

interface ThreadPanelBoundaryState {
  failed: boolean;
}

export class ThreadPanelBoundary extends Component<
  ThreadPanelBoundaryProps,
  ThreadPanelBoundaryState
> {
  override state: ThreadPanelBoundaryState = { failed: false };

  static getDerivedStateFromError(): ThreadPanelBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    logger.error(Logger.Event.FRONTEND_ERROR, {
      feature: 'thread-workspace-panel',
      reason: 'panel-failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }

  override render(): ReactNode {
    if (!this.state.failed) {
      return <Suspense fallback={this.props.fallback}>{this.props.children}</Suspense>;
    }
    const { onRetry, onClose } = this.props;
    return (
      <div
        role='alert'
        className='flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center'
      >
        <p className='text-sm text-muted-foreground'>Couldn&apos;t open the panel.</p>
        <div className='flex items-center gap-2'>
          {onClose && (
            <Button
              variant='outline'
              size='sm'
              onClick={onClose}
              data-track-category='THREAD_PANEL'
              data-track-name='THREAD_PANEL_LOAD_CLOSE'
            >
              Close
            </Button>
          )}
          <Button
            size='sm'
            onClick={onRetry}
            data-track-category='THREAD_PANEL'
            data-track-name='THREAD_PANEL_LOAD_RETRY'
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }
}
