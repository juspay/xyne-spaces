import { useState, useSyncExternalStore } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { toast } from 'sonner';
import { ASSIGNMENT_OFFLINE_UNTIL, type AssignmentAvailability } from '@xyne/shared';

import { useTheme } from './useTheme';
import { useAiLaunchPreference } from './useAiLaunchPreference';
import { useAppModeCollapseSidebar } from './useAppModeCollapseSidebar';
import { useDebugSettings } from './useDebugSettings';
import { useEnterSendsMessage } from './useEnterSendsMessage';
import { useDefaultFormattingToolbarOpen } from './useDefaultFormattingToolbarOpen';
import { useShowThreadTags } from './useShowThreadTags';
import { useShowChannelAgentThreads } from './useShowChannelAgentThreads';
import { useStreamsVisibility } from './useStreamsVisibility';
import { useSummaryModelPreference } from './useSummaryModelPreference';
import { useRecordingDefaultSummaryTemplate } from './useRecordingDefaultSummaryTemplate';
import { useSearchMode } from './useSearchMode';
import { useThreadBroadcastMentions } from './useThreadBroadcastMentions';
import { useCallJoinSettings } from './useCallJoinSettings';
import { useCallMediaQualitySettings } from './useCallMediaQualitySettings';
import { useRecordingDefaultLayout } from './useRecordingDefaultLayout';
import { useRecordingVersion } from './useRecordingVersion';
import { useRecordingStore } from './useRecordingStore';
import { useCallsVersion } from './useCallsVersion';
import {
  getLinkOpenExternalDefault,
  setLinkOpenExternalDefault,
  subscribeLinkOpenPref,
} from '../utils/openLink';
import { useZero } from './useZero';
import { useSelf } from './useUsers';
import { useCurrentUserAssignmentState } from './useAssignmentState';
import { useConfirmDialog } from './useConfirmDialog';
import { useCachedQuery } from './useCachedQuery';

import { isElectronApp } from '../utils/electronApp';
import { webviewActor } from '../machines/webviewMachine';
import { mutators } from '../zero/mutators';
import { queries } from '../zero/queries';
import { apiInstance } from '../services/clients/apiClient';

