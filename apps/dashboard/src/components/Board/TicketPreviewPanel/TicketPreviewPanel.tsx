import { ReactElement, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '../../ui/Button/Button';
import { type PreviewMode, type TicketPreviewPanelProps } from './TicketPreviewPanel.types';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';

/**
 * TicketPreviewPanel - A reusable component for previewing tickets
 * Used in both BoardCreateScreen and BoardEditScreen
 */
export const TicketPreviewPanel = ({
  onClose,
  ticketPreviewContent,
  createTicketContent,
  trackCategory = 'Board',
}: TicketPreviewPanelProps): ReactElement => {
  const [previewMode, setPreviewMode] = useState<PreviewMode>('ticket');

  return (
    <div className='w-[50%] flex flex-col bg-card rounded-[12px] shadow-lg m-4 z-10 border border-border'>
      <div className='flex items-center justify-between px-[16px] py-[12px]'>
        <h2 className='text-[14px] font-medium text-foreground'>Ticket Preview</h2>
        <Button
          aria-label='Close preview'
          onClick={onClose}
          variant='ghost'
          size='iconSm'
          className='w-[24px] h-[24px] border border-border rounded-[4px] hover:bg-muted'
          data-track-category={trackCategory}
          data-track-name='CLOSE_PREVIEW'
        >
          <X size={12} className='text-muted-foreground' />
        </Button>
      </div>
      <div className='flex-1 overflow-y-auto pb-[48px]'>
        {previewMode === 'ticket' ? (
          ticketPreviewContent
        ) : (
          <div className='flex items-center justify-center h-full px-6 pt-8 pb-[764px]'>
            {createTicketContent}
          </div>
        )}
      </div>
      {/* Bottom Navigation */}
      <div className='flex items-center justify-center gap-[6px] px-[20px] py-[16px] bg-card shrink-0 rounded-[12px]'>
        <Tabs
          value={previewMode}
          onValueChange={value => setPreviewMode(value as typeof previewMode)}
        >
          <TabsList variant='enclosed' size='xl' aria-label='Preview'>
            <TabsTrigger
              value='ticket'
              className='flex-none'
              data-track-category={trackCategory}
              data-track-name='SWITCH_TICKET_PREVIEW'
            >
              Ticket Preview
            </TabsTrigger>
            <TabsTrigger
              value='create'
              className='flex-none'
              data-track-category={trackCategory}
              data-track-name='SWITCH_CREATE_TICKET'
            >
              Create Ticket
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
    </div>
  );
};
