import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Event, logger } from '../../../utils/logger';

interface MessageRenderBoundaryProps {
  messageId: string;
  children: ReactNode;
}

interface MessageRenderBoundaryState {
  failed: boolean;
}

export class MessageRenderBoundary extends Component<
  MessageRenderBoundaryProps,
  MessageRenderBoundaryState
> {
  public override state: MessageRenderBoundaryState = { failed: false };

  public static getDerivedStateFromError(): MessageRenderBoundaryState {
    return { failed: true };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.error(Event.FRONTEND_ERROR, {
      type: 'message_render_failed',
      message: error.message,
      messageId: this.props.messageId,
      stack: info.componentStack ?? undefined,
    });
  }

  public override render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className='flex items-center gap-2 py-1 pl-14 text-[13px] text-muted-foreground'>
          <AlertTriangle className='size-3.5 shrink-0' />
          <span>This message can&apos;t be shown.</span>
        </div>
      );
    }
    return this.props.children;
  }
}
