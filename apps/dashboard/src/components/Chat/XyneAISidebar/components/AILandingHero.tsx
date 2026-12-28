import { logger, Event as LogEvent } from '../../../../utils/logger';
import {
  Component,
  useMemo,
  useState,
  useRef,
  useEffect,
  useCallback,
  type ReactElement,
  type ReactNode,
} from 'react';
import { format, subDays, startOfDay } from 'date-fns';
import { CallStatus } from '@xyne/shared';
import { X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import DOMPurify from 'dompurify';
import { useAuth } from '../../../../hooks/useAuth';
import { usePlatform } from '../../../../hooks/usePlatform';
import { useCallHistory } from '../../../../routes/CallHistoryScreen/useCallHistory';
import { UpcomingCallsList } from '../../../Call/UpcomingCallsList';
import { RecapCardsList } from './RecapCardsList';
import type { Call } from '../../../../routes/CallHistoryScreen/callHistoryItem.utils';
import { useRecapData } from '../../../../hooks/useRecapData';
import { cn } from '../../../../utils/classNames';
import { Dialog } from '../../../ui/Dialog';
import { RecapPanel } from '../../../RecapPanel';
import type { RecapCard } from '../../../RecapPanel/RecapPanel.types';
import { xyneAIActor, type ThreadInfo } from '../../../../machines/xyneAIMachine';
import { XyneAIStar } from '../../../icons/xyne-ai';
import { Button } from '@/components/ui/Button';

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function getFormattedDate(): string {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

interface AILandingHeroProps {
  renderInput?: ReactNode;
  className?: string;
}

export const AILandingHero = ({ renderInput, className }: AILandingHeroProps): ReactElement => {
  const { user } = useAuth();
  const { isMobile } = usePlatform();
  const { calls, scheduledCalls, handleCallRowClick } = useCallHistory(user?.id);
  const {
    recapData,
    isFirstTime,
    unreadCount,
    isLoading: isRecapLoading,
    subscriptions,
  } = useRecapData();

  const navigate = useNavigate();
  const [isRecapModalOpen, setIsRecapModalOpen] = useState(false);
  const [selectedCard, setSelectedCard] = useState<RecapCard | null>(null);

  // Mirrors RecapPanel.handleCitationClick — navigates to the cited message
  const handleRecapCitationClick = useCallback(
    (
      channelId: string,
      pointNumber: number,
      pointCitations: RecapCard['pointCitations'],
      drilldown: RecapCard['drilldown'],
    ): void => {
      setSelectedCard(null);
      const pointKey = String(pointNumber);
      const pointCitation = pointCitations?.[pointKey];
      const messageId = pointCitation?.messageId ?? drilldown?.messageId ?? undefined;
      const conversationId =
        pointCitation?.conversationId ?? drilldown?.conversationId ?? undefined;

      if (conversationId && messageId) {
        const hash = `#origin=${conversationId}&messageId=${messageId}`;
        void navigate(
          isMobile ? `/chat/dir/${channelId}${hash}` : `/chat/dir/recap/${channelId}${hash}`,
        );
      } else if (conversationId) {
        const hash = `#origin=${conversationId}`;
        void navigate(
          isMobile ? `/chat/dir/${channelId}${hash}` : `/chat/dir/recap/${channelId}${hash}`,
        );
      } else {
        void navigate(isMobile ? `/chat/dir/${channelId}` : `/chat/dir/recap/${channelId}`);
      }
    },
    [isMobile, navigate],
  );

  const buildAskAIThreadInfo = useCallback((card: RecapCard): ThreadInfo | null => {
    const firstCitation = Object.values(card.pointCitations ?? {}).find(
      citation => citation.conversationId,
    );
    const conversationId =
      firstCitation?.conversationId ?? card.drilldown.conversationId ?? undefined;
    if (!conversationId) return null;

    const messageId = firstCitation?.messageId ?? card.drilldown.messageId ?? undefined;
    return {
      conversationId,
      channelId: card.channelId,
      senderName: card.channelName,
      previewText: `${card.channelName} recap reference`,
      ...(messageId && { messageId }),
      isThreadMessage: true,
    };
  }, []);

  const handleAskAIAboutRecapReference = useCallback(
    (card: RecapCard): void => {
      const threadInfo = buildAskAIThreadInfo(card);
      if (!threadInfo) return;
      setSelectedCard(null);
      xyneAIActor.send({
        type: 'OPEN',
        trackSource: 'ai_landing_recap',
        channelId: card.channelId,
        threadInfo,
        startFreshChat: true,
      });
    },
    [buildAskAIThreadInfo],
  );

  const greeting = getGreeting();
  const formattedDate = getFormattedDate();

  const today = new Date();
  const yesterday = subDays(today, 1);
  // Timestamp for the start of yesterday — used to determine which recap channels are unread
  const yesterdayStart = startOfDay(yesterday).getTime();

  const showRecapWidget = !isFirstTime && !isRecapLoading && recapData?.configured === true;

  // Only show cards the user hasn't seen yet (lastSeenRecapDate is null or before yesterday)
  const unreadCards = (recapData?.cards ?? []).filter(card => {
    const sub = subscriptions.find(s => s.channelId === card.channelId);
    if (!sub) return false;
    return !sub.lastSeenRecapDate || sub.lastSeenRecapDate < yesterdayStart;
  });

  const upcomingCalls = useMemo(() => {
    const todayDate = new Date();
    const todaysCalls = new Map<string, Call>();

    for (const call of scheduledCalls ?? []) {
      todaysCalls.set(call.id, call as Call);
    }

    for (const call of calls ?? []) {
      todaysCalls.set(call.id, call);
    }

    return [...todaysCalls.values()]
      .filter(call => {
        if (!call.startsAt) return false;
        if (call.status === CallStatus.ENDED || call.status === CallStatus.CANCELLED) {
          return false;
        }

        const callDate = new Date(call.startsAt);
        return (
          callDate.getFullYear() === todayDate.getFullYear() &&
          callDate.getMonth() === todayDate.getMonth() &&
          callDate.getDate() === todayDate.getDate()
        );
      })
      .sort((a, b) => {
        const aTime = a.startsAt ? new Date(a.startsAt).getTime() : Infinity;
        const bTime = b.startsAt ? new Date(b.startsAt).getTime() : Infinity;
        return aTime - bTime;
      });
  }, [calls, scheduledCalls]);
  const callCount = upcomingCalls.length;

  const callsScrollRef = useRef<HTMLDivElement>(null);
  const [callsShowTopFade, setCallsShowTopFade] = useState(false);
  const [callsShowBottomFade, setCallsShowBottomFade] = useState(false);

  const updateCallsFades = useCallback(() => {
    const el = callsScrollRef.current;
    if (!el) return;
    setCallsShowTopFade(el.scrollTop > 4);
    setCallsShowBottomFade(el.scrollTop + el.clientHeight < el.scrollHeight - 4);
  }, []);

  useEffect(() => {
    updateCallsFades();
  }, [upcomingCalls, updateCallsFades]);

  const hasWidgets = callCount > 0 || (showRecapWidget && recapData !== null);

  return (
    <div
      data-slot='ai-landing-hero'
      className={cn(
        'relative flex flex-col',
        isMobile ? 'min-h-full overflow-visible' : 'h-full overflow-hidden',
        className,
      )}
    >
      {/* Background: cloud/sky image fading to white (matches Figma node 8110:79100). Hidden in midnight mode via CSS. */}
      <div
        aria-hidden='true'
        className='ai-landing-bg pointer-events-none absolute inset-0 opacity-60'
      >
        <div className='absolute inset-0 overflow-hidden opacity-70'>
          <img
            alt=''
            src='/images/xyne_ai_background.png'
            className='absolute left-0 w-full'
            style={{ top: '-19.14%', height: '108.01%' }}
          />
        </div>
        <div className='absolute inset-0 bg-linear-to-b from-transparent to-white' />
      </div>

      {/* Hero section stays centered on desktop and becomes a normal stacked flow on phones. */}
      <div
        className={cn(
          'relative z-20 flex flex-col items-center',
          isMobile ? 'px-4 pt-6 pb-4' : 'flex-1 min-h-0 justify-center px-8 py-10',
        )}
      >
        <div className='flex w-full max-w-[680px] flex-col items-center gap-5 sm:gap-7'>
          {/* Greeting — matches Figma node 8110:79102 */}
          <div className='text-center'>
            <h1 className="text-[24px] font-medium leading-[normal] tracking-[-0.48px] text-foreground font-['Inter']">
              {greeting}
            </h1>
            <p className='mt-2 text-[16px] leading-[normal] text-foreground'>{formattedDate}</p>
          </div>

          {/* Search bar */}
          {renderInput && <div className='w-full'>{renderInput}</div>}

          {/* Disclaimer */}
          <p className='max-w-md text-center text-[11px] text-muted-foreground/40'>
            Xyne AI can make mistakes, please double-check responses.
          </p>
        </div>
      </div>

      {/* Widgets stack on phones instead of forcing a desktop split layout. */}
      {hasWidgets && (
        <div
          className={cn(
            'relative z-10 shrink-0 animate-in slide-in-from-bottom-4 fade-in duration-300',
            isMobile ? 'px-4 pt-4' : 'px-12 pt-8 pb-10',
          )}
        >
          <div className={cn('items-start', isMobile ? 'flex flex-col gap-6' : 'flex gap-16')}>
            {/* Left: Recap widget */}
            {showRecapWidget && recapData && (
              <div
                className={cn('min-w-0 flex flex-col', isMobile ? 'w-full gap-4' : 'flex-3 gap-5')}
              >
                {/* Header */}
                <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
                  <p className='text-sm text-muted-foreground'>
                    {unreadCards.length > 0 ? (
                      <>
                        You have{' '}
                        <span className='font-medium text-foreground'>
                          {unreadCount} unread {unreadCount === 1 ? 'recap' : 'recaps'}
                        </span>{' '}
                        from yesterday
                      </>
                    ) : (
                      <>Yesterday&apos;s recaps &mdash; all caught up</>
                    )}
                  </p>
                  <Button
                    variant='link'
                    size='inline'
                    type='button'
                    onClick={() => void navigate('/chat/dir/recap')}
                    className='text-xs self-start sm:ml-4 sm:shrink-0'
                    data-track-category='AILanding'
                    data-track-name='ViewAllRecaps'
                  >
                    View all
                  </Button>
                </div>

                {/* Section label */}
                <p className='text-[10px] font-semibold tracking-[0.12em] uppercase text-muted-foreground/50'>
                  Yesterday &middot; {format(yesterday, 'MMM d')}
                </p>

                {/* Unread recap cards */}
                {unreadCards.length > 0 && (
                  <RecapCardsList
                    cards={unreadCards}
                    isMobile={isMobile}
                    onView={card => setSelectedCard(card)}
                  />
                )}
              </div>
            )}

            {/* Right: Calls widget */}
            {callCount > 0 && (
              <div
                className={cn('min-w-0 flex flex-col', isMobile ? 'w-full gap-4' : 'flex-2 gap-5')}
              >
                {/* Header */}
                <p className='text-sm text-muted-foreground'>
                  You have{' '}
                  <span className='font-medium text-foreground'>
                    {callCount} {callCount === 1 ? 'event' : 'events'}
                  </span>{' '}
                  planned for today
                </p>

                {/* Section label */}
                <p className='text-[10px] font-semibold tracking-[0.12em] uppercase text-muted-foreground/50'>
                  Today &middot; {format(today, 'MMM d')}
                </p>

                {/* Calls list — scrollable */}
                <div className={cn('relative', isMobile ? '' : '')}>
                  {!isMobile && callsShowTopFade && (
                    <div className='absolute top-0 inset-x-0 h-8 bg-linear-to-b from-background to-transparent pointer-events-none z-10' />
                  )}
                  <div
                    ref={callsScrollRef}
                    onScroll={updateCallsFades}
                    className={cn(
                      isMobile
                        ? 'overflow-visible'
                        : 'max-h-[260px] overflow-y-auto scrollbar-none',
                    )}
                  >
                    <UpcomingCallsList
                      calls={upcomingCalls}
                      onJoinCall={call => handleCallRowClick(call)}
                    />
                  </div>
                  {!isMobile && callsShowBottomFade && (
                    <div className='absolute bottom-0 inset-x-0 h-8 bg-linear-to-t from-background to-transparent pointer-events-none z-10' />
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Focused single-channel recap preview */}
      <Dialog
        open={selectedCard !== null}
        onOpenChange={open => {
          if (!open) setSelectedCard(null);
        }}
        title={selectedCard ? `#${selectedCard.channelName} recap` : 'Recap'}
        size='sm'
        className='rounded-2xl p-0'
      >
        {selectedCard && (
          <div className='flex flex-col'>
            {/* Header */}
            <div className='flex items-center justify-between px-5 pt-5 pb-4'>
              <div className='flex items-center gap-2.5'>
                <div className='flex h-6 w-6 items-center justify-center rounded-full bg-blue-500/10'>
                  <span className='text-[11px] font-bold text-blue-500'>#</span>
                </div>
                <h2 className='text-sm font-semibold text-foreground'>
                  {selectedCard.channelName}
                </h2>
              </div>
              <Button
                variant='ghost'
                size='icon-xs'
                type='button'
                onClick={() => setSelectedCard(null)}
                className='flex items-center justify-center rounded-full'
                aria-label='Close'
                data-track-category='AILanding'
                data-track-name='CloseRecapPreview'
              >
                <X className='size-3.5' />
              </Button>
            </div>

            {/* Bullet points with inline citation badges */}
            <ul className='flex flex-col gap-3 px-5 pb-5'>
              {selectedCard.summary.map((point, idx) => (
                <li key={idx} className='flex items-start'>
                  <span className='text-[13px] leading-relaxed text-foreground inline'>
                    <span className='mr-2 text-muted-foreground'>•</span>
                    <span
                      dangerouslySetInnerHTML={{
                        // eslint-disable-next-line @typescript-eslint/naming-convention
                        __html: DOMPurify.sanitize(
                          point.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>'),
                          { ALLOWED_TAGS: ['strong'] },
                        ),
                      }}
                    />
                    <Button
                      variant='secondary'
                      size='xs'
                      type='button'
                      onClick={() =>
                        handleRecapCitationClick(
                          selectedCard.channelId,
                          idx + 1,
                          selectedCard.pointCitations,
                          selectedCard.drilldown,
                        )
                      }
                      className='text-[10px] ml-1 inline-flex justify-center items-center'
                      title={`View source for point ${idx + 1}`}
                      data-track-category='AILanding'
                      data-track-name='ViewRecapCitation'
                    >
                      {selectedCard.citationIndices?.[`${idx + 1}`] ?? idx + 1}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>

            {/* Footer */}
            <div className='flex items-center justify-between border-t border-border px-5 py-3'>
              <span className='text-xs text-muted-foreground/60'>
                {selectedCard.messageCount} messages summarized
              </span>
              <div className='flex items-center gap-3'>
                {buildAskAIThreadInfo(selectedCard) && (
                  <Button
                    variant='link'
                    size='inline'
                    type='button'
                    onClick={() => handleAskAIAboutRecapReference(selectedCard)}
                    className="text-xs [&_svg:not([class*='size-'])]:size-[13px] inline-flex items-center gap-1"
                    data-track-category='AILanding'
                    data-track-name='AskAIRecapReference'
                  >
                    <XyneAIStar size={13} />
                    Ask AI
                  </Button>
                )}
                <Button
                  className='text-xs'
                  variant='link'
                  size='inline'
                  type='button'
                  onClick={() => {
                    setSelectedCard(null);
                    void navigate('/chat/dir/recap');
                  }}
                  data-track-category='AILanding'
                  data-track-name='ViewAllFromRecapPreview'
                >
                  View all recaps
                </Button>
              </div>
            </div>
          </div>
        )}
      </Dialog>

      {/* Full recap panel modal — opened via "View all" */}
      <Dialog
        open={isRecapModalOpen}
        onOpenChange={setIsRecapModalOpen}
        title='Recap'
        size='3xl'
        className='h-[80vh]'
      >
        <div className='h-[80vh]'>
          <RecapPanel />
        </div>
      </Dialog>
    </div>
  );
};

// ─── Error boundary ───────────────────────────────────────────────────────────
// Prevents a hook failure inside AILandingHero from crashing the entire XyneAISidebar.

interface AILandingHeroErrorBoundaryState {
  hasError: boolean;
}

export class AILandingHeroErrorBoundary extends Component<
  { children: ReactNode },
  AILandingHeroErrorBoundaryState
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): AILandingHeroErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error): void {
    logger.error(LogEvent.FRONTEND_ERROR, {
      type: 'migrated_console_error',
      message: String('AILandingHero failed to render:'),
      error: error,
    });
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className='flex-1 flex flex-col items-center justify-center gap-3 text-center px-8'>
          <p className='text-sm text-muted-foreground'>
            Something went wrong loading the AI assistant.
          </p>
          <Button
            className='text-xs'
            variant='link'
            size='inline'
            type='button'
            onClick={() => this.setState({ hasError: false })}
            data-track-category='AILanding'
            data-track-name='RetryAfterError'
          >
            Try again
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}
