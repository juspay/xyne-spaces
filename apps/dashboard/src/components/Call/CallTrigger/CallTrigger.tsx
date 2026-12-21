import React, { ReactElement } from 'react';
import type { SdlcCallLink } from '@xyne/shared';
import { PhoneDefault, PhoneCancel } from '@xyne/icons';
import { useCallActions } from '../../../hooks/useCallActions';
import { cn } from '../../../utils/classNames';
import Tooltip from '../../ui/Tooltip';
import { ShortcutHint, ariaKeyShortcuts } from '../../ui/ShortcutHint';
import { ChannelScopeType } from '@xyne/shared';
import { CallConfirmationModal } from '../CallConfirmationModal';
import { useCallConfirmation } from '../../../hooks/useCallConfirmation';
import { useShortcutById } from '../../../shortcuts';
import { usePlatform } from '../../../hooks/usePlatform';
import { Button } from '@/components/ui/Button';

interface CallTriggerProps {
  channelId: string;
  targetUserIds?: string[] | undefined;
  children?: ReactElement;
  className?: string;
  scopeType?: ChannelScopeType | undefined;
  channelName?: string | undefined;
  participantCount?: number | undefined;
  callDisplayName?: string; // Display name for CallKit (DM: participant name, Channel: channel name)
  conversationId?: string; // Optional: for thread-initiated calls
  sdlcLink?: SdlcCallLink | undefined; // Optional: SDLC entity to link the call to
  isMember: boolean; // Whether the current user is a member of the channel
  /**
   * Which surface rendered this trigger, for analytics. The same component backs
   * the chat header, the mobile header and the SDLC repo header, so without this
   * every start-call click arrives as one indistinguishable `Call_Trigger` row.
   */
  trackSource?: string;
}

/**
 * CallTrigger component
 *
 * A reusable component for triggering calls in a channel.
 * Handles all call logic including joining, leaving, and initiating calls.
 *
 * @param channelId - The ID of the channel for which the call is being triggered
 * @param targetUserIds - Optional array of target user IDs for inviting specific users
 * @param children - Optional custom trigger element. If not provided, uses default Button
 * @param className - Optional additional CSS classes for the trigger
 * @param scopeType - The scope type of the channel (DM, GROUP_DM, DEFAULT, etc.)
 */
export const CallTrigger: React.FC<CallTriggerProps> = ({
  channelId,
  targetUserIds,
  className,
  scopeType,
  channelName,
  participantCount,
  callDisplayName,
  conversationId,
  sdlcLink,
  isMember,
  trackSource = 'chat_header',
}) => {
  const {
    handleCallClick,
    hasActiveCallInChannel,
    isUserInCurrentChannelCall,
    isInCall,
    isUserInChannelCallElsewhere,
  } = useCallActions({
    channelId,
    targetUserIds,
    callDisplayName,
    conversationId,
    sdlcLink,
  });

  const { showConfirmModal, modalContent, handleCallAction, handleConfirmCall, closeModal } =
    useCallConfirmation({
      scopeType,
      channelName,
      participantCount,
      hasActiveCallInChannel,
      isUserInCurrentChannelCall,
      isInCall,
    });

  const handleButtonClick = (): void => {
    handleCallAction(handleCallClick);
  };

  // Keyboard shortcut for huddle toggle (Cmd+Shift+H)
  useShortcutById('huddle.toggle', handleButtonClick);

  const { isMobile } = usePlatform();
  const usesCustomTriggerStyle = Boolean(className?.trim());
  const isActiveCallByOthers = hasActiveCallInChannel && !isUserInCurrentChannelCall && !isMobile;

  // Check if user is alone in the channel
  const isAlone = participantCount === 1;

  // Check if user is not a member of the channel
  const isNotMember = !isMember;

  // Determine tooltip content based on call state
  const tooltipContent = isNotMember
    ? 'You need to be a part of the channel to start a call'
    : isAlone
      ? 'You are the only one here'
      : hasActiveCallInChannel
        ? isUserInCurrentChannelCall
          ? 'Leave call'
          : isUserInChannelCallElsewhere
            ? 'Switch'
            : 'Join ongoing call'
        : isInCall
          ? 'End current call and start new one'
          : 'Start audio call';

  // Default Button trigger
  return (
    <>
      <Tooltip
        content={
          isAlone || isNotMember ? (
            tooltipContent
          ) : (
            <span className='flex items-center gap-2'>
              {tooltipContent}
              <ShortcutHint shortcut='huddle.toggle' />
            </span>
          )
        }
        side='left'
      >
        <Button
          variant={
            isActiveCallByOthers
              ? 'default'
              : isMobile || usesCustomTriggerStyle
                ? 'outline'
                : 'ghost'
          }
          size='iconSm'
          onClick={handleButtonClick}
          disabled={isAlone || isNotMember}
          aria-label={tooltipContent}
          aria-keyshortcuts={isAlone || isNotMember ? undefined : ariaKeyShortcuts('huddle.toggle')}
          data-testid='start-call-button'
          data-track-category='CALLS'
          data-track-name='Call_Trigger'
          data-track-metadata={JSON.stringify({
            hasActiveCall: hasActiveCallInChannel,
            isInCall,
            channelId: channelId,
            targetUserIds,
            source: trackSource,
            scopeType,
            participantCount,
          })}
          className={cn(
            // Desktop default: matches the other header action buttons (28px ghost)
            !isMobile && !usesCustomTriggerStyle && 'size-7',
            // Desktop custom trigger: keep the bordered pill
            !isMobile && usesCustomTriggerStyle && 'h-full w-full p-2',
            // Mobile: floating rounded button
            isMobile && 'size-auto h-full rounded-full',
            isMobile && (usesCustomTriggerStyle ? 'w-full p-2' : 'p-3'),
            // Active call in channel (started by someone else): green filled
            isActiveCallByOthers &&
              'border-status-success bg-status-success text-background hover:bg-status-success hover:text-background hover:opacity-90',
            // A disabled trigger keeps pointer events so its tooltip still shows why it is disabled.
            'disabled:pointer-events-auto disabled:cursor-not-allowed',
            className,
          )}
        >
          {isUserInCurrentChannelCall ? (
            <PhoneCancel
              size={16}
              className={cn(
                isMobile && 'h-6! w-6!',
                !usesCustomTriggerStyle && isMobile ? 'text-foreground' : 'text-destructive',
              )}
            />
          ) : (
            <PhoneDefault size={16} className={cn(isMobile && 'h-6! w-6!')} />
          )}
        </Button>
      </Tooltip>

      <CallConfirmationModal
        isOpen={showConfirmModal}
        onClose={closeModal}
        onConfirm={() => handleConfirmCall(handleCallClick)}
        title={modalContent.title}
        subtitle={modalContent.subtitle}
        description={modalContent.description}
      />
    </>
  );
};
