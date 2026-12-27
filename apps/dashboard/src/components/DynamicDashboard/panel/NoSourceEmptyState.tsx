import type { ReactElement } from 'react';
import { Zap } from 'lucide-react';
import { StackedCardsIllustration } from './StackedCardsIllustration';
import { Button } from '@/components/ui/Button';

export const NoSourceEmptyState = ({ onConnect }: { onConnect: () => void }): ReactElement => (
  <div className='flex flex-col items-center justify-center h-full text-center px-6'>
    <StackedCardsIllustration />
    <p className='text-sm font-medium text-xyne-gray-500 mb-4 max-w-[320px]'>
      No dashboard created yet! Connect your sources and start creating dashboards
    </p>
    <Button
      variant='default'
      size='default'
      type='button'
      onClick={onConnect}
      className='text-[13px] inline-flex items-center gap-1.5'
      data-track-category='DYNAMIC_DASHBOARD'
      data-track-name='Open_Data_Sources_Admin'
    >
      <Zap className='size-3.5' size={14} />
      Connect Sources
    </Button>
  </div>
);
