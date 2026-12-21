import { ReactElement } from 'react';
import { X } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import { useMeasure } from 'react-use';
import { Button } from '@/components/ui/Button';

interface BrowserHintBarProps {
  isMac: boolean;
  onOpenPreferences: () => void;
  onDismiss: () => void;
}

export function BrowserHintBar({
  isMac,
  onOpenPreferences,
  onDismiss,
}: BrowserHintBarProps): ReactElement {
  const [containerRef, bounds] = useMeasure<HTMLDivElement>();
  const shouldReduceMotion = useReducedMotion();

  return (
    <motion.div
      className='overflow-hidden'
      initial={{ height: 0, opacity: 0 }}
      animate={bounds.height ? { height: bounds.height, opacity: 1 } : { opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={
        shouldReduceMotion
          ? { duration: 0.15 }
          : {
              height: { type: 'spring', duration: 0.2, bounce: 0 },
              opacity: { duration: 0.12 },
            }
      }
    >
      <div ref={containerRef}>
        <div className='flex items-start gap-2 bg-muted border-b border-border px-3 py-1'>
          <p className='min-w-0 flex-1 text-[11px] leading-4 text-muted-foreground'>
            {isMac ? '⌘' : 'Ctrl'}-click to open externally ·{' '}
            <Button
              variant='ghost'
              size='inline'
              type='button'
              onClick={onOpenPreferences}
              data-track-category='BROWSER'
              data-track-name='OpenLinkPreferences'
            >
              change default in preferences
            </Button>
          </p>
          <Button
            variant='ghost'
            size='iconSm'
            type='button'
            aria-label='Dismiss'
            title='Dismiss'
            onClick={onDismiss}
            className='mt-px shrink-0 size-5'
            data-track-category='BROWSER'
            data-track-name='DismissLinkHint'
          >
            <X className='size-3' size={12} />
          </Button>
        </div>
      </div>
    </motion.div>
  );
}
