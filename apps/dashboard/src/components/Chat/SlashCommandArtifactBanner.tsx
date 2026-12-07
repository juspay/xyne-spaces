import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, TriangleAlert, X } from 'lucide-react';
import { useSelector } from '@xstate/react';
import { useMatches, useNavigate } from 'react-router-dom';
import { getSlashCommandArtifactDiagnosticKey } from '@xyne/shared';
import { useCallJoinOrInitiate } from '../../hooks/useCallJoinOrInitiate';
import { useChannel } from '../../hooks/useChannels';
import { useChannelDisplayName } from '../../hooks/useChannelDisplayName';
import { useAuthContextValues } from '../../hooks/useAuth';
import { useRouteContext } from '../../hooks/useRouteContext';
import { useUsersById } from '../../hooks/useUsers';
import { formatElapsedTime as formatMessageAge } from '../../utils/dateUtils';
import { stripFlowMarkup } from '../../utils/flowPreview';
import { getUserDisplayName } from '../../utils/userDisplayName';
import { roomActor } from '../../machines/roomMachine';
import { Event, logger } from '../../utils/logger';
import {
  useSlashCommandArtifactSideEffects,
  type SlashCommandArtifactBannerItem,
} from './SlashCommandArtifactSideEffects';
import { buildSlashCommandArtifactRoute } from './SlashCommandArtifacts';
import { isDMChannel } from './ChatDirectory/ChatDirectory.utils';
import { PhoneDefault } from '@xyne/icons';
import { Popover } from '../ui/Popover/Popover';
import { cn } from '../../utils/classNames';

export const getVisibleSlashCommandArtifactBanners = (
  items: readonly SlashCommandArtifactBannerItem[],
  activeChannelId: string | undefined,
): SlashCommandArtifactBannerItem[] => items.filter(item => item.channelId !== activeChannelId);

