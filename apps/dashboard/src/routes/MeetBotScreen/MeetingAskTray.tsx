import type { ReactElement } from 'react';
import { useSelector } from '@xstate/react';
import { xyneAIActor } from '../../machines/xyneAIMachine';
import { openAskAIForCall } from '../../services/Call/openAskAIForCall';
import { cn } from '../../utils/classNames';
import { MeetBotComposer } from './MeetBotChat';

type AskableCall = Parameters<typeof openAskAIForCall>[0];

const STAR =
  'M12 2C12.6 7.6 16.4 11.4 22 12C16.4 12.6 12.6 16.4 12 22C11.4 16.4 7.6 12.6 2 12C7.6 11.4 11.4 7.6 12 2Z';

// Turns 90° per loop while thinking; a 4-point star looks the same every 90°, so no seam.
// Meet Bot's mark: also heads the Follow-ups page.
export function SparkleMark({
  thinking = false,
  className,
}: {
  thinking?: boolean;
  className?: string;
}): ReactElement {
  const animate = thinking && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <svg
      viewBox='0 0 24 24'
      aria-hidden='true'
      className={cn('size-4 shrink-0 text-primary', className)}
    >
      <g transform='translate(2.5 2.5) scale(0.78)'>
        <path d={STAR} fill='currentColor'>
          {animate && (
            <animateTransform
              attributeName='transform'
              type='rotate'
              values='0 12 12;90 12 12'
              keyTimes='0;1'
              dur='1.4s'
              calcMode='spline'
              keySplines='0.77 0 0.175 1'
              repeatCount='indefinite'
            />
          )}
        </path>
      </g>
      <g transform='translate(16.5 0.5) scale(0.3)'>
        <path d={STAR} fill='currentColor' opacity={animate ? undefined : 0.6}>
          {animate && (
            <animate
              attributeName='opacity'
              values='0.2;1;0.2'
              dur='1.4s'
              repeatCount='indefinite'
            />
          )}
        </path>
      </g>
    </svg>
  );
}

/**
 * "Ask about this meeting" box under a Meet Bot call. The question goes straight to Ask AI.
 * ponytail: no inline answer tray; it had only sample answers. Bring it back (see f6f1c33c0a)
 * when Meet Bot can answer from the call itself.
 */
export function MeetingAskTray({ call }: { call: AskableCall }): ReactElement | null {
  const askOpen = useSelector(xyneAIActor, state => !state.matches('closed'));

  // Hidden while Ask AI is open so there's one input on screen. No animation: the page is
  // already resizing for the panel.
  if (askOpen) return null;

  return (
    <div className='relative shrink-0 pb-5 pt-1 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-8 before:bg-linear-to-t before:from-background before:to-transparent'>
      {/* The call page's own column (CallDetailScreen: max-w-[884px] px-4), so the box
          lines up with the summary's edges. */}
      <div className='mx-auto max-w-[884px] px-4'>
        <MeetBotComposer
          onSend={text =>
            openAskAIForCall(call, { initialQuery: text, trackSource: 'meet_bot_call_tray' })
          }
          placeholder='Ask about this meeting'
          anchor='bottom'
        />
      </div>
    </div>
  );
}
