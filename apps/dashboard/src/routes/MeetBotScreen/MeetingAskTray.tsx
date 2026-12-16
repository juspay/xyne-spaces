import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useSelector } from '@xstate/react';
import { ArrowRight } from '@xyne/icons';
import { X } from 'lucide-react';
import { Button } from '../../components/ui/Button/Button';
import useMeasure from '../../hooks/useMeasure';
import { xyneAIActor } from '../../machines/xyneAIMachine';
import { openAskAIForCall } from '../../services/Call/openAskAIForCall';
import { cn } from '../../utils/classNames';
import { AnswerView, MeetBotComposer } from './MeetBotChat';
import { askMeetBot, type Answer } from './meetBotMock';

type AskableCall = Parameters<typeof openAskAIForCall>[0] & { title?: string | null };

const ASK_AI_STAR = '/svgs/icons/ai-bot-gradient-star.svg';

const STAR =
  'M12 2C12.6 7.6 16.4 11.4 22 12C16.4 12.6 12.6 16.4 12 22C11.4 16.4 7.6 12.6 2 12C7.6 11.4 11.4 7.6 12 2Z';

// Turns 90° per loop while thinking; a 4-point star looks the same every 90°, so no seam.
function SparkleMark({ thinking }: { thinking: boolean }): ReactElement {
  const animate = thinking && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <svg viewBox='0 0 24 24' aria-hidden='true' className='size-4 shrink-0 text-primary'>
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

/** "Ask about this meeting" box under a Meet Bot call, with the answer in a tray above it. */
export function MeetingAskTray({
  call,
  title,
}: {
  call: AskableCall;
  title: string;
}): ReactElement | null {
  const askOpen = useSelector(xyneAIActor, state => !state.matches('closed'));
  const [question, setQuestion] = useState<string | null>(null);
  // Kept while the next question loads so the tray doesn't collapse; cleared once it closes.
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const body = useMeasure({ ref: bodyRef, observeResize: true });
  // Separate from `question`, which stays until the fade-out ends so the tray leaves with its text.
  const [visible, setVisible] = useState(false);
  // Only the latest question's answer may land.
  const asked = useRef(0);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setVisible(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [visible]);

  const ask = (text: string): void => {
    const id = ++asked.current;
    setQuestion(text);
    setLoading(true);
    setFailed(false);
    setVisible(true);
    // Sample answers until Meet Bot is wired to Ask AI; "Continue in Ask AI" already asks for real.
    askMeetBot(text).then(
      result => {
        if (id !== asked.current) return;
        setAnswer(result);
        setLoading(false);
      },
      // Show an error instead of loading forever.
      () => {
        if (id !== asked.current) return;
        setAnswer(null);
        setFailed(true);
        setLoading(false);
      },
    );
  };

  const continueInAskAI = (): void => {
    if (!question) return;
    openAskAIForCall(call, { initialQuery: question, trackSource: 'meet_bot_call_tray' });
    setVisible(false);
  };

  // Hidden while Ask AI is open so there's one input on screen. No animation: the page is
  // already resizing for the panel.
  if (askOpen) return null;

  return (
    <div className='relative shrink-0 pb-5 pt-1 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-8 before:bg-linear-to-t before:from-background before:to-transparent'>
      {/* The call page's own column (CallDetailScreen: max-w-[884px] px-4), so the box
          lines up with the summary's edges. */}
      <div className='relative mx-auto max-w-[884px] px-4'>
        {question && (
          <section
            aria-label='Answer'
            aria-live='polite'
            className={cn(
              'absolute inset-x-6 bottom-[calc(100%-20px)] z-0 rounded-t-2xl border border-b-0 border-border bg-background px-4 pb-8 pt-3 shadow-[0_-8px_24px_-16px_rgba(0,0,0,0.25)] transition-[opacity,transform] motion-reduce:transition-opacity',
              visible
                ? 'translate-y-0 opacity-100 duration-[260ms] ease-[cubic-bezier(0.23,1,0.32,1)] starting:translate-y-3 starting:opacity-0'
                : 'pointer-events-none translate-y-3 opacity-0 duration-[160ms] ease-out',
            )}
            onTransitionEnd={e => {
              if (!visible && e.target === e.currentTarget && e.propertyName === 'opacity') {
                setQuestion(null);
                setAnswer(null);
                setFailed(false);
              }
            }}
            {...(!visible && { inert: true })}
          >
            <header className='flex items-start gap-2'>
              <span className='flex h-5 shrink-0 items-center'>
                <SparkleMark thinking={loading} />
              </span>
              <p
                title={question}
                className='line-clamp-2 min-w-0 flex-1 break-words text-[13px] leading-5 text-muted-foreground'
              >
                {question}
              </p>
              <Button
                variant='ghost'
                size='iconSm'
                onClick={() => setVisible(false)}
                aria-label='Close answer'
                className='-mr-1.5 -mt-0.5 size-6 shrink-0 text-muted-foreground hover:text-foreground'
                data-track-category='meet-bot'
                data-track-name='call-answer-close'
              >
                <X className='size-3.5' aria-hidden='true' />
              </Button>
            </header>

            {loading && (
              <span role='status' className='sr-only'>
                Reading the transcript
              </span>
            )}
            <div
              style={{ height: answer || failed ? Math.min(body.height, 280) : 0 }}
              className='no-scrollbar overflow-y-auto transition-[height] duration-[260ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none'
            >
              <div
                ref={bodyRef}
                className={cn(
                  'pt-2 transition-[opacity,filter] duration-200 ease-out',
                  // The previous answer stays, blurred, while loading so the tray keeps its size.
                  loading && 'opacity-30 blur-[4px] motion-reduce:blur-none',
                )}
              >
                {answer && (
                  // Keyed so each new answer replays the enter transition.
                  <div
                    key={answer.intro}
                    className='transition-[opacity,filter] duration-200 ease-out starting:opacity-0 starting:blur-[2px] motion-reduce:starting:blur-none'
                  >
                    <AnswerView answer={answer} className='gap-2 text-sm leading-6' />
                  </div>
                )}
                {failed && question && (
                  <p
                    role='alert'
                    className='flex flex-wrap items-center gap-x-1 text-sm leading-6 text-muted-foreground transition-opacity duration-200 ease-out starting:opacity-0'
                  >
                    Couldn&apos;t get an answer.
                    <Button
                      variant='link'
                      size='inline'
                      onClick={() => ask(question)}
                      className='text-sm font-medium text-foreground'
                      data-track-category='meet-bot'
                      data-track-name='call-answer-retry'
                    >
                      Try again
                    </Button>
                    or continue in Ask AI.
                  </p>
                )}
              </div>
            </div>

            <footer className='mt-3 flex items-center gap-3'>
              <p className='min-w-0 flex-1 truncate text-xs text-muted-foreground'>From {title}</p>
              <Button
                variant='outline'
                size='sm'
                onClick={continueInAskAI}
                className='group h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs font-medium text-foreground active:scale-[0.97] motion-reduce:active:scale-100'
                data-track-category='meet-bot'
                data-track-name='call-answer-continue'
              >
                <img src={ASK_AI_STAR} alt='' aria-hidden='true' width={14} height={14} />
                Continue in Ask AI
                <ArrowRight
                  size={14}
                  aria-hidden='true'
                  className='transition-transform duration-150 ease-out [@media(hover:hover)]:group-hover:translate-x-0.5'
                />
              </Button>
            </footer>
          </section>
        )}
        {/* z-10 so the tray's bottom edge tucks under the box. */}
        <div className='relative z-10'>
          <MeetBotComposer
            onSend={ask}
            placeholder={visible ? 'Ask a follow-up' : 'Ask about this meeting'}
            anchor='bottom'
          />
        </div>
      </div>
    </div>
  );
}