/** Rail button for open incidents; sits in the AppSidebar icon stack. */
export const SlashCommandArtifactBanner = ({
  className,
}: {
  className?: string;
}): React.JSX.Element | null => {
  const navigate = useNavigate();
  const { baseRoute } = useRouteContext();
  const routeMatches = useMatches();
  const activeChannelId = useMemo(
    () =>
      [...routeMatches]
        .reverse()
        .map(match => match.params['channelId'])
        .find((channelId): channelId is string => typeof channelId === 'string'),
    [routeMatches],
  );
  const { bannerItems } = useSlashCommandArtifactSideEffects();
  const [currentBannerId, setCurrentBannerId] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const currentCallId = useSelector(roomActor, state => state.context.externalId);
  const { joinCall } = useCallJoinOrInitiate();
  const { userID } = useAuthContextValues();

  const visibleItems = useMemo(
    () => getVisibleSlashCommandArtifactBanners(bannerItems, activeChannelId),
    [activeChannelId, bannerItems],
  );

  useEffect(() => {
    if (visibleItems.length === 0) {
      setCurrentBannerId(null);
      setIsOpen(false);
      return;
    }
    setCurrentBannerId(currentId =>
      currentId && visibleItems.some(item => item.id === currentId)
        ? currentId
        : (visibleItems[0]?.id ?? null),
    );
  }, [visibleItems]);

  const currentIndex = Math.max(
    0,
    visibleItems.findIndex(item => item.id === currentBannerId),
  );
  const item = visibleItems[currentIndex];
  const channel = useChannel(item?.channelId ?? '');
  const { displayName: channelDisplayName } = useChannelDisplayName(channel, userID);
  const usersById = useUsersById();
  // The stored preview is the raw Flow body, so its mention/link tokens would
  // otherwise render verbatim as `<broadcast:channel> <userid:…>`.
  const messagePreview = useMemo(
    () =>
      stripFlowMarkup(item?.messagePreview ?? '', userId => {
        const user = usersById.get(userId);
        return user ? getUserDisplayName(user) : undefined;
      }),
    [item?.messagePreview, usersById],
  );
  if (!item) return null;

  const isInThisCall = currentCallId === item.activeCallExternalId;
  const channelLabel = `${channel && isDMChannel(channel.scopeType) ? '' : '#'}${
    channelDisplayName || 'channel'
  }`;
  const showPagination = visibleItems.length > 1;
  const paginate = (direction: -1 | 1): void => {
    const nextIndex = (currentIndex + direction + visibleItems.length) % visibleItems.length;
    const nextItem = visibleItems[nextIndex];
    setCurrentBannerId(nextItem?.id ?? null);
    logger.info(Event.SLASH_COMMAND_ARTIFACT_ACTION, {
      action: direction === -1 ? 'previous_banner' : 'next_banner',
      artifactKey: getSlashCommandArtifactDiagnosticKey(nextItem?.messageId),
      bannerCount: visibleItems.length,
    });
  };

  const viewArtifact = (): void => {
    const path = buildSlashCommandArtifactRoute({
      baseRoute,
      channelId: item.channelId,
      conversationId: item.conversationId,
      messageId: item.messageId,
      isInitialMessage: item.isInitialMessage,
    });
    setIsOpen(false);
    logger.info(Event.SLASH_COMMAND_ARTIFACT_ACTION, {
      action: 'view_artifact',
      artifactKey: getSlashCommandArtifactDiagnosticKey(item.messageId),
      channelKey: getSlashCommandArtifactDiagnosticKey(item.channelId),
      isInitialMessage: item.isInitialMessage,
    });
    void navigate(path, {
      state: {
        activityNavigationNonce: Date.now(),
        linkedItemCreatedAt: item.messageCreatedAt,
      },
    });
  };

  const trackingMetadata = JSON.stringify({
    artifactKey: getSlashCommandArtifactDiagnosticKey(item.messageId),
    channelKey: getSlashCommandArtifactDiagnosticKey(item.channelId),
  });

  return (
    <Popover
      open={isOpen}
      onOpenChange={setIsOpen}
      side='right'
      align='start'
      sideOffset={8}
      collisionPadding={12}
      onOpenAutoFocus={e => e.preventDefault()}
      className='flex w-[344px] max-w-[calc(100vw-70px)] flex-col gap-2 rounded-xl border-warning/40 p-3'
      trigger={
        <button
          type='button'
          title={`Active ${item.definition.badge}`}
          className={cn(
            'relative mb-2 flex size-8 cursor-pointer items-center justify-center rounded-lg border text-warning transition-colors',
            isOpen
              ? 'border-warning/40 bg-warning/20'
              : 'border-transparent bg-warning/10 hover:bg-warning/20',
            className,
          )}
          aria-label={`${visibleItems.length} active slash command artifact${visibleItems.length === 1 ? '' : 's'}`}
          data-track-category='SLASH_COMMAND_ARTIFACT'
          data-track-name='TOGGLE_BANNER_POPOVER'
        >
          <TriangleAlert className='size-4' strokeWidth={2} />
          <span className='absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warning px-[4px] text-[11px] font-semibold text-warning-foreground'>
            {visibleItems.length > 99 ? '99+' : visibleItems.length}
          </span>
        </button>
      }
    >
      <div
        role='group'
        aria-label={`${item.definition.badge} alert in ${channelLabel}`}
        className='flex min-w-0 items-center gap-2'
      >
        <span className='relative flex size-2 shrink-0'>
          <span className='absolute inline-flex size-full animate-ping rounded-full bg-warning opacity-60 motion-reduce:animate-none' />
          <span className='relative inline-flex size-2 rounded-full bg-warning' />
        </span>
        <span className='shrink-0 rounded-md bg-warning px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-warning-foreground'>
          {item.definition.badge}
        </span>
        <span className='min-w-0 flex-1 truncate text-sm font-semibold'>{channelLabel}</span>
        <span className='shrink-0 text-xs text-muted-foreground'>
          {formatMessageAge(item.messageCreatedAt)}
        </span>
        <button
          type='button'
          onClick={() => setIsOpen(false)}
          className='-mr-1 flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground'
          aria-label='Close slash command artifact alerts'
          data-track-category='SLASH_COMMAND_ARTIFACT'
          data-track-name='CLOSE_BANNER_POPOVER'
        >
          <X className='size-3' />
        </button>
      </div>

      <p className='min-w-0 truncate text-sm' title={messagePreview}>
        {messagePreview}
      </p>

      <div className='flex items-end justify-between gap-2'>
        <div className='flex min-w-0 items-center gap-2'>
          <button
            type='button'
            onClick={viewArtifact}
            className='flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold hover:bg-accent hover:text-accent-foreground'
            data-track-category='SLASH_COMMAND_ARTIFACT'
            data-track-name='VIEW_FROM_BANNER'
            data-track-metadata={trackingMetadata}
          >
            {item.definition.viewActionLabel}
            <ArrowRight className='size-3' />
          </button>

          {item.activeCallExternalId && (
            <button
              type='button'
              onClick={() => {
                if (!isInThisCall) {
                  setIsOpen(false);
                  logger.info(Event.SLASH_COMMAND_ARTIFACT_ACTION, {
                    action: 'join_call_from_banner',
                    artifactKey: getSlashCommandArtifactDiagnosticKey(item.messageId),
                    callKey: getSlashCommandArtifactDiagnosticKey(item.activeCallExternalId),
                  });
                  joinCall({ callId: item.activeCallExternalId! });
                }
              }}
              disabled={isInThisCall}
              data-ph-capture-attribute-track-id='join_call_from_banner'
              className='flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg bg-warning px-2.5 text-xs font-semibold text-warning-foreground hover:bg-warning/90 disabled:cursor-default disabled:opacity-70'
              data-track-category='SLASH_COMMAND_ARTIFACT'
              data-track-name='JOIN_CALL_FROM_BANNER'
              data-track-metadata={JSON.stringify({
                artifactKey: getSlashCommandArtifactDiagnosticKey(item.messageId),
                channelKey: getSlashCommandArtifactDiagnosticKey(item.channelId),
                callKey: getSlashCommandArtifactDiagnosticKey(item.activeCallExternalId),
              })}
            >
              <PhoneDefault className='size-3' />
              {isInThisCall ? 'In call' : 'Join call'}
            </button>
          )}
        </div>

        {showPagination && (
          <div className='flex h-[30px] shrink-0 items-center overflow-hidden rounded-lg border border-border bg-background'>
            <button
              type='button'
              onClick={() => paginate(-1)}
              className='flex h-full w-7 items-center justify-center hover:bg-accent'
              aria-label='Previous slash command artifact banner'
              data-track-category='SLASH_COMMAND_ARTIFACT'
              data-track-name='PREVIOUS_BANNER'
            >
              <ChevronLeft className='size-3' />
            </button>
            <span className='min-w-8 text-center text-xs font-medium'>
              {currentIndex + 1} / {visibleItems.length}
            </span>
            <button
              type='button'
              onClick={() => paginate(1)}
              className='flex h-full w-7 items-center justify-center hover:bg-accent'
              aria-label='Next slash command artifact banner'
              data-track-category='SLASH_COMMAND_ARTIFACT'
              data-track-name='NEXT_BANNER'
            >
              <ChevronRight className='size-3' />
            </button>
          </div>
        )}
      </div>
    </Popover>
  );
};
