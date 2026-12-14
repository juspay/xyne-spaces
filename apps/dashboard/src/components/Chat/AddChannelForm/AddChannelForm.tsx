import React, { useState, useEffect, useRef, ReactElement, useMemo } from 'react';
import {
  ANDROID_PACKAGE_NAME_PATTERN,
  APP_STORE_KEY_ID_PATTERN,
  IOS_BUNDLE_ID_PATTERN,
  normalizeChannelName,
} from '@xyne/shared';
import { useForm } from '@tanstack/react-form';
import { useStore } from '@tanstack/react-store';
import { useQuery } from '@tanstack/react-query';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/Select';
import { EntitySelector } from '../../ui/EntitySelector/EntitySelector';
import {
  Hash,
  Lock,
  AlertCircle,
  FolderKanban,
  Mail,
  Mails,
  MessageSquareMore,
  Smartphone,
  Waypoints,
  Phone,
  Plus,
  Share2,
  Trash2,
} from 'lucide-react';
import { Button } from '../../ui/Button';
import { Tooltip } from '../../ui/Tooltip';
import {
  channelService,
  CreateChannelFormData,
  PromoteGroupDmRequest,
} from '../../../services/Chat/channelService';
import Input from '../../ui/Input';
import {
  EMPTY_X_APP_KEYS,
  XAppKeysFields,
  isXAppKeysComplete,
  trimXAppKeys,
} from '../../xyne-desk/DeskIntegrationCard/XAppKeysFields';
import type { XAppKeys } from '../../../services/clients/socialMediaDeskApi';
import Textarea from '../../ui/Textarea';
import RadioGroup, { Radio } from '../../ui/RadioGroup';
import { Badge } from '../../ui/Badge';
import { queries } from '../../../zero/queries';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { cn } from '../../../utils/classNames';
import { useOAuthProviders } from '../../../hooks/useOAuthProviders';
import { useUserGroups } from '../../../hooks/useUserGroup';
import { usePlatform } from '../../../hooks/usePlatform';
import { getWorkspaceSharedMailboxStatus } from '../../../services/clients/workspaceDeskApi';
import {
  getCallProviders,
  getCallRoutingKeys,
  listCallConnections,
  TELEPHONY_QUERY_KEYS,
} from '../../../services/clients/telephonyApi';
import { EntityMultiSelector } from '../../ui/EntitySelector/EntityMultiSelector';
import { DeskType } from '@xyne/shared';
import {
  GooglePlayServiceAccountKeyInput,
  getServiceAccountEmail,
} from '../../xyne-desk/DeskIntegrationCard/GooglePlayServiceAccountKeyInput';

type ChannelFormMode = 'create' | 'promote';
type ChannelFormData = CreateChannelFormData | PromoteGroupDmRequest;
type ConnectorType = 'google' | 'microsoft' | null;
type Visibility = 'public' | 'private';

interface SlackChannel {
  id: string;
  name: string;
  is_private: boolean;
  num_members: number;
  alreadyConnected: boolean;
}

const DESK_SOURCES: ReadonlyArray<{
  value: DeskType;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    value: DeskType.EMAIL,
    label: 'Personal mailbox',
    description: 'Connect a dedicated inbox via OAuth',
    icon: Mail,
  },
  {
    value: DeskType.DL,
    label: 'Distribution list',
    description: 'Route a DL through the shared mailbox',
    icon: Mails,
  },
  {
    value: DeskType.SLACK,
    label: 'Slack channel',
    description: 'Connect a Slack channel to create tickets from messages',
    icon: MessageSquareMore,
  },
  {
    value: DeskType.APP,
    label: 'Xyne App',
    description: 'Connect an external system through a Xyne App over APIs',
    icon: Smartphone,
  },
  {
    value: DeskType.CALL,
    label: 'Call desk',
    description: 'Create a call-first desk that receives calls from a call connection',
    icon: Phone,
  },
  {
    value: DeskType.SOCIAL_MEDIA,
    label: 'Social media',
    description:
      'Create support tickets from Google Play, App Store reviews, Instagram DMs, or Facebook Pages',
    icon: Share2,
  },
  {
    value: DeskType.CHANNELS,
    label: 'Channels',
    description: 'Create a ticket for every new thread in the channels an installed app is in',
    icon: Waypoints,
  },
];

interface EligibleApp {
  installedAppId: string;
  appId: string;
  name: string;
  description: string | null;
  deskCount: number;
}

interface GooglePlayApplicationInput {
  displayName: string;
  packageName: string;
}

interface GooglePlayApplicationRow extends GooglePlayApplicationInput {
  id: string;
}

function createGooglePlayApplication(): GooglePlayApplicationRow {
  return { id: crypto.randomUUID(), displayName: '', packageName: '' };
}

function areGooglePlayApplicationsValid(applications: GooglePlayApplicationInput[]): boolean {
  if (applications.length === 0) return false;
  const packageNames = applications.map(application => application.packageName);
  return (
    applications.every(
      application =>
        application.displayName.trim().length > 0 &&
        ANDROID_PACKAGE_NAME_PATTERN.test(application.packageName),
    ) && new Set(packageNames).size === packageNames.length
  );
}

export type SocialProvider =
  | 'GOOGLE_PLAY'
  | 'APP_STORE'
  | 'INSTAGRAM'
  | 'FACEBOOK'
  | 'X'
  | 'LINKEDIN';

/**
 * Providers connected by an OAuth redirect: the board is optional. Instagram and Facebook need no
 * extra fields; X also needs the customer's own app keys (validated separately).
 */
export const isOAuthSocialProvider = (provider: SocialProvider | undefined): boolean =>
  provider === 'INSTAGRAM' ||
  provider === 'FACEBOOK' ||
  provider === 'X' ||
  provider === 'LINKEDIN';

export interface AppStoreDeskInput {
  keyId: string;
  privateKey: string;
  applications: Array<{ bundleId: string }>;
}

interface AppStoreApplicationRow {
  id: string;
  bundleId: string;
}

function createAppStoreApplication(): AppStoreApplicationRow {
  return { id: crypto.randomUUID(), bundleId: '' };
}

// Apple never shows the .p8 again after download, so the only check we can make is shape.
function isAppStorePrivateKey(value: string): boolean {
  return value.includes('BEGIN PRIVATE KEY');
}

function areAppStoreApplicationsValid(applications: AppStoreApplicationRow[]): boolean {
  if (applications.length === 0) return false;
  const bundleIds = applications.map(application => application.bundleId);
  return (
    applications.every(application => IOS_BUNDLE_ID_PATTERN.test(application.bundleId)) &&
    new Set(bundleIds).size === bundleIds.length
  );
}

interface AddChannelFormProps {
  mode?: ChannelFormMode;
  onSubmit: (
    data: ChannelFormData & {
      connector?: ConnectorType;
      channelType?: 'EMAIL' | 'SLACK' | 'APP' | 'CALL' | 'SOCIAL_MEDIA' | 'CHANNELS' | undefined;
      deskType?: DeskType;
      callConnectionId?: string;
      callRoutingKeys?: string[];
      callIsDefault?: boolean;
      dlEmail?: string;
      slackChannelId?: string;
      installedAppId?: string;
      socialProvider?: SocialProvider;
      applications?: GooglePlayApplicationInput[];
      serviceAccountKey?: string;
      appStore?: AppStoreDeskInput;
      xApp?: XAppKeys;
    },
  ) => void;
  onCancel: () => void;
  loading?: boolean;
  title?: string;
  hideVisibility?: boolean;
  requireConnector?: boolean;
}