export function usePreferencesState(enabled: boolean) {
  const user = useSelf();
  const zero = useZero();
  const serverCalendarVisibility = (user as { calendarVisibility?: string } | null)
    ?.calendarVisibility;
  const [calendarVisibility, setCalendarVisibilityState] = useState<string | undefined>(
    serverCalendarVisibility,
  );
  const { theme, changeTheme } = useTheme();
  const { aiLandingDefault, setAiLandingDefault } = useAiLaunchPreference();
  const { appModeCollapseSidebar, setAppModeCollapseSidebar } = useAppModeCollapseSidebar();
  const { settings: debugSettings, toggleSendIndicators } = useDebugSettings();
  const { enterSendsMessage, setEnterSendsMessage } = useEnterSendsMessage();
  const { defaultFormattingToolbarOpen, setDefaultFormattingToolbarOpen } =
    useDefaultFormattingToolbarOpen();
  const { showThreadTags, setShowThreadTags } = useShowThreadTags();
  const { showChannelAgentThreads, setShowChannelAgentThreads } = useShowChannelAgentThreads();
  const { showStreams, setShowStreams } = useStreamsVisibility();
  const { summaryModelPreference, setSummaryModelPreference } = useSummaryModelPreference();
  const { defaultSummaryTemplateId, setDefaultSummaryTemplateId } =
    useRecordingDefaultSummaryTemplate();
  const { searchMode } = useSearchMode();
  const { allowThreadBroadcastMentions, setAllowThreadBroadcastMentions } =
    useThreadBroadcastMentions();
  const {
    joinMuted: callJoinMuted,
    joinWithoutVideo: callJoinWithoutVideo,
    setJoinMuted: setCallJoinMuted,
    setJoinWithoutVideo: setCallJoinWithoutVideo,
  } = useCallJoinSettings();
  const {
    videoQuality: callVideoQuality,
    screenShareQuality: callScreenShareQuality,
    setVideoQuality: setCallVideoQuality,
    setScreenShareQuality: setCallScreenShareQuality,
  } = useCallMediaQualitySettings();
  const { recordingDefaultLayout, setRecordingDefaultLayout } = useRecordingDefaultLayout();
  const { recordingVersion, setRecordingVersion } = useRecordingVersion();
  const recordingStatus = useRecordingStore(context => context.status);
  const canSwitchRecordingVersion = recordingStatus === 'idle' || recordingStatus === 'error';
  const { callsVersion, setCallsVersion } = useCallsVersion();
  const linksOpenExternalByDefault = useSyncExternalStore(
    subscribeLinkOpenPref,
    getLinkOpenExternalDefault,
  );
  const { isCurrentlyUnavailable, availability, unavailableUntil, isActiveInAtLeastOneGroup } =
    useCurrentUserAssignmentState();

  const [userProfile] = useCachedQuery(queries.getUserProfile({ userId: user?.id ?? '' }), {
    enabled: !!user?.id && enabled,
  });
  const hasVoiceSignature = userProfile?.hasVoiceSignature ?? false;

  const [isAssignmentModalOpen, setIsAssignmentModalOpen] = useState(false);
  const { confirm: confirmAvailability, ConfirmDialog: AvailabilityConfirmDialog } =
    useConfirmDialog();
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);

  const writeAssignmentUnavailableUntil = (until: number | null): void => {
    zero.mutate(
      mutators.userPresence.upsert({
        assignmentUnavailableUntil: until,
        timestamp: Date.now(),
        presenceId: uuidv4(),
      }),
    );
  };

  // Break needs an end time, so it opens its dialog; Online and Offline are confirmed first.
  const changeAssignmentAvailability = async (next: AssignmentAvailability): Promise<void> => {
    if (!user?.id || next === availability) return;
    if (next === 'BREAK') {
      setIsAssignmentModalOpen(true);
      return;
    }
    const confirmed = await confirmAvailability(
      next === 'ONLINE'
        ? {
            title: 'Go online?',
            description:
              "You'll start getting new tickets again, and your on-call and active settings from before you paused come back.",
            confirmLabel: 'Go online',
          }
        : {
            title: 'Go offline?',
            description:
              "You won't get new tickets until you go online again. Your open tickets will be handed to other members in groups that allow it; in other groups they stay with you.",
            confirmLabel: 'Go offline',
            variant: 'destructive',
          },
    );
    if (!confirmed) return;
    if (next === 'ONLINE') {
      void apiInstance
        .post('/user-assignment-state/toggle', { isUnavailable: false })
        .then(() => writeAssignmentUnavailableUntil(null))
        .catch(() => toast.error('Failed to go online'));
      return;
    }
    void apiInstance
      .post('/user-assignment-state/toggle', {
        isUnavailable: true,
        unavailableUntil: ASSIGNMENT_OFFLINE_UNTIL,
        reassignExistingTickets: true,
      })
      .then(() => writeAssignmentUnavailableUntil(ASSIGNMENT_OFFLINE_UNTIL))
      .catch(() => toast.error('Failed to go offline'));
  };

  const openChangelog = (e: React.MouseEvent): void => {
    const changelogUrl = import.meta.env.VITE_API_URL.replace('/api', '/changelog');
    if (isElectronApp()) {
      if (e.metaKey || e.ctrlKey) {
        window.electronAPI?.openExternal?.(changelogUrl);
      } else {
        webviewActor.send({ type: 'ADD_TAB', url: changelogUrl });
        webviewActor.send({ type: 'OPEN' });
      }
    } else {
      window.open(changelogUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const copyClientId = (id: string, label: string): void => {
    navigator.clipboard
      .writeText(id)
      .then(() => toast.success(`${label} copied to clipboard`))
      .catch(() => toast.error(`Failed to copy ${label}`));
  };

  const updateCalendarVisibility = (checked: boolean): void => {
    const next = checked ? 'PUBLIC' : 'PRIVATE';
    const prev = calendarVisibility;
    setCalendarVisibilityState(next);
    void apiInstance.patch('/users/me/calendar-visibility', { visibility: next }).catch(() => {
      setCalendarVisibilityState(prev);
      toast.error('Failed to update calendar visibility');
    });
  };

  return {
    user,
    theme,
    changeTheme,
    aiLandingDefault,
    appModeCollapseSidebar,
    setAppModeCollapseSidebar,
    setAiLandingDefault,
    debugSettings,
    toggleSendIndicators,
    enterSendsMessage,
    defaultFormattingToolbarOpen,
    setDefaultFormattingToolbarOpen,
    showThreadTags,
    showChannelAgentThreads,
    setShowChannelAgentThreads,
    showStreams,
    setShowStreams,
    setShowThreadTags,
    summaryModelPreference,
    setSummaryModelPreference,
    defaultSummaryTemplateId,
    setDefaultSummaryTemplateId,
    setEnterSendsMessage,
    searchMode,
    allowThreadBroadcastMentions,
    setAllowThreadBroadcastMentions,
    linksOpenExternalByDefault,
    setLinksOpenExternalByDefault: setLinkOpenExternalDefault,
    hasVoiceSignature,
    isCurrentlyUnavailable,
    availability,
    unavailableUntil,
    isActiveInAtLeastOneGroup,
    isAssignmentModalOpen,
    setIsAssignmentModalOpen,
    isVoiceModalOpen,
    setIsVoiceModalOpen,
    changeAssignmentAvailability,
    AvailabilityConfirmDialog,
    openChangelog,
    copyClientId,
    calendarVisibility,
    serverCalendarVisibility,
    updateCalendarVisibility,
    callJoinMuted,
    callJoinWithoutVideo,
    setCallJoinMuted,
    setCallJoinWithoutVideo,
    callVideoQuality,
    callScreenShareQuality,
    setCallVideoQuality,
    setCallScreenShareQuality,
    recordingDefaultLayout,
    setRecordingDefaultLayout,
    recordingVersion,
    setRecordingVersion,
    canSwitchRecordingVersion,
    callsVersion,
    setCallsVersion,
  };
}

export type PreferencesState = ReturnType<typeof usePreferencesState>;
