import { FC, ReactElement, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Palette,
  Layers,
  Bell,
  PauseCircle,
  Mic,
  MessageSquare,
  Globe,
  Zap,
  Code2,
  Copy,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Calendar,
  AudioLines,
  Monitor,
  Smartphone,
  LayoutGrid,
  Inbox,
  PanelTop,
  MessageSquareMore,
  Shield,
  Eye,
  EyeOff,
  ChevronDown,
  Check,
} from 'lucide-react';
import { PhoneDefault, ResolutionQualityHd, Spinner } from '@xyne/icons';
import {
  NotificationLevel,
  MAX_NOTIFICATION_KEYWORDS,
  MAX_NOTIFICATION_KEYWORD_LENGTH,
} from '@xyne/shared';
import { apiInstance } from '../../../services/clients/apiClient';
import { format } from 'date-fns';

import { Dialog } from '../../ui/Dialog/Dialog';
import { Switch } from '../../ui/Switch';
import { RadioGroup, Radio } from '../../ui/RadioGroup';
import { Button } from '../../ui/Button/Button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '../../ui/dropdown-menu';
import { Tooltip } from '../../ui/Tooltip';

import { usePlatform } from '../../../hooks/usePlatform';
import type { Theme } from '../../../hooks/useTheme';

import { cn } from '../../../utils/classNames';
import { isElectronApp } from '../../../utils/electronApp';
import { detectReactNativeWebView, reactNativeBridge } from '../../../utils/reactNativeBridge';
import { linkOpenPrefIsRelevant } from '../../../utils/openLink';
import { setAgentItemsOpenMode, useAgentItemsOpenMode } from '../../../utils/agentItemsOpenMode';
import { setLiveAppPreviews, useLiveAppPreviews } from '../../../utils/liveAppPreviews';
import { logger } from '../../../utils/logger';

import { MeetingDetectionToggle } from '../MeetingDetectionToggle';
import { MenuBarIconToggle } from '../MenuBarIconToggle';
import { RecordingPillToggle } from '../RecordingPillToggle';
import { CallWindowToggle } from '../CallWindowToggle';
import { ClawOverlayToggle } from '../ClawOverlayToggle';
import { DailyBriefToggle } from '../DailyBriefToggle';
import { IntentSuggestionsToggle } from '../IntentSuggestionsToggle';
import { UpdateAssignmentStatusModal } from '../../AppSidebar/UpdateAssignmentStatusModal';
import { VoiceSignatureModal } from '../VoiceSignatureModal/VoiceSignatureModal';
import { useGlobalNotificationSettings } from '../../../hooks/useGlobalNotificationSettings';
import { useNotificationKeywords } from '../../../hooks/useNotificationKeywords';
import { Badge } from '../../ui/Badge/Badge';

import { usePreferencesState, type PreferencesState } from '../../../hooks/usePreferencesState';
// Disabled (LLM)
// import { useSummaryTemplates } from '../../../hooks/useSummaryTemplates';
import {
  CALL_MEDIA_QUALITY_OPTIONS,
  type CallMediaQuality,
} from '../../../hooks/useCallMediaQualitySettings';
import { useMaxCameraHeight, filterQualityOptionsByMax } from '../../../hooks/useMaxCameraQuality';
import { useParams } from 'react-router-dom';
import { ChannelScopeType } from '@xyne/shared';
import { useChannelPublishedApps } from '../../../hooks/useChannelPublishedApps';
import { AI_TOOLBAR_PATH, useAiLaunchPreference } from '../../../hooks/useAiLaunchPreference';
import {
  toolbarItemsStore,
  inboxItemsStore,
  messageActionsStore,
  useChannelTabsStore,
  useEnsureAppSnapshots,
  type BarItemsStore,
} from '../../../hooks/barItems';
import { isChannelTabsCustomizable } from '../../Chat/ConversationPannel/ConversationPannel.utils';
import { useAllVisibleChannels } from '../../../hooks/useChannels';
import { useLastVisitedChannel } from '../../../hooks/useLastVisitedChannel';
import ChannelIcon from '../../Chat/ChannelIcon/ChannelIcon';
import { Popover } from '../../ui/Popover/Popover';
import Input from '../../ui/Input/Input';
import { setUserPreference, useUserPreference } from '../../../machines/userPreferencesMachine';
import {
  MAX_RELATED_CONTEXT_DEBOUNCE_MS,
  MIN_RELATED_CONTEXT_DEBOUNCE_MS,
  clampDebounceMs,
} from '../../../hooks/useRelatedContext';
import {
  useToolbarBuiltIns,
  useInboxBuiltIns,
  useChannelTabBuiltIns,
  useChannelAppPublishing,
} from '../../BarCustomize';
import { BarCustomizer } from './BarCustomizer';
import { MessageBarPreview } from './MessageBarPreview';
import { MESSAGE_BAR_ACTIONS } from '../../Chat/HoverActionsToolbar/messageBarActions';
import { MAX_MESSAGE_BAR_ACTIONS } from '../../../constants/settings';
import { BrowserSection } from './BrowserSection';
import { OverlaysAndWidgetsSection } from '../../ArtifactSurfaces/OverlaysAndWidgetsSection';
import { searchSettings, findSettingElement, type SettingsSearchEntry } from './settingsSearch';
import { SettingsSearchInput } from './SettingsSearchInput';
import { SettingsSearchResults, settingsSearchOptionId } from './SettingsSearchResults';
import type { PreferenceSection, PreferencesProps, NavItem } from '.';
import { disconnectCalendar } from '../../../services/clients/calendarApi';
import { useMeetTranscripts } from '../../../hooks/useMeetTranscripts';
import { toast } from 'sonner';

// ─── Constants ──────────────────────────────────────────────────────────────
const NAV_ITEMS: NavItem[] = [
  { id: 'appearance', label: 'Appearance', icon: <Palette className='size-4' /> },
  {
    id: 'overlays',
    label: 'Overlays & widgets',
    icon: <Layers className='size-4' />,
    desktopOnly: true,
  },
  { id: 'notifications', label: 'Notifications', icon: <Bell className='size-4' /> },
  { id: 'availability', label: 'Availability', icon: <PauseCircle className='size-4' /> },
  { id: 'voice', label: 'Voice', icon: <Mic className='size-4' /> },
  { id: 'calls', label: 'Calls', icon: <PhoneDefault size={16} /> },
  { id: 'recordings', label: 'Recordings', icon: <AudioLines className='size-4' /> },
  {
    id: 'messaging',
    label: 'Messaging',
    icon: <MessageSquare className='size-4' />,
    desktopOnly: true,
  },
  { id: 'browser', label: 'Browser', icon: <Globe className='size-4' />, desktopOnly: true },
  { id: 'launch', label: 'Launch', icon: <Zap className='size-4' />, desktopOnly: true },
  {
    id: 'toolbar',
    label: 'Toolbar',
    icon: <LayoutGrid className='size-4' />,
    desktopOnly: true,
  },
  { id: 'inbox', label: 'Inbox', icon: <Inbox className='size-4' />, desktopOnly: true },
  {
    id: 'channelTabs',
    label: 'Channel tabs',
    icon: <PanelTop className='size-4' />,
    desktopOnly: true,
  },
  {
    id: 'messageActions',
    label: 'Message actions',
    icon: <MessageSquareMore className='size-4' />,
    desktopOnly: true,
  },
  { id: 'calendar', label: 'Calendar', icon: <Calendar className='size-4' /> },
  { id: 'password', label: 'Password', icon: <Shield className='size-4' /> },
  { id: 'developer', label: 'Developer', icon: <Code2 className='size-4' /> },
];

const THEMES: Array<{ id: Theme; label: string; bg: string }> = [
  { id: 'classic', label: 'Classic', bg: 'var(--theme-preview-classic)' },
  { id: 'summer_breeze', label: 'Summer Breeze', bg: 'var(--theme-preview-summer_breeze)' },
  { id: 'midnight', label: 'Midnight', bg: 'var(--theme-preview-midnight)' },
];

const SectionHeader: FC<{ title: string; subtitle: string }> = ({ title, subtitle }) => (
  <div>
    <p className='text-base font-semibold text-foreground'>{title}</p>
    <p className='text-sm text-muted-foreground mt-0.5'>{subtitle}</p>
  </div>
);

const KeyCap: FC<{ children: ReactNode }> = ({ children }) => (
  <kbd className='inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 text-[11px] font-medium leading-none text-foreground align-middle'>
    {children}
  </kbd>
);