export const AddChannelForm: React.FC<AddChannelFormProps> = ({
  mode = 'create',
  onSubmit,
  loading,
  onCancel,
  title,
  hideVisibility = false,
  requireConnector = false,
}) => {
  // Project is optional only for NATIVE channel creation. Desk channels
  // (requireConnector) and group-DM promotion keep it required.
  const projectRequired = requireConnector || mode === 'promote';
  // Sentinel for the "None (no project)" dropdown option (native channels only).
  const NO_PROJECT_OPTION = '__none__';
  const [debouncedChannelName, setDebouncedChannelName] = useState('');
  const [channelName, setChannelName] = useState('');
  const [tagString, setTagString] = useState('');
  const [selectedConnector, setSelectedConnector] = useState<ConnectorType>(null);
  const [deskType, setDeskType] = useState<DeskType>(DeskType.EMAIL);
  const [dlEmailInput, setDlEmailInput] = useState<string>('');
  const [selectedSlackChannelId, setSelectedSlackChannelId] = useState<string>('');
  const [selectedInstalledAppId, setSelectedInstalledAppId] = useState<string>('');
  const [selectedChannelsDeskAppId, setSelectedChannelsDeskAppId] = useState<string>('');
  const [googlePlayApplications, setGooglePlayApplications] = useState<GooglePlayApplicationRow[]>([
    createGooglePlayApplication(),
  ]);
  const [socialProvider, setSocialProvider] = useState<SocialProvider>('GOOGLE_PLAY');
  const [googlePlayServiceAccountKey, setGooglePlayServiceAccountKey] = useState('');
  const [appStoreApplications, setAppStoreApplications] = useState<AppStoreApplicationRow[]>([
    createAppStoreApplication(),
  ]);
  const [appStoreKeyId, setAppStoreKeyId] = useState('');
  const [appStorePrivateKey, setAppStorePrivateKey] = useState('');
  const [xAppKeys, setXAppKeys] = useState<XAppKeys>(EMPTY_X_APP_KEYS);

  const isSocialMediaDeskValid = (boardId?: string): boolean => {
    if (socialProvider === 'X') return isXAppKeysComplete(xAppKeys);
    if (isOAuthSocialProvider(socialProvider)) return true;
    if (!boardId) return false;
    return socialProvider === 'GOOGLE_PLAY'
      ? Boolean(getServiceAccountEmail(googlePlayServiceAccountKey)) &&
          areGooglePlayApplicationsValid(googlePlayApplications)
      : APP_STORE_KEY_ID_PATTERN.test(appStoreKeyId.trim()) &&
          isAppStorePrivateKey(appStorePrivateKey) &&
          areAppStoreApplicationsValid(appStoreApplications);
  };
  const [callProviderId, setCallProviderId] = useState('');
  const [callConnectionId, setCallConnectionId] = useState('');
  const [callRoutingKeys, setCallRoutingKeys] = useState<string[]>([]);
  const [callIsDefault, setCallIsDefault] = useState(false);
  const { isMobile } = usePlatform();
  const { data: oauthProviders } = useOAuthProviders();

  const { data: slackChannelsData, isLoading: isLoadingSlackChannels } = useQuery({
    queryKey: ['slack-desk-channels'],
    queryFn: async () => {
      const { apiInstance } = await import('../../../services/clients/apiClient');
      const res = await apiInstance.get<{ channels: SlackChannel[] }>(
        '/integrations/slack-desk/channels',
      );
      return res.data.channels;
    },
    enabled: requireConnector && deskType === DeskType.SLACK,
  });

  const { data: eligibleAppsData, isLoading: isLoadingEligibleApps } = useQuery({
    queryKey: ['app-desk-eligible-apps'],
    queryFn: async () => {
      const { apiInstance } = await import('../../../services/clients/apiClient');
      const res = await apiInstance.get<{ apps: EligibleApp[] }>('/integrations/app-desk/apps');
      return res.data.apps;
    },
    enabled: requireConnector && deskType === DeskType.APP,
  });

  const [channelsDeskInstalledApps, channelsDeskInstalledAppsDetails] = useCachedQuery(
    queries.getWorkspaceInstalledApps({ limit: 100, start: null }),
    { enabled: requireConnector && deskType === DeskType.CHANNELS },
  );
  const isLoadingChannelsDeskApps =
    channelsDeskInstalledAppsDetails.type !== 'complete' && !channelsDeskInstalledApps?.length;

  const { data: workspaceMailbox } = useQuery({
    queryKey: ['workspace-shared-mailbox-status'],
    queryFn: getWorkspaceSharedMailboxStatus,
    enabled: requireConnector,
  });
  const isCallDeskForm = requireConnector && deskType === DeskType.CALL;
  const { data: callConnections = [], isLoading: isLoadingCallConnections } = useQuery({
    queryKey: TELEPHONY_QUERY_KEYS.connections,
    queryFn: listCallConnections,
    enabled: isCallDeskForm,
  });
  const { data: allCallProviders = [] } = useQuery({
    queryKey: TELEPHONY_QUERY_KEYS.providers,
    queryFn: getCallProviders,
    enabled: isCallDeskForm,
  });
  // Only providers the workspace has connected; the first one is picked until the user chooses.
  const callProviders = allCallProviders.filter(provider =>
    callConnections.some(connection => connection.provider === provider.id),
  );
  const activeCallProviderId = callProviderId || callProviders[0]?.id || '';
  const activeCallProvider = callProviders.find(provider => provider.id === activeCallProviderId);
  const providerCallConnections = callConnections.filter(
    connection => connection.provider === activeCallProviderId,
  );
  const selectedCallConnectionId =
    callConnectionId ||
    (providerCallConnections.length === 1 ? (providerCallConnections[0]?.id ?? '') : '');
  const callRoutingKeyLabel = activeCallProvider?.routingKeyLabel ?? 'Campaign';
  const { data: callRoutingKeyOptions = [], isLoading: isLoadingCallRoutingKeys } = useQuery({
    queryKey: TELEPHONY_QUERY_KEYS.routingKeys(selectedCallConnectionId),
    queryFn: () => getCallRoutingKeys(selectedCallConnectionId),
    enabled:
      isCallDeskForm && !!selectedCallConnectionId && !!activeCallProvider?.supportsRoutingKeys,
    retry: false,
  });

  const workspaceDomain = workspaceMailbox?.displayName?.split('@')[1]?.toLowerCase() ?? '';
  const isValidDlEmail = (value: string): boolean => {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  };
  const dlEmailError = ((): string | null => {
    if (!dlEmailInput) return null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dlEmailInput)) return 'Enter a valid email address';
    return null;
  })();

  // Fetch all projects for selection
  const [projects] = useCachedQuery(queries.getAllProjects());

  // Fetch all user groups for assignee selection
  const userGroups = useUserGroups();

  // Memoized project options for dropdown
  const projectOptions = useMemo(
    () =>
      projects?.map(project => ({
        value: project.id,
        label: project.name,
        icon: <FolderKanban className='w-4 h-4 text-muted-foreground' />,
      })) || [],
    [projects],
  );

  // Memoized user group options for dropdown
  const userGroupOptions = useMemo(
    () =>
      userGroups?.map(group => ({
        label: group.name,
        value: group.id,
      })) || [],
    [userGroups],
  );

  const { data: duplicateCheck } = useQuery({
    queryKey: ['checkDuplicateChannel', debouncedChannelName],
    queryFn: () => channelService.checkDuplicateChannel(debouncedChannelName),
    enabled: Boolean(debouncedChannelName.trim()),
    staleTime: 0,
    retry: 1,
    refetchOnWindowFocus: false,
  });

  const form = useForm({
    defaultValues: {
      name: '',
      description: '',
      visibility: 'private' as Visibility,
      topicTags: [] as string[],
      projectId: '',
      assigneeUserGroupId: '',
      boardId: '',
    } as CreateChannelFormData & { assigneeUserGroupId?: string },
    onSubmit: ({ value }) => {
      if (duplicateCheck?.isDuplicate) {
        return;
      }
      if (requireConnector) {
        if (deskType === DeskType.EMAIL && !selectedConnector) return;
        if (
          deskType === DeskType.DL &&
          (!workspaceMailbox?.configured || !dlEmailInput || !isValidDlEmail(dlEmailInput))
        )
          return;
        if (deskType === DeskType.SLACK && !selectedSlackChannelId) return;
        if (deskType === DeskType.APP && !selectedInstalledAppId) return;
        if (deskType === DeskType.CHANNELS && !selectedChannelsDeskAppId) return;
        if (deskType === DeskType.SOCIAL_MEDIA && !isSocialMediaDeskValid(value.boardId)) return;
      }
      if (mode === 'promote') {
        const promoteData: PromoteGroupDmRequest = {
          name: value.name,
          visibility: value.visibility,
          projectId: value.projectId,
          topicTags: value.topicTags,
        };
        if (value.description) {
          promoteData.description = value.description;
        }
        onSubmit?.(promoteData);
      } else if (requireConnector) {
        if (deskType === DeskType.SLACK) {
          onSubmit?.({
            ...value,
            connector: null,
            channelType: 'SLACK',
            deskType: DeskType.SLACK,
            slackChannelId: selectedSlackChannelId,
            assigneeUserGroupId: value.assigneeUserGroupId,
          });
        } else if (deskType === DeskType.APP) {
          onSubmit?.({
            ...value,
            connector: null,
            channelType: 'APP',
            deskType: DeskType.APP,
            installedAppId: selectedInstalledAppId,
            assigneeUserGroupId: value.assigneeUserGroupId,
          });
        } else if (deskType === DeskType.CHANNELS) {
          onSubmit?.({
            ...value,
            connector: null,
            channelType: 'CHANNELS',
            deskType: DeskType.CHANNELS,
            installedAppId: selectedChannelsDeskAppId,
            assigneeUserGroupId: value.assigneeUserGroupId,
          });
        } else if (deskType === DeskType.SOCIAL_MEDIA) {
          onSubmit?.({
            ...value,
            connector: null,
            channelType: 'SOCIAL_MEDIA',
            deskType: DeskType.SOCIAL_MEDIA,
            socialProvider,
            ...(socialProvider === 'GOOGLE_PLAY'
              ? {
                  applications: googlePlayApplications.map(application => ({
                    displayName: application.displayName.trim(),
                    packageName: application.packageName,
                  })),
                  serviceAccountKey: googlePlayServiceAccountKey,
                }
              : socialProvider === 'APP_STORE'
                ? {
                    appStore: {
                      keyId: appStoreKeyId.trim(),
                      privateKey: appStorePrivateKey.trim(),
                      applications: appStoreApplications.map(application => ({
                        bundleId: application.bundleId.trim(),
                      })),
                    },
                  }
                : socialProvider === 'X'
                  ? { xApp: trimXAppKeys(xAppKeys) }
                  : {}),
            assigneeUserGroupId: value.assigneeUserGroupId,
          });
        } else if (deskType === DeskType.DL) {
          onSubmit?.({
            ...value,
            connector: null,
            channelType: 'EMAIL',
            deskType: DeskType.DL,
            dlEmail: dlEmailInput,
            assigneeUserGroupId: value.assigneeUserGroupId,
          });
        } else if (deskType === DeskType.CALL) {
          onSubmit?.({
            ...value,
            connector: null,
            channelType: 'CALL',
            deskType: DeskType.CALL,
            callConnectionId: selectedCallConnectionId,
            callRoutingKeys,
            callIsDefault,
            assigneeUserGroupId: value.assigneeUserGroupId,
          });
        } else {
          onSubmit?.({
            ...value,
            connector: selectedConnector,
            channelType: 'EMAIL',
            deskType: DeskType.EMAIL,
            assigneeUserGroupId: value.assigneeUserGroupId,
          });
        }
      } else {
        onSubmit?.({ ...value, connector: selectedConnector });
      }
    },
  });

  const visibility = useStore(form.store, state => state.values.visibility);
  const nameValue = useStore(form.store, state => state.values.name);
  const projectIdValue = useStore(form.store, state => state.values.projectId);
  const boardIdValue = useStore(form.store, state => state.values.boardId);

  // Memoized board options based on selected project
  const selectedProject = useMemo(
    () => projects?.find(p => p.id === projectIdValue),
    [projects, projectIdValue],
  );

  const boardOptions = useMemo(
    () =>
      (selectedProject as unknown as { boards?: { id: string; name: string }[] })?.boards?.map(
        board => ({ label: board.name, value: board.id }),
      ) ?? [],
    [selectedProject],
  );

  const isSubmitDisabled =
    !nameValue ||
    nameValue.length < 2 ||
    nameValue.length > 80 ||
    (projectRequired && !projectIdValue) ||
    (requireConnector && deskType === DeskType.EMAIL && !selectedConnector) ||
    (requireConnector &&
      deskType === DeskType.DL &&
      (!workspaceMailbox?.configured || !dlEmailInput || !isValidDlEmail(dlEmailInput))) ||
    (requireConnector && deskType === DeskType.SLACK && !selectedSlackChannelId) ||
    (requireConnector && deskType === DeskType.APP && !selectedInstalledAppId) ||
    (requireConnector && deskType === DeskType.CHANNELS && !selectedChannelsDeskAppId) ||
    (requireConnector &&
      deskType === DeskType.SOCIAL_MEDIA &&
      !isSocialMediaDeskValid(boardIdValue)) ||
    (requireConnector && deskType === DeskType.CALL && !selectedCallConnectionId) ||
    duplicateCheck?.isDuplicate === true;

  const submitDisabledReason = ((): string | null => {
    if (!nameValue || nameValue.length < 2) return 'Channel name must be at least 2 characters';
    if (nameValue.length > 80) return 'Channel name must be 80 characters or less';
    if (duplicateCheck?.isDuplicate) return 'Channel name already exists';
    if (projectRequired && !projectIdValue) return 'Please select a project';
    if (requireConnector) {
      if (deskType === DeskType.EMAIL && !selectedConnector)
        return 'Please select an email provider (Google or Microsoft)';
      if (deskType === DeskType.DL) {
        if (!workspaceMailbox?.configured) return 'Workspace shared mailbox is not configured';
        if (!dlEmailInput) return 'Please enter a distribution list email';
        if (!isValidDlEmail(dlEmailInput)) return dlEmailError ?? 'Invalid distribution list email';
      }
      if (deskType === DeskType.SLACK && !selectedSlackChannelId)
        return 'Please select a Slack channel';
      if (deskType === DeskType.CHANNELS && !selectedChannelsDeskAppId)
        return 'Please select an app';
      if (deskType === DeskType.SOCIAL_MEDIA && socialProvider === 'GOOGLE_PLAY') {
        if (!getServiceAccountEmail(googlePlayServiceAccountKey))
          return 'Upload the service account JSON key';
        if (googlePlayApplications.some(application => !application.displayName.trim()))
          return 'Please enter a display name for every application';
        if (
          googlePlayApplications.some(
            application => !ANDROID_PACKAGE_NAME_PATTERN.test(application.packageName),
          )
        )
          return 'Enter a valid Android package name for every application';
        if (
          new Set(googlePlayApplications.map(application => application.packageName)).size !==
          googlePlayApplications.length
        )
          return 'Android package names must be unique';
        if (!boardIdValue) return 'Please select a board';
      }
      if (
        deskType === DeskType.SOCIAL_MEDIA &&
        socialProvider === 'X' &&
        !isXAppKeysComplete(xAppKeys)
      )
        return 'Enter all four X app keys in full (each is at least 10 characters)';
      if (deskType === DeskType.SOCIAL_MEDIA && socialProvider === 'APP_STORE') {
        if (!APP_STORE_KEY_ID_PATTERN.test(appStoreKeyId.trim()))
          return 'Enter the Key ID from App Store Connect';
        if (!isAppStorePrivateKey(appStorePrivateKey))
          return 'Paste the contents of the .p8 private key file';
        if (
          appStoreApplications.some(
            application => !IOS_BUNDLE_ID_PATTERN.test(application.bundleId),
          )
        )
          return 'Enter a valid bundle ID for every application';
        if (
          new Set(appStoreApplications.map(application => application.bundleId)).size !==
          appStoreApplications.length
        )
          return 'Bundle IDs must be unique';
        if (!boardIdValue) return 'Please select a board';
      }
      if (deskType === DeskType.CALL && !selectedCallConnectionId)
        return callConnections.length === 0
          ? 'No call connections yet. Add one in Desk Integrations first.'
          : 'Please select a call connection';
    }
    return null;
  })();

  // Auto-select the first project ONCE, when projects first load (previous default
  // behavior). Guarded by a ref so a later projects-view re-emit does NOT overwrite an
  // explicit "None (no project)" ('') selection the user made afterwards.
  const didAutoSelectProjectRef = useRef(false);
  useEffect(() => {
    if (didAutoSelectProjectRef.current) return;
    if (projects && projects.length > 0) {
      didAutoSelectProjectRef.current = true;
      if (!form.getFieldValue('projectId')) {
        form.setFieldValue('projectId', projects[0]!.id);
      }
    }
  }, [projects, form]);

  // Clear board selection when project changes and the selected board no longer belongs
  useEffect(() => {
    if (!boardIdValue) return;
    const boardsForProject = (selectedProject as unknown as { boards?: { id: string }[] })?.boards;
    const boardStillValid = boardsForProject?.some(b => b.id === boardIdValue);
    if (!boardStillValid) {
      form.setFieldValue('boardId', '');
    }
  }, [projectIdValue, selectedProject, boardIdValue, form]);

  // Debounce the channel name for duplicate checking
  useEffect(() => {
    if (channelName.length > 2) {
      const timeoutId = setTimeout(() => {
        setDebouncedChannelName(channelName);
      }, 500);
      return (): void => clearTimeout(timeoutId);
    }
    return (): void => {};
  }, [channelName]);

  // Trigger validation when duplicate check result changes
  useEffect(() => {
    if (duplicateCheck !== undefined) {
      void form.validateField('name', 'change');
    }
  }, [duplicateCheck, form]);

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const cleanValue = normalizeChannelName(e.target.value);
    form.setFieldValue('name', cleanValue);
    setChannelName(cleanValue);
  };

  const getCharacterCount = (): number => {
    const name = form.getFieldValue('name');
    return name ? name.length : 0;
  };

  const handleTagAdd = (tag: string): void => {
    const trimmedTag = tag.trim();
    if (!trimmedTag) return;

    const oldTags = form.getFieldValue('topicTags');
    // Prevent duplicate tags
    if (oldTags.includes(trimmedTag)) {
      setTagString('');
      return;
    }

    setTagString('');
    form.setFieldValue('topicTags', [...oldTags, trimmedTag]);
  };

  const handleTagRemove = (tagToRemove: string): void => {
    const tags = form.getFieldValue('topicTags');
    const newTags = tags.filter((tag: string) => tag !== tagToRemove);
    form.setFieldValue('topicTags', newTags);
  };

  const handleTagInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      handleTagAdd(tagString);
    }
  };

  const handleSourceChange = (value: DeskType): void => {
    setDeskType(value);
    setDlEmailInput('');
    setSelectedSlackChannelId('');
    setSelectedInstalledAppId('');
    if (value !== DeskType.EMAIL) setSelectedConnector(null);
  };
  const selectedSource = DESK_SOURCES.find(s => s.value === deskType);

  const renderFormComponent = (): ReactElement => (
    <div data-testid='add-channel-form' className='space-y-6 w-full'>
      {title ? (
        <div className='text-xl font-medium text-foreground'>{title}</div>
      ) : (
        <div className='text-xl font-medium text-foreground'>
          {mode === 'promote' ? 'Promote to Channel' : 'Create a channel'}
        </div>
      )}

      {/* Desk source selector */}
      {requireConnector && (
        <div className='space-y-1.5'>
          <label htmlFor='desk-source' className='block text-sm font-medium text-foreground'>
            Desk source
          </label>
          <Select value={deskType} onValueChange={value => handleSourceChange(value as DeskType)}>
            <SelectTrigger id='desk-source' className='w-full'>
              <SelectValue placeholder='Select a source' />
            </SelectTrigger>
            <SelectContent>
              {DESK_SOURCES.map(source => {
                const Icon = source.icon;
                return (
                  <SelectItem key={source.value} value={source.value}>
                    <span className='flex items-center gap-2'>
                      <Icon className='w-4 h-4 text-muted-foreground' />
                      {source.label}
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
          {selectedSource && (
            <p className='text-xs text-muted-foreground'>{selectedSource.description}</p>
          )}
        </div>
      )}

      {/* DL Selection (when deskType === DeskType.DL) */}
      {requireConnector && deskType === DeskType.DL && (
        <div className='space-y-2'>
          {!workspaceMailbox?.configured ? (
            <div className='flex items-start gap-2 rounded-lg border border-border bg-muted/50 p-3'>
              <AlertCircle
                size={16}
                className='mt-0.5 shrink-0 text-amber-600 dark:text-amber-400'
              />
              <div className='text-sm text-foreground'>
                <div className='font-medium'>Workspace shared mailbox not configured</div>
                <div className='text-xs text-muted-foreground mt-1'>
                  An admin needs to set up the shared mailbox in{' '}
                  <span className='font-medium'>Desk Integrations</span> before DL desks can be
                  created.
                </div>
              </div>
            </div>
          ) : (
            <>
              <label htmlFor='dl-email' className='text-sm font-medium text-foreground'>
                Distribution List <span className='text-muted-foreground'>*</span>
              </label>
              <Input
                id='dl-email'
                type='email'
                value={dlEmailInput}
                onChange={e => setDlEmailInput(e.target.value.trim().toLowerCase())}
                placeholder={`e.g. support@${workspaceDomain || 'yourcompany.com'}`}
                className='text-foreground'
                aria-invalid={!!dlEmailError}
              />
              {dlEmailError && <p className='text-sm text-destructive'>{dlEmailError}</p>}
              <div className='flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 mt-1'>
                <div className='text-xs text-foreground'>
                  <div className='text-muted-foreground mt-1'>
                    Add{' '}
                    <span className='font-mono text-foreground'>
                      {workspaceMailbox.displayName}
                    </span>{' '}
                    as a member of this distribution list. Without it, mail sent to the DL
                    won&apos;t reach this desk.
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {requireConnector && deskType === DeskType.CALL && (
        <div className='space-y-3'>
          {!isLoadingCallConnections && callConnections.length === 0 ? (
            <div className='flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3'>
              <AlertCircle
                size={16}
                className='mt-0.5 shrink-0 text-amber-600 dark:text-amber-400'
              />
              <div className='text-sm text-foreground'>
                <div className='font-medium'>No call connections yet</div>
                <div className='text-xs text-muted-foreground mt-1'>
                  Add one from <span className='font-medium'>Desk Integrations</span>, then create
                  this call desk.
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className='space-y-2'>
                <label
                  htmlFor='call-provider-select'
                  className='block text-sm font-medium text-foreground'
                >
                  Call provider <span className='text-muted-foreground'>*</span>
                </label>
                <Select
                  value={activeCallProviderId}
                  onValueChange={value => {
                    setCallProviderId(value);
                    setCallConnectionId('');
                    setCallRoutingKeys([]);
                    setCallIsDefault(false);
                  }}
                  disabled={callProviders.length <= 1}
                >
                  <SelectTrigger id='call-provider-select' className='w-full'>
                    <SelectValue placeholder='Select a provider' />
                  </SelectTrigger>
                  <SelectContent>
                    {callProviders.map(provider => (
                      <SelectItem key={provider.id} value={provider.id}>
                        {provider.displayName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className='space-y-2'>
                <label
                  htmlFor='call-connection-select'
                  className='block text-sm font-medium text-foreground'
                >
                  Call connection <span className='text-muted-foreground'>*</span>
                </label>
                <Select
                  value={selectedCallConnectionId}
                  onValueChange={value => {
                    setCallConnectionId(value);
                    setCallRoutingKeys([]);
                    setCallIsDefault(false);
                  }}
                >
                  <SelectTrigger id='call-connection-select' className='w-full'>
                    <SelectValue placeholder='Select a call connection' />
                  </SelectTrigger>
                  <SelectContent>
                    {providerCallConnections.map(connection => (
                      <SelectItem key={connection.id} value={connection.id}>
                        {connection.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {selectedCallConnectionId ? (
                <>
                  <div className='space-y-2'>
                    <label className='block text-sm font-medium text-foreground'>
                      {callRoutingKeyLabel}s
                    </label>
                    <EntityMultiSelector
                      options={[...new Set([...callRoutingKeyOptions, ...callRoutingKeys])].map(
                        key => ({ value: key, label: key, icon: null }),
                      )}
                      selectedValues={callRoutingKeys}
                      onMultiSelect={setCallRoutingKeys}
                      allowCreate={true}
                      onCreateOption={value =>
                        setCallRoutingKeys(current =>
                          [...new Set([...current, value.trim()])].filter(Boolean),
                        )
                      }
                      isLoading={isLoadingCallRoutingKeys}
                      placeholder={`Select ${callRoutingKeyLabel.toLowerCase()}s (optional)`}
                      searchPlaceholder={`Search ${callRoutingKeyLabel.toLowerCase()}s`}
                      showSearch={true}
                      width='100%'
                    />
                  </div>
                  <label className='flex items-start gap-2 text-sm text-foreground'>
                    <input
                      type='checkbox'
                      checked={callIsDefault}
                      onChange={e => setCallIsDefault(e.target.checked)}
                      className='mt-0.5 h-4 w-4 rounded-sm border-border text-desk-accent focus:ring-desk-accent'
                      data-track-category='ADD_CHANNEL_FORM'
                      data-track-name='ToggleCallDeskDefault'
                    />
                    <span>
                      Default desk for this connection
                      <span className='block text-xs text-muted-foreground'>
                        Also takes calls whose {callRoutingKeyLabel.toLowerCase()} no desk routes.
                      </span>
                    </span>
                  </label>
                  <p className='text-xs text-muted-foreground'>
                    You can change these later in Desk Settings → Telephony.
                  </p>
                </>
              ) : null}
            </>
          )}
        </div>
      )}

      {/* Slack Channel Selection */}
      {requireConnector && deskType === DeskType.SLACK && (
        <div className='space-y-2'>
          <label
            htmlFor='slack-channel-select'
            className='block text-sm font-medium text-foreground'
          >
            Slack Channel <span className='text-muted-foreground'>*</span>
          </label>
          {isLoadingSlackChannels ? (
            <div className='flex items-center gap-2 py-3 text-sm text-muted-foreground'>
              <div className='h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent' />
              Loading Slack channels...
            </div>
          ) : !slackChannelsData?.length ? (
            <div className='flex items-start gap-2 rounded-lg border border-border bg-muted/50 p-3'>
              <AlertCircle
                size={16}
                className='mt-0.5 shrink-0 text-amber-600 dark:text-amber-400'
              />
              <div className='text-sm text-foreground'>
                <div className='font-medium'>No Slack channels found</div>
                <div className='text-xs text-muted-foreground mt-1'>
                  The Xyne bot is not a member of any channels. Invite it to a channel first using{' '}
                  <span className='font-mono'>/invite @XyneBot</span> in Slack.
                </div>
              </div>
            </div>
          ) : (
            <>
              <Select value={selectedSlackChannelId} onValueChange={setSelectedSlackChannelId}>
                <SelectTrigger id='slack-channel-select' className='w-full'>
                  <SelectValue placeholder='Select a Slack channel' />
                </SelectTrigger>
                <SelectContent>
                  {slackChannelsData
                    .filter(ch => !ch.alreadyConnected)
                    .map(ch => (
                      <SelectItem key={ch.id} value={ch.id}>
                        <span className='mr-1 text-muted-foreground'>
                          {ch.is_private ? '\uD83D\uDD12' : '#'}
                        </span>
                        {ch.name}
                        <span className='ml-2 text-xs text-muted-foreground'>
                          ({ch.num_members} members)
                        </span>
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              {slackChannelsData.some(ch => ch.alreadyConnected) && (
                <p className='text-xs text-muted-foreground'>
                  Already connected channels are hidden from this list.
                </p>
              )}
              <p className='text-xs text-muted-foreground'>
                Don&apos;t see your channel? Invite the Xyne bot to it first in Slack.
              </p>
            </>
          )}
        </div>
      )}

      {/* Xyne App Selection */}
      {requireConnector && deskType === DeskType.APP && (
        <div className='space-y-2'>
          <label htmlFor='app-desk-select' className='block text-sm font-medium text-foreground'>
            Xyne App <span className='text-muted-foreground'>*</span>
          </label>
          {isLoadingEligibleApps ? (
            <div className='flex items-center gap-2 py-3 text-sm text-muted-foreground'>
              <div className='h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent' />
              Loading apps...
            </div>
          ) : !eligibleAppsData?.length ? (
            <div className='flex items-start gap-2 rounded-lg border border-border bg-muted/50 p-3'>
              <AlertCircle
                size={16}
                className='mt-0.5 shrink-0 text-amber-600 dark:text-amber-400'
              />
              <div className='text-sm text-foreground'>
                <div className='font-medium'>No eligible apps found</div>
                <div className='text-xs text-muted-foreground mt-1'>
                  An app must be installed with the <span className='font-mono'>desk:write</span>{' '}
                  permission. Set this up in <span className='font-medium'>Xyne Apps</span> first.
                </div>
              </div>
            </div>
          ) : (
            <>
              <Select value={selectedInstalledAppId} onValueChange={setSelectedInstalledAppId}>
                <SelectTrigger id='app-desk-select' className='w-full'>
                  <SelectValue placeholder='Select a Xyne App' />
                </SelectTrigger>
                <SelectContent>
                  {eligibleAppsData.map(app => (
                    <SelectItem key={app.installedAppId} value={app.installedAppId}>
                      {app.name}
                      {app.description && (
                        <span className='ml-2 text-xs text-muted-foreground'>
                          {app.description}
                        </span>
                      )}
                      {!!app.deskCount && (
                        <span className='ml-2 text-xs text-muted-foreground'>
                          backs {app.deskCount} desk{app.deskCount === 1 ? '' : 's'}
                        </span>
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className='text-xs text-muted-foreground'>
                One app can back multiple desks. Your app receives the{' '}
                <span className='font-mono'>channelId</span> on every event to tell them apart.
              </p>
            </>
          )}
        </div>
      )}

      {requireConnector && deskType === DeskType.CHANNELS && (
        <div className='space-y-2'>
          <label
            htmlFor='channels-desk-app-select'
            className='block text-sm font-medium text-foreground'
          >
            App <span className='text-muted-foreground'>*</span>
          </label>
          {isLoadingChannelsDeskApps ? (
            <div className='flex items-center gap-2 py-3 text-sm text-muted-foreground'>
              <div className='h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent' />
              Loading apps...
            </div>
          ) : !channelsDeskInstalledApps?.length ? (
            <div className='flex items-start gap-2 rounded-lg border border-border bg-muted/50 p-3'>
              <AlertCircle
                size={16}
                className='mt-0.5 shrink-0 text-amber-600 dark:text-amber-400'
              />
              <div className='text-sm text-foreground'>
                <div className='font-medium'>No installed apps</div>
                <div className='text-xs text-muted-foreground mt-1'>
                  Install one in <span className='font-medium'>Xyne Apps</span> first.
                </div>
              </div>
            </div>
          ) : (
            <>
              <Select
                value={selectedChannelsDeskAppId}
                onValueChange={setSelectedChannelsDeskAppId}
              >
                <SelectTrigger id='channels-desk-app-select' className='w-full'>
                  <SelectValue placeholder='Select an app' />
                </SelectTrigger>
                <SelectContent>
                  {channelsDeskInstalledApps.map(installed => (
                    <SelectItem key={installed.id} value={installed.id}>
                      {installed.app?.name ?? installed.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className='text-xs text-muted-foreground'>
                After creating the desk, add the channels this app created in desk settings; new
                threads in them become tickets here. The conversation stays in its channel; only its
                members can open it.
              </p>
            </>
          )}
        </div>
      )}

      {requireConnector && deskType === DeskType.SOCIAL_MEDIA && (
        <div className='space-y-4'>
          <div className='space-y-2'>
            <label htmlFor='social-provider' className='block text-sm font-medium text-foreground'>
              Source <span className='text-muted-foreground'>*</span>
            </label>
            <Select
              value={socialProvider}
              onValueChange={value => setSocialProvider(value as SocialProvider)}
            >
              <SelectTrigger id='social-provider' className='w-full'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='GOOGLE_PLAY'>Google Play reviews</SelectItem>
                <SelectItem value='APP_STORE'>App Store reviews</SelectItem>
                <SelectItem value='INSTAGRAM'>Instagram DMs</SelectItem>
                <SelectItem value='FACEBOOK'>Facebook Page</SelectItem>
                <SelectItem value='X'>X (Twitter)</SelectItem>
                <SelectItem value='LINKEDIN'>LinkedIn Page</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {socialProvider === 'GOOGLE_PLAY' && (
            <div className='space-y-3'>
              <GooglePlayServiceAccountKeyInput
                id='google-play-service-account-key'
                value={googlePlayServiceAccountKey}
                onChange={setGooglePlayServiceAccountKey}
                trackCategory='ADD_CHANNEL_FORM'
              />
              <div className='flex items-center justify-between'>
                <div className='text-sm font-medium text-foreground'>
                  Google Play applications <span className='text-muted-foreground'>*</span>
                </div>
                <button
                  type='button'
                  onClick={() =>
                    setGooglePlayApplications(applications => [
                      ...applications,
                      createGooglePlayApplication(),
                    ])
                  }
                  disabled={googlePlayApplications.length >= 20}
                  className='inline-flex items-center gap-1 text-sm text-primary hover:text-primary/80 disabled:cursor-not-allowed disabled:opacity-50'
                  data-track-category='ADD_CHANNEL_FORM'
                  data-track-name='ADD_GOOGLE_PLAY_APPLICATION'
                >
                  <Plus className='size-4' />
                  Add application
                </button>
              </div>
              {googlePlayApplications.map((application, index) => {
                const duplicatePackage =
                  Boolean(application.packageName) &&
                  googlePlayApplications.some(
                    (candidate, candidateIndex) =>
                      candidateIndex !== index && candidate.packageName === application.packageName,
                  );
                const invalidPackage =
                  Boolean(application.packageName) &&
                  !ANDROID_PACKAGE_NAME_PATTERN.test(application.packageName);
                return (
                  <div
                    key={application.id}
                    className='space-y-3 rounded-lg border border-border bg-muted/20 p-3'
                  >
                    <div className='flex items-center justify-between'>
                      <span className='text-sm font-medium text-foreground'>
                        Application {index + 1}
                      </span>
                      {googlePlayApplications.length > 1 && (
                        <button
                          type='button'
                          onClick={() =>
                            setGooglePlayApplications(applications =>
                              applications.filter(
                                (_, applicationIndex) => applicationIndex !== index,
                              ),
                            )
                          }
                          className='text-muted-foreground hover:text-destructive'
                          aria-label={`Remove application ${index + 1}`}
                          data-track-category='ADD_CHANNEL_FORM'
                          data-track-name='REMOVE_GOOGLE_PLAY_APPLICATION'
                        >
                          <Trash2 className='size-4' />
                        </button>
                      )}
                    </div>
                    <div className='space-y-2'>
                      <label
                        htmlFor={`google-play-app-name-${index}`}
                        className='block text-sm text-foreground'
                      >
                        App display name
                      </label>
                      <Input
                        id={`google-play-app-name-${index}`}
                        value={application.displayName}
                        onChange={event =>
                          setGooglePlayApplications(applications =>
                            applications.map((candidate, applicationIndex) =>
                              applicationIndex === index
                                ? { ...candidate, displayName: event.target.value }
                                : candidate,
                            ),
                          )
                        }
                        placeholder='Xyne'
                        autoComplete='off'
                      />
                    </div>
                    <div className='space-y-2'>
                      <label
                        htmlFor={`android-package-name-${index}`}
                        className='block text-sm text-foreground'
                      >
                        Android package name
                      </label>
                      <Input
                        id={`android-package-name-${index}`}
                        value={application.packageName}
                        onChange={event =>
                          setGooglePlayApplications(applications =>
                            applications.map((candidate, applicationIndex) =>
                              applicationIndex === index
                                ? { ...candidate, packageName: event.target.value.trim() }
                                : candidate,
                            ),
                          )
                        }
                        placeholder='com.example.app'
                        autoComplete='off'
                        aria-invalid={invalidPackage || duplicatePackage}
                      />
                      {invalidPackage && (
                        <p className='text-sm text-destructive'>Enter a valid package name.</p>
                      )}
                      {duplicatePackage && (
                        <p className='text-sm text-destructive'>
                          This package name has already been added.
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
              <p className='text-xs text-muted-foreground'>
                One Google authorization will be used for every application in this channel.
              </p>
            </div>
          )}
          {socialProvider === 'APP_STORE' && (
            <div className='space-y-3'>
              <div className='space-y-2'>
                <label htmlFor='app-store-key-id' className='block text-sm text-foreground'>
                  Key ID <span className='text-muted-foreground'>*</span>
                </label>
                <Input
                  id='app-store-key-id'
                  value={appStoreKeyId}
                  onChange={event => setAppStoreKeyId(event.target.value.trim().toUpperCase())}
                  placeholder='2X9R4HXF34'
                  autoComplete='off'
                  aria-invalid={
                    Boolean(appStoreKeyId) && !APP_STORE_KEY_ID_PATTERN.test(appStoreKeyId.trim())
                  }
                />
              </div>
              <div className='space-y-2'>
                <label htmlFor='app-store-private-key' className='block text-sm text-foreground'>
                  Private key (.p8) <span className='text-muted-foreground'>*</span>
                </label>
                <textarea
                  id='app-store-private-key'
                  value={appStorePrivateKey}
                  onChange={event => setAppStorePrivateKey(event.target.value)}
                  data-track-category='ADD_CHANNEL_FORM'
                  data-track-name='EDIT_APP_STORE_PRIVATE_KEY'
                  rows={5}
                  spellCheck={false}
                  placeholder={'-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'}
                  className='w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring'
                />
                <p className='text-xs text-muted-foreground'>
                  Use an Individual key from Users and Access &gt; Integrations. Paste the whole
                  file — App Store Connect only lets you download it once.
                </p>
              </div>

              <div className='flex items-center justify-between pt-1'>
                <div className='text-sm font-medium text-foreground'>
                  Bundle IDs <span className='text-muted-foreground'>*</span>
                </div>
                <button
                  type='button'
                  onClick={() =>
                    setAppStoreApplications(applications => [
                      ...applications,
                      createAppStoreApplication(),
                    ])
                  }
                  disabled={appStoreApplications.length >= 20}
                  className='inline-flex items-center gap-1 text-sm text-primary hover:text-primary/80 disabled:cursor-not-allowed disabled:opacity-50'
                  data-track-category='ADD_CHANNEL_FORM'
                  data-track-name='ADD_APP_STORE_APPLICATION'
                >
                  <Plus className='size-4' />
                  Add application
                </button>
              </div>
              {appStoreApplications.map((application, index) => {
                const duplicateBundleId =
                  Boolean(application.bundleId) &&
                  appStoreApplications.some(
                    (candidate, candidateIndex) =>
                      candidateIndex !== index && candidate.bundleId === application.bundleId,
                  );
                const invalidBundleId =
                  Boolean(application.bundleId) &&
                  !IOS_BUNDLE_ID_PATTERN.test(application.bundleId);
                return (
                  <div key={application.id} className='flex items-start gap-2'>
                    <div className='flex-1 space-y-1'>
                      <Input
                        id={`app-store-bundle-id-${index}`}
                        value={application.bundleId}
                        onChange={event =>
                          setAppStoreApplications(applications =>
                            applications.map((candidate, applicationIndex) =>
                              applicationIndex === index
                                ? { ...candidate, bundleId: event.target.value.trim() }
                                : candidate,
                            ),
                          )
                        }
                        placeholder='com.example.app'
                        autoComplete='off'
                        aria-invalid={invalidBundleId || duplicateBundleId}
                      />
                      {invalidBundleId && (
                        <p className='text-sm text-destructive'>Enter a valid bundle ID.</p>
                      )}
                      {duplicateBundleId && (
                        <p className='text-sm text-destructive'>
                          This bundle ID has already been added.
                        </p>
                      )}
                    </div>
                    {appStoreApplications.length > 1 && (
                      <button
                        type='button'
                        onClick={() =>
                          setAppStoreApplications(applications =>
                            applications.filter(
                              (_, applicationIndex) => applicationIndex !== index,
                            ),
                          )
                        }
                        className='mt-2 text-muted-foreground hover:text-destructive'
                        aria-label={`Remove application ${index + 1}`}
                        data-track-category='ADD_CHANNEL_FORM'
                        data-track-name='REMOVE_APP_STORE_APPLICATION'
                      >
                        <Trash2 className='size-4' />
                      </button>
                    )}
                  </div>
                );
              })}
              <p className='text-xs text-muted-foreground'>
                We look up each app&apos;s name and Apple ID from its bundle ID when you connect.
              </p>
            </div>
          )}
        </div>
      )}

      {requireConnector && deskType === DeskType.SOCIAL_MEDIA && socialProvider === 'INSTAGRAM' && (
        <div className='space-y-2 rounded-lg border border-border bg-muted/20 p-3'>
          <p className='text-sm text-foreground font-medium'>Connect via Instagram</p>
          <p className='text-xs text-muted-foreground'>
            You&apos;ll be redirected to Instagram to authorize your Business account. No extra
            details needed here.
          </p>
        </div>
      )}

      {requireConnector && deskType === DeskType.SOCIAL_MEDIA && socialProvider === 'X' && (
        <div className='space-y-3 rounded-lg border border-border bg-muted/20 p-3'>
          <div>
            <p className='text-sm font-medium text-foreground'>Connect your X app</p>
            <p className='text-xs text-muted-foreground'>
              Mentions, replies and DMs to the X account you authorize will create tickets. You will
              be redirected to X to sign in.
            </p>
          </div>
          <XAppKeysFields
            idPrefix='x-create-keys'
            value={xAppKeys}
            onChange={setXAppKeys}
            trackCategory='ADD_CHANNEL_FORM'
          />
        </div>
      )}

      {requireConnector && deskType === DeskType.SOCIAL_MEDIA && socialProvider === 'FACEBOOK' && (
        <div className='space-y-2 rounded-lg border border-border bg-muted/20 p-3'>
          <p className='text-sm text-foreground font-medium'>Connect via Facebook</p>
          <p className='text-xs text-muted-foreground'>
            You&apos;ll be redirected to Facebook to choose the Pages to connect. Messages, comments
            and mentions on those Pages will create tickets.
          </p>
        </div>
      )}

      {requireConnector && deskType === DeskType.SOCIAL_MEDIA && socialProvider === 'LINKEDIN' && (
        <div className='space-y-2 rounded-lg border border-border bg-muted/20 p-3'>
          <p className='text-sm text-foreground font-medium'>Connect via LinkedIn</p>
          <p className='text-xs text-muted-foreground'>
            You&apos;ll be redirected to LinkedIn to connect the LinkedIn Pages you administer.
            Comments and mentions on those Pages will create tickets.
          </p>
        </div>
      )}

      {/* Connector Selection (for personal mailbox desks) */}
      {requireConnector && deskType === DeskType.EMAIL && (
        <div className='space-y-2'>
          <div className='text-sm font-medium text-foreground'>
            Email Provider <span className='text-muted-foreground'>*</span>
          </div>
          <div className='flex gap-3'>
            <button
              type='button'
              onClick={() => setSelectedConnector('google')}
              className={cn(
                'flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 transition-all',
                selectedConnector === 'google'
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border text-foreground hover:border-muted-foreground/50',
              )}
              data-track-category='ADD_CHANNEL_FORM'
              data-track-name='SELECT_GOOGLE_PROVIDER'
            >
              <svg className='w-5 h-5' viewBox='0 0 24 24' fill='currentColor'>
                <path d='M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z' />
                <path d='M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z' />
                <path d='M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z' />
                <path d='M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z' />
              </svg>
              <span className='font-medium'>Google</span>
            </button>
            {oauthProviders?.microsoft && (
              <button
                type='button'
                onClick={() => setSelectedConnector('microsoft')}
                className={cn(
                  'flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 transition-all',
                  selectedConnector === 'microsoft'
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border text-foreground hover:border-muted-foreground/50',
                )}
                data-track-category='ADD_CHANNEL_FORM'
                data-track-name='SELECT_MICROSOFT_PROVIDER'
              >
                <svg className='w-5 h-5' viewBox='0 0 21 21' fill='currentColor'>
                  <path d='M10 0H0v10h10V0zM21 0H11v10h10V0zM10 11H0v10h10V11zM21 11H11v10h10V11z' />
                </svg>
                <span className='font-medium'>Microsoft</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Channel Name */}
      <form.Field
        name='name'
        validators={{
          onChange: ({ value }) => {
            if (!value) return 'Channel name is required';
            if (value.length < 2) return 'Channel name must be at least 2 characters';
            if (value.length > 80) return 'Channel name must be 80 characters or less';
            if (duplicateCheck?.isDuplicate) return 'Channel name already exists';
            return undefined;
          },
        }}
      >
        {field => (
          <div className='space-y-1.5'>
            <label htmlFor='channel-name' className='block text-sm font-medium text-foreground'>
              Channel Name <span className='text-muted-foreground'>*</span>
            </label>
            <div className='relative'>
              <div className='absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground'>
                {hideVisibility ? (
                  <Hash size={14} />
                ) : visibility === 'private' ? (
                  <Lock size={14} />
                ) : (
                  <Hash size={14} />
                )}
              </div>
              <Input
                id='channel-name'
                value={field.state.value}
                onChange={handleNameChange}
                placeholder='e.g. general, development, support'
                className='pl-8 pr-12 text-foreground'
                aria-invalid={field.state.meta.errors.length > 0}
                data-testid='channel-name-input'
                data-track-category='ADD_CHANNEL_FORM'
                data-track-name='EDIT_CHANNEL_NAME'
                data-track-metadata={JSON.stringify({ mode, channelName: field.state.value })}
                autoFocus={!isMobile}
              />
              <div className='absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground'>
                {getCharacterCount()}/80
              </div>
            </div>
            {field.state.meta.errors.length > 0 && field.state.meta.errors[0] && (
              <p className='text-sm text-destructive'>{field.state.meta.errors[0]}</p>
            )}
          </div>
        )}
      </form.Field>

      {/* Project Selection */}
      <form.Field
        name='projectId'
        validators={{
          onChange: ({ value }) => {
            if (projectRequired && !value?.trim()) return 'Project is required';
            return undefined;
          },
        }}
      >
        {field => {
          // Native channels get a "None" option so they can be created project-less.
          const selectorOptions = projectRequired
            ? projectOptions
            : [
                ...projectOptions,
                { value: NO_PROJECT_OPTION, label: 'None (no project)', icon: null },
              ];
          return (
            <div className='space-y-1.5'>
              <p className='text-sm font-medium text-foreground'>
                {projectRequired ? 'Project *' : 'Project (optional)'}
              </p>
              <EntitySelector
                testId='project-select-trigger'
                options={selectorOptions}
                selectedValue={
                  field.state.value ? field.state.value : projectRequired ? null : NO_PROJECT_OPTION
                }
                onSelect={val => field.handleChange(val && val !== NO_PROJECT_OPTION ? val : '')}
                placeholder={
                  projectOptions.length > 0 ? 'Select a project' : 'No projects available'
                }
                searchPlaceholder='Search projects...'
                width='100%'
              />
              {field.state.meta.errors.length > 0 && (
                <p className='text-sm text-destructive'>{field.state.meta.errors[0] as string}</p>
              )}
              {projectRequired && projectOptions.length === 0 && (
                <p className='text-sm text-status-pending mt-1'>
                  No projects found. Please create a project first.
                </p>
              )}
            </div>
          );
        }}
      </form.Field>

      {/* Board Selection (desk channels only) */}
      {requireConnector && (
        <form.Field name='boardId'>
          {field => (
            <div className='space-y-1.5'>
              <label htmlFor='board-select' className='block text-sm font-medium text-foreground'>
                Board
                {deskType === DeskType.SOCIAL_MEDIA && !isOAuthSocialProvider(socialProvider) && (
                  <span className='text-destructive'> *</span>
                )}
              </label>
              <Select
                value={field.state.value || ''}
                onValueChange={selected => field.handleChange(selected || undefined)}
                disabled={!projectIdValue || boardOptions.length === 0}
              >
                <SelectTrigger id='board-select' className='w-full'>
                  <SelectValue
                    placeholder={
                      !projectIdValue
                        ? 'Select a project first'
                        : boardOptions.length > 0
                          ? 'Select a board'
                          : 'No boards available'
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {boardOptions.map(option => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {boardOptions.length === 0 && projectIdValue && (
                <p className='text-sm text-muted-foreground mt-1'>
                  No boards found for this project.
                </p>
              )}
            </div>
          )}
        </form.Field>
      )}

      {/* Assignee User Group Selection (for email channels only) */}
      {requireConnector && (
        <form.Field name='assigneeUserGroupId'>
          {field => (
            <div className='space-y-1.5'>
              <label
                htmlFor='assignee-group-select'
                className='block text-sm font-medium text-foreground'
              >
                Assignee User Group (optional)
              </label>
              <Select
                value={field.state.value || ''}
                onValueChange={selected => field.handleChange(selected || undefined)}
                disabled={userGroupOptions.length === 0}
              >
                <SelectTrigger id='assignee-group-select' className='w-full'>
                  <SelectValue
                    placeholder={
                      userGroupOptions.length > 0
                        ? 'Select a user group'
                        : 'No user groups available'
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {userGroupOptions.map(option => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {userGroupOptions.length === 0 && (
                <p className='text-sm text-muted-foreground mt-1'>
                  No user groups found. You can create one later.
                </p>
              )}
              <p className='text-sm text-muted-foreground mt-1'>
                This user group will be assigned to tickets created from emails in this channel.
              </p>
            </div>
          )}
        </form.Field>
      )}

      {/* Description */}
      <form.Field name='description'>
        {field => (
          <div className='space-y-1.5'>
            <label
              htmlFor='channel-description'
              className='block text-sm font-medium text-foreground'
            >
              Description (optional)
            </label>
            <Textarea
              id='channel-description'
              value={field.state.value}
              className='text-foreground'
              onChange={e => field.handleChange(e.target.value)}
              placeholder='What is this channel about?'
              rows={4}
              data-track-category='ADD_CHANNEL_FORM'
              data-track-name='Edit_Channel_Description'
            />
          </div>
        )}
      </form.Field>

      {/* Channel Visibility */}
      {!hideVisibility && (
        <form.Field name='visibility'>
          {field => (
            <div>
              <RadioGroup
                name='visibility'
                label='Channel Visibility'
                value={field.state.value}
                onChange={value => field.handleChange(value as 'public' | 'private')}
              >
                <Radio
                  data-testid='channel-visibility-public'
                  value='public'
                  subtext='Anyone in the organization can view and join'
                >
                  Public
                </Radio>
                <Radio
                  data-testid='channel-visibility-private'
                  value='private'
                  subtext='Only invited members can view and join'
                >
                  Private
                </Radio>
              </RadioGroup>
            </div>
          )}
        </form.Field>
      )}

      {/* Topic Tags */}
      <form.Field name='topicTags'>
        {field => (
          <div className='space-y-1.5'>
            <label htmlFor='topic-tags' className='block text-sm font-medium text-foreground'>
              Topic Tags (optional)
            </label>
            {field.state.value.length > 0 && (
              <div className='flex flex-wrap gap-2'>
                {field.state.value.map((tag, index) => (
                  <Badge
                    key={index}
                    variant='secondary'
                    className='cursor-pointer hover:bg-secondary/80 transition-colors'
                    onClick={() => handleTagRemove(tag)}
                    data-track-category='ADD_CHANNEL_FORM'
                    data-track-name='Remove_Topic_Tag'
                    data-track-metadata={JSON.stringify({ tag })}
                  >
                    {tag}
                    <span className='ml-1 text-xs'>×</span>
                  </Badge>
                ))}
              </div>
            )}
            <Input
              id='topic-tags'
              type='text'
              className='text-foreground'
              value={tagString}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTagString(e.target.value)}
              onKeyDown={handleTagInputKeyDown}
              placeholder='Type a tag and press Enter or add comma'
              data-track-category='ADD_CHANNEL_FORM'
              data-track-name='Edit_Topic_Tag'
            />
            <p className='text-xs text-muted-foreground'>
              Add tags to help organize and discover this channel
            </p>
          </div>
        )}
      </form.Field>

      <div className='flex justify-end space-x-3 pt-4'>
        {onCancel && (
          <Button
            variant='outline'
            size='default'
            type='button'
            onClick={e => {
              e.preventDefault();
              onCancel();
            }}
            data-track-category='ADD_CHANNEL_FORM'
            data-track-name='Cancel_Create_Channel'
          >
            Cancel
          </Button>
        )}
        <Tooltip
          content={submitDisabledReason ?? ''}
          {...(isSubmitDisabled && Boolean(submitDisabledReason) ? {} : { open: false })}
          side='top'
        >
          <span className={cn('inline-flex', isSubmitDisabled && 'cursor-not-allowed')}>
            <Button
              variant='default'
              size='default'
              loading={loading || false}
              type='submit'
              disabled={isSubmitDisabled}
              className={cn(
                'bg-action-primary text-action-primary-foreground disabled:opacity-50',
                isSubmitDisabled && 'pointer-events-none',
              )}
              data-testid='create-channel-button'
              trackId={mode === 'promote' ? 'promote_group_dm_to_channel' : 'create_channel'}
              data-track-category='ADD_CHANNEL_FORM'
              data-track-name='CREATE_CHANNEL_SUBMIT'
              data-track-metadata={JSON.stringify({ mode, channelName })}
            >
              {mode === 'promote' ? 'Promote to Channel' : 'Create Channel'}
            </Button>
          </span>
        </Tooltip>
      </div>
    </div>
  );

  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        e.stopPropagation();
        void form.handleSubmit();
      }}
    >
      {renderFormComponent()}
    </form>
  );
};

export default AddChannelForm;
