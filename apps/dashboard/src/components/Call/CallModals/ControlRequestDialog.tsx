import { Bot, Check, XCircle } from 'lucide-react';
import { Dialog } from '../../ui/Dialog/Dialog';
import { Button } from '@/components/ui/Button';

interface ControlRequestDialogProps {
  isOpen: boolean;
  requesterName: string;
  onApprove: () => void;
  onDeny: () => void;
  /** Whose control is asked for; Xyne Automatic when omitted. */
  agentName?: string;
  /** Extra fields for the approve/deny tracking events (e.g. which agent, which call). */
  trackMetadata?: Record<string, unknown>;
}

export function ControlRequestDialog({
  isOpen,
  requesterName,
  onApprove,
  onDeny,
  agentName = 'Xyne Automatic',
  trackMetadata,
}: ControlRequestDialogProps): React.ReactElement {
  return (
    <Dialog open={isOpen} onOpenChange={onDeny} title='Control Request'>
      <div className='p-6'>
        <div className='flex items-center gap-3 mb-6'>
          <div className='w-12 h-12 bg-yellow-500/20 rounded-full flex items-center justify-center'>
            <Bot className='w-6 h-6 text-yellow-500' />
          </div>
          <div>
            <h3 className='text-lg font-semibold text-foreground dark:text-white'>
              AI Control Request
            </h3>
            <p className='text-sm text-muted-foreground dark:text-muted-foreground'>{agentName}</p>
          </div>
        </div>

        <p className='text-base text-foreground dark:text-muted mb-6'>
          <span className='font-semibold text-foreground dark:text-white'>{requesterName}</span> is
          requesting control of {agentName}.
        </p>

        <div className='flex gap-3'>
          <Button
            size='inline'
            variant='default'
            onClick={onApprove}
            className='duration-200 px-4 py-3 flex-1 flex items-center justify-center gap-2 shadow-lg'
            data-ph-capture-attribute-track-id='approve_control_request'
            data-track-category='CALLS'
            data-track-name='APPROVE_CONTROL_REQUEST'
            data-track-metadata={JSON.stringify({ requesterName, ...trackMetadata })}
          >
            <Check className='size-5' />
            Approve
          </Button>
          <Button
            size='inline'
            variant='secondary'
            onClick={onDeny}
            className='duration-200 px-4 py-3 flex-1 flex items-center justify-center gap-2 shadow-lg'
            data-ph-capture-attribute-track-id='deny_control_request'
            data-track-event='BUTTON_CLICK'
            data-track-category='CALLS'
            data-track-name='DENY_CONTROL_REQUEST'
            data-track-metadata={JSON.stringify({ requesterName, ...trackMetadata })}
          >
            <XCircle className='size-5' />
            Deny
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
