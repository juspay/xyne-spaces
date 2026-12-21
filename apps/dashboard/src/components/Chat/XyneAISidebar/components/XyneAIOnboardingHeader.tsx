import type { ReactElement } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/Button';

interface XyneAIOnboardingHeaderProps {
  onClose: () => void;
}

export const XyneAIOnboardingHeader = ({ onClose }: XyneAIOnboardingHeaderProps): ReactElement => {
  return (
    <div className='h-14 p-4 flex items-center justify-between gap-2 self-stretch border-border'>
      <div className="text-foreground text-base font-semibold font-['Inter']">
        Explore Xyne Spaces
      </div>
      <Button
        variant='ghost'
        size='iconSm'
        onClick={onClose}
        className='overflow-hidden flex justify-center items-center gap-2.5'
        title='Skip onboarding'
        aria-label='Skip onboarding'
        data-track-category='AIOnboarding'
        data-track-name='SkipOnboarding'
      >
        <X size={16} className='text-current' />
      </Button>
    </div>
  );
};