const QualitySelect: FC<{
  id: string;
  label: string;
  value: CallMediaQuality;
  onChange: (value: CallMediaQuality) => void;
  options?: typeof CALL_MEDIA_QUALITY_OPTIONS;
  disabled?: boolean;
  action?: ReactNode;
}> = ({
  id,
  label,
  value,
  onChange,
  options = CALL_MEDIA_QUALITY_OPTIONS,
  disabled = false,
  action,
}) => {
  const selected = options.find(option => option.value === value) ?? options[0];
  return (
    <div className='flex items-center justify-between gap-4'>
      <span id={`${id}-label`} className='text-sm font-medium text-foreground'>
        {label}
      </span>
      <div className='flex items-center gap-2'>
        {action}
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <button
              id={id}
              type='button'
              disabled={disabled}
              aria-labelledby={`${id}-label ${id}`}
              className='flex h-8 min-w-40 items-center justify-between gap-2 rounded-md border border-border bg-background px-2 text-sm text-foreground focus:outline-hidden focus:ring-1 focus:ring-ring disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-background'
              data-track-category='PREFERENCES'
              data-track-name={id}
            >
              <span className='truncate'>
                {selected?.label}
                {selected && (
                  <span className='text-muted-foreground'> - {selected.description}</span>
                )}
              </span>
              <ChevronDown className='size-3.5 shrink-0 text-muted-foreground' />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='min-w-40'>
            {options.map(option => (
              <DropdownMenuItem
                key={option.value}
                onClick={() => onChange(option.value)}
                className='flex items-center justify-between gap-3'
                data-track-category='PREFERENCES'
                data-track-name={`${id}-${option.value}`}
              >
                <span>
                  {option.label}{' '}
                  <span className='text-muted-foreground'>- {option.description}</span>
                </span>
                {option.value === value && (
                  <Check className='size-3.5 shrink-0 text-primary' aria-hidden />
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
};

// ─── Appearance ─────────────────────────────────────────────────────────────
const AppearanceSection: FC<{ state: PreferencesState }> = ({ state }) => (
  <div className='space-y-4'>
    <SectionHeader title='Appearance' subtitle='Choose your theme' />
    <div className='flex gap-4 flex-wrap rounded-lg'>
      {THEMES.map(themeOption => (
        <button
          key={themeOption.id}
          onClick={() => state.changeTheme(themeOption.id)}
          className='flex flex-col items-center gap-1.5'
          data-track-category='PREFERENCES'
          data-track-name='SelectTheme'
          data-track-metadata={JSON.stringify({ themeId: themeOption.id })}
          data-testid={`theme-btn-${themeOption.id}`}
        >
          <div
            className='w-24 h-16 rounded-lg relative overflow-clip'
            style={{
              background: themeOption.bg,
              border:
                state.theme === themeOption.id
                  ? '2px solid hsl(var(--primary))'
                  : '2px solid transparent',
            }}
          >
            <div className='absolute left-1/3 top-1/3 w-full h-full bg-muted rounded-md border border-border shadow-md'>
              <div className='w-fit px-1 py-0.5 text-xs'>Aa</div>
            </div>
          </div>
          <span
            className={cn(
              'text-xs whitespace-nowrap',
              state.theme === themeOption.id ? 'text-primary font-medium' : 'text-muted-foreground',
            )}
          >
            {themeOption.label}
          </span>
        </button>
      ))}
    </div>
  </div>
);

// ─── Notifications ──────────────────────────────────────────────────────────
const GLOBAL_NOTIFICATION_LEVELS: Array<{ value: NotificationLevel; label: string }> = [
  { value: NotificationLevel.ALL, label: 'Everything' },
  { value: NotificationLevel.MENTIONS_ONLY, label: 'Mentions & DMs' },
];

const KEYWORD_ERROR_MESSAGES: Record<'duplicate' | 'too_long' | 'limit_reached', string> = {
  duplicate: 'This keyword is already in your list',
  too_long: `Keywords can be at most ${MAX_NOTIFICATION_KEYWORD_LENGTH} characters`,
  limit_reached: `Maximum ${MAX_NOTIFICATION_KEYWORDS} keywords`,
};

const NotificationKeywordsCard: FC = () => {
  const { keywords, addKeyword, removeKeyword } = useNotificationKeywords();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleAdd = (): void => {
    const result = addKeyword(draft);
    if (result.ok) {
      setDraft('');
      setError(null);
    } else if (result.reason !== 'empty') {
      setError(KEYWORD_ERROR_MESSAGES[result.reason]);
    }
  };

  return (
    <div className='p-3 rounded-lg border border-border bg-muted/30 space-y-2'>
      <p className='text-sm font-medium text-foreground'>Keywords</p>
      <p className='text-xs text-muted-foreground'>
        Get notified when these words appear in any channel you&apos;re in.
      </p>

      {keywords.length > 0 && (
        <div className='flex flex-wrap gap-2'>
          {keywords.map(keyword => (
            <Badge key={keyword} variant='primary' className='flex items-center gap-1.5 pr-1'>
              <span className='text-xs'>{keyword}</span>
              <button
                type='button'
                onClick={() => removeKeyword(keyword)}
                data-ph-capture-attribute-track-id='remove_notification_keyword'
                className='rounded-full p-0.5 transition-colors'
                aria-label={`Remove ${keyword}`}
                data-track-category='PREFERENCES'
                data-track-name='RemoveNotificationKeyword'
              >
                <X className='h-3 w-3' />
              </button>
            </Badge>
          ))}
        </div>
      )}

      <input
        type='text'
        value={draft}
        onChange={e => {
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleAdd();
          }
        }}
        placeholder='Add a keyword and press Enter'
        className='w-full px-2 py-1.5 text-xs rounded-md border border-border bg-background text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring'
        data-track-category='PREFERENCES'
        data-track-name='AddNotificationKeyword'
      />
      {error && <p className='text-xs text-destructive'>{error}</p>}
    </div>
  );
};

const NotificationsSection: FC<{ state: PreferencesState }> = () => {
  const settings = useGlobalNotificationSettings();
  return (
    <div className='space-y-4'>
      <SectionHeader title='Notifications' subtitle='Manage your notification preferences' />

      {/* Default notification levels */}
      <div className='p-3 rounded-lg border border-border bg-muted/30 space-y-3'>
        <p className='text-sm font-medium text-foreground'>Default notification level</p>
        <p className='text-xs text-muted-foreground'>
          Channel-level settings override these defaults.
        </p>

        {/* Desktop level */}
        <div className='space-y-1.5'>
          <div className='flex items-center gap-1.5 text-xs text-muted-foreground'>
            <Monitor className='size-3' />
            Desktop
          </div>
          <div className='flex gap-2'>
            {GLOBAL_NOTIFICATION_LEVELS.map(level => (
              <button
                key={level.value}
                onClick={() => settings.update({ globalDesktopNotificationLevel: level.value })}
                data-ph-capture-attribute-track-id='set_global_desktop_notification_level'
                data-ph-capture-attribute-level={level.value}
                data-track-category='PREFERENCES'
                data-track-name={`SetGlobalDesktopLevel_${level.value}`}
                className={cn(
                  'flex-1 px-2 py-1.5 text-xs rounded-md border transition-colors',
                  settings.globalDesktopNotificationLevel === level.value
                    ? 'bg-muted text-foreground border-border font-medium'
                    : 'bg-background text-muted-foreground border-border hover:bg-muted',
                )}
              >
                {level.label}
              </button>
            ))}
          </div>
        </div>

        {/* Mobile level */}
        <div className='space-y-1.5'>
          <div className='flex items-center gap-1.5 text-xs text-muted-foreground'>
            <Smartphone className='size-3' />
            Mobile
          </div>
          <div className='flex gap-2'>
            {GLOBAL_NOTIFICATION_LEVELS.map(level => (
              <button
                key={level.value}
                onClick={() => settings.update({ globalMobileNotificationLevel: level.value })}
                data-ph-capture-attribute-track-id='set_global_mobile_notification_level'
                data-ph-capture-attribute-level={level.value}
                data-track-category='PREFERENCES'
                data-track-name={`SetGlobalMobileLevel_${level.value}`}
                className={cn(
                  'flex-1 px-2 py-1.5 text-xs rounded-md border transition-colors',
                  settings.globalMobileNotificationLevel === level.value
                    ? 'bg-muted text-foreground border-border font-medium'
                    : 'bg-background text-muted-foreground border-border hover:bg-muted',
                )}
              >
                {level.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Toggle settings */}
      <div className='space-y-2'>
        <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
          <div>
            <p className='text-sm font-medium text-foreground'>@channel and @here mentions</p>
            <p className='text-xs text-muted-foreground mt-0.5'>
              Receive notifications for channel-wide mentions
            </p>
          </div>
          <Switch
            id='channel-wide-mentions'
            checked={settings.channelWideMentionsEnabled}
            onCheckedChange={checked => settings.update({ channelWideMentionsEnabled: checked })}
          />
        </div>

        <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
          <div>
            <p className='text-sm font-medium text-foreground'>Thread reply notifications</p>
            <p className='text-xs text-muted-foreground mt-0.5'>
              Receive notifications for replies in threads you follow
            </p>
          </div>
          <Switch
            id='thread-reply-notifications'
            checked={settings.threadReplyNotificationsEnabled}
            onCheckedChange={checked =>
              settings.update({ threadReplyNotificationsEnabled: checked })
            }
          />
        </div>

        <NotificationKeywordsCard />
      </div>
    </div>
  );
};

// ─── Availability ───────────────────────────────────────────────────────────
const AvailabilitySection: FC<{ state: PreferencesState }> = ({ state }) => (
  <div className='space-y-4'>
    <SectionHeader title='Availability' subtitle='Manage your ticket assignment availability' />
    {state.isActiveInAtLeastOneGroup || state.isCurrentlyUnavailable ? (
      <div className='space-y-1'>
        <div
          className={cn(
            'px-3 py-2 rounded-lg border transition-colors flex items-center justify-between gap-2',
            state.isCurrentlyUnavailable
              ? 'border-border bg-transparent hover:bg-muted'
              : 'border-border bg-muted hover:bg-border cursor-pointer',
          )}
          onClick={() => {
            if (!state.isCurrentlyUnavailable) state.setIsAssignmentModalOpen(true);
          }}
          role='button'
          tabIndex={0}
          onKeyDown={e => {
            if (!state.isCurrentlyUnavailable && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              state.setIsAssignmentModalOpen(true);
            }
          }}
          data-track-category='PREFERENCES'
          data-track-name='OpenAssignmentModal'
        >
          {state.isCurrentlyUnavailable ? (
            <div className='flex items-center gap-2 min-w-0 flex-1'>
              <PauseCircle className='size-4 shrink-0 text-muted-foreground' />
              <span className='text-sm font-medium text-foreground'>
                Paused from ticket assignment
              </span>
            </div>
          ) : (
            <div className='flex items-center gap-2 text-muted-foreground'>
              <PauseCircle className='size-4 shrink-0' />
              <span className='text-sm'>Pause from ticket assignment</span>
            </div>
          )}
          {state.isCurrentlyUnavailable && (
            <Button
              variant='ghost'
              size='lg'
              className='shrink-0 p-1 h-auto hover:bg-accent'
              title='Resume assignment'
              aria-label='Resume assignment'
              onClick={state.resumeAssignment}
              data-track-category='PREFERENCES'
              data-track-name='ResumeAssignment'
            >
              <X className='size-3 text-muted-foreground' />
            </Button>
          )}
        </div>
        {state.isCurrentlyUnavailable && state.unavailableUntil && (
          <p className='text-xs text-muted-foreground'>
            Until {format(new Date(state.unavailableUntil), 'dd/MM/yyyy hh:mm a')}
          </p>
        )}
      </div>
    ) : (
      <p className='text-sm text-muted-foreground'>You are not part of any assignment groups.</p>
    )}
  </div>
);

// ─── Voice ──────────────────────────────────────────────────────────────────
const VoiceSection: FC<{ state: PreferencesState }> = ({ state }) => (
  <div className='space-y-4'>
    <SectionHeader title='Voice' subtitle='Manage your voice signature for meetings' />
    <div className='flex items-center justify-between p-3 rounded-lg border border-border bg-muted/30'>
      <div className='flex items-center gap-3'>
        <div className='flex items-center justify-center w-9 h-9 rounded-md bg-muted border border-border shrink-0'>
          <Mic className='size-4 text-muted-foreground' />
        </div>
        <div>
          <p className='text-sm font-medium text-foreground'>Voice Signature</p>
          <p className='text-xs text-muted-foreground'>
            {state.hasVoiceSignature ? (
              <span className='flex items-center gap-1 text-green-600 dark:text-green-400'>
                <CheckCircle2 className='size-3' />
                Signature stored
              </span>
            ) : (
              'Not set'
            )}
          </p>
        </div>
      </div>
      <button
        type='button'
        onClick={() => state.setIsVoiceModalOpen(true)}
        className='text-xs px-3 py-1.5 rounded-md bg-muted border border-border text-foreground hover:bg-border transition-colors'
        data-track-category='PREFERENCES'
        data-track-name='OpenVoiceSignatureModal'
      >
        {state.hasVoiceSignature ? 'Update' : 'Set up'}
      </button>
    </div>
  </div>
);

// ─── Calls ──────────────────────────────────────────────────────────────────

/**
 * Transcripts of my Google Meet meetings, from one of two sources the deployment picks:
 * Xyne Automatic joining the meeting, or Meet's own transcript for the ones I organise.
 * Opt-in, and hidden unless the feature is switched on.
 */
const MeetTranscriptsToggle: FC = () => {
  const { available, source, meetTranscripts, setMeetTranscripts, error } = useMeetTranscripts();
  if (!available) return null;
  return (
    <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>Google Meet transcripts</p>
        {source === 'bot' ? (
          <p className='text-xs text-muted-foreground mt-0.5'>
            Xyne Automatic joins the Google Meet meetings on your calendar to take notes, and adds
            the transcript to the call afterwards. Everyone in the meeting sees it join, and anyone
            in the meeting can remove it.
          </p>
        ) : (
          <p className='text-xs text-muted-foreground mt-0.5'>
            For Google Meet meetings you organize, Xyne turns on Meet&apos;s transcription and adds
            the transcript to the call afterwards. Everyone in the meeting sees that it is being
            transcribed. If you connected your calendar before turning this on, disconnect and
            connect it again to grant access.
          </p>
        )}
        {error && (
          <p role='alert' className='text-xs text-destructive mt-1.5'>
            {error}
          </p>
        )}
      </div>
      <Switch
        id='meet-transcripts'
        aria-label='Google Meet transcripts'
        checked={meetTranscripts}
        onCheckedChange={setMeetTranscripts}
      />
    </div>
  );
};

const CallsSection: FC<{ state: PreferencesState }> = ({ state }) => {
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const {
    maxHeight: maxCameraHeight,
    isDetecting,
    detect: detectCameraQuality,
  } = useMaxCameraHeight();
  const videoQualityOptions = filterQualityOptionsByMax(
    CALL_MEDIA_QUALITY_OPTIONS,
    maxCameraHeight,
    state.callVideoQuality,
  );

  const handleDisconnectCalendar = async () => {
    setIsDisconnecting(true);
    try {
      await disconnectCalendar('GOOGLE');
      toast.success('Calendar disconnected. Reconnect to grant updated permissions.');
    } catch {
      toast.error('Failed to disconnect calendar. Please try again.');
    } finally {
      setIsDisconnecting(false);
    }
  };

  return (
    <div className='space-y-6'>
      <SectionHeader title='Calls' subtitle='Configure your default call join settings' />

      <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
        <div>
          <p className='text-sm font-medium text-foreground'>Join with microphone turned off</p>
          <p className='text-xs text-muted-foreground mt-0.5'>Mute your mic when joining a call</p>
        </div>
        <Switch
          id='call-join-muted'
          checked={state.callJoinMuted}
          onCheckedChange={state.setCallJoinMuted}
        />
      </div>

      <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
        <div>
          <p className='text-sm font-medium text-foreground'>Join with camera turned off</p>
          <p className='text-xs text-muted-foreground mt-0.5'>
            Disable your camera when joining a call
          </p>
        </div>
        <Switch
          id='call-join-without-video'
          checked={state.callJoinWithoutVideo}
          onCheckedChange={state.setCallJoinWithoutVideo}
        />
      </div>

      <div className='p-3 rounded-lg border border-border bg-muted/30 space-y-3'>
        <div>
          <p className='text-sm font-medium text-foreground'>Call media quality</p>
          <p className='text-xs text-muted-foreground mt-0.5'>
            Target capture quality for new camera and screen-share tracks.
          </p>
        </div>
        <QualitySelect
          id='call-video-quality'
          label='Video'
          value={state.callVideoQuality}
          onChange={state.setCallVideoQuality}
          options={videoQualityOptions}
          disabled={maxCameraHeight === null}
          action={
            maxCameraHeight === null && (
              <Tooltip content="Detect your camera's max supported resolution" side='top'>
                <Button
                  type='button'
                  variant='outline'
                  size='iconSm'
                  disabled={isDetecting}
                  onClick={detectCameraQuality}
                  aria-label='Detect camera quality'
                  data-track-category='PREFERENCES'
                  data-track-name='DetectCameraQuality'
                >
                  {isDetecting ? (
                    <Spinner className='size-3.5 animate-spin' />
                  ) : (
                    <ResolutionQualityHd className='size-4' />
                  )}
                </Button>
              </Tooltip>
            )
          }
        />
        <QualitySelect
          id='call-screen-share-quality'
          label='Screen share'
          value={state.callScreenShareQuality}
          onChange={state.setCallScreenShareQuality}
        />
      </div>

      <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
        <div>
          <p className='text-sm font-medium text-foreground'>Use new calls experience</p>
          <p className='text-xs text-muted-foreground mt-0.5'>
            Switch between the classic and redesigned calls list on this device.
          </p>
        </div>
        <Switch
          id='calls-version-v2'
          aria-label='Use new calls experience'
          checked={state.callsVersion === 'v2'}
          onCheckedChange={checked => state.setCallsVersion(checked ? 'v2' : 'v1')}
        />
      </div>

      <CallWindowToggle />

      <MenuBarIconToggle />

      <RecordingPillToggle />

      {/* Calendar connection */}
      <div className='pt-2'>
        <p className='text-sm font-semibold text-foreground'>Calendar</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          Disconnect to revoke access and reconnect with updated permissions.
        </p>
      </div>
      <MeetTranscriptsToggle />
      <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
        <div>
          <p className='text-sm font-medium text-foreground'>Disconnect Calendar</p>
          <p className='text-xs text-muted-foreground mt-0.5'>
            Stops calendar sync and clears the stored connection.
          </p>
        </div>
        <Button
          variant='outline'
          size='sm'
          disabled={isDisconnecting}
          onClick={() => void handleDisconnectCalendar()}
          trackId='disconnect_calendar'
          data-track-category='PREFERENCES'
          data-track-name='DisconnectCalendar'
        >
          {isDisconnecting ? 'Disconnecting…' : 'Disconnect'}
        </Button>
      </div>
    </div>
  );
};

const RecordingsSection: FC<{ state: PreferencesState }> = ({ state }) => (
  <div className='space-y-6'>
    <SectionHeader
      title='Recordings'
      subtitle='Configure how your recording summaries are generated'
    />

    <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>Use new recording experience</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          {state.canSwitchRecordingVersion
            ? 'Switch between the classic and redesigned recording interface on this device.'
            : 'Stop the active recording before switching experiences.'}
        </p>
      </div>
      <Switch
        id='recording-version-v2'
        aria-label='Use new recording experience'
        checked={state.recordingVersion === 'v2'}
        disabled={!state.canSwitchRecordingVersion}
        onCheckedChange={checked => state.setRecordingVersion(checked ? 'v2' : 'v1')}
      />
    </div>

    <MeetingDetectionToggle />

    {/* Disabled (LLM) */}
    {/*
    <div className='p-3 rounded-lg border border-border bg-muted/30 space-y-3'>
      <div>
        <p className='text-sm font-medium text-foreground'>LLM summary generation model</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          Which model tier generates your recording summaries and titles. Fast is quicker; Thinking
          is higher quality but slower.
        </p>
      </div>
      <RadioGroup
        value={state.summaryModelPreference}
        onChange={value =>
          state.setSummaryModelPreference(value === 'thinking' ? 'thinking' : 'fast')
        }
      >
        <Radio value='fast'>Fast (default)</Radio>
        <Radio value='thinking'>Thinking &mdash; higher quality, slower</Radio>
      </RadioGroup>
    </div>

    <div className='p-3 rounded-lg border border-border bg-muted/30 space-y-3'>
      <div>
        <p className='text-sm font-medium text-foreground'>Default summary template</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          The template every new recording summary uses. Pick automatically lets Xyne match a
          template to each meeting from its context.
        </p>
      </div>
      <DefaultSummaryTemplateSelect
        value={state.defaultSummaryTemplateId}
        onChange={state.setDefaultSummaryTemplateId}
      />
    </div>
    */}
  </div>
);

// Disabled (LLM)
/*
const AUTO_SUMMARY_TEMPLATE_OPTION = { id: null, label: 'Pick automatically' } as const;
const DEFAULT_SUMMARY_TEMPLATE_OPTION = { id: 'default', label: 'Default summary' } as const;

const DefaultSummaryTemplateSelect: FC<{
  value: string | null;
  onChange: (templateId: string | null) => void;
}> = ({ value, onChange }) => {
  // Queried here, not in usePreferencesState, so the template list only syncs
  // while the Recordings section is actually on screen.
  const { templates, isLoading } = useSummaryTemplates(true);
  const options: { id: string | null; label: string }[] = [
    AUTO_SUMMARY_TEMPLATE_OPTION,
    DEFAULT_SUMMARY_TEMPLATE_OPTION,
    ...templates
      .filter(template => template.id !== DEFAULT_SUMMARY_TEMPLATE_OPTION.id)
      .map(template => ({ id: template.id, label: template.name })),
  ];
  // A default the user can no longer read (deleted, or the share was revoked);
  // not to be confused with the list simply not having arrived yet.
  const selectedLabel = isLoading
    ? 'Loading templates…'
    : (options.find(option => option.id === value)?.label ?? 'Unavailable template');
  return (
    <div className='flex items-center justify-between gap-4'>
      <span id='default-summary-template-label' className='text-sm font-medium text-foreground'>
        Template
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            id='default-summary-template'
            type='button'
            disabled={isLoading}
            aria-labelledby='default-summary-template-label default-summary-template'
            className='flex h-8 min-w-48 max-w-72 items-center justify-between gap-2 rounded-md border border-border bg-background px-2 text-sm text-foreground focus:outline-hidden focus:ring-1 focus:ring-ring'
            data-track-category='PREFERENCES'
            data-track-name='default-summary-template'
          >
            <span className='truncate'>{selectedLabel}</span>
            <ChevronDown className='size-3.5 shrink-0 text-muted-foreground' />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end' className='max-h-80 min-w-48 overflow-y-auto'>
          {options.map(option => (
            <DropdownMenuItem
              key={option.id ?? 'auto'}
              onClick={() => onChange(option.id)}
              className='flex items-center justify-between gap-3'
              data-track-category='PREFERENCES'
              data-track-name={`default-summary-template-${option.id ?? 'auto'}`}
            >
              <span className='truncate'>{option.label}</span>
              {option.id === value && (
                <Check className='size-3.5 shrink-0 text-primary' aria-hidden />
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};
*/

// ─── Messaging ──────────────────────────────────────────────────────────────
// Section is desktop-only (see NAV_ITEMS), so no isMobile branching needed.
const MessagingSection: FC<{ state: PreferencesState }> = ({ state }) => (
  <div className='space-y-4'>
    <SectionHeader title='Messaging' subtitle='Configure message composition and link behavior' />
    <div className='p-3 rounded-lg border border-border bg-muted/30 space-y-3'>
      <p className='text-sm font-medium text-foreground'>
        When writing a message, press <KeyCap>Enter</KeyCap> to&hellip;
      </p>
      <RadioGroup
        value={state.enterSendsMessage ? 'send' : 'newline'}
        onChange={value => state.setEnterSendsMessage(value === 'send')}
      >
        <Radio value='send'>Send the message</Radio>
        <Radio value='newline'>
          Start a new line (use <KeyCap>Shift</KeyCap> / <KeyCap>⌘</KeyCap> + <KeyCap>Enter</KeyCap>{' '}
          to send)
        </Radio>
      </RadioGroup>
    </div>
    <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>Open formatting by default</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          Show the formatting toolbar automatically in channel and thread message composers
        </p>
      </div>
      <Switch
        id='default-formatting-toolbar-open'
        aria-label='Open formatting by default'
        checked={state.defaultFormattingToolbarOpen}
        onCheckedChange={state.setDefaultFormattingToolbarOpen}
      />
    </div>
    <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>
          Allow @channel/@here in thread replies
        </p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          When enabled, your thread replies can notify many channel members
        </p>
      </div>
      <Switch
        id='allow-thread-broadcast-mentions'
        aria-label='Allow @channel/@here in thread replies'
        checked={state.allowThreadBroadcastMentions}
        onCheckedChange={state.setAllowThreadBroadcastMentions}
      />
    </div>
    <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>Show agent threads in the sidebar</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          List your recent threads with agent activity under the channel you have open
        </p>
      </div>
      <Switch
        id='show-channel-agent-threads'
        aria-label='Show agent threads in the sidebar'
        checked={state.showChannelAgentThreads}
        onCheckedChange={state.setShowChannelAgentThreads}
      />
    </div>
    {/* Disabled (LLM) */}
    {/* <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>Show thread tags</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          Display what kind of thread each conversation is — issue, question, request — beside the
          message
        </p>
      </div>
      <Switch
        id='show-thread-tags'
        aria-label='Show thread tags'
        checked={state.showThreadTags}
        onCheckedChange={state.setShowThreadTags}
      />
    </div> */}
    {/* On desktop this lives in the Browser section; the mobile app has no Browser section. */}
    {linkOpenPrefIsRelevant() && !isElectronApp() && (
      <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
        <div>
          <p className='text-sm font-medium text-foreground'>Open links in external browser</p>
          <p className='text-xs text-muted-foreground mt-0.5'>
            {state.linksOpenExternalByDefault
              ? 'Click opens externally · ⌘/Ctrl-click opens in the app browser'
              : 'Click opens in the app browser · ⌘/Ctrl-click opens externally'}
          </p>
        </div>
        <Switch
          id='links-open-external-by-default'
          aria-label='Open links in external browser'
          checked={state.linksOpenExternalByDefault}
          onCheckedChange={state.setLinksOpenExternalByDefault}
        />
      </div>
    )}
    <AgentItemsOpenModePreference />
    <LiveAppPreviewsPreference />
    <RelatedContextPreference />
  </div>
);

const LiveAppPreviewsPreference: FC = () => {
  const enabled = useLiveAppPreviews();
  return (
    <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>Live app previews</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          Run apps inside their cards in threads. Only the apps on screen run.
        </p>
      </div>
      <Switch
        id='live-app-previews'
        aria-label='Live app previews'
        checked={enabled}
        onCheckedChange={setLiveAppPreviews}
      />
    </div>
  );
};

const AgentItemsOpenModePreference: FC = () => {
  const mode = useAgentItemsOpenMode();
  return (
    <div className='p-3 rounded-lg border border-border bg-muted/30 space-y-3'>
      <div>
        <p className='text-sm font-medium text-foreground'>Open what agents share in&hellip;</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          Images, videos and anything people share always open in a dialog
        </p>
      </div>
      <RadioGroup
        value={`agent-items-open-${mode}`}
        onChange={value =>
          setAgentItemsOpenMode(value === 'agent-items-open-dialog' ? 'dialog' : 'side-panel')
        }
      >
        <Radio value='agent-items-open-dialog'>A dialog over the conversation</Radio>
        <Radio value='agent-items-open-side-panel'>A side panel next to the conversation</Radio>
      </RadioGroup>
    </div>
  );
};

/**
 * Related conversations while writing — kept on this device (userPreferencesMachine),
 * off by default. The delay is how long after the last keystroke to look, never
 * under a second: every lookup is a search and a round of classification.
 *
 * TODO: move to the server-side user_preferences table, like the other Messaging
 * preferences, once the feature is confirmed.
 */
const RelatedContextPreference: FC = () => {
  const enabled = useUserPreference('relatedContextEnabled');
  const debounceMs = useUserPreference('relatedContextDebounceMs');
  const [delayDraft, setDelayDraft] = useState(String(debounceMs));
  useEffect(() => setDelayDraft(String(debounceMs)), [debounceMs]);

  const commitDelay = (): void => {
    const parsed = Number.parseInt(delayDraft, 10);
    const next = Number.isFinite(parsed) ? clampDebounceMs(parsed) : debounceMs;
    setDelayDraft(String(next));
    if (next !== debounceMs) {
      setUserPreference('relatedContextDebounceMs', next);
    }
  };

  return (
    <div className='p-3 rounded-lg border border-border bg-muted/30 space-y-3'>
      <div className='flex items-center justify-between gap-4'>
        <div>
          <p className='text-sm font-medium text-foreground'>Suggest related conversations</p>
          <p className='text-xs text-muted-foreground mt-0.5'>
            While you write, show threads, tickets, canvases and calls that answer or discuss the
            same thing
          </p>
        </div>
        <Switch
          id='related-context-enabled'
          aria-label='Suggest related conversations'
          checked={enabled}
          onCheckedChange={value => setUserPreference('relatedContextEnabled', value)}
        />
      </div>
      {enabled && (
        <div className='flex items-center justify-between gap-4 border-t border-border pt-3'>
          <div>
            <p className='text-sm font-medium text-foreground'>Look up after</p>
            <p className='text-xs text-muted-foreground mt-0.5'>
              Milliseconds after you stop typing, from {MIN_RELATED_CONTEXT_DEBOUNCE_MS} to{' '}
              {MAX_RELATED_CONTEXT_DEBOUNCE_MS}.
            </p>
          </div>
          <div className='flex items-center gap-1.5'>
            <Input
              type='number'
              inputMode='numeric'
              min={MIN_RELATED_CONTEXT_DEBOUNCE_MS}
              max={MAX_RELATED_CONTEXT_DEBOUNCE_MS}
              step={100}
              value={delayDraft}
              onChange={e => setDelayDraft(e.target.value)}
              onBlur={commitDelay}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  commitDelay();
                }
              }}
              className='w-24 text-right tabular-nums'
              aria-label='Look up after, in milliseconds'
              data-track-category='PREFERENCES_MESSAGING'
              data-track-name='RelatedContextDebounceMs'
            />
            <span className='text-xs text-muted-foreground'>ms</span>
          </div>
        </div>
      )}
    </div>
  );
};

// ─── Launch ─────────────────────────────────────────────────────────────────
const LaunchSection: FC<{ state: PreferencesState }> = ({ state }) => {
  const workspaceAutoOpen = useUserPreference('aiWorkspaceAutoOpen');
  return (
    <div className='space-y-4'>
      <SectionHeader title='Launch' subtitle='Configure your startup experience' />
      <div className='p-3 rounded-lg border border-border bg-muted/30'>
        <div className='flex items-center justify-between gap-4'>
          <div>
            <p className='text-sm font-medium text-foreground'>Open AI on launch</p>
            <p className='text-xs text-muted-foreground mt-0.5'>
              Start with the Xyne AI landing page instead of chat
            </p>
          </div>
          <Switch
            id='ai-landing-default'
            checked={state.aiLandingDefault}
            onCheckedChange={state.setAiLandingDefault}
          />
        </div>
        <DailyBriefToggle available={state.aiLandingDefault} />
        <div className='mt-3 border-t border-border pt-3'>
          <div className='flex items-center justify-between gap-4'>
            <div>
              <p className='text-sm font-medium text-foreground'>Collapse sidebar for apps</p>
              <p className='mt-0.5 text-xs text-muted-foreground'>
                Hide the sidebar when a chat is building an app
              </p>
            </div>
            <Switch
              id='app-mode-collapse-sidebar'
              checked={state.appModeCollapseSidebar}
              onCheckedChange={state.setAppModeCollapseSidebar}
            />
          </div>
        </div>
        <div className='mt-3 border-t border-border pt-3'>
          <div className='flex items-center justify-between gap-4'>
            <div>
              <p className='text-sm font-medium text-foreground'>Open workspace automatically</p>
              <p className='mt-0.5 text-xs text-muted-foreground'>
                Open the Xyne AI side panel when a chat has artifacts, sources or previews, and each
                time it makes a new one. With this off, open it yourself from the Workspace button.
              </p>
            </div>
            <Switch
              id='ai-workspace-auto-open'
              checked={workspaceAutoOpen}
              onCheckedChange={value => setUserPreference('aiWorkspaceAutoOpen', value)}
            />
          </div>
        </div>
      </div>
      <ClawOverlayToggle />
    </div>
  );
};

// ─── Calendar ───────────────────────────────────────────────────────────────
const CalendarSection: FC<{ state: PreferencesState }> = ({ state }) => (
  <div className='space-y-4'>
    <SectionHeader title='Calendar' subtitle='Configure your calendar visibility' />
    <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>Calendar visibility</p>
        <p className='text-xs text-muted-foreground mt-0.5'>Make your calendar visible to others</p>
      </div>
      <Switch
        id='call-visibility'
        checked={(state.calendarVisibility ?? state.serverCalendarVisibility) !== 'PRIVATE'}
        onCheckedChange={state.updateCalendarVisibility}
      />
    </div>
  </div>
);

// ─── Password ───────────────────────────────────────────────────────────────
const PasswordSection: FC = () => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (): Promise<void> => {
    setError('');
    setSuccess('');

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setIsSubmitting(true);
    try {
      await apiInstance.post('/v2/auth/email/change-password', { currentPassword, newPassword });
      setSuccess('Password updated successfully');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      if (err instanceof Error && err.message) {
        setError(err.message);
      } else {
        setError('Failed to update password');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className='space-y-4'>
      <SectionHeader title='Password' subtitle='Manage your account password' />

      <div className='space-y-4'>
        <div className='space-y-3'>
          <div className='relative'>
            <input
              type={showCurrent ? 'text' : 'password'}
              placeholder='Current password'
              value={currentPassword}
              onChange={e => setCurrentPassword(e.target.value)}
              className='w-full px-3 py-2 pr-10 text-sm border border-border rounded-lg bg-background text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring'
              data-track-category='PREFERENCES'
              data-track-name='CurrentPasswordInput'
            />
            <button
              type='button'
              aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
              onClick={() => setShowCurrent(!showCurrent)}
              className='absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground'
              data-track-category='PREFERENCES'
              data-track-name='ToggleShowCurrentPassword'
            >
              {showCurrent ? <EyeOff className='size-4' /> : <Eye className='size-4' />}
            </button>
          </div>

          <div className='relative'>
            <input
              type={showNew ? 'text' : 'password'}
              placeholder='New password (min 8 characters)'
              value={newPassword}
              onChange={e => setNewPassword(e.target.value)}
              className='w-full px-3 py-2 pr-10 text-sm border border-border rounded-lg bg-background text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring'
              data-track-category='PREFERENCES'
              data-track-name='NewPasswordInput'
            />
            <button
              type='button'
              aria-label={showNew ? 'Hide new password' : 'Show new password'}
              onClick={() => setShowNew(!showNew)}
              className='absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground'
              data-track-category='PREFERENCES'
              data-track-name='ToggleShowNewPassword'
            >
              {showNew ? <EyeOff className='size-4' /> : <Eye className='size-4' />}
            </button>
          </div>

          <div className='relative'>
            <input
              type={showConfirm ? 'text' : 'password'}
              placeholder='Confirm new password'
              value={confirmPassword}
              onChange={e => setConfirmPassword(e.target.value)}
              className='w-full px-3 py-2 pr-10 text-sm border border-border rounded-lg bg-background text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring'
              data-track-category='PREFERENCES'
              data-track-name='ConfirmPasswordInput'
            />
            <button
              type='button'
              aria-label={showConfirm ? 'Hide password confirmation' : 'Show password confirmation'}
              onClick={() => setShowConfirm(!showConfirm)}
              className='absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground'
              data-track-category='PREFERENCES'
              data-track-name='ToggleShowConfirmPassword'
            >
              {showConfirm ? <EyeOff className='size-4' /> : <Eye className='size-4' />}
            </button>
          </div>

          {error && <p className='text-sm text-destructive'>{error}</p>}
          {success && <p className='text-sm text-green-600 dark:text-green-400'>{success}</p>}
        </div>

        <Button
          onClick={() => void handleSubmit()}
          disabled={isSubmitting || !currentPassword || !newPassword || !confirmPassword}
          className='w-full'
          trackId='update_password'
          data-track-category='PREFERENCES'
          data-track-name='UpdatePassword'
        >
          {isSubmitting ? 'Updating...' : 'Update Password'}
        </Button>
      </div>
    </div>
  );
};

// ─── Developer ──────────────────────────────────────────────────────────────
/** Kept on this device (userPreferencesMachine) and off while it is tried. */
const ScreenActionsToggle: FC = () => {
  const enabled = useUserPreference('screenActionsEnabled');
  return (
    <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
      <div>
        <p className='text-sm font-medium text-foreground'>Screen actions</p>
        <p className='text-xs text-muted-foreground mt-0.5'>
          With Auto selected in Xyne AI, opens pages and presses buttons for what you type or say,
          like &ldquo;open general&rdquo; or &ldquo;create a ticket&rdquo;, and only points at
          anything that changes data. Off while it is new.
        </p>
      </div>
      <Switch
        id='screen-actions-enabled'
        checked={enabled}
        onCheckedChange={value => setUserPreference('screenActionsEnabled', value)}
      />
    </div>
  );
};

const DeveloperSection: FC<{ state: PreferencesState }> = ({ state }) => {
  return (
    <div className='space-y-4'>
      <SectionHeader title='Developer' subtitle='Debug settings and app information' />
      <div className='space-y-3'>
        <IntentSuggestionsToggle />

        <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
          <p className='text-sm font-medium text-foreground'>Show send indicators</p>
          <Switch
            id='show-send-indicators'
            checked={state.debugSettings.showSendIndicators}
            onCheckedChange={state.toggleSendIndicators}
          />
        </div>

        <div className='flex items-center justify-between gap-4 p-3 rounded-lg border border-border bg-muted/30'>
          <div>
            <p className='text-sm font-medium text-foreground'>Streams</p>
            <p className='text-xs text-muted-foreground mt-0.5'>
              Arrange channels, boards, tickets and threads side by side in one scrolling deck. Off
              while it is new — turning it on adds Streams to the Toolbar list, where you can put it
              in the sidebar.
            </p>
          </div>
          <Switch
            id='show-streams'
            checked={state.showStreams}
            onCheckedChange={state.setShowStreams}
          />
        </div>

        <ScreenActionsToggle />

        {detectReactNativeWebView() && (
          <Button
            type='button'
            variant='outline'
            className='w-full rounded-3xl h-[44px] border-border'
            onClick={() => reactNativeBridge.requestNativeShell('profile_menu')}
            data-track-category='PREFERENCES'
            data-track-name='RequestNativeShell'
          >
            Switch to native app
          </Button>
        )}

        <button
          onClick={state.openChangelog}
          className='w-full flex items-center justify-between px-3 py-2 rounded-lg border border-border bg-muted/30 hover:bg-muted transition-colors'
          data-track-category='PREFERENCES'
          data-track-name='OpenChangelog'
        >
          <span className='text-sm font-medium text-foreground'>Changelog</span>
          <span className='inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900/30 dark:text-red-400'>
            NEW
          </span>
        </button>

        <div className='text-xs flex flex-col gap-1.5 text-muted-foreground p-3 rounded-lg border border-border bg-muted/30'>
          <div>Version: {__APP_VERSION__}</div>
          {logger.zeroClientId && (
            <button
              onClick={() => state.copyClientId(logger.zeroClientId!, 'Client ID')}
              className='flex items-center gap-1 hover:text-foreground transition-colors cursor-pointer text-left'
              data-track-category='PREFERENCES'
              data-track-name='CopyClientId'
            >
              <span>Client ID: {logger.zeroClientId}</span>
              <Copy className='size-3' />
            </button>
          )}
          {logger.zeroClientGroupId && (
            <button
              onClick={() => state.copyClientId(logger.zeroClientGroupId!, 'Client Group ID')}
              className='flex items-center gap-1 hover:text-foreground transition-colors cursor-pointer text-left'
              data-track-category='PREFERENCES'
              data-track-name='CopyClientGroupId'
            >
              <span>Client Group ID: {logger.zeroClientGroupId}</span>
              <Copy className='size-3' />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

// ─── Bars: toolbar, Inbox menubar, channel tabs ─────────────────────────────
// Three bars, one customizer. Each section only decides which store and which
// built-ins the user is choosing from; ordering, removal and adding apps are
// the same everywhere.
const ToolbarSection: FC<{ state: PreferencesState }> = () => {
  const { setAiInToolbar } = useAiLaunchPreference();
  const builtIns = useToolbarBuiltIns();

  // Xyne AI is not quite like the other rail items: "Open AI on launch" must
  // not outlive hiding it, or the user lands on a screen they just removed.
  // That pairing lives in useAiLaunchPreference and the item store knows
  // nothing about it, so this section routes the AI path through the hook and
  // leaves every other id to the store untouched.
  const store: BarItemsStore = {
    ...toolbarItemsStore,
    add: (id, at) => {
      if (id !== AI_TOOLBAR_PATH) return toolbarItemsStore.add(id, at);
      // Showing AI again deliberately does NOT opt the user back into landing
      // on it — same one-directional rule the hook documents.
      setAiInToolbar(true);
    },
    remove: id => {
      if (id !== AI_TOOLBAR_PATH) return toolbarItemsStore.remove(id);
      setAiInToolbar(false);
    },
  };

  return (
    <BarCustomizer
      appSurface='toolbar'
      title='Toolbar'
      subtitle='Choose what appears in your sidebar and in what order. Hidden items stay available under “More”.'
      store={store}
      builtIns={builtIns}
      trackCategory='PREFERENCES_TOOLBAR'
    />
  );
};

const InboxSection: FC<{ state: PreferencesState }> = () => (
  <BarCustomizer
    appSurface='inbox'
    title='Inbox'
    subtitle='The shortcuts above your channel list in Chat.'
    store={inboxItemsStore}
    builtIns={useInboxBuiltIns()}
    trackCategory='PREFERENCES_INBOX'
  />
);

type SelectableChannel = ReturnType<typeof useAllVisibleChannels>[number];

/**
 * Which channel's tabs are being edited. A dropdown rather than the shared
 * Combobox because that one deliberately never renders its selection (its
 * `itemToStringLabel` returns ''), and here the current channel is the thing
 * the user most needs to see.
 */
const ChannelSelect: FC<{
  channels: readonly SelectableChannel[];
  selected: SelectableChannel;
  onSelect: (channelId: string) => void;
}> = ({ channels, selected, onSelect }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? channels.filter(c => (c.name ?? '').toLowerCase().includes(q)) : channels;
  }, [channels, query]);

  return (
    <div className='space-y-1.5'>
      <span className='block text-sm font-medium text-foreground'>Channel</span>
      <Popover
        open={open}
        onOpenChange={next => {
          setOpen(next);
          if (!next) setQuery('');
        }}
        side='bottom'
        align='start'
        sideOffset={6}
        className='w-(--radix-popover-trigger-width) rounded-xl p-1.5'
        trigger={
          <button
            type='button'
            aria-label={`Channel: ${selected.name ?? ''}`}
            className='flex w-full items-center gap-2 rounded-lg border border-input px-2.5 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-accent'
            data-track-category='PREFERENCES_CHANNEL_TABS'
            data-track-name='OpenChannelSelect'
          >
            <ChannelIcon channel={selected} avatarSize='xs' />
            <span className='min-w-0 flex-1 truncate'>{selected.name}</span>
            <ChevronDown className='size-4 shrink-0 text-muted-foreground' />
          </button>
        }
      >
        <div className='flex flex-col gap-1.5'>
          <Input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder='Search channels'
            data-track-category='PREFERENCES_CHANNEL_TABS'
            data-track-name='SearchChannels'
          />
          <div className='max-h-64 overflow-y-auto'>
            {matches.length === 0 ? (
              <p className='px-2 py-1.5 text-xs text-muted-foreground'>No channels found.</p>
            ) : (
              matches.map(channel => {
                const isSelected = channel.id === selected.id;
                return (
                  <button
                    aria-current={isSelected ? 'true' : undefined}
                    key={channel.id}
                    type='button'
                    onClick={() => {
                      onSelect(channel.id);
                      setOpen(false);
                      setQuery('');
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground transition-colors',
                      isSelected ? 'bg-accent' : 'hover:bg-accent',
                    )}
                    data-track-category='PREFERENCES_CHANNEL_TABS'
                    data-track-name='SelectChannel'
                  >
                    <ChannelIcon channel={channel} avatarSize='xs' />
                    <span className='min-w-0 flex-1 truncate'>{channel.name}</span>
                    {isSelected && <Check className='size-3.5 shrink-0 text-muted-foreground' />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      </Popover>
    </div>
  );
};

// Channel tabs are customized one channel at a time, so this section leads
// with a channel picker; DMs, group DMs and ticket/document channels are not
// customizable and are deliberately absent from it.
const ChannelTabsSection: FC<{ state: PreferencesState }> = () => {
  const { workspaceId, channelId: routeChannelId } = useParams<{
    workspaceId: string;
    channelId: string;
  }>();
  const lastVisitedChannelId = useLastVisitedChannel(workspaceId ?? '');
  const allChannels = useAllVisibleChannels();
  const [picked, setPicked] = useState<string | null>(null);

  const channels = useMemo(
    () =>
      allChannels
        // Channels only. DMs and group DMs are customizable too, but from their own
        // tab bar: their `name` is a participant id, not something to list here.
        .filter(
          channel =>
            channel.scopeType === ChannelScopeType.DEFAULT &&
            isChannelTabsCustomizable(channel) &&
            !channel.isArchived,
        )
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
    [allChannels],
  );

  // The channel the user most likely means: what they picked here, else the one
  // they have open behind this dialog, else the last one they visited.
  const selected = useMemo(() => {
    for (const id of [picked, routeChannelId, lastVisitedChannelId]) {
      const match = id ? channels.find(channel => channel.id === id) : undefined;
      if (match) return match;
    }
    return channels[0] ?? null;
  }, [picked, routeChannelId, lastVisitedChannelId, channels]);

  const builtIns = useChannelTabBuiltIns(selected?.scopeType);
  // Hooks run before the empty-state return below, so they take a placeholder id.
  const publishedIds = useChannelPublishedApps(selected?.id);
  const store = useChannelTabsStore(selected?.id ?? 'unknown', publishedIds);
  const publish = useChannelAppPublishing(selected?.id ?? 'unknown', selected, publishedIds);
  const publishedSet = useMemo(() => new Set(publishedIds), [publishedIds]);
  useEnsureAppSnapshots(publishedIds);

  if (!selected) {
    return (
      <div className='space-y-2'>
        <p className='text-base font-semibold text-foreground'>Channel tabs</p>
        <p className='text-sm text-muted-foreground'>
          Join or create a channel to customize its tabs.
        </p>
      </div>
    );
  }

  return (
    <BarCustomizer
      // Remounts on a channel change, so nothing (an open app picker, a drag in
      // flight) carries over from the channel being left.
      key={selected.id}
      appSurface='channel'
      title='Channel tabs'
      subtitle='Tabs are per channel — what you choose here applies to you, in this channel only. Apps a channel admin published show for everyone; you can still remove them for yourself. DMs and group DMs are customized from their own tab bar: drag tabs to rearrange or hide them, and use + to add.'
      store={store}
      resetLabel='Reset to channel layout'
      publishedAppIds={publishedSet}
      {...(publish ? { publish } : {})}
      builtIns={builtIns}
      trackCategory='PREFERENCES_CHANNEL_TABS'
      headerSlot={<ChannelSelect channels={channels} selected={selected} onSelect={setPicked} />}
    />
  );
};

const MessageActionsSection: FC<{ state: PreferencesState }> = () => (
  <BarCustomizer
    title='Message actions'
    subtitle='The bar that appears when you hover a message. In chat you can also drag actions between the bar and its More menu.'
    store={messageActionsStore}
    builtIns={MESSAGE_BAR_ACTIONS}
    trackCategory='PREFERENCES_MESSAGE_ACTIONS'
    headerSlot={<MessageBarPreview />}
    resetLabel='Reset to default'
    maxShown={MAX_MESSAGE_BAR_ACTIONS}
    apps={false}
  />
);

// ─── Section registry ───────────────────────────────────────────────────────
const SECTIONS: Record<PreferenceSection, FC<{ state: PreferencesState }>> = {
  appearance: AppearanceSection,
  overlays: OverlaysAndWidgetsSection,
  notifications: NotificationsSection,
  availability: AvailabilitySection,
  voice: VoiceSection,
  calls: CallsSection,
  recordings: RecordingsSection,
  messaging: MessagingSection,
  browser: BrowserSection,
  launch: LaunchSection,
  toolbar: ToolbarSection,
  inbox: InboxSection,
  channelTabs: ChannelTabsSection,
  messageActions: MessageActionsSection,
  calendar: CalendarSection,
  password: PasswordSection as FC<{ state: PreferencesState }>,
  developer: DeveloperSection,
};

// ════════════════════════════════════════════════════════════════════════════
// Main component
// ════════════════════════════════════════════════════════════════════════════
const Preferences = ({ open, onClose, initialSection }: PreferencesProps): ReactElement => {
  const { isMobile } = usePlatform();
  const state = usePreferencesState(open);
  const navItems = useMemo(() => {
    // Imports sign-ins through the desktop app, which a browser tab has none of.
    const electronOnly = new Set<PreferenceSection>(['browser']);
    return NAV_ITEMS.filter(item => {
      if (isMobile && item.desktopOnly) return false;
      if (!isElectronApp() && electronOnly.has(item.id)) return false;
      return true;
    });
  }, [isMobile]);
  const defaultSection: PreferenceSection | null = isMobile ? null : 'appearance';
  const [activeSection, setActiveSection] = useState<PreferenceSection | null>(
    initialSection ?? defaultSection,
  );

  const { setIsAssignmentModalOpen, setIsVoiceModalOpen } = state;

  const [searchQuery, setSearchQuery] = useState('');
  const [pendingFocus, setPendingFocus] = useState<SettingsSearchEntry | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const sectionLabels = useMemo(
    () => Object.fromEntries(navItems.map(item => [item.id, item.label])),
    [navItems],
  );
  const searchResults = useMemo(
    () => searchSettings(searchQuery, sectionLabels),
    [searchQuery, sectionLabels],
  );
  const isSearching = searchQuery.trim().length > 0;
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const activeResult = isSearching ? searchResults[activeResultIndex] : undefined;

  const changeSearchQuery = (value: string): void => {
    setSearchQuery(value);
    setActiveResultIndex(0);
  };

  const moveActiveResult = (step: 1 | -1): void => {
    if (searchResults.length === 0) return;
    setActiveResultIndex(index => (index + step + searchResults.length) % searchResults.length);
  };

  const selectSearchResult = (entry: SettingsSearchEntry): void => {
    setSearchQuery('');
    setActiveSection(entry.section);
    setPendingFocus(entry);
  };

  // After jumping to a result, scroll its row into view and flash a highlight once the
  // section has rendered. Sections render synchronously, so one frame is enough.
  // The highlight timer lives in a ref: clearing `pendingFocus` re-runs this effect, and
  // an effect-scoped timer would be cancelled by that cleanup and leave the ring stuck.
  const highlightRef = useRef<{ el: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(
    null,
  );
  const clearHighlight = (): void => {
    const current = highlightRef.current;
    if (!current) return;
    clearTimeout(current.timer);
    if (current.el.getAttribute('data-search-highlight') === 'flash') {
      current.el.removeAttribute('data-search-highlight');
    }
    highlightRef.current = null;
  };

  useEffect(() => {
    if (!pendingFocus || activeSection !== pendingFocus.section) return;
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current;
      const target = panel ? findSettingElement(panel, pendingFocus) : null;
      setPendingFocus(null);
      if (!target) return;
      clearHighlight();
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.querySelector<HTMLElement>('button, input')?.focus({ preventScroll: true });
      target.setAttribute('data-search-highlight', 'flash');
      highlightRef.current = { el: target, timer: setTimeout(clearHighlight, 2400) };
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingFocus, activeSection]);

  useEffect(() => clearHighlight, []);

  useEffect(() => {
    if (isMobile || !activeResult) return;
    const target = panelRef.current ? findSettingElement(panelRef.current, activeResult) : null;
    if (!target) return;
    target.setAttribute('data-search-highlight', 'preview');
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return (): void => {
      if (target.getAttribute('data-search-highlight') === 'preview') {
        target.removeAttribute('data-search-highlight');
      }
    };
  }, [isMobile, activeResult]);

  useEffect(() => {
    if (open) {
      setActiveSection(initialSection ?? defaultSection);
      setSearchQuery('');
      setPendingFocus(null);
      setIsAssignmentModalOpen(false);
      setIsVoiceModalOpen(false);
    }
  }, [
    open,
    isMobile,
    initialSection,
    defaultSection,
    setIsAssignmentModalOpen,
    setIsVoiceModalOpen,
  ]);

  const handleOpenChange = (next: boolean): void => {
    if (!next) onClose();
  };

  const ActiveSection = SECTIONS[activeResult?.section ?? activeSection ?? 'appearance'];

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={handleOpenChange}
        title='Preferences'
        description='User preferences settings'
        className='max-w-3xl p-0 overflow-hidden'
        // Don't let focus land on the destructive close (X) — the first focusable element — when
        // opened by keyboard (e.g. via the `/goto` command); keep it on the dialog itself.
        onOpenAutoFocus={e => e.preventDefault()}
        // Esc first clears an active settings search; a second Esc closes the dialog.
        onEscapeKeyDown={e => {
          if (searchQuery) {
            e.preventDefault();
            setSearchQuery('');
          }
        }}
      >
        {isMobile ? (
          /* Mobile: list → detail drill-down */
          <div className='flex flex-col w-full bg-background'>
            <div className='sticky top-0 z-10 bg-background p-4 flex items-center justify-between gap-3 border-b border-border'>
              {activeSection !== null ? (
                <button
                  onClick={() => setActiveSection(null)}
                  className='p-1 rounded-md hover:bg-muted transition-colors'
                  aria-label='Back to preferences list'
                  data-track-category='PREFERENCES'
                  data-track-name='BackToList'
                >
                  <ChevronLeft className='size-5 text-muted-foreground' />
                </button>
              ) : (
                <h1 className='text-lg font-semibold text-foreground'>Preferences</h1>
              )}
              <Button
                variant='ghost'
                size='sm'
                onClick={onClose}
                className='p-2! border border-border rounded-md hover:bg-accent'
                title='Close'
                aria-label='Close'
                data-track-category='PREFERENCES'
                data-track-name='Close'
              >
                <X className='size-4' />
              </Button>
            </div>

            {activeSection === null ? (
              <nav className='flex flex-col py-2'>
                <SettingsSearchInput
                  value={searchQuery}
                  onChange={changeSearchQuery}
                  onSubmit={() => activeResult && selectSearchResult(activeResult)}
                  onMove={moveActiveResult}
                  activeOptionId={
                    activeResult ? settingsSearchOptionId(activeResultIndex) : undefined
                  }
                  className='px-4 pb-2'
                />
                {isSearching ? (
                  <div className='px-4'>
                    <SettingsSearchResults
                      query={searchQuery}
                      results={searchResults}
                      navItems={navItems}
                      activeIndex={activeResultIndex}
                      onSelect={selectSearchResult}
                      onHover={setActiveResultIndex}
                      itemClassName='py-3'
                    />
                  </div>
                ) : (
                  navItems.map(item => (
                    <button
                      key={item.id}
                      onClick={() => setActiveSection(item.id)}
                      className='flex items-center gap-3 px-6 py-3 hover:bg-muted transition-colors text-left w-full'
                      data-track-category='PREFERENCES'
                      data-track-name={`Open_${item.id}`}
                    >
                      <div className='flex items-center justify-center w-8 h-8 rounded-md bg-muted border border-border shrink-0 text-muted-foreground'>
                        {item.icon}
                      </div>
                      <div className='flex-1 min-w-0'>
                        <p className='text-sm font-medium text-foreground'>{item.label}</p>
                      </div>
                      <ChevronRight className='size-4 text-muted-foreground shrink-0' />
                    </button>
                  ))
                )}
              </nav>
            ) : (
              <div ref={panelRef} className='p-6'>
                <ActiveSection state={state} />
              </div>
            )}
          </div>
        ) : (
          /* Desktop: persistent left-nav + right detail */
          <div className='flex flex-col h-[75vh]'>
            <div className='flex items-center justify-between px-4 py-3 border-b border-border shrink-0'>
              <p className='text-base font-semibold text-foreground'>Preferences</p>
              <button
                onClick={onClose}
                className='p-1.5 rounded-md hover:bg-muted transition-colors'
                aria-label='Close preferences'
                data-track-category='PREFERENCES'
                data-track-name='Close'
              >
                <X className='size-4 text-muted-foreground' />
              </button>
            </div>

            <div className='flex flex-1 overflow-hidden'>
              <div
                role='tablist'
                aria-label='Preference sections'
                className='w-52 shrink-0 border-r border-border flex flex-col p-2 gap-0.5 overflow-y-auto'
              >
                <SettingsSearchInput
                  value={searchQuery}
                  onChange={changeSearchQuery}
                  onSubmit={() => activeResult && selectSearchResult(activeResult)}
                  onMove={moveActiveResult}
                  activeOptionId={
                    activeResult ? settingsSearchOptionId(activeResultIndex) : undefined
                  }
                  className='mb-1.5'
                />
                {isSearching ? (
                  <SettingsSearchResults
                    query={searchQuery}
                    results={searchResults}
                    navItems={navItems}
                    activeIndex={activeResultIndex}
                    onSelect={selectSearchResult}
                    onHover={setActiveResultIndex}
                  />
                ) : (
                  navItems.map(item => {
                    const isActive = activeSection === item.id;
                    return (
                      <button
                        key={item.id}
                        role='tab'
                        aria-selected={isActive}
                        onClick={() => setActiveSection(item.id)}
                        className={cn(
                          'flex items-center gap-2.5 px-2 py-2 rounded-md text-sm transition-colors text-left w-full',
                          isActive
                            ? 'bg-accent text-accent-foreground font-medium'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                        data-track-category='PREFERENCES'
                        data-track-name={`Open_${item.id}`}
                      >
                        {item.icon}
                        {item.label}
                      </button>
                    );
                  })
                )}
              </div>

              <div className='flex flex-1 flex-col min-w-0'>
                <div ref={panelRef} role='tabpanel' className='flex-1 overflow-y-auto px-6 py-5'>
                  <ActiveSection state={state} />
                </div>
                {activeResult && (
                  <div className='flex items-center justify-between gap-4 h-9 shrink-0 px-4 border-t border-border text-xs text-muted-foreground'>
                    <span className='truncate'>
                      Previewing{' '}
                      <span className='font-medium text-foreground'>
                        {sectionLabels[activeResult.section]}
                      </span>
                    </span>
                    <span className='flex items-center gap-1 shrink-0'>
                      <KeyCap>↑</KeyCap>
                      <KeyCap>↓</KeyCap>
                      <span className='mr-2'>to move</span>
                      <KeyCap>↵</KeyCap>
                      <span className='mr-2'>to open</span>
                      <KeyCap>esc</KeyCap>
                      <span>to go back</span>
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Dialog>

      {(state.isActiveInAtLeastOneGroup || state.isCurrentlyUnavailable) && (
        <UpdateAssignmentStatusModal
          isOpen={state.isAssignmentModalOpen}
          onClose={() => state.setIsAssignmentModalOpen(false)}
        />
      )}
      <VoiceSignatureModal
        open={state.isVoiceModalOpen}
        onOpenChange={state.setIsVoiceModalOpen}
        hasVoiceSignature={state.hasVoiceSignature}
      />
    </>
  );
};

export default Preferences;
