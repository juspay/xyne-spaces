import { Component, Suspense, type ReactNode } from 'react';
import { Button } from '../../ui/Button';
import { logger, Logger } from '../../../utils/logger';

interface PanelBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
  message: string;
  reason: string;
  retryLabel?: string;
  onRetry: () => void;
  closeLabel?: string;
  onClose?: (() => void) | undefined;
  trackNames: { retry: string; close: string };
}

interface PanelBoundaryState {
  failed: boolean;
}

export class PanelBoundary extends Component<PanelBoundaryProps, PanelBoundaryState> {
  override state: PanelBoundaryState = { failed: false };

  static getDerivedStateFromError(): PanelBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    logger.error(Logger.Event.FRONTEND_ERROR, {
      feature: 'thread-workspace-panel',
      reason: this.props.reason,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  override render(): ReactNode {
    const { children, fallback = null, message, retryLabel = 'Retry', onRetry } = this.props;
    if (!this.state.failed) {
      return <Suspense fallback={fallback}>{children}</Suspense>;
    }
    const { closeLabel = 'Close', onClose, trackNames } = this.props;
    return (
      <div
        role='alert'
        className='flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center'
      >
        <p className='text-sm text-muted-foreground'>{message}</p>
        <div className='flex items-center gap-2'>
          {onClose && (
            <Button
              variant='outline'
              size='sm'
              onClick={onClose}
              data-track-category='THREAD_PANEL'
              data-track-name={trackNames.close}
            >
              {closeLabel}
            </Button>
          )}
          <Button
            size='sm'
            onClick={onRetry}
            data-track-category='THREAD_PANEL'
            data-track-name={trackNames.retry}
          >
            {retryLabel}
          </Button>
        </div>
      </div>
    );
  }
}
