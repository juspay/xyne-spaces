import type { ReactElement, ReactNode } from 'react';
import {
  Toast,
  ToastAction,
  ToastClose,
  ToastContent,
  ToastDescription,
  ToastPortal,
  ToastProvider,
  ToastTitle,
  ToastViewport,
  toast as toastManager,
  useToastManager,
} from '@xyne/ui/components/toast';
import { Button } from '@xyne/ui/components/button';
import {
  AlertCircle,
  AlertTriangle,
  CheckTickCircle,
  InformationCircle,
  MultipleCrossCancelDefault,
  Spinner,
} from '@xyne/icons';
import { markToastDismissed, TOAST_TIMEOUT, type CustomToastData } from '../../utils/toast';
import { cn } from '../../utils/classNames';

/**
 * The dashboard's toasts: the @xyne/ui toast parts, laid out the way Sonner drew them
 * (top right, 356px, 12/12/12/16 padding, status icon, close button at the top right,
 * the action on the title line or, with a description, on its own row at the right).
 * The calls come from utils/toast.ts.
 */

const ICON_SIZE = 20;

function StatusIcon({ type }: { type: string | undefined }): ReactNode {
  const icon = ((): ReactNode => {
    switch (type) {
      case 'success':
        return <CheckTickCircle size={ICON_SIZE} className='text-status-success' />;
      case 'error':
        return <AlertCircle size={ICON_SIZE} className='text-status-failure' />;
      case 'warning':
        return <AlertTriangle size={ICON_SIZE} className='text-status-pending' />;
      case 'info':
        return <InformationCircle size={ICON_SIZE} className='text-status-scheduled' />;
      case 'loading':
        return <Spinner size={ICON_SIZE} className='animate-spin text-popover-foreground' />;
      default:
        return null;
    }
  })();
  if (!icon) return null;
  return (
    <span data-slot='toast-icon' aria-hidden='true' className='-ml-[3px] mt-1 shrink-0'>
      {icon}
    </span>
  );
}

// Stock toasts stack upward from the bottom; these classes mirror its transforms so the
// stack grows downward from the top right, as Sonner's did.
const TOP_STACK =
  'top-0 bottom-auto origin-top rounded-lg border-border [--scale:calc(max(0,1-(var(--toast-index)*0.05)))] [--peek:12.5px] [--gap:14px] shadow-[0_4px_12px_rgba(0,0,0,0.1)] ' +
  '[--offset-y:calc(var(--toast-offset-y)+calc(var(--toast-index)*var(--gap))+var(--toast-swipe-movement-y))] ' +
  '[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*var(--peek))+(var(--shrink)*var(--height))))_scale(var(--scale))] ' +
  'data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))] ' +
  'data-starting-style:[transform:translateY(-150%)] ' +
  '[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(-150%)]';

function ToastList(): ReactElement {
  const { toasts } = useToastManager();
  return (
    <>
      {toasts.map(item => {
        const custom = item.type === 'custom';
        const hasDescription = item.description !== undefined && item.description !== null;
        const hasAction = item.actionProps !== undefined && item.actionProps !== null;
        const wraps = hasDescription && hasAction;
        return (
          <Toast
            key={item.id}
            toast={item}
            swipeDirection={['up', 'right']}
            className={TOP_STACK}
            render={(props, state) => {
              // The swipe sets its direction before it closes the toast.
              if (state.swipeDirection) markToastDismissed(item.id);
              return <div {...props} />;
            }}
          >
            {custom ? (
              <ToastContent className='block p-0'>
                {(item.data as CustomToastData).render(item.id)}
              </ToastContent>
            ) : (
              <ToastContent
                className={cn(
                  'relative items-start gap-x-[6.5px] pt-3 pr-3 pb-3 pl-4',
                  wraps && 'flex-wrap',
                )}
              >
                <StatusIcon type={item.type} />
                <div
                  className={cn(
                    'flex min-w-0 flex-1 flex-col gap-[3px]',
                    wraps && 'grow basis-0 min-w-[calc(100%-23.5px)]',
                  )}
                >
                  <ToastTitle className='mr-8 max-w-[calc(100%-2rem)] text-[13px] leading-[1.5] font-semibold text-popover-foreground' />
                  <ToastDescription className='text-[13px] leading-[1.4] text-popover-foreground/80' />
                </div>
                <ToastAction
                  render={<Button size='xs' />}
                  className={cn('ml-auto', wraps ? 'mt-2' : 'mr-7')}
                />
                <ToastClose
                  render={<button type='button' aria-label='Close' />}
                  aria-label='Close'
                  onClick={() => markToastDismissed(item.id)}
                  className='absolute top-[15px] right-[20px] z-10 text-popover-foreground hover:text-popover-foreground hover:opacity-50'
                >
                  <MultipleCrossCancelDefault size={16} />
                </ToastClose>
              </ToastContent>
            )}
          </Toast>
        );
      })}
    </>
  );
}

export function AppToaster({ className }: { className?: string }): ReactElement {
  return (
    <ToastProvider toastManager={toastManager} timeout={TOAST_TIMEOUT} limit={3}>
      <ToastPortal>
        <ToastViewport
          data-above-dialogs=''
          className={cn(
            'top-8 right-8 bottom-auto left-auto z-[999999999] mx-0 w-[356px] max-w-[356px] sm:right-8 sm:w-[356px]',
            className,
          )}
        >
          <ToastList />
        </ToastViewport>
      </ToastPortal>
    </ToastProvider>
  );
}
