import { ReplyAll, Split, Archive, Plug, MailOpen, MoreHorizontal, Ban } from 'lucide-react';
import {
  ChannelVisibility,
  ChannelType,
  EmailType,
  DeskType,
  TicketReferenceRelation,
  NotificationLevel,
  AutoDraftStatus,
  MailboxState,
  WorkspaceRole,
  SavedConfigVisibility,
} from '@xyne/shared';
import React, {
  ReactElement,
  memo,
  useMemo,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import {
  parsePath,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { ResizableGroup, Panel, Separator } from '../../components/ui/Resizable/Resizable';
import { globalClickTracker } from '../../services/Analytics/globalClickTracker';
import {
  deskTicketTrackingMetadata,
  trackDeskOutcome,
  markDeskListViewed,
  markDeskTicketViewed,
  msSinceDeskListViewed,
} from '../../services/Analytics/deskTracking';
import { readTrackSource, lengthBucket } from '../../services/Analytics/trackSource';
import { ticketCountBucket, trackTicketOutcome } from '../../services/Analytics/ticketTracking';
import {
  SUPPORT_SIDEBAR_DEFAULT_WIDTH,
  SUPPORT_SIDEBAR_MAX_WIDTH,
  SUPPORT_SIDEBAR_MIN_WIDTH,
} from './supportSidebarWidth';
import {
  useCanReadTicket,
  useCanSendDeskEmail,
  useHasDeskInsightsAccess,
} from '../../hooks/usePermissions';
import { cn } from '../../utils/classNames';
import { getApiErrorMessage } from '../../utils/apiError';
import { surfaceMutationError } from '../../utils/zeroMutationToast';
import {
  LayoutGridTwoVertical as Columns3,
  TicketToken as TicketIcon,
  Hashtag,
  Star,
  ChevronRight,
  Circle,
  Tag,
  CalendarDefault as CalendarRange,
  MultipleCrossCancelDefault as X,
  SidebarRightOpen as PanelRight,
  KanbanBoard as LayoutGrid,
  ListDefault as List,
  GridTable as Table2,
  CheckTickSingle as Check,
  SparkleAi02 as Sparkles,
  PencilEdit as Pencil,
  UserTwo as Users,
  SearchDefault as Search,
  UserDefault as User,
  FilterLines as ListFilter,
  BarchartDefault as BarChart4Icon,
  CalendarDefault as CalendarDays,
  Tag as TagIcon,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  Refresh as RefreshCw,
  ArrowLeft,
  ArrowUp,
  DoubleChevronUp as ChevronsDownUp,
  DoubleChevronDown as ChevronsUpDown,
  PaperclipSlant as Paperclip,
  LinkChainHorizontal as LinkIcon,
  Settings02 as Settings,
  PlusDefault as Plus,
  AlertCircle,
  UserThree as Users2,
  LockClose as Lock,
  Hashtag as Hash,
  InboxDefault as Inbox,
  CheckTickDouble as CheckCheck,
  Merge as GitMerge,
  EnvelopeDefault as Mail,
  BarchartDefault as BarChart3,
  UserPlus,
  InformationCircle as InfoIcon,
  File02Plus,
  File02Text,
  Dock02 as DockIcon,
} from '@xyne/icons';
import ChannelIcon from '../../components/Chat/ChannelIcon/ChannelIcon';
import { logger, Event } from '../../utils/logger';
import Tooltip, { TruncatedTooltip } from '../../components/ui/Tooltip';
import { useZero } from '../../hooks/useZero';
import { queries } from '../../zero/queries';
import { useTicketKeysetWindow } from '../../hooks/useTicketKeysetWindow';
import { QueryResultType } from '@rocicorp/zero';
import ThreadMessages from '../../components/Chat/ThreadPannel';
import { ChannelsDeskSourceChannel, ChannelsDeskSourceThread } from './ChannelsDeskSourceThread';
import {
  useChannel,
  useChannelParticipation,
  useEmailChannels,
  useUserChannelStatuses,
} from '../../hooks/useChannels';
import { useRefetchExternalSource } from '../../hooks/useRefetchExternalSource';
import { useChannelFetchSources } from '../../hooks/useChannelFetchSources';
import { useDlMemberSyncStatus } from '../../hooks/useDlMemberSyncStatus';
import { RefetchRangeDialog } from '../../components/Chat/EmailRefetch/RefetchRangeDialog';
import { FetchSourcePicker } from '../../components/Chat/EmailRefetch/FetchSourcePicker';
import { DlMemberSyncDialog } from '../../components/Chat/EmailRefetch/DlMemberSyncDialog';
import { useMarkTicketsAsRead } from '../../hooks/useMarkTicketsAsRead';
import * as Popover from '@radix-ui/react-popover';
import {
  PrioritySubmenu,
  UserSubmenu,
  AICategorySubmenu,
  GeneratedTagsSubmenu,
  UserGroupSubmenu,
  StagesSubmenu,
  DynamicFieldSubmenu,
  ConversationLabelSubmenu,
} from '../../components/Tickets/TicketFilters/Submenus';
import { getIconForFieldType } from '../../components/Tickets/TicketFilters/fieldTypeIcons';
import {
  resolveDisplayFormFields,
  type ResolvedDisplayFormField,
} from '../../utils/board/resolveDisplayFormFields';
import {
  buildDynamicFieldFilterEntries,
  toDynamicFieldQueryFilters,
  type DynamicFieldQueryFilter,
} from '../../utils/board/dynamicFieldFilters';
import { dynamicColumnKey } from '../../components/Tickets/TicketTable/TicketTableTypes';
import { useDeskTableColumns, DESK_TABLE_BUILTIN_COLUMNS } from './useDeskTableColumns';
import { useDeskListColumns } from './useDeskListColumns';
import { useDeskListColumnOrder } from './useDeskListColumnOrder';
import { DeskListColumnsMenu } from './DeskListColumnsMenu';
import {
  DESK_LIST_TOGGLEABLE_COLUMNS,
  dynamicFieldListColumn,
  orderTicketListColumns,
  TICKET_LIST_COLUMNS,
} from '../../components/Tickets/TicketListView/ticketListColumns';
import DuplicateTicketsBanner from './DuplicateTicketsBanner';
import { useRecheckTicketDuplicates } from '../../hooks/useRecheckTicketDuplicates';
import type { LabelUnreadFilters } from '../../api/conversationLabelsApi';
import { tagsConfigApi } from '../../api/tagsConfigApi';
import { classificationApi } from '../../api/classificationApi';
import {
  CalendarView,
  PRESETS,
  type DateRangeValue,
} from '../../components/ui/DateRangeFilter/DateRangeFilter';
import type { TicketFilters } from '../../components/Tickets/TicketFilters/types';
import { Switch } from '../../components/ui/Switch';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../../components/ui/dropdown-menu';
import { useMachine } from '@xstate/react';
import { ticketFiltersMachine, clearTicketFilterParams } from '../../machines/ticketFiltersMachine';
import { useChannelSubscription } from '../../hooks/useChannelSubscription';
import JoinChannel from '../../components/Chat/JoinChannel/JoinChannel';
import { mutators } from '../../zero/mutators';
import { Button } from '../../components/ui/Button/Button';
import { Badge } from '../../components/ui/Badge/Badge';
import { useAuth, useAuthContextValues } from '../../hooks/useAuth';
import { usePlatform } from '../../hooks/usePlatform';
import { TicketListView, type PageCursor } from '../../components/Tickets/TicketListView';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { useRacedQuery } from '../../hooks/useRacedQuery';
import { SupportKanbanBoard } from './SupportKanbanBoard';
import { SupportTicketTable } from './SupportTicketTable';
import {
  BoardType,
  FormContextType,
  SOCIAL_MEDIA_SOURCE_TYPE,
  TicketPriority,
  parseFieldOptionValues,
  readFormEntityValue,
} from '@xyne/shared';
import type { Ticket, FormFields, EmailChannelPreference } from '@xyne/shared';
import { useShortcut, invokeShortcut } from '../../shortcuts';
import { v4 as uuidv4 } from 'uuid';
import { BulkActionToolbar } from '../../components/Tickets/TicketTable/BulkActionToolbar';
import { assigneeOptionToTicketUpdate } from '../../components/Tickets/TicketTable/TicketTableHelper';
import {
  dueDateToEta,
  sharedChannelId,
  useBulkAssignableUsers,
  useBulkTicketActions,
  type BulkTicketUpdates,
} from '../../components/Tickets/TicketTable/useBulkTicketActions';
import { UserSelector } from '../../components/Tickets/CreateTicketModal/UserSelector';
import { useTicketAssignee, resolveAssigneeRef } from '../../hooks/useTicketAssignee';
import { StagePicker } from '../../components/Tickets/TicketListView/StagePicker';
import { PriorityPicker } from '../../components/Tickets/TicketListView/PriorityPicker';
import { EmailComposer } from '../../components/xyne-desk/EmailComposer/EmailComposer';
import { ReplyPill } from '../../components/xyne-desk/EmailComposer/ReplyPill';
import { ComposeEmailModal } from '../../components/xyne-desk/EmailComposer/ComposeEmailModal';
import { AnimatePresence, motion } from 'framer-motion';
import { parseFromField, stripHtml } from '../../components/xyne-desk/EmailComposer/helpers';
import { EmailBodyRenderer } from '../../components/xyne-desk/EmailBody/EmailBodyRenderer';
import CallThread, {
  CallEmailRow,
  isCallEmailBody,
} from '../../components/xyne-desk/CallThread/CallThread';
import { SlackThread, SlackComposer } from '../../components/xyne-desk/SlackThread';
import { SocialMediaReplyComposer } from '../../components/xyne-desk/DeskReplyComposer';
import {
  connectAppStoreDesk,
  connectGooglePlayDesk,
  startInstagramOAuth,
  startFacebookOAuth,
  startXOAuth,
  type XAppKeys,
} from '../../services/clients/socialMediaDeskApi';
import { InstagramCustomerHistory } from '../../components/xyne-desk/InstagramCustomerHistory/InstagramCustomerHistory';
import { EmailThreadHeader } from '../../components/xyne-desk/EmailBody/EmailThreadHeader';
import { DeskCalendarView } from '../../components/xyne-desk/DeskCalendar/DeskCalendarView';
import { ConversationLabels } from '../../components/xyne-desk/ConversationLabels/ConversationLabels';
import { TicketTagsRow } from '../../components/xyne-desk/EmailBody/TagsBadgePopover';
import { useEmailDrafts } from '../../hooks/useEmailDraft';
import {
  useComposeDrafts,
  useComposeDraftOperations,
  type ComposeDraftRecord,
} from '../../hooks/useComposeDraft';
import AppNavigator from '../../components/AppNavigator/AppNavigator';
import { DeskDraftSubtree } from '../../components/xyne-desk/DeskFolders/DeskDraftSubtree';
import { DeskLabelsSidebar } from '../../components/xyne-desk/DeskFolders/DeskLabelsSidebar';
import {
  DeskMailboxSidebar,
  type MailboxFolder,
} from '../../components/xyne-desk/DeskFolders/DeskMailboxSidebar';
import { MailboxActions } from '../../components/xyne-desk/MailboxActions/MailboxActions';
import { useMarkEmailRead } from '../../hooks/useMarkEmailRead';
import { formatFileSize } from '../../components/ui/utils/files';
import { createPreviewUrl, downloadFile } from '../../services/clients/fileFetchService';
import { apiInstance } from '../../services/clients/apiClient';
import { attachmentViewerActor, type AttachmentRef } from '../../machines/attachmentViewerMachine';

import { DeskSettings } from '../../components/xyne-desk/DeskSettings';
import { DeskAppsMenu } from '../../components/xyne-desk/DeskApps/DeskAppsMenu';
import { ArtifactAppHost } from '../../components/ArtifactApp/ArtifactAppHost';
import { useDeskApps } from '../../components/xyne-desk/DeskApps/useDeskApps';
import { useChannelPublishedApps } from '../../hooks/useChannelPublishedApps';
import { DeskMetricsDashboard } from '../../components/xyne-desk/DeskMetrics';
import { TopicsExplorer } from '../../components/xyne-desk/TopicsExplorer';
import { AutoLabelWizard } from '../../components/xyne-desk/AutoLabelWizard/AutoLabelWizard';
import { DeskReportPanel } from '../../components/xyne-desk/DeskReport';
import {
  DeskInsightsPanel,
  type DeskInsightsSection,
} from '../../components/xyne-desk/DeskInsights/DeskInsightsPanel';
import { DeskSavedViewsControls } from '../../components/xyne-desk/DeskSavedViewsControls';
import { useDeskTicketSavedViews } from '../../hooks/useDeskTicketSavedViews';
import { columnKeysFromValues, valuesToFilters } from '../../utils/savedViewSerialization';
import {
  useChannelIntegrationInfo,
  clearChannelConnectedEmailCache,
  fetchConnectedEmail,
} from '../../hooks/useChannelConnectedEmail';
import { xErrorMessage, xRedirectErrorMessage } from '../../utils/xErrors';
import { openOAuthUrl } from '../../utils/oauthRedirect';
import AddChannelForm, {
  isOAuthSocialProvider,
  type SocialProvider,
} from '../../components/Chat/AddChannelForm/AddChannelForm';
import Info, { ChannelTab } from '../../components/Chat/Info/Info';
import { useVisibleChannel } from '../../hooks/useChannels';
import { API_BASE_URL } from '../../config';
import { useShareableOrigin } from '../../hooks/useShareableOrigin';
import { initDeskChannelOAuth } from '../../services/clients/integrationOAuthApi';
import Dialog from '../../components/ui/Dialog';
import { MergeTicketsDialog } from '../../components/Tickets/MergeTicketsDialog/MergeTicketsDialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { xyneAIActor } from '../../machines/xyneAIMachine';
import { useSelector } from '@xstate/react';
import { useSelectedAgent } from '../../hooks/useSelectedAgent';
import { useAskAiTicketContext } from '../../hooks/useAskAiTicketContext';
import {
  COLLAPSIBLE_FILTER_IDS,
  COLLAPSIBLE_FILTER_META,
  DeskFilterTrigger,
  type CollapsibleFilterId,
} from './DeskFilterTrigger';
import { useDeskToolbarOverflow } from './useDeskToolbarOverflow';
import { TICKET_DOCK_LIMIT, useTicketDock, type DockedTicket } from './useTicketDock';
import { DESK_TYPE_BADGE_CLASS, DeskTypeGroups, deskTypeGroupOf } from './DeskTypeGroups';
import { DeskDockStrip, TicketDock } from './TicketDock';
import { TicketDockLimitDialog } from './TicketDockLimitDialog';
import { TicketDockWindow } from './TicketDockWindow';
import StreamRouterScope from '../../components/Streams/components/StreamRouterScope/StreamRouterScope';
import { useStableNavigate } from '../../hooks/useStableRouter';
import { clearDeskContactsCache } from '../../hooks/useDeskContacts';
import { afterReturn, markWhenLeft, usePageCoverage } from '../../hooks/usePageCoverage';
import { XyneAIStar } from '../../components/icons/xyne-ai';
import {
  channelService,
  CreateChannelFormData,
  EmailDeskOpts,
} from '../../services/Chat/channelService';
import { summarizeEmailThread } from '../../services/summarizeService';
import { CallParticipantsSelectionModal } from '../../components/Call/CallParticipantsSelectionModal';
import { ScheduleCallModal } from '../../components/Call/ScheduleCallModal/ScheduleCallModal';
import { WorkspaceDeskEmailCard } from '../../components/xyne-desk/WorkspaceDeskEmailCard/WorkspaceDeskEmailCard';
import { WorkspaceTelephonyCard } from '../../components/xyne-desk/WorkspaceTelephony/WorkspaceTelephonyCard';
import { CallButton } from '../../components/xyne-desk/CallButton/CallButton';
import {
  CloudAgentDock,
  showCloudAgentOpenTicket,
} from '../../components/xyne-desk/CloudAgentDock/CloudAgentDock';
import { getSoftphone, TELEPHONY_QUERY_KEYS } from '../../services/clients/telephonyApi';
import { AddThreadToCanvasDialog } from '../../components/xyne-desk/AddThreadToCanvasDialog';
import { DeskCanvasesPanel } from '../../components/xyne-desk/DeskCanvasesPanel';

// Unified type for tickets from the supportTicketsFiltered query
type SupportTicket = QueryResultType<typeof queries.supportTicketsFilteredV4>[number];

const ChannelInfoModal = ({
  channelId,
  isOpen,
  defaultTab,
  onClose,
}: {
  channelId: string;
  isOpen: boolean;
  defaultTab: ChannelTab;
  onClose: () => void;
}): ReactElement | null => {
  const channel = useVisibleChannel(channelId);
  if (!channel) return null;
  return (
    <Dialog
      className='max-w-[760px] rounded-2xl overflow-hidden'
      open={isOpen}
      onOpenChange={open => {
        if (!open) onClose();
      }}
    >
      <Info channel={channel} defaultTab={defaultTab} onClose={onClose} />
    </Dialog>
  );
};

const ALL_CHANNELS_ID = 'all';

const composerOpenByConv = new Map<string, boolean>();

// ---------------------------------------------------------------------------
// Multi-compose types + localStorage helpers
// ---------------------------------------------------------------------------

/**
 * Represents one in-flight compose window. Each instance has a stable UUID
 * (`id`) that is used as the localStorage draft scope key, independent of
 * channelId — so two windows on the same channel keep separate drafts.
 */
interface ComposeInstance {
  /** Stable UUID. Used as composeDraftId inside EmailComposer. */
  id: string;
  channelId: string;
  minimized: boolean;
  /** Incremented to force-remount the inner EmailComposer when needed. */
  key: number;
  initialTo?: string[] | undefined;
  /** Analytics `source` for COMPOSER_OPENED: header · mailto · reopen_draft. */
  trackSource?: string | undefined;
}

/** Persisted shape — only the stable fields, no ephemeral UI state. */
interface PersistedComposeInstance {
  id: string;
  channelId: string;
  /**
   * When `true` the window was explicitly closed (X) and the draft was
   * intentionally saved. Such instances are surfaced in the Drafts list
   * rather than auto-restored as minimized windows on channel revisit.
   */
  closedAsDraft?: boolean;
  /** Unix ms timestamp of when the draft was last saved/closed. */
  savedAt?: number;
}

/** Desk types with no "new message" concept: calls aren't composed, Slack/app
 *  desks can only reply into an existing thread, and social media DMs originate
 *  from the customer side only. */
const COMPOSE_DISABLED_CHANNEL_TYPES: ReadonlySet<ChannelType | undefined> = new Set([
  ChannelType.CALL,
  ChannelType.SLACK,
  ChannelType.APP,
  ChannelType.SOCIAL_MEDIA,
  // Channels desk threads start in their own channels, not from the desk.
  ChannelType.CHANNELS,
]);

const COMPOSE_INSTANCES_KEY_PREFIX = 'xyne:composeInstances:';
const COMPOSE_DRAFT_KEY_PREFIX = 'xyne:composeDraft:';
const COMPOSE_DRAFT_META_KEY_PREFIX = 'xyne:composeDraftMeta:';
const COMPOSE_DRAFTS_MIGRATED_KEY_PREFIX = 'xyne:composeDraftsMigratedV1:';

/** Legacy localStorage compose-draft payload — read only for the one-time migration. */
interface LegacyComposeDraftPayload {
  subject?: string;
  body?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  attachments?: Array<{ attachmentId: string }>;
}

const readPersistedInstances = (userId: string): PersistedComposeInstance[] => {
  try {
    const raw = localStorage.getItem(`${COMPOSE_INSTANCES_KEY_PREFIX}${userId}`);
    if (!raw) return [];
    return JSON.parse(raw) as PersistedComposeInstance[];
  } catch {
    return [];
  }
};

/** Reads a legacy localStorage compose draft (used only for the one-time server migration). */
const readLegacyComposeDraft = (
  userId: string,
  instanceId: string,
): LegacyComposeDraftPayload | null => {
  try {
    const raw = localStorage.getItem(`${COMPOSE_DRAFT_KEY_PREFIX}${userId}:${instanceId}`);
    if (!raw) return null;
    return JSON.parse(raw) as LegacyComposeDraftPayload;
  } catch {
    return null;
  }
};

const legacyComposeDraftHasContent = (d: LegacyComposeDraftPayload | null): boolean => {
  if (!d) return false;
  const bodyText = d.body ? stripHtml(d.body) : '';
  return (
    (d.subject?.trim().length ?? 0) > 0 ||
    bodyText.trim().length > 0 ||
    (d.to?.length ?? 0) > 0 ||
    (d.cc?.length ?? 0) > 0 ||
    (d.bcc?.length ?? 0) > 0 ||
    (d.attachments?.length ?? 0) > 0
  );
};

/** Removes all browser-local artefacts for a compose instance (display cache + legacy draft + AI draft). */
const clearComposeLocalCache = (userId: string, instanceId: string, channelId: string): void => {
  try {
    localStorage.removeItem(`${COMPOSE_DRAFT_META_KEY_PREFIX}${userId}:${instanceId}`);
    localStorage.removeItem(`${COMPOSE_DRAFT_KEY_PREFIX}${userId}:${instanceId}`);
    localStorage.removeItem(`xd-ai-draft:${channelId}_compose`);
    localStorage.removeItem(`xd-ai-draft:${instanceId}_compose`);
  } catch {
    /* ignore */
  }
};

const SHOW_DESK_CUSTOM_FIELD_COLUMNS = false;

/** Display label for a server compose-draft row in the Drafts list. */
const composeDraftLabel = (d: ComposeDraftRecord): string => {
  const subject = d.subject?.trim();
  if (subject) return subject;
  const to = Array.isArray(d.toRecipients) ? d.toRecipients : [];
  if (to.length > 0 && to[0]) return `To: ${to[0]}`;
  const snippet = d.draftContent
    ? stripHtml(d.draftContent).replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  return snippet || 'No subject';
};
type Email = NonNullable<QueryResultType<typeof queries.getEmailsForConversations>>[number];

/**
 * Image thumbnail: authenticated blob fetch via `createPreviewUrl` (same path
 * MessageAttachment uses for chat images), rendered as an object URL.
 */
const EmailImageThumbnail = ({
  attachmentId,
  filename,
}: {
  attachmentId: string;
  filename: string;
}): ReactElement => {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let revoked = false;
    let objectUrl: string | null = null;
    void (async (): Promise<void> => {
      try {
        const blob = await createPreviewUrl(attachmentId);
        if (revoked) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      } catch {
        /* fall through — loading placeholder stays */
      }
    })();
    return (): void => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachmentId]);

  if (!url) {
    return (
      <div className='h-28 w-28 flex items-center justify-center animate-pulse bg-muted'>
        <Paperclip size={20} className='text-muted-foreground' />
      </div>
    );
  }
  return <img src={url} alt={filename} className='h-28 w-28 object-cover' />;
};

/**
 * Renders attachment previews for a single email. Only mounted by the parent
 * when `email.hasAttachment` is true, so emails without files skip the
 * attachments round-trip entirely (Zero caches subsequent mounts).
 *
 * Image clicks open the shared `attachmentViewerActor` — same gallery/viewer
 * the chat MessageAttachment uses (zoom, pan, next/prev). Non-image clicks
 * download the file via the standard `downloadFile` helper.
 */
/** Coarse attachment dimensions for the open / download clicks — never the filename. */
const attachmentTrackMetadata = (
  att: { mimetype?: string | null; size?: number | null },
  ctx: { ticketId: string | null; emailIndex: number; emailCount: number } | undefined,
): string => {
  const mime = typeof att.mimetype === 'string' ? att.mimetype : '';
  const mimeGroup = mime.startsWith('image/')
    ? 'image'
    : mime === 'application/pdf'
      ? 'pdf'
      : /word|excel|powerpoint|officedocument|text\/|csv/i.test(mime)
        ? 'doc'
        : 'other';
  const size = att.size ?? 0;
  const sizeBucket =
    size <= 100_000
      ? '<100KB'
      : size <= 1_000_000
        ? '100KB-1MB'
        : size <= 10_000_000
          ? '1-10MB'
          : '10MB+';
  return JSON.stringify({ ...ctx, mimeGroup, sizeBucket });
};

const EmailAttachmentsRow = ({
  attachments: rows,
  conversationId,
  channelId,
  body,
  trackContext,
}: {
  attachments: NonNullable<Email['attachments']>;
  conversationId?: string;
  channelId?: string;
  body?: string;
  trackContext?: { ticketId: string | null; emailIndex: number; emailCount: number };
}): ReactElement | null => {
  const inlineCids = new Set<string>();
  const inlineAttachmentIds = new Set<string>();
  if (body) {
    const cidRe = /cid:([^\s"'>]+)/gi;
    let m: RegExpExecArray | null;
    while ((m = cidRe.exec(body)) !== null) {
      if (m[1]) inlineCids.add(m[1].trim());
    }
    const dataAttRe = /data-att-id="([^"]+)"/gi;
    while ((m = dataAttRe.exec(body)) !== null) {
      if (m[1]) inlineAttachmentIds.add(m[1].trim());
    }
  }
  const visibleRows = rows.filter(r => {
    const meta = r.metadata as { contentId?: string } | null | undefined;
    if (meta?.contentId && inlineCids.has(meta.contentId)) return false;
    if (inlineAttachmentIds.has(r.id)) return false;
    return true;
  });

  if (!visibleRows || visibleRows.length === 0) return null;

  const images: AttachmentRef[] = visibleRows
    .filter(r => typeof r.mimetype === 'string' && r.mimetype.startsWith('image/'))
    .map(r => ({
      attachmentId: r.id,
      fileName: r.originalFilename,
      fileUrl: `/attachments/${r.id}/download`,
      mimeType: r.mimetype,
      fileSize: r.size ?? 0,
      ...(conversationId && { conversationId }),
      ...(channelId && { channelId }),
    }));

  const openImageGallery = (attachmentId: string): void => {
    const startIndex = images.findIndex(i => i.attachmentId === attachmentId);
    attachmentViewerActor.send({
      type: 'OPEN',
      attachments: images,
      ...(startIndex >= 0 && { startIndex }),
    });
  };

  return (
    <div className='mt-3 flex flex-wrap gap-2'>
      {visibleRows.map(att => {
        const isImage = typeof att.mimetype === 'string' && att.mimetype.startsWith('image/');
        const sizeLabel = att.size ? formatFileSize(att.size) : '';

        if (isImage) {
          return (
            <button
              key={att.id}
              type='button'
              onClick={() => openImageGallery(att.id)}
              title={att.originalFilename}
              data-track-category='Support'
              data-track-name='OpenEmailAttachmentImage'
              data-track-metadata={attachmentTrackMetadata(att, trackContext)}
              className='group relative block rounded-lg overflow-hidden border border-border bg-muted hover:border-foreground/40 transition-colors'
            >
              <EmailImageThumbnail attachmentId={att.id} filename={att.originalFilename} />
              <div className='absolute inset-x-0 bottom-0 bg-linear-to-t from-black/70 via-black/30 to-transparent px-2 py-1 text-[10px] text-white opacity-0 group-hover:opacity-100 transition-opacity truncate text-left'>
                {att.originalFilename}
              </div>
            </button>
          );
        }

        return (
          <button
            key={att.id}
            type='button'
            onClick={() => {
              const toastId = toast.loading(`Downloading ${att.originalFilename}…`);
              downloadFile(att.id, att.originalFilename)
                .then(() => toast.success(`Downloaded ${att.originalFilename}`, { id: toastId }))
                .catch(() =>
                  toast.error(`Failed to download ${att.originalFilename}`, { id: toastId }),
                );
            }}
            title={att.originalFilename}
            data-track-category='Support'
            data-track-name='DownloadEmailAttachment'
            data-track-metadata={attachmentTrackMetadata(att, trackContext)}
            className='flex items-center gap-2 px-3 py-2 bg-muted hover:bg-border rounded-lg text-xs text-foreground transition-colors min-w-0 max-w-[260px]'
          >
            <Paperclip size={14} className='text-muted-foreground shrink-0' />
            <span className='flex flex-col min-w-0 text-left'>
              <span className='truncate font-medium'>{att.originalFilename}</span>
              {sizeLabel && <span className='text-[10px] text-muted-foreground'>{sizeLabel}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
};

interface DemergeEmailResponse {
  success: boolean;
  newTicket: {
    ticketId: string;
    xyneId: string;
    conversationId: string;
  };
}

type ViewMode = 'kanban' | 'list' | 'table' | 'calendar';

const SupportScreen = (): ReactElement => {
  const {
    workspaceId,
    channelId: channelIdParam,
    ticketId: routeTicketId,
    canvasId: routeCanvasId,
  } = useParams<{
    workspaceId?: string;
    channelId?: string;
    ticketId?: string;
    canvasId?: string;
  }>();
  // `canvases` in the :ticketId slot is the canvases view, not a ticket.
  const showCanvases = routeTicketId === 'canvases';
  const ticketId = showCanvases ? undefined : routeTicketId;
  const supportBase = workspaceId ? `/${workspaceId}/support` : '/support';
  const navigate = useNavigate();
  // Gate the Tickets shortcut the same way the main rail gates '/projects'.
  const canAccessProjects = useCanReadTicket();
  const canSendDeskEmail = useCanSendDeskEmail();
  const [searchParams, setSearchParams] = useSearchParams();
  const { userID } = useAuthContextValues();
  const isGuest = useAuth().user?.role === WorkspaceRole.GUEST;
  const { isMobile } = usePlatform();
  const zero = useZero();
  const queryClient = useQueryClient();
  // Channel selection is sourced strictly from the URL path (/support/:channelId).
  // A bare /support visit renders the empty state prompting the user to pick one.
  const selectedChannelId = channelIdParam ?? null;

  const [resolvedChannelBoard, setResolvedChannelBoard] = useState<{
    channelId: string;
    boardId: string;
  } | null>(null);
  const channelBoardId =
    resolvedChannelBoard?.channelId === selectedChannelId ? resolvedChannelBoard.boardId : null;
  const handleChannelBoardIdResolved = useCallback(
    (boardId: string): void => {
      if (selectedChannelId) {
        setResolvedChannelBoard({ channelId: selectedChannelId, boardId });
      }
    },
    [selectedChannelId],
  );
  const [kanbanTickets, setKanbanTickets] = useState<Ticket[]>([]);
  useEffect(() => {
    setKanbanTickets([]);
  }, [selectedChannelId]);
  // Which desk + folder + view the last onTicketsLoaded belonged to. The view
  // components call it whenever their rows change (including the empty result
  // of an empty inbox), so SUPPORT_LIST_VIEWED keys on "loaded for the current
  // key" rather than on a non-zero count.
  const listKeyRef = useRef<string | null>(null);
  const [loadedListKey, setLoadedListKey] = useState<string | null>(null);
  const handleTicketsLoaded = useCallback((tickets: Ticket[]): void => {
    setKanbanTickets(tickets);
    setLoadedListKey(listKeyRef.current);
  }, []);
  const listLocation = useLocation();
  const listNavigationType = useNavigationType();

  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const saved = localStorage.getItem('support-view-mode');
    return (saved as ViewMode) || 'list';
  });

  const setSelectedChannelId = useCallback(
    (next: string | null): void => {
      // Preserve non-routing query params but drop filter params and modal-open flags —
      // filters are persisted per channel (restored from sessionStorage), and modals like
      // ?metrics=open / ?settings=open should not carry over to a different channel.
      const params = new URLSearchParams(searchParams);
      clearTicketFilterParams(params);
      params.delete('metrics');
      params.delete('topics');
      params.delete('settings');
      const qs = params.toString();
      const path = next ? `${supportBase}/${next}` : supportBase;
      void navigate(qs ? `${path}?${qs}` : path, { replace: true });
    },
    [navigate, searchParams, supportBase],
  );
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => {
    const saved = localStorage.getItem('support-sidebar-open');
    return saved ? saved === 'true' : true;
  });
  const [filtersState, sendFilters] = useMachine(ticketFiltersMachine);
  const filters = filtersState.context.filters;

  const setFilters = useCallback(
    (nextFilters: TicketFilters): void => {
      sendFilters({ type: 'SET_FILTERS', filters: nextFilters });
    },
    [sendFilters],
  );

  useEffect(() => {
    sendFilters({
      type: 'INIT',
      channelId: selectedChannelId ?? undefined,
      viewMode: 'support',
      enabled: !!selectedChannelId,
      searchParams,
      setSearchParams,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendFilters, selectedChannelId]);

  // Sync URL changes to the machine (browser back/forward)
  useEffect(() => {
    if (filtersState.value === 'initialized') {
      sendFilters({ type: 'URL_CHANGED', searchParams });
    }
  }, [searchParams, sendFilters, filtersState.value]);

  const [expandedDeskIds, setExpandedDeskIds] = useState<Set<string>>(new Set());
  const [selectedLabel, setSelectedLabel] = useState<{ id: string; name: string } | null>(null);
  // Active mailbox folder for the base ticket list (Inbox by default). Inbox / All Mail /
  // Starred / Spam filter the same rich list, rather than opening a separate view.
  const [selectedFolder, setSelectedFolder] = useState<{
    key: MailboxFolder;
    label: string;
  }>({ key: 'inbox', label: 'Inbox' });

  const preferenceChannelId =
    selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID ? selectedChannelId : null;
  const [channelPreferenceList, channelPreferenceDetails] = useCachedQuery(
    queries.getEmailChannelPreference({ channelId: preferenceChannelId || '' }),
    { enabled: !!preferenceChannelId },
  );
  const channelPreference = channelPreferenceList?.[0];
  const deskBoardId = channelPreference?.boardId || channelBoardId;
  const [channelBoardDetail, channelBoardDetailDetails] = useCachedQuery(
    queries.boardDetailById({ boardId: deskBoardId || '' }),
    { enabled: !!deskBoardId },
  );
  const deskDynamicFields = useMemo<ResolvedDisplayFormField[]>(() => {
    const fieldsMap = new Map<string, ResolvedDisplayFormField>();
    (channelBoardDetail?.formContextMappings ?? []).forEach(mapping => {
      const mappingWithFields = mapping as unknown as {
        formId?: string;
        formFields?: FormFields[];
      };
      const fields = mappingWithFields.formId
        ? resolveDisplayFormFields(mappingWithFields.formId, mappingWithFields.formFields ?? [])
        : [];
      fields.forEach(field => {
        if (!fieldsMap.has(field.id)) fieldsMap.set(field.id, field);
      });
    });
    return Array.from(fieldsMap.values());
  }, [channelBoardDetail]);

  const dynamicFieldTypesById = useMemo(
    () => new Map(deskDynamicFields.map(field => [field.id, field.fieldType])),
    [deskDynamicFields],
  );
  const dynamicFieldEntries = useMemo(
    () => buildDynamicFieldFilterEntries(filters.dynamicFields, dynamicFieldTypesById),
    [filters.dynamicFields, dynamicFieldTypesById],
  );

  const {
    selectedColumnKeys,
    toggleColumn,
    setColumns: setTableColumns,
  } = useDeskTableColumns(selectedChannelId);
  const {
    selectedColumnKeys: listColumnKeys,
    toggleColumn: toggleListColumn,
    setColumns: setListColumns,
  } = useDeskListColumns(selectedChannelId);
  const validListColumnKeys = useMemo(
    () =>
      new Set([
        ...DESK_LIST_TOGGLEABLE_COLUMNS.map(c => c.key),
        ...deskDynamicFields.map(field => dynamicColumnKey(field.id)),
      ]),
    [deskDynamicFields],
  );
  const tableVisibleColumns = useMemo(
    () => new Set([...selectedColumnKeys].filter(key => !key.startsWith('df:'))),
    [selectedColumnKeys],
  );

  // Snapshot of the active mode's columns. Intersection logic on apply handles
  // cross-mode restoration by filtering to keys valid for the target mode.
  const currentColumnSnapshot = useMemo((): ReadonlySet<string> => {
    return viewMode === 'list' ? listColumnKeys : selectedColumnKeys;
  }, [viewMode, listColumnKeys, selectedColumnKeys]);

  const applyViewColumns = useCallback(
    (columns: Set<string> | null): void => {
      if (!columns) return;
      const validTableKeys = new Set(DESK_TABLE_BUILTIN_COLUMNS.map(c => c.key as string));
      const tableKeys = new Set(
        [...columns].filter(k => validTableKeys.has(k) || k.startsWith('df:')),
      );
      if (tableKeys.size > 0) setTableColumns(tableKeys);
      const validListKeys = new Set(DESK_LIST_TOGGLEABLE_COLUMNS.map(c => c.key));
      const listKeys = new Set(
        [...columns].filter(k => validListKeys.has(k) || k.startsWith('df:')),
      );
      if (listKeys.size > 0) setListColumns(listKeys);
    },
    [setTableColumns, setListColumns],
  );

  // Persists list-view pagination across ticket-detail navigation (TicketListView unmounts
  // when ticketId is set, so its local state is lost). Keyed to channel+filter+folder so
  // a filter change while on the detail view doesn't restore a stale page.
  const listPaginationCacheRef = useRef<{
    key: string;
    pageIndex: number;
    pageCursors: Array<PageCursor | null>;
    fetchLimit: number;
  } | null>(null);

  const tableDynamicFieldColumns = useMemo(
    () => deskDynamicFields.filter(field => selectedColumnKeys.has(dynamicColumnKey(field.id))),
    [deskDynamicFields, selectedColumnKeys],
  );
  const listDynamicFieldColumns = useMemo(
    () => deskDynamicFields.filter(field => listColumnKeys.has(dynamicColumnKey(field.id))),
    [deskDynamicFields, listColumnKeys],
  );
  const { columnOrder: listColumnOrder, moveColumn: moveListColumn } =
    useDeskListColumnOrder(selectedChannelId);
  const deskDynamicFieldByKey = useMemo(
    () => new Map(deskDynamicFields.map(field => [dynamicColumnKey(field.id), field])),
    [deskDynamicFields],
  );
  const listMenuColumns = useMemo(
    () =>
      orderTicketListColumns(
        [
          ...TICKET_LIST_COLUMNS,
          ...Array.from(deskDynamicFieldByKey, ([key, field]) =>
            dynamicFieldListColumn(key, field.fieldName),
          ),
        ],
        listColumnOrder,
      ),
    [deskDynamicFieldByKey, listColumnOrder],
  );

  const [tagFilterConversationIds, setTagFilterConversationIds] = useState<string[] | null>(null);

  useEffect(() => {
    if (
      !selectedChannelId ||
      selectedChannelId === ALL_CHANNELS_ID ||
      !filters.generatedTags ||
      filters.generatedTags.length === 0
    ) {
      setTagFilterConversationIds(null);
      return;
    }
    setTagFilterConversationIds([]); // [] during loading → shows 0 while waiting, not all tickets
    let cancelled = false;
    tagsConfigApi
      .filterConversationsByTags(selectedChannelId, filters.generatedTags)
      .then(ids => {
        if (!cancelled) setTagFilterConversationIds(ids);
      })
      .catch(() => {
        if (!cancelled) setTagFilterConversationIds([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedChannelId, filters.generatedTags]);

  // Build the filter args once — reused by both the kanban query and the list view.
  // "My Tickets" toggle is the assignee fallback when the explicit assignee filter is empty.
  const ticketFilter = useMemo(
    () => ({
      assignedTo:
        filters.assignee && filters.assignee.length > 0
          ? filters.assignee
          : filters.assigned
            ? [userID]
            : undefined,
      createdBy: filters.createdBy && filters.createdBy.length > 0 ? filters.createdBy : undefined,
      priority: filters.priority && filters.priority.length > 0 ? filters.priority : undefined,
      stageName: filters.stages && filters.stages.length > 0 ? filters.stages : undefined,
      aiCategory:
        filters.aiCategory && filters.aiCategory.length > 0 ? filters.aiCategory : undefined,
      conversationIdWhitelist:
        filters.generatedTags && filters.generatedTags.length > 0
          ? (tagFilterConversationIds ?? [])
          : undefined,
      hasAiDraft: filters.hasAiDraft === true ? true : undefined,
      hasSubTickets: filters.hasSubTickets === true ? true : undefined,
      userGroups:
        filters.userGroups && filters.userGroups.length > 0 ? filters.userGroups : undefined,
      lastEmailAtStart: filters.lastEmailAtStart,
      lastEmailAtEnd: filters.lastEmailAtEnd,
      createdAtStart: filters.createdDateStart,
      createdAtEnd: filters.createdDateEnd,
      dynamicFieldFilters: toDynamicFieldQueryFilters(dynamicFieldEntries),
      // Sidebar label view (selectedLabel) takes precedence over the More-Filters label pick.
      conversationLabelId: selectedLabel?.id ?? filters.conversationLabelId,
    }),
    [filters, userID, dynamicFieldEntries, tagFilterConversationIds, selectedLabel?.id],
  );

  // Stable key that identifies the current list-view data context. When this changes
  // while the user is on a ticket detail page, the stored page is stale and must not
  // be restored.
  const listFilterKey = useMemo(
    () =>
      JSON.stringify({
        c: selectedChannelId,
        f: ticketFilter,
        m: selectedFolder?.key ?? null,
      }),
    [selectedChannelId, ticketFilter, selectedFolder],
  );

  const cachedListPagination =
    listPaginationCacheRef.current?.key === listFilterKey ? listPaginationCacheRef.current : null;

  const handleListPaginationChange = useCallback(
    (
      pageIndex: number,
      pageCursors: ReadonlyArray<PageCursor | null>,
      fetchLimit: number,
    ): void => {
      listPaginationCacheRef.current = {
        key: listFilterKey,
        pageIndex,
        pageCursors: [...pageCursors],
        fetchLimit,
      };
    },
    [listFilterKey],
  );

  // Mode-B label counts drop the label scoping from the shared filter surface.
  const labelUnreadFilters = useMemo<LabelUnreadFilters>(() => {
    const {
      conversationIdWhitelist,
      conversationLabelId: _conversationLabelId,
      ...restTicketFilter
    } = ticketFilter;
    return {
      ...restTicketFilter,
      ...(conversationIdWhitelist !== undefined
        ? { conversationIds: conversationIdWhitelist }
        : {}),
    };
  }, [ticketFilter]);

  const availablePriorities = useMemo(() => Object.values(TicketPriority), []);

  const [assigneeOpen, setAssigneeOpen] = useState(false);
  const [priorityOpen, setPriorityOpen] = useState(false);
  const [stagesOpen, setStagesOpen] = useState(false);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [autoLabelWizardOpen, setAutoLabelWizardOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const menuItemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  // Radix replays outside-dismissal on `click` with the original pointerdown target, which is
  // already detached when a submenu button unmounts itself (AI Tags category drill-down), so the
  // `closest('[data-filter-submenu]')` guard below misses it. Remember the exact node the
  // pointerdown started on — matching on identity means a pointerdown that never leads to a
  // dismissal (touch scroll, Escape) can't latch and swallow a later, genuine outside click.
  const submenuPointerDownTargetRef = useRef<EventTarget | null>(null);

  useEffect(() => {
    if (!moreFiltersOpen) {
      setActiveSubmenu(null);
    }
  }, [moreFiltersOpen]);

  const [filterOptionsEnabled, setFilterOptionsEnabled] = useState(false);
  useEffect(() => {
    if (moreFiltersOpen) {
      setFilterOptionsEnabled(true);
    }
  }, [moreFiltersOpen]);

  const [classificationMappings] = useCachedQuery(
    queries.getClassificationMappings({ channelId: selectedChannelId ?? '' }),
    {
      enabled: filterOptionsEnabled && !!selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID,
    },
  );
  // Categories the AI actually assigned to tickets. The AI emits free-form values, so the
  // configured mappings only cover the subset that has an assignment rule — without this the
  // filter hides every unmapped category that is visibly labelled on the list.
  const [ticketAiCategories, setTicketAiCategories] = useState<string[]>([]);
  const aiCategoriesChannelId =
    filterOptionsEnabled && selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID
      ? selectedChannelId
      : null;

  useEffect(() => {
    if (!aiCategoriesChannelId) {
      setTicketAiCategories([]);
      return;
    }
    let cancelled = false;
    classificationApi
      .getAiCategories(aiCategoriesChannelId)
      .then(categories => {
        if (!cancelled) setTicketAiCategories(categories);
      })
      .catch(() => {
        if (!cancelled) setTicketAiCategories([]);
      });
    return () => {
      cancelled = true;
    };
  }, [aiCategoriesChannelId]);

  const availableAiCategories = useMemo(() => {
    const merged = [
      ...new Set([
        ...(classificationMappings ?? [])
          .map(m => m.category)
          .filter((c): c is string => Boolean(c)),
        ...ticketAiCategories,
      ]),
    ];
    if (merged.length === 0) return [];
    if (!merged.includes('Other')) {
      merged.push('Other');
    }
    return merged;
  }, [classificationMappings, ticketAiCategories]);

  const availableStages = useMemo(
    () =>
      channelBoardDetail?.stages.map(s => ({
        name: s.name,
        status: s.defaultTicketStatusV2,
      })) ?? [],
    [channelBoardDetail?.stages],
  );

  const hasAssigneeFilter = !!(filters.assignee && filters.assignee.length > 0);
  const hasPriorityFilter = !!(filters.priority && filters.priority.length > 0);
  const hasStagesFilter = !!(filters.stages && filters.stages.length > 0);
  const moreFiltersActiveCount =
    (filters.assigned ? 1 : 0) +
    (filters.hasAiDraft === true ? 1 : 0) +
    (filters.hasSubTickets === true ? 1 : 0) +
    (filters.aiCategory && filters.aiCategory.length > 0 ? 1 : 0) +
    (filters.generatedTags && filters.generatedTags.length > 0 ? 1 : 0) +
    (filters.userGroups && filters.userGroups.length > 0 ? 1 : 0) +
    (filters.createdBy && filters.createdBy.length > 0 ? 1 : 0) +
    (filters.lastEmailAtStart !== undefined || filters.lastEmailAtEnd !== undefined ? 1 : 0) +
    (filters.createdDateStart !== undefined || filters.createdDateEnd !== undefined ? 1 : 0) +
    (filters.dynamicFields ? Object.keys(filters.dynamicFields).length : 0) +
    (!selectedLabel && filters.conversationLabelId ? 1 : 0);
  const hasMoreFiltersActive = moreFiltersActiveCount > 0;
  const hasAnyFilterActive =
    hasAssigneeFilter || hasPriorityFilter || hasStagesFilter || hasMoreFiltersActive;
  const activeFilterCount =
    (hasAssigneeFilter ? 1 : 0) +
    (hasPriorityFilter ? 1 : 0) +
    (hasStagesFilter ? 1 : 0) +
    moreFiltersActiveCount;
  // Desk dimensions shared by the inbox click metadata below.
  const inboxDeskType = channelPreference?.deskType ?? null;
  const deskClickMetadata = useMemo(
    () => ({ deskType: inboxDeskType, channelId: selectedChannelId, activeFilterCount }),
    [inboxDeskType, selectedChannelId, activeFilterCount],
  );

  // Desk ticket saved views
  const ticketViewsChannelId =
    selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID ? selectedChannelId : '';
  const activeTicketViewId = filtersState.context.activeViewId;
  const setActiveTicketViewId = useCallback(
    (id: string | null) => {
      sendFilters({ type: 'SET_ACTIVE_VIEW_ID', activeViewId: id });
    },
    [sendFilters],
  );
  const {
    savedViews: deskSavedViews,
    savedViewsLoaded,
    saveView: saveDeskView,
    updateView: updateDeskView,
    deleteView: deleteDeskView,
    applySavedView: applyDeskSavedView,
  } = useDeskTicketSavedViews(ticketViewsChannelId, setFilters, applyViewColumns);

  // Self-heal: clear a stale activeViewId that no longer exists in the list.
  // Guard on savedViewsLoaded so we don't clear before the query returns data.
  useEffect(() => {
    if (
      savedViewsLoaded &&
      activeTicketViewId &&
      !deskSavedViews.find(v => v.id === activeTicketViewId)
    ) {
      setActiveTicketViewId(null);
    }
  }, [savedViewsLoaded, activeTicketViewId, deskSavedViews, setActiveTicketViewId]);

  const handleSaveDeskView = async (
    name: string,
    visibility: SavedConfigVisibility,
  ): Promise<string | undefined> => {
    return saveDeskView(name, filters, visibility, currentColumnSnapshot);
  };

  const handleUpdateDeskView = async (viewId: string): Promise<void> => {
    await updateDeskView(viewId, filters, currentColumnSnapshot);
  };

  const isDeskViewDirty = useMemo(() => {
    if (!activeTicketViewId) return false;
    const activeView = deskSavedViews.find(v => v.id === activeTicketViewId);
    if (!activeView?.values) return false;
    const viewFilters = valuesToFilters(activeView.values);
    const sortDeep = (v: unknown): unknown => {
      if (Array.isArray(v)) {
        const mapped = v.map(sortDeep);
        if (mapped.every(item => typeof item !== 'object' || item === null)) {
          return [...mapped].sort();
        }
        return mapped;
      }
      if (v !== null && typeof v === 'object') {
        const rec = v as Record<string, unknown>;
        return Object.fromEntries(
          Object.keys(rec)
            .sort()
            .map(k => [k, sortDeep(rec[k])]),
        );
      }
      return v;
    };
    if (JSON.stringify(sortDeep(filters)) !== JSON.stringify(sortDeep(viewFilters))) return true;
    // Also dirty when column selections differ from what was saved
    // Only check column dirty state when the view actually saved column data; legacy views have no opinion.
    const savedColumnKeys = columnKeysFromValues(activeView.values);
    if (!savedColumnKeys) return false;
    const modeColumnKeys = viewMode === 'list' ? listColumnKeys : selectedColumnKeys;
    const validKeys =
      viewMode === 'list'
        ? validListColumnKeys
        : new Set(DESK_TABLE_BUILTIN_COLUMNS.map(c => c.key as string));
    const savedForMode = new Set([...savedColumnKeys].filter(k => validKeys.has(k)));
    const currentForMode = new Set([...modeColumnKeys].filter(k => validKeys.has(k)));
    return [...savedForMode].sort().join(',') !== [...currentForMode].sort().join(',');
  }, [
    activeTicketViewId,
    deskSavedViews,
    filters,
    viewMode,
    listColumnKeys,
    selectedColumnKeys,
    validListColumnKeys,
  ]);

  const {
    rowRef: filterRowRef,
    filterTwinRef,
    staticLeftRef: filterStaticLeftRef,
    actionsRestRef,
    columnsWideTwinRef,
    columnsNarrowTwinRef,
    isColumnsLabelled,
    collapsedFilterIds,
    hasCollapsedFilters,
    isFilterVisibleOnBar,
  } = useDeskToolbarOverflow({ showColumnsPicker: viewMode === 'table' || viewMode === 'list' });

  // Shown on the "Filters" trigger once anything is folded, so an active-but-hidden filter
  // still announces itself instead of silently disappearing.
  const collapsedActiveFilterCount = useMemo(() => {
    const activeById: Record<CollapsibleFilterId, boolean> = {
      assignee: hasAssigneeFilter,
      priority: hasPriorityFilter,
      stages: hasStagesFilter,
    };
    const foldedActive = collapsedFilterIds.filter(id => activeById[id]).length;
    return foldedActive + moreFiltersActiveCount;
  }, [
    collapsedFilterIds,
    hasAssigneeFilter,
    hasPriorityFilter,
    hasStagesFilter,
    moreFiltersActiveCount,
  ]);

  const handleFilterChange = useCallback(
    (key: keyof TicketFilters, value: unknown): void => {
      const newFilters = { ...filters, [key]: value };
      // Remove undefined/empty values
      Object.keys(newFilters).forEach((filterKey: string) => {
        const k = filterKey as keyof TicketFilters;
        const filterValue = newFilters[k];
        if (
          filterValue === undefined ||
          filterValue === null ||
          (Array.isArray(filterValue) && filterValue.length === 0)
        ) {
          delete newFilters[k];
        }
      });
      setFilters(newFilters);
    },
    [filters, setFilters],
  );

  const handleDateRangeChange = useCallback(
    (range: DateRangeValue): void => {
      const newFilters = {
        ...filters,
        lastEmailAtStart: range.startDate.getTime(),
        lastEmailAtEnd: range.endDate.getTime(),
      };
      Object.keys(newFilters).forEach((filterKey: string) => {
        const k = filterKey as keyof TicketFilters;
        const filterValue = newFilters[k];
        if (
          filterValue === undefined ||
          filterValue === null ||
          (Array.isArray(filterValue) && filterValue.length === 0)
        ) {
          delete newFilters[k];
        }
      });
      setFilters(newFilters);
    },
    [filters, setFilters],
  );

  const handleCreatedDateRangeChange = useCallback(
    (range: DateRangeValue): void => {
      const newFilters = {
        ...filters,
        createdDateStart: range.startDate.getTime(),
        createdDateEnd: range.endDate.getTime(),
      };
      Object.keys(newFilters).forEach((filterKey: string) => {
        const k = filterKey as keyof TicketFilters;
        const filterValue = newFilters[k];
        if (
          filterValue === undefined ||
          filterValue === null ||
          (Array.isArray(filterValue) && filterValue.length === 0)
        ) {
          delete newFilters[k];
        }
      });
      setFilters(newFilters);
    },
    [filters, setFilters],
  );

  const handleMenuItemClick = useCallback((category: string): void => {
    setActiveSubmenu(prev => (prev === category ? null : category));
  }, []);

  const handleDynamicFieldChange = useCallback(
    (fieldId: string, value: string[] | { start?: number; end?: number }): void => {
      const newFilters = { ...filters };
      const dynamicFields = { ...newFilters.dynamicFields };
      const isEmpty = Array.isArray(value) ? value.length === 0 : !value.start && !value.end;
      if (isEmpty) {
        delete dynamicFields[fieldId];
      } else {
        dynamicFields[fieldId] = value;
      }
      if (Object.keys(dynamicFields).length === 0) {
        delete newFilters.dynamicFields;
      } else {
        newFilters.dynamicFields = dynamicFields;
      }
      setFilters(newFilters);
    },
    [filters, setFilters],
  );

  // Assignee, Priority and Stages/Status are top-level popover buttons while the row has
  // room for them, and fold in here (highest-priority first) once it doesn't — see
  // `collapsedFilterIds`. The rest of the filters always live in this menu. The "Label"
  // filter is hidden while a sidebar label view is active (`selectedLabel`): the whole list
  // is already scoped to that label, so a second label picker is redundant.
  const filterMenuItems = useMemo(() => {
    const items = [
      ...collapsedFilterIds.map(id => ({
        id: id as string,
        label: COLLAPSIBLE_FILTER_META[id].label,
        icon: COLLAPSIBLE_FILTER_META[id].icon,
      })),
      { id: 'aiCategory', label: 'AI Category', icon: Sparkles },
      { id: 'generatedTags', label: 'AI Tags', icon: TagIcon },
      { id: 'userGroups', label: 'User Groups', icon: Users },
      { id: 'createdBy', label: 'Created by', icon: User },
      { id: 'date', label: 'Last updated', icon: CalendarDays },
      { id: 'createdDate', label: 'Created at', icon: CalendarDays },
      ...deskDynamicFields.map(field => ({
        id: `dynamic-${field.id}`,
        label: field.fieldName,
        icon: getIconForFieldType(field.fieldType),
        dynamicFieldId: field.id,
      })),
    ];
    if (!selectedLabel) {
      items.push({ id: 'conversationLabel', label: 'Label', icon: TagIcon });
    }
    return items;
  }, [collapsedFilterIds, deskDynamicFields, selectedLabel]);

  const renderSubmenu = useCallback((): ReactElement | null => {
    if (!activeSubmenu) return null;
    if (activeSubmenu.startsWith('dynamic-')) {
      const field = deskDynamicFields.find(f => `dynamic-${f.id}` === activeSubmenu);
      if (!field) return null;
      return (
        <DynamicFieldSubmenu
          fieldId={field.id}
          fieldName={field.fieldName}
          fieldType={field.fieldType}
          fieldEnum={parseFieldOptionValues(field.fieldEnum)}
          selectedValue={filters.dynamicFields?.[field.id]}
          onChange={value => handleDynamicFieldChange(field.id, value)}
          onClose={() => setActiveSubmenu(null)}
        />
      );
    }
    switch (activeSubmenu) {
      case 'assignee':
        return (
          <UserSubmenu
            key='assignee-submenu'
            selectedUsers={filters.assignee || []}
            onChange={(users: string[]) => handleFilterChange('assignee', users)}
            label='Assignee'
            includeUnassigned
          />
        );
      case 'priority':
        return (
          <PrioritySubmenu
            selectedPriorities={filters.priority || []}
            onChange={(priorities: TicketPriority[]) => handleFilterChange('priority', priorities)}
            availablePriorities={availablePriorities}
          />
        );
      case 'stages':
        return (
          <StagesSubmenu
            selectedStages={filters.stages || []}
            onChange={(stages: string[]) => handleFilterChange('stages', stages)}
            availableStages={availableStages}
            isLoading={!!deskBoardId && channelBoardDetailDetails.type !== 'complete'}
          />
        );
      case 'aiCategory':
        return (
          <AICategorySubmenu
            selectedCategories={filters.aiCategory || []}
            onChange={(categories: string[]) => handleFilterChange('aiCategory', categories)}
            availableCategories={availableAiCategories}
          />
        );
      case 'generatedTags':
        return (
          <GeneratedTagsSubmenu
            selectedTags={filters.generatedTags || []}
            onChange={(tags: string[]) => handleFilterChange('generatedTags', tags)}
            channelId={selectedChannelId !== ALL_CHANNELS_ID ? selectedChannelId : null}
          />
        );
      case 'userGroups':
        return (
          <UserGroupSubmenu
            selectedGroups={filters.userGroups || []}
            onChange={(groups: string[]) => handleFilterChange('userGroups', groups)}
            onClose={() => setActiveSubmenu(null)}
          />
        );
      case 'createdBy':
        return (
          <UserSubmenu
            key='created-by-submenu'
            selectedUsers={filters.createdBy || []}
            onChange={(users: string[]) => handleFilterChange('createdBy', users)}
            label='Created by'
            channelId={selectedChannelId ?? undefined}
          />
        );
      case 'date': {
        const currentRange: DateRangeValue | null =
          filters.lastEmailAtStart !== undefined && filters.lastEmailAtEnd !== undefined
            ? {
                startDate: new Date(filters.lastEmailAtStart),
                endDate: new Date(filters.lastEmailAtEnd),
              }
            : null;
        return (
          <div className='w-[252px] bg-background border border-border rounded-lg shadow-lg overflow-hidden'>
            <div className='p-1 border-b border-border'>
              {PRESETS.map(preset => {
                const v = preset.getValue();
                const isActive =
                  filters.lastEmailAtStart !== undefined &&
                  filters.lastEmailAtEnd !== undefined &&
                  Math.abs(filters.lastEmailAtStart - v.startDate.getTime()) < 1000 &&
                  Math.abs(filters.lastEmailAtEnd - v.endDate.getTime()) < 1000;
                return (
                  <button
                    aria-current={isActive ? 'true' : undefined}
                    key={preset.label}
                    type='button'
                    data-track-category='Support'
                    data-track-name='SelectDatePreset'
                    data-track-metadata={JSON.stringify({
                      ...deskClickMetadata,
                      filterKey: 'lastEmailAt',
                      preset: preset.label,
                    })}
                    onClick={() => {
                      handleDateRangeChange(v);
                    }}
                    className={cn(
                      'flex w-full items-center rounded-sm px-2 py-1.5 text-sm select-none',
                      isActive
                        ? 'bg-accent text-foreground font-medium'
                        : 'hover:bg-accent hover:text-accent-foreground',
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <CalendarView
              key='last-email-calendar'
              range={currentRange}
              onSelect={(range: DateRangeValue) => {
                handleDateRangeChange(range);
              }}
            />
          </div>
        );
      }
      case 'createdDate': {
        const currentCreatedRange: DateRangeValue | null =
          filters.createdDateStart !== undefined && filters.createdDateEnd !== undefined
            ? {
                startDate: new Date(filters.createdDateStart),
                endDate: new Date(filters.createdDateEnd),
              }
            : null;
        return (
          <div className='w-[252px] bg-background border border-border rounded-lg shadow-lg overflow-hidden'>
            <div className='p-1 border-b border-border'>
              {PRESETS.map(preset => {
                const v = preset.getValue();
                const isActive =
                  filters.createdDateStart !== undefined &&
                  filters.createdDateEnd !== undefined &&
                  Math.abs(filters.createdDateStart - v.startDate.getTime()) < 1000 &&
                  Math.abs(filters.createdDateEnd - v.endDate.getTime()) < 1000;
                return (
                  <button
                    aria-current={isActive ? 'true' : undefined}
                    key={preset.label}
                    type='button'
                    data-track-category='Support'
                    data-track-name='SelectCreatedAtPreset'
                    data-track-metadata={JSON.stringify({
                      ...deskClickMetadata,
                      filterKey: 'createdAt',
                      preset: preset.label,
                    })}
                    onClick={() => {
                      handleCreatedDateRangeChange(v);
                    }}
                    className={cn(
                      'flex w-full items-center rounded-sm px-2 py-1.5 text-sm select-none',
                      isActive
                        ? 'bg-accent text-foreground font-medium'
                        : 'hover:bg-accent hover:text-accent-foreground',
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <CalendarView
              key='created-at-calendar'
              range={currentCreatedRange}
              onSelect={(range: DateRangeValue) => {
                handleCreatedDateRangeChange(range);
              }}
            />
          </div>
        );
      }
      case 'conversationLabel':
        return (
          <ConversationLabelSubmenu
            selectedLabelId={filters.conversationLabelId}
            onChange={(labelId?: string) => handleFilterChange('conversationLabelId', labelId)}
            channelId={selectedChannelId}
          />
        );
      default:
        return null;
    }
  }, [
    activeSubmenu,
    filters,
    handleFilterChange,
    handleDateRangeChange,
    handleCreatedDateRangeChange,
    handleDynamicFieldChange,
    availableAiCategories,
    availablePriorities,
    availableStages,
    deskBoardId,
    channelBoardDetailDetails.type,
    deskDynamicFields,
    selectedChannelId,
  ]);

  useEffect(() => {
    if (
      activeSubmenu &&
      COLLAPSIBLE_FILTER_IDS.includes(activeSubmenu as CollapsibleFilterId) &&
      !collapsedFilterIds.includes(activeSubmenu as CollapsibleFilterId)
    ) {
      setActiveSubmenu(null);
    }
  }, [activeSubmenu, collapsedFilterIds]);

  const [isSettingsOpen, setIsSettingsOpen] = useState(
    () =>
      searchParams.get('settings') === 'open' || searchParams.get('openSettings') === 'signatures',
  );
  const [isMetricsOpen, setIsMetricsOpen] = useState(() => searchParams.get('metrics') === 'open');
  // Guests can't read email_channel_preferences (Zero ACL), so gate them on role instead.
  const metricsEnabled =
    !!selectedChannelId &&
    selectedChannelId !== ALL_CHANNELS_ID &&
    (isGuest || !!channelPreference?.metricsEnabled);
  const [isReportOpen, setIsReportOpen] = useState(() => searchParams.get('report') === 'open');
  const [isTopicsOpen, setIsTopicsOpen] = useState(() => searchParams.get('topics') === 'open');
  const [showCreateChannelModal, setShowCreateChannelModal] = useState(false);
  const [isConnectingReviewDesk, setIsConnectingReviewDesk] = useState(false);
  const [showDeskIntegrationsModal, setShowDeskIntegrationsModal] = useState(
    () =>
      searchParams.get('deskIntegrations') === 'open' ||
      searchParams.get('workspaceMailboxConnected') === 'true',
  );
  const [showRefetchDialog, setShowRefetchDialog] = useState(false);
  const [fetchTarget, setFetchTarget] = useState<
    { sourceId?: string | undefined; sourceName?: string | undefined } | undefined
  >(undefined);
  const [showDlMemberSyncDialog, setShowDlMemberSyncDialog] = useState(false);

  // ---------------------------------------------------------------------------
  // Multi-compose state — each entry is one floating compose window.
  // ---------------------------------------------------------------------------
  const [composeInstances, setComposeInstances] = useState<ComposeInstance[]>([]);

  // Server-backed compose drafts for the selected channel (synced across devices).
  // The composer itself autosaves each window's content; here we only read the list
  // and delete rows on discard.
  const { drafts: composeDraftRows, isLoaded: composeDraftRowsLoaded } =
    useComposeDrafts(selectedChannelId);
  const { deleteComposeDraft: deleteComposeDraftRow } =
    useComposeDraftOperations(selectedChannelId);

  /** Add a new compose window for the given channel. */
  const openNewCompose = useCallback(
    (channelId: string, initialTo?: string[], trackSource: string = 'header'): void => {
      const id = uuidv4();
      setComposeInstances(prev => [
        ...prev,
        { id, channelId, minimized: false, key: 0, initialTo: initialTo ?? [], trackSource },
      ]);
    },
    [],
  );

  const handleMailtoClick = useCallback(
    (email: string): void => {
      if (!selectedChannelId) return;
      openNewCompose(selectedChannelId, [email], 'mailto');
    },
    [openNewCompose, selectedChannelId],
  );

  // ---------------------------------------------------------------------------
  // Ticket dock — with the toolbar's dock toggle on, a ticket clicked in the list
  // opens in a window along the bottom instead of replacing the list.
  // ---------------------------------------------------------------------------
  const ticketDock = useTicketDock();
  const {
    dockMode: ticketDockMode,
    openTicket: openDockedTicket,
    closeTicket: closeDockedTicket,
  } = ticketDock;
  // Stable, so a docked ticket's window does not re-render on every page navigation.
  const stableNavigate = useStableNavigate();
  /** Where a docked ticket's navigation goes when it leaves the ticket: the page. */
  const navigateOutOfDock = useCallback(
    (path: string): void => {
      void stableNavigate(path);
    },
    [stableNavigate],
  );

  /** A docked ticket's "open full page": the same navigation a list click makes. */
  const openDockedTicketFullPage = useCallback(
    (ticket: DockedTicket): void => {
      closeDockedTicket(ticket.id);
      void navigate(`${supportBase}/${ticket.channelId}/${ticket.xyneId}`, {
        state: {
          conversationId: ticket.conversationId,
          ticketId: ticket.id,
          shouldNavigateBack: true,
          trackSource: 'dock',
        },
      });
    },
    [closeDockedTicket, navigate, supportBase],
  );

  /**
   * Every view's ticket click (kanban, list, table, calendar) asks this first: with the
   * dock toggle on it docks the ticket and returns true, and the list stays put.
   */
  const dockTicketFromList = useCallback(
    (ticket: {
      id: string;
      xyneId?: string | null;
      channelId?: string | null;
      conversationId: string;
      title?: string | null;
    }): boolean => {
      if (!ticketDockMode || isMobile || !ticket.xyneId || !ticket.channelId) {
        return false;
      }
      openDockedTicket({
        id: ticket.id,
        xyneId: ticket.xyneId,
        channelId: ticket.channelId,
        conversationId: ticket.conversationId,
        title: ticket.title || ticket.xyneId,
      });
      return true;
    },
    [ticketDockMode, isMobile, openDockedTicket],
  );

  /**
   * Close a compose window. Its content is already persisted server-side by the
   * composer's autosave (and an empty draft deletes its own row), so closing just
   * removes the floating window — any saved draft stays in the Drafts list.
   */
  const closeCompose = useCallback((instanceId: string): void => {
    setComposeInstances(prev => prev.filter(i => i.id !== instanceId));
  }, []);

  /** Close a compose window and explicitly discard its draft. */
  const discardCompose = useCallback(
    (instanceId: string): void => {
      deleteComposeDraftRow(instanceId);
      if (userID) {
        const channelId =
          composeInstances.find(i => i.id === instanceId)?.channelId ?? selectedChannelId ?? '';
        clearComposeLocalCache(userID, instanceId, channelId);
      }
      setComposeInstances(prev => prev.filter(i => i.id !== instanceId));
    },
    [userID, deleteComposeDraftRow, composeInstances, selectedChannelId],
  );

  /** Permanently discard a saved draft (from the Drafts list). */
  const discardDraft = useCallback(
    (instanceId: string): void => {
      const channelId =
        composeDraftRows.find(d => d.id === instanceId)?.channelId ?? selectedChannelId ?? '';
      deleteComposeDraftRow(instanceId);
      if (userID) clearComposeLocalCache(userID, instanceId, channelId);
      setComposeInstances(prev => prev.filter(i => i.id !== instanceId));
    },
    [userID, deleteComposeDraftRow, composeDraftRows, selectedChannelId],
  );

  /** Reopen a saved draft as a compose window (the composer loads its content from the server). */
  const reopenDraft = useCallback(
    (instanceId: string): void => {
      const channelId =
        composeDraftRows.find(d => d.id === instanceId)?.channelId ?? selectedChannelId;
      if (!channelId) return;
      setComposeInstances(prev => {
        if (prev.find(i => i.id === instanceId)) return prev; // already open
        return [
          ...prev,
          { id: instanceId, channelId, minimized: false, key: 0, trackSource: 'reopen_draft' },
        ];
      });
    },
    [composeDraftRows, selectedChannelId],
  );

  /** Toggle minimized state for a single compose window. */
  const setComposeMinimized = useCallback((instanceId: string, minimized: boolean): void => {
    setComposeInstances(prev => prev.map(i => (i.id === instanceId ? { ...i, minimized } : i)));
  }, []);

  // One-time migration: push any browser-local compose drafts (saved before server-side
  // compose drafts existed) up to the server so in-flight work isn't lost. Idempotent
  // per user via a localStorage flag.
  useEffect(() => {
    if (!userID) return;
    const migratedKey = `${COMPOSE_DRAFTS_MIGRATED_KEY_PREFIX}${userID}`;
    try {
      if (localStorage.getItem(migratedKey) === 'true') return;
    } catch {
      return;
    }
    for (const inst of readPersistedInstances(userID)) {
      const legacy = readLegacyComposeDraft(userID, inst.id);
      if (!legacy || !legacyComposeDraftHasContent(legacy)) continue;
      void zero.mutate(
        mutators.emailDraft.upsertComposeDraft({
          id: inst.id,
          channelId: inst.channelId,
          ...(legacy.subject !== undefined && { subject: legacy.subject }),
          ...(legacy.body !== undefined && { draftContent: legacy.body }),
          ...(legacy.to !== undefined && { toRecipients: legacy.to }),
          ...(legacy.cc !== undefined && { ccRecipients: legacy.cc }),
          ...(legacy.bcc !== undefined && { bccRecipients: legacy.bcc }),
          ...(legacy.attachments !== undefined && {
            attachmentIds: legacy.attachments.map(a => a.attachmentId),
          }),
          updatedAt: Date.now(),
        }),
      );
    }
    try {
      localStorage.setItem(migratedKey, 'true');
    } catch {
      /* ignore */
    }
  }, [userID, zero]);
  const [isInfoOpen, setIsInfoOpen] = useState(false);
  const [infoDefaultTab, setInfoDefaultTab] = useState<ChannelTab>('about');

  const deeplinkConversationId = searchParams.get('conversationId');
  const deeplinkMessageId = searchParams.get('messageId');
  const [deeplinkConversation] = useCachedQuery(
    queries.getConversationByIdWithChannel({
      conversationId: deeplinkConversationId || '',
      channelId: selectedChannelId || '',
      isMember: true,
    }),
    { enabled: !!deeplinkConversationId && !!selectedChannelId },
  );
  useEffect(() => {
    if (!deeplinkConversationId || !selectedChannelId) return;
    const xyneId = deeplinkConversation?.ticket?.xyneId;
    if (!xyneId) return;
    const params = new URLSearchParams();
    if (deeplinkMessageId) params.set('messageId', deeplinkMessageId);
    const mailId = searchParams.get('mail');
    if (mailId) params.set('mail', mailId);
    const qs = params.toString();
    // the router state the caller arrived with — `shouldNavigateBack` (set by cmd+K
    // and the search results screen) decides where Back goes, and this effect always
    // Read from `window.history` rather than `location.state`: this effect
    const carriedState = (window.history.state as { usr?: Record<string, unknown> } | null)?.usr;
    void navigate(`${supportBase}/${selectedChannelId}/${xyneId}${qs ? `?${qs}` : ''}`, {
      replace: true,
      state: carriedState,
    });
  }, [
    deeplinkConversationId,
    deeplinkMessageId,
    selectedChannelId,
    deeplinkConversation,
    navigate,
    supportBase,
  ]);

  useEffect(() => {
    const emailError = searchParams.get('emailError');
    const emailConnected = searchParams.get('emailConnected');
    const emailReconnected = searchParams.get('emailReconnected');
    const channelFromCallback = searchParams.get('channel');
    const workspaceMailboxConnected = searchParams.get('workspaceMailboxConnected');
    const isDeskIntegrationsCallback = searchParams.get('deskIntegrations') === 'open';

    if (workspaceMailboxConnected === 'true' || isDeskIntegrationsCallback) {
      setShowDeskIntegrationsModal(true);
      if (workspaceMailboxConnected === 'true') {
        const email = searchParams.get('email');
        toast.success(email ? `Connected ${email}` : 'Shared mailbox connected');
        void queryClient.invalidateQueries({ queryKey: ['workspace-shared-mailbox-status'] });
        // The OAuth round-trip lands here, not on a click, so the outcome is a
        // manual event. Provider only — never the address.
        globalClickTracker.trackManualEvent(
          'workspace-desk-email',
          'EMAIL_ACCOUNT_CONNECTED',
          undefined,
          {
            provider: searchParams.get('provider') ?? 'unknown',
            scope: 'workspace',
            isReconnect: false,
          },
        );
      } else if (emailError) {
        toast.error(emailError);
        globalClickTracker.trackManualEvent(
          'workspace-desk-email',
          'EMAIL_ACCOUNT_CONNECT_FAILED',
          undefined,
          {
            provider: searchParams.get('provider') ?? 'unknown',
            scope: 'workspace',
            errorKind: 'oauth',
          },
        );
      }
      setSearchParams(
        prev => {
          const p = new URLSearchParams(prev);
          p.delete('deskIntegrations');
          p.delete('workspaceMailboxConnected');
          p.delete('emailError');
          p.delete('email');
          p.delete('provider');
          return p;
        },
        { replace: true },
      );
    } else if (emailConnected === 'true' || emailReconnected === 'true') {
      const provider = searchParams.get('provider') ?? 'Email';
      const action = emailReconnected === 'true' ? 'reconnected' : 'connected';
      toast.success(
        `${provider.charAt(0).toUpperCase() + provider.slice(1)} mailbox ${action} successfully`,
      );
      globalClickTracker.trackManualEvent(
        'workspace-desk-email',
        'EMAIL_ACCOUNT_CONNECTED',
        undefined,
        {
          provider: provider.toLowerCase(),
          scope: 'channel',
          isReconnect: emailReconnected === 'true',
          ...(channelFromCallback && { channelId: channelFromCallback }),
        },
      );
      // Bust the per-channel hook caches so the just-changed integration
      // state propagates immediately. Without this, the contacts hook (5h
      // TTL) would keep its pre-reconnect entry alive — the recipient
      // dropdown would show empty/stale until the cache expired.
      if (channelFromCallback) {
        clearChannelConnectedEmailCache(channelFromCallback);
        clearDeskContactsCache(channelFromCallback);
        void navigate(`${supportBase}/${channelFromCallback}`, { replace: true });
      } else {
        setSearchParams(
          prev => {
            const p = new URLSearchParams(prev);
            p.delete('emailConnected');
            p.delete('emailReconnected');
            p.delete('provider');
            p.delete('channel');
            return p;
          },
          { replace: true },
        );
      }
    } else if (emailError) {
      toast.error(emailError);
      globalClickTracker.trackManualEvent(
        'workspace-desk-email',
        'EMAIL_ACCOUNT_CONNECT_FAILED',
        undefined,
        {
          provider: (searchParams.get('provider') ?? 'unknown').toLowerCase(),
          scope: 'channel',
          errorKind: 'oauth',
          ...(channelFromCallback && { channelId: channelFromCallback }),
        },
      );
      if (channelFromCallback) {
        void navigate(`${supportBase}/${channelFromCallback}`, { replace: true });
      } else {
        setSearchParams(
          prev => {
            const p = new URLSearchParams(prev);
            p.delete('emailError');
            p.delete('channel');
            return p;
          },
          { replace: true },
        );
      }
    }

    const dlMemberSyncStarted = searchParams.get('dlMemberSyncStarted');
    if (dlMemberSyncStarted === 'true') {
      toast.success('Syncing older DL emails in background', {
        description: "We'll notify you when this finishes.",
      });
      setSearchParams(
        prev => {
          const p = new URLSearchParams(prev);
          p.delete('dlMemberSyncStarted');
          p.delete('provider');
          return p;
        },
        { replace: true },
      );
    }

    const socialMediaOAuth = searchParams.get('socialMediaOAuth');
    const socialMediaProvider = searchParams.get('socialMediaProvider');
    const socialMediaError = searchParams.get('socialMediaError');
    if (socialMediaOAuth === 'success' && socialMediaProvider === 'instagram') {
      toast.success('Instagram account connected successfully');
      setSearchParams(
        prev => {
          const p = new URLSearchParams(prev);
          p.delete('socialMediaOAuth');
          p.delete('socialMediaProvider');
          return p;
        },
        { replace: true },
      );
    } else if (socialMediaOAuth === 'success' && socialMediaProvider === 'facebook') {
      toast.success('Facebook Page connected successfully');
      setSearchParams(
        prev => {
          const p = new URLSearchParams(prev);
          p.delete('socialMediaOAuth');
          p.delete('socialMediaProvider');
          return p;
        },
        { replace: true },
      );
    } else if (socialMediaOAuth === 'success' && socialMediaProvider === 'x') {
      toast.success('X account connected successfully');
      setSearchParams(
        prev => {
          const p = new URLSearchParams(prev);
          p.delete('socialMediaOAuth');
          p.delete('socialMediaProvider');
          return p;
        },
        { replace: true },
      );
    } else if (socialMediaError && socialMediaProvider === 'x') {
      toast.error(xRedirectErrorMessage(socialMediaError));
      setSearchParams(
        prev => {
          const p = new URLSearchParams(prev);
          p.delete('socialMediaError');
          p.delete('socialMediaProvider');
          return p;
        },
        { replace: true },
      );
    } else if (socialMediaError && socialMediaProvider === 'facebook') {
      // payload formats: "facebook_page_mismatch:Page name", "facebook_page_disconnected:<sentence>"
      const separator = socialMediaError.indexOf(':');
      const errorCode = separator === -1 ? socialMediaError : socialMediaError.slice(0, separator);
      const expectedPage = separator === -1 ? '' : socialMediaError.slice(separator + 1);
      const facebookErrorMessages: Record<string, string> = {
        facebook_page_mismatch: `This connection belongs to ${expectedPage || 'a different Page'}. Select that Page in the Facebook dialog and try reconnecting.`,
        facebook_auth_denied: 'Facebook authorization was denied. Please try again.',
        facebook_no_pages:
          'No Facebook Pages were shared. Select at least one Page in the Facebook dialog.',
        facebook_page_disconnected: `${expectedPage || 'This Page is disconnected on another desk'}. Open that desk's settings and reconnect it there.`,
        facebook_page_already_connected:
          'The selected Facebook Pages are already connected to a desk.',
        facebook_connection_failed: 'Failed to connect Facebook. Please try again.',
        facebook_subscription_failed:
          'Facebook did not allow this app to receive events for the selected Pages, so they were not connected. Check the app permissions and try again.',
      };
      toast.error(
        facebookErrorMessages[errorCode] ?? 'Facebook connection error. Please try again.',
      );
      setSearchParams(
        prev => {
          const p = new URLSearchParams(prev);
          p.delete('socialMediaError');
          p.delete('socialMediaProvider');
          return p;
        },
        { replace: true },
      );
    } else if (socialMediaError && socialMediaProvider === 'instagram') {
      // mismatch error format: "instagram_account_mismatch:@handle"
      const [errorCode, errorPayload] = socialMediaError.split(':');
      const mismatchMessage = errorPayload
        ? `This channel is connected to ${errorPayload}. Please log into that account on instagram.com and try reconnecting.`
        : 'Instagram account mismatch — please make sure the correct account is active in your browser and try reconnecting.';
      const socialMediaErrorMessages: Record<string, string> = {
        instagram_account_mismatch: mismatchMessage,
        instagram_auth_denied: 'Instagram authorization was denied. Please try again.',
        instagram_account_already_connected:
          'This Instagram account is already connected to another channel.',
        instagram_connection_failed: 'Failed to connect Instagram. Please try again.',
      };
      toast.error(
        socialMediaErrorMessages[errorCode ?? ''] ??
          'Instagram connection error. Please try again.',
      );
      setSearchParams(
        prev => {
          const p = new URLSearchParams(prev);
          p.delete('socialMediaError');
          p.delete('socialMediaProvider');
          return p;
        },
        { replace: true },
      );
    }
  }, [searchParams, setSearchParams, navigate, queryClient]);

  // Sync panel open/close with the URL so back button works correctly
  useEffect(() => {
    const isOpen =
      searchParams.get('settings') === 'open' || searchParams.get('openSettings') === 'signatures';
    setIsSettingsOpen(isOpen);
    // Clean up the openSettings param (used by "Add signature" deep-link)
    if (searchParams.get('openSettings') === 'signatures') {
      const base = selectedChannelId ? `${supportBase}/${selectedChannelId}` : supportBase;
      void navigate(`${base}?settings=open`, { replace: true });
    }
  }, [searchParams, navigate, selectedChannelId, supportBase]);

  useEffect(() => {
    setIsMetricsOpen(searchParams.get('metrics') === 'open');
    setIsTopicsOpen(searchParams.get('topics') === 'open');
  }, [searchParams]);

  useEffect(() => {
    setIsReportOpen(searchParams.get('report') === 'open');
  }, [searchParams]);

  useEffect(() => {
    localStorage.setItem('support-view-mode', viewMode);
  }, [viewMode]);

  useEffect(() => {
    localStorage.setItem('support-sidebar-open', isSidebarOpen.toString());
  }, [isSidebarOpen]);

  // Derive EMAIL channels from already-loaded state (no extra Zero query).
  // channelStats are fetched inside the hook and merged onto each channel.
  const emailChannels = useEmailChannels();

  // Email channels are already sorted by the useEmailChannels hook
  const sortedEmailChannels = emailChannels;
  const [socialSourceTypes, setSocialSourceTypes] = useState<Record<string, string | null>>({});
  const socialChannelIds = useMemo(
    () => sortedEmailChannels.filter(c => c.type === ChannelType.SOCIAL_MEDIA).map(c => c.id),
    [sortedEmailChannels],
  );
  useEffect(() => {
    if (socialChannelIds.length === 0) return;
    let cancelled = false;
    void Promise.all(
      socialChannelIds.map(id =>
        fetchConnectedEmail(id).then(info => [id, info.sourceType] as const),
      ),
    ).then(entries => {
      if (cancelled) return;
      setSocialSourceTypes(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [socialChannelIds]);
  const userChannelStatuses = useUserChannelStatuses();
  // Both star and joined state live on channel_user_status (per-user). A row
  // in that list for a given channelId means the user has joined the channel;
  // isStarred narrows that further.
  const { starredChannelIds, joinedChannelIds } = useMemo(() => {
    const starred = new Set<string>();
    const joined = new Set<string>();
    for (const status of userChannelStatuses) {
      joined.add(status.channelId);
      if (status.isStarred) starred.add(status.channelId);
    }
    return { starredChannelIds: starred, joinedChannelIds: joined };
  }, [userChannelStatuses]);
  const statusByChannelId = useMemo(() => {
    const map = new Map<string, (typeof userChannelStatuses)[number]>();
    for (const status of userChannelStatuses) map.set(status.channelId, status);
    return map;
  }, [userChannelStatuses]);
  const { starredEmailChannels, joinedEmailChannels, notJoinedEmailChannels } = useMemo(() => {
    const starred: typeof sortedEmailChannels = [];
    const joined: typeof sortedEmailChannels = [];
    const notJoined: typeof sortedEmailChannels = [];
    for (const c of sortedEmailChannels) {
      if (starredChannelIds.has(c.id)) starred.push(c);
      else if (joinedChannelIds.has(c.id)) joined.push(c);
      else notJoined.push(c);
    }
    return {
      starredEmailChannels: starred,
      joinedEmailChannels: joined,
      notJoinedEmailChannels: notJoined,
    };
  }, [sortedEmailChannels, starredChannelIds, joinedChannelIds]);
  // Desks by id, so each docked ticket's window can name its desk.
  const deskById = useMemo(
    () => new Map(sortedEmailChannels.map(c => [c.id, c])),
    [sortedEmailChannels],
  );
  // Used to gate member-only affordances (My Tickets toggle, fetch, settings)
  // and to flip the body to a Join-channel CTA when the user is on a public
  // channel they haven't joined yet.
  const isSelectedChannelJoined = !!selectedChannelId && joinedChannelIds.has(selectedChannelId);
  // Mailbox folders are email-only, so other desk types get no folder filter on their list.
  const selectedChannelHasMailboxFolders =
    sortedEmailChannels.find(c => c.id === selectedChannelId)?.type === ChannelType.EMAIL;
  // Desk insight panels (metrics, report, topics) are restricted to the desk owner,
  // channel admins, and the desk's metricsMinAccess SUPPORT tier.
  // myChannelParticipations only returns this user's ADMIN participations.
  const [myAdminParticipations] = useCachedQuery(queries.myChannelParticipations({}));
  const isChannelAdmin = (myAdminParticipations ?? []).some(
    p => p.channelId === preferenceChannelId,
  );
  const isTicketViewsChannelAdmin = (myAdminParticipations ?? []).some(
    p => p.channelId === ticketViewsChannelId,
  );
  const isDeskOwner = !!userID && channelPreference?.ownerUserId === userID;
  const hasDeskInsightsAccess = useHasDeskInsightsAccess(channelPreference?.metricsMinAccess);
  const canManageDeskInsights = isDeskOwner || isChannelAdmin || hasDeskInsightsAccess;
  const myAdminChannelIds = useMemo(
    () => new Set((myAdminParticipations ?? []).map(p => p.channelId)),
    [myAdminParticipations],
  );

  // SUPPORT_LIST_VIEWED: one event per desk + folder + view the agent lands on,
  // fired once the active view has handed its rows over (handleTicketsLoaded)
  // so the count rides along. Latched on the key so re-renders, pagination and
  // filter edits inside the same list don't refire. `source` follows the
  // CHANNEL_VIEWED rule (see readTrackSource).
  const listFolder: string = selectedLabel
    ? 'label'
    : selectedChannelHasMailboxFolders
      ? selectedFolder.key
      : 'all';
  const listKey =
    selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID
      ? `${selectedChannelId}:${listFolder}:${viewMode}`
      : null;
  listKeyRef.current = listKey;
  const listViewedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!listKey || loadedListKey !== listKey) return;
    if (listViewedKeyRef.current === listKey) return;
    listViewedKeyRef.current = listKey;
    markDeskListViewed();
    const activeFilterKeys = Object.entries(ticketFilter)
      .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0))
      .map(([key]) => key);
    globalClickTracker.trackManualEvent('Support', 'SUPPORT_LIST_VIEWED', undefined, {
      deskType: inboxDeskType,
      channelId: selectedChannelId,
      viewMode,
      folder: listFolder,
      ...(selectedLabel && { labelId: selectedLabel.id }),
      activeFilterKeys,
      activeFilterCount,
      ticketCountBucket: ticketCountBucket(kanbanTickets.length),
      hasAiDraftFilter: filters.hasAiDraft === true,
      source: readTrackSource(listLocation.state, listNavigationType, listLocation.key),
    });
    // kanbanTickets/ticketFilter are read at fire time only; the latch key is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, loadedListKey]);
  // Topics Explorer rolls up one desk at a time; it doesn't read metrics data, so it
  // stays available when the metrics preference is off.
  const canExploreTopics =
    canManageDeskInsights && isSelectedChannelJoined && selectedChannelId !== ALL_CHANNELS_ID;
  // Metrics, Topics Explorer and Desk Report share one "Insights" entry point; each
  // section keeps its original visibility gate and its own `?<section>=open` param.
  const insightsSections: DeskInsightsSection[] = [
    ...(isSelectedChannelJoined && metricsEnabled && (canManageDeskInsights || isGuest)
      ? (['metrics'] as const)
      : []),
    ...(canExploreTopics ? (['topics'] as const) : []),
    ...(isSelectedChannelJoined &&
    selectedChannelId !== ALL_CHANNELS_ID &&
    channelPreference?.deskReportEnabled &&
    canManageDeskInsights
      ? (['report'] as const)
      : []),
  ];
  // Only an open section the user can actually see counts, so a stale deep link
  // (e.g. ?metrics=open with metrics off) doesn't leave the button looking active.
  const openInsights = { metrics: isMetricsOpen, topics: isTopicsOpen, report: isReportOpen };
  const activeInsightsSection = insightsSections.find(s => openInsights[s]) ?? null;
  // Swaps only the section param, so the ticket filters kept in the URL survive.
  const showInsights = (section: DeskInsightsSection | null, replace = true): void => {
    const params = new URLSearchParams(searchParams);
    params.delete('metrics');
    params.delete('topics');
    params.delete('report');
    if (section) params.set(section, 'open');
    const qs = params.toString();
    const path = `${supportBase}/${selectedChannelId}`;
    void navigate(qs ? `${path}?${qs}` : path, { replace });
  };
  const closeInsights = (): void => showInsights(null);

  // Only desks the caller manages belong in the comparison picker: the
  // aggregate route skips anything else as 'forbidden', which read as silently
  // missing data. Ownership of OTHER desks isn't readable client-side (the ACL
  // has no all-preferences query), but desk creators are enrolled as channel
  // ADMIN participants, so the admin set covers the owner case in practice.
  const metricsSelectableDesks = useMemo(
    () =>
      sortedEmailChannels
        .filter(c => joinedChannelIds.has(c.id) && myAdminChannelIds.has(c.id))
        .map(c => ({ id: c.id, name: c.name?.trim() || 'Untitled desk' })),
    [sortedEmailChannels, joinedChannelIds, myAdminChannelIds],
  );
  // A selected channelId that doesn't appear in useEmailChannels() means the
  // channel either doesn't exist or is a private channel the user isn't in —
  // in both cases we show a "Channel not found" message instead of the Join
  // CTA (there is nothing to join).
  const isSelectedChannelKnown =
    !!selectedChannelId && sortedEmailChannels.some(c => c.id === selectedChannelId);
  const isSelectedChannelStarred = !!selectedChannelId && starredChannelIds.has(selectedChannelId);
  const handleToggleSelectedChannelStar = useCallback((): void => {
    if (!selectedChannelId || selectedChannelId === ALL_CHANNELS_ID) return;
    void zero.mutate(
      mutators.channel.toggleStarred({ channelId: selectedChannelId, updatedAt: Date.now() }),
    );
  }, [selectedChannelId, zero]);

  // Full-page search covering the desk counts as leaving it (markWhenLeft), so what arrives while
  // the user searches stays unread; coming back to it counts as opening it again (marked once the
  // collapse is over).
  const pageCoverage = usePageCoverage();
  useEffect(() => {
    if (!selectedChannelId || !isSelectedChannelJoined) return;
    const markViewed = (): void => {
      void zero.mutate(
        mutators.channel.markChannelAsViewed({
          channelId: selectedChannelId,
          timestamp: Date.now(),
          draftMessageId: uuidv4(),
          draftMessage: '',
        }),
      );
    };
    markViewed();
    const stopLeaving = markWhenLeft(pageCoverage, markViewed);
    const stopReturning = afterReturn(pageCoverage, markViewed);
    return (): void => {
      stopReturning();
      stopLeaving();
    };
  }, [selectedChannelId, isSelectedChannelJoined, pageCoverage]);
  const selectedChannelFull = useMemo(
    () => sortedEmailChannels.find(c => c.id === selectedChannelId),
    [sortedEmailChannels, selectedChannelId],
  );
  const selectedChannelName = selectedChannelFull?.name?.trim() || 'Xyne Desk';
  const isSocialMediaDesk = selectedChannelFull?.type === ChannelType.SOCIAL_MEDIA;
  const selectedChannelIntegration = useChannelIntegrationInfo(
    isSocialMediaDesk && selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID
      ? selectedChannelId
      : null,
  );
  const isInstagramDesk = selectedChannelIntegration.sourceType === 'instagram';
  // Facebook is webhook-driven too, but its history can be pulled for a chosen time range.
  const isFacebookDesk = selectedChannelIntegration.sourceType === 'facebook';
  // X is stream-driven; manual fetch polls mentions, DMs and XChat for a time range.
  const isXDesk = selectedChannelIntegration.sourceType === SOCIAL_MEDIA_SOURCE_TYPE.X;
  const isCallDesk = selectedChannelFull?.type === ChannelType.CALL;

  // Artifact apps added to this desk (channel_published_tabs). Every member sees
  // and opens them; the desk owner and channel admins add/remove them — the same
  // rule the table's ACL enforces on the write (canPublishAppsTo).
  const deskPublishedAppIds = useChannelPublishedApps(preferenceChannelId);
  const deskApps = useDeskApps(deskPublishedAppIds);
  const canManageDeskApps =
    canManageDeskInsights && isSelectedChannelJoined && selectedChannelId !== ALL_CHANNELS_ID;
  const requestedDeskAppId = searchParams.get('deskApp');
  // A stale or foreign id in the URL (removed from the desk, or not visible to
  // this viewer) opens nothing rather than an error panel.
  const openDeskAppId =
    requestedDeskAppId && deskApps.apps.some(app => app.id === requestedDeskAppId)
      ? requestedDeskAppId
      : null;
  // Same URL discipline as showInsights: swap only our param, keep the filters.
  const showDeskApp = (appId: string | null, replace = true): void => {
    const params = new URLSearchParams(searchParams);
    params.delete('deskApp');
    if (appId) params.set('deskApp', appId);
    const qs = params.toString();
    const path = `${supportBase}/${selectedChannelId}`;
    void navigate(qs ? `${path}?${qs}` : path, { replace });
  };

  const canvasesPath = (sub: string): string => {
    const qs = searchParams.toString();
    const path = `${supportBase}/${selectedChannelId}${sub && `/${sub}`}`;
    return qs ? `${path}?${qs}` : path;
  };
  const goCanvases = (sub: string): void => {
    void navigate(canvasesPath(sub));
  };

  // Manual fetch for the selected desk. Social-media desks fetch every review
  // currently available from Google; email desks open the range picker.
  const refetchChannelId =
    selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID ? selectedChannelId : undefined;
  const { refetch: handleRefetch, isPending: isRefetching } = useRefetchExternalSource(
    refetchChannelId,
    isSocialMediaDesk,
    isCallDesk,
    isFacebookDesk ? 'Facebook activity' : isXDesk ? 'X activity' : 'reviews',
  );
  const canRefetch = !!refetchChannelId;
  const {
    data: fetchSources,
    isLoading: isFetchSourcesLoading,
    isError: isFetchSourcesError,
  } = useChannelFetchSources(refetchChannelId, canRefetch);
  const anyFetchSource = (fetchSources?.length ?? 0) > 0;
  const hasMultipleFetchSources = (fetchSources?.length ?? 0) > 1;
  const dlHasApps = (fetchSources ?? []).some(source => source.sourceType === 'app-desk');
  const isDlDesk = channelPreference?.deskType === DeskType.DL;
  useEffect(() => {
    if (channelPreference?.boardId) {
      handleChannelBoardIdResolved(channelPreference.boardId);
    }
  }, [channelPreference?.boardId, handleChannelBoardIdResolved]);
  useEffect(() => {
    setFetchTarget(undefined);
  }, [refetchChannelId]);
  const { data: dlMemberSyncStatus } = useDlMemberSyncStatus(refetchChannelId, isDlDesk);
  const isDlMemberSyncing = dlMemberSyncStatus?.active === true;
  const dlMemberSyncTooltip = isDlMemberSyncing
    ? `Syncing older emails from ${dlMemberSyncStatus.memberEmail}`
    : 'Fetch latest emails or sync older DL emails';
  const { markAsRead: markBulkAsRead, markAsUnread: markBulkAsUnread } = useMarkTicketsAsRead();

  type SelectedTicket = {
    id: string;
    lastEmailAt: number;
    emailReads: ReadonlyArray<{ userId: string; lastReadEmailAt: number }>;
    title: string;
    xyneId: string;
    createdAt: number;
    channelId: string;
    conversationId: string;
    stageName?: string | null | undefined;
    statusV2?: string | null | undefined;
    priority?: string | null | undefined;
    assignedTo?: string | null | undefined;
    userGroupId?: string | null | undefined;
    // The bulk bar routes stage changes by board type and creates labels under the
    // ticket's project, so both ids are captured with the selection.
    boardId?: string | null | undefined;
    projectId?: string | null | undefined;
  };
  const [selectedTickets, setSelectedTickets] = useState<Map<string, SelectedTicket>>(
    () => new Map(),
  );
  // Clear the selection on channel, folder OR label change — switching views hides the
  // previously-selected rows, so a stale selection would let bulk actions (mark-read,
  // merge) operate on tickets that aren't visible in the current view.
  useEffect(() => {
    setSelectedTickets(new Map());
  }, [selectedChannelId, selectedFolder.key, selectedLabel?.id]);
  const selectedTicketIds = useMemo(() => new Set(selectedTickets.keys()), [selectedTickets]);
  const toggleTicketSelected = useCallback(
    (row: {
      id: string;
      lastEmailAt: number;
      emailReads?: ReadonlyArray<{ userId: string; lastReadEmailAt: number }>;
      title: string;
      xyneId: string;
      createdAt: number;
      channelId: string;
      conversationId: string;
      stageName?: string | null | undefined;
      statusV2?: string | null | undefined;
      priority?: string | null | undefined;
      assignedTo?: string | null | undefined;
      userGroupId?: string | null | undefined;
      boardId?: string | null | undefined;
      projectId?: string | null | undefined;
    }): void => {
      setSelectedTickets(prev => {
        const next = new Map(prev);
        if (next.has(row.id)) {
          next.delete(row.id);
        } else {
          next.set(row.id, {
            id: row.id,
            lastEmailAt: row.lastEmailAt,
            emailReads: row.emailReads ?? [],
            title: row.title,
            xyneId: row.xyneId,
            createdAt: row.createdAt,
            channelId: row.channelId,
            conversationId: row.conversationId,
            stageName: row.stageName,
            statusV2: row.statusV2,
            priority: row.priority,
            assignedTo: row.assignedTo,
            userGroupId: row.userGroupId,
            boardId: row.boardId,
            projectId: row.projectId,
          });
        }
        return next;
      });
    },
    [],
  );
  const clearTicketSelection = useCallback((): void => {
    setSelectedTickets(new Map());
  }, []);
  const handleMarkSelectedAsRead = useCallback((): void => {
    if (selectedTickets.size === 0) return;
    const tickets = Array.from(selectedTickets.values());
    const changed = markBulkAsRead(tickets);
    if (changed > 0) {
      trackDeskOutcome(
        'READ_STATE_CHANGED',
        null,
        { deskType: inboxDeskType },
        {
          to: 'read',
          trigger: 'bulk',
          bulkCount: changed,
          selectedCount: tickets.length,
          channelId: selectedChannelId,
        },
      );
    }
    setSelectedTickets(new Map());
  }, [selectedTickets, markBulkAsRead, inboxDeskType, selectedChannelId]);

  const handleMarkSelectedAsUnread = useCallback((): void => {
    if (selectedTickets.size === 0) return;
    const tickets = Array.from(selectedTickets.values());
    const changed = markBulkAsUnread(tickets);
    if (changed > 0) {
      trackDeskOutcome(
        'READ_STATE_CHANGED',
        null,
        { deskType: inboxDeskType },
        {
          to: 'unread',
          trigger: 'bulk',
          bulkCount: changed,
          selectedCount: tickets.length,
          channelId: selectedChannelId,
        },
      );
    }
    setSelectedTickets(new Map());
  }, [selectedTickets, markBulkAsUnread, inboxDeskType, selectedChannelId]);

  const handleToggleSelectAll = useCallback(
    (
      rows: ReadonlyArray<{
        id: string;
        lastEmailAt: number;
        emailReads?: ReadonlyArray<{ userId: string; lastReadEmailAt: number }>;
        title: string;
        xyneId: string;
        createdAt: number;
        channelId: string;
        conversationId: string;
        stageName?: string | null | undefined;
        statusV2?: string | null | undefined;
        priority?: string | null | undefined;
        assignedTo?: string | null | undefined;
        userGroupId?: string | null | undefined;
        boardId?: string | null | undefined;
        projectId?: string | null | undefined;
      }>,
      select: boolean,
    ): void => {
      setSelectedTickets(prev => {
        const next = new Map(prev);
        for (const row of rows) {
          if (select) {
            next.set(row.id, {
              id: row.id,
              lastEmailAt: row.lastEmailAt,
              emailReads: row.emailReads ?? [],
              title: row.title,
              xyneId: row.xyneId,
              createdAt: row.createdAt,
              channelId: row.channelId,
              conversationId: row.conversationId,
              stageName: row.stageName,
              statusV2: row.statusV2,
              priority: row.priority,
              assignedTo: row.assignedTo,
              userGroupId: row.userGroupId,
              boardId: row.boardId,
              projectId: row.projectId,
            });
          } else {
            next.delete(row.id);
          }
        }
        return next;
      });
    },
    [],
  );

  const handleTableSelectionChange = useCallback((tickets: Ticket[]): void => {
    setSelectedTickets(
      new Map(
        tickets.map(ticket => [
          ticket.id,
          {
            id: ticket.id,
            lastEmailAt: ticket.lastEmailAt ?? 0,
            emailReads:
              (
                ticket as Ticket & {
                  emailReads?: ReadonlyArray<{ userId: string; lastReadEmailAt: number }>;
                }
              ).emailReads ?? [],
            title: ticket.title ?? '',
            xyneId: ticket.xyneId ?? '',
            createdAt: ticket.createdAt ?? 0,
            channelId: ticket.channelId ?? '',
            conversationId: ticket.conversationId ?? '',
            stageName: ticket.stageName,
            statusV2: ticket.statusV2,
            priority: ticket.priority,
            assignedTo: ticket.assignedTo,
            userGroupId: ticket.userGroupId,
            boardId: ticket.boardId,
            projectId: ticket.projectId,
          },
        ]),
      ),
    );
  }, []);

  // --- Bulk field edits over the current selection ---------------------------
  // The list view has no grid of its own, so the shared bulk bar is driven from
  // here; the table view renders the same bar from inside TicketTable.
  const { applyUpdates: applyBulkUpdates, applyTags: applyBulkTags } = useBulkTicketActions();

  const selectedTicketList = useMemo(() => Array.from(selectedTickets.values()), [selectedTickets]);

  // Active users in the selection's channel — see useBulkAssignableUsers.
  const bulkChannelId = useMemo(() => sharedChannelId(selectedTicketList), [selectedTicketList]);
  const deskUsers = useBulkAssignableUsers(bulkChannelId);

  // Every desk ticket lives on the channel's board, so the label catalog can be
  // read off whichever page of tickets is currently loaded.
  const deskProjectId = kanbanTickets[0]?.projectId;
  const [deskProjectTags] = useCachedQuery(
    queries.projectTagsByProjectId({ projectId: deskProjectId ?? '' }),
    { enabled: !!deskProjectId },
  );
  const deskAvailableTags = useMemo(
    () => Array.from(new Set((deskProjectTags ?? []).map(tag => tag.name))).sort(),
    [deskProjectTags],
  );
  // No Stage control on boards that gate moves client-side (evaluateLinearStageGate) —
  // a bulk bar can't run per-ticket forms/approvals. NON_LINEAR is server-enforced.
  const deskBoardGatesStageMoves = useMemo(() => {
    if (channelBoardDetail?.boardType === BoardType.NON_LINEAR) return false;
    return (channelBoardDetail?.stages ?? []).some(
      stage =>
        (stage.approvers?.length ?? 0) > 0 ||
        (stage.formContextMappings ?? []).some(
          mapping => mapping.contextType === FormContextType.STAGE,
        ),
    );
  }, [channelBoardDetail?.boardType, channelBoardDetail?.stages]);

  const deskBulkStages = useMemo(
    () =>
      deskBoardGatesStageMoves
        ? []
        : availableStages.map(stage => ({
            id: stage.name,
            name: stage.name,
            defaultTicketStatusV2: stage.status,
          })),
    [availableStages, deskBoardGatesStageMoves],
  );

  // A stage's default status must ride along in the same write — see BulkTicketUpdates.stage.
  const deskStageStatusByName = useMemo(
    () => new Map(availableStages.map(stage => [stage.name, stage.status])),
    [availableStages],
  );

  const handleBulkFieldUpdate = useCallback(
    (updates: BulkTicketUpdates): void => {
      if (selectedTicketList.length === 0) return;
      applyBulkUpdates(selectedTicketList, updates);
      clearTicketSelection();
    },
    [applyBulkUpdates, selectedTicketList, clearTicketSelection],
  );

  const handleBulkStageChange = useCallback(
    (name: string): void => {
      const statusV2 = deskStageStatusByName.get(name);
      handleBulkFieldUpdate({ stage: { name, ...(statusV2 ? { statusV2 } : {}) } });
    },
    [deskStageStatusByName, handleBulkFieldUpdate],
  );

  const handleBulkTagsChange = useCallback(
    (tags: string[]): void => {
      if (selectedTicketList.length === 0 || tags.length === 0) return;
      applyBulkTags(selectedTicketList, tags);
      clearTicketSelection();
    },
    [applyBulkTags, selectedTicketList, clearTicketSelection],
  );

  const handleMergeSelectedTickets = useCallback(
    async (parentTicketId: string, ticketIds: string[]): Promise<void> => {
      if (ticketIds.length < 2) return;
      try {
        await Promise.all(
          ticketIds
            .filter(id => id !== parentTicketId)
            .map(id =>
              apiInstance.post(`/tickets/${id}/merge`, { targetTicketId: parentTicketId }),
            ),
        );
        toast.success('Tickets merged');
        const parentTicket = selectedTickets.get(parentTicketId);
        trackDeskOutcome(
          'TICKETS_MERGED',
          parentTicket ?? { id: parentTicketId },
          { deskType: inboxDeskType },
          {
            mergedCount: ticketIds.filter(id => id !== parentTicketId).length,
            parentTicketId,
            surface: 'bulk',
          },
        );
        clearTicketSelection();
        setShowMergeDialog(false);
        if (parentTicket) {
          void navigate(`${supportBase}/${parentTicket.channelId}/${parentTicket.xyneId}`, {
            state: {
              conversationId: parentTicket.conversationId,
              ticketId: parentTicket.id,
              shouldNavigateBack: true,
              trackSource: 'merge',
            },
          });
        }
      } catch (error: unknown) {
        const err = error as {
          response?: { data?: { error?: string; message?: string } };
          message?: string;
        };
        toast.error('Merge failed', {
          description:
            err.response?.data?.error ||
            err.response?.data?.message ||
            err.message ||
            'Unknown error',
        });
      }
    },
    [selectedTickets, clearTicketSelection, navigate, supportBase],
  );

  const [showMergeDialog, setShowMergeDialog] = useState(false);

  const mergeDialogTickets = useMemo(() => {
    // Build the parent-candidate list from the enriched selected-ticket map, which
    // persists across kanban pages — not from the current-page kanbanTickets. Using
    // kanbanTickets here would merge every selected ID while omitting off-page
    // selections as parent candidates, so multi-page selections could never pick an
    // off-page ticket as the parent.
    const selected = Array.from(selectedTickets.values());
    return [...selected].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  }, [selectedTickets]);

  // Mutation for creating email channel
  const createChannelMutation = useMutation({
    mutationFn: async (
      data: CreateChannelFormData & {
        channelType?: 'EMAIL' | 'SLACK' | 'APP' | 'CALL' | 'CHANNELS' | undefined;
        emailDeskOpts?: EmailDeskOpts;
      },
    ) => {
      const { channelType, emailDeskOpts, ...formData } = data;
      const response = await channelService.createChannel(
        formData,
        channelType || 'EMAIL',
        emailDeskOpts ?? { deskType: DeskType.EMAIL },
      );
      return response;
    },
    onSuccess: () => {
      setShowCreateChannelModal(false);
      toast.success('Channel created successfully');
      void queryClient.invalidateQueries({ queryKey: ['app-desk-eligible-apps'] });
      void queryClient.invalidateQueries({ queryKey: ['slack-desk-channels'] });
    },
    onError: (error: Error) => {
      toast.error('Failed to create channel', {
        description: error.message || 'Please try again',
      });
    },
  });

  const handleCreateEmailChannel = (
    data: CreateChannelFormData & {
      connector?: 'google' | 'microsoft' | null;
      channelType?: 'EMAIL' | 'SLACK' | 'APP' | 'CALL' | 'SOCIAL_MEDIA' | 'CHANNELS' | undefined;
      assigneeUserGroupId?: string;
      deskType?: 'EMAIL' | 'DL' | 'SLACK' | 'APP' | 'CALL' | 'SOCIAL_MEDIA' | 'CHANNELS';
      callConnectionId?: string;
      callRoutingKeys?: string[];
      callIsDefault?: boolean;
      dlEmail?: string;
      slackChannelId?: string;
      installedAppId?: string;
      socialProvider?: SocialProvider;
      applications?: Array<{ displayName: string; packageName: string }>;
      serviceAccountKey?: string;
      appStore?: {
        keyId: string;
        privateKey: string;
        applications: Array<{ bundleId: string }>;
      };
      xApp?: XAppKeys;
    },
  ) => {
    const {
      connector,
      deskType,
      callConnectionId,
      callRoutingKeys,
      callIsDefault,
      dlEmail,
      slackChannelId,
      installedAppId,
      socialProvider,
      applications,
      serviceAccountKey,
      appStore,
      xApp,
      channelType: _submittedChannelType,
      ...rest
    } = data;
    const isElectron = typeof window.electronAPI?.openExternal === 'function';

    if (deskType === 'SOCIAL_MEDIA') {
      if (!isOAuthSocialProvider(socialProvider) && !rest.boardId) {
        toast.error('A board is required');
        return;
      }

      // App Store authenticates with a key we hold, so connecting is one request — no redirect.
      if (socialProvider === 'APP_STORE') {
        if (!appStore?.applications?.length) {
          toast.error('At least one bundle ID is required');
          return;
        }
        setIsConnectingReviewDesk(true);
        void connectAppStoreDesk({
          channelName: rest.name,
          keyId: appStore.keyId,
          privateKey: appStore.privateKey,
          applications: appStore.applications,
          projectId: rest.projectId,
          boardId: rest.boardId!,
          ...(rest.assigneeUserGroupId && {
            assigneeUserGroupId: rest.assigneeUserGroupId,
          }),
          visibility: rest.visibility === 'public' ? 'PUBLIC' : 'PRIVATE',
        })
          .then(channelId => {
            setShowCreateChannelModal(false);
            clearChannelConnectedEmailCache(channelId);
            toast.success('App Store desk connected');
            void navigate(`${supportBase}/${channelId}`);
          })
          .catch(error => {
            // Surface the backend's own message: it carries Apple's reason for rejecting the key.
            toast.error(
              (error as { response?: { data?: { error?: string } } })?.response?.data?.error ??
                (error instanceof Error ? error.message : 'Failed to connect App Store desk'),
            );
          })
          .finally(() => setIsConnectingReviewDesk(false));
        return;
      }

      if (socialProvider === 'GOOGLE_PLAY') {
        if (!applications?.length) {
          toast.error('At least one Google Play application is required');
          return;
        }
        if (!serviceAccountKey) {
          toast.error('A service account key is required');
          return;
        }
        setIsConnectingReviewDesk(true);
        void connectGooglePlayDesk({
          serviceAccountKey,
          channelName: rest.name,
          applications,
          projectId: rest.projectId,
          boardId: rest.boardId!,
          ...(rest.assigneeUserGroupId && {
            assigneeUserGroupId: rest.assigneeUserGroupId,
          }),
          visibility: rest.visibility === 'public' ? 'PUBLIC' : 'PRIVATE',
        })
          .then(channelId => {
            setShowCreateChannelModal(false);
            clearChannelConnectedEmailCache(channelId);
            toast.success('Google Play desk connected');
            void navigate(`${supportBase}/${channelId}`);
          })
          .catch(error => {
            toast.error(getApiErrorMessage(error, 'Failed to connect Google Play desk'));
          })
          .finally(() => setIsConnectingReviewDesk(false));
        return;
      }

      // OAuth providers: start sign-in, then hand the browser to the provider. Starting can take
      // seconds (X validates the customer's app keys against X first), so the form is blocked
      // meanwhile.
      const startOAuthDesk = (
        start: () => Promise<string>,
        errorMessage: (error: unknown) => string,
      ): void => {
        setIsConnectingReviewDesk(true);
        void start()
          .then(authUrl => {
            setShowCreateChannelModal(false);
            openOAuthUrl(authUrl);
          })
          .catch(error => toast.error(errorMessage(error)))
          .finally(() => setIsConnectingReviewDesk(false));
      };
      const oauthDeskInput = {
        channelName: rest.name,
        projectId: rest.projectId,
        ...(rest.boardId ? { boardId: rest.boardId } : {}),
        ...(rest.assigneeUserGroupId && { assigneeUserGroupId: rest.assigneeUserGroupId }),
        visibility: rest.visibility === 'public' ? ('PUBLIC' as const) : ('PRIVATE' as const),
        platform: isElectron ? ('electron' as const) : ('web' as const),
      };

      if (socialProvider === 'X') {
        if (!xApp) {
          toast.error('Enter all four X app keys');
          return;
        }
        startOAuthDesk(
          () => startXOAuth({ ...oauthDeskInput, app: xApp }),
          error => xErrorMessage(error, 'Failed to start X authorization'),
        );
        return;
      }

      if (socialProvider === 'INSTAGRAM' || socialProvider === 'FACEBOOK') {
        const isFacebook = socialProvider === 'FACEBOOK';
        startOAuthDesk(
          () => (isFacebook ? startFacebookOAuth : startInstagramOAuth)(oauthDeskInput),
          error =>
            error instanceof Error
              ? error.message
              : `Failed to start ${isFacebook ? 'Facebook' : 'Instagram'} authorization`,
        );
        return;
      }
    }

    if (deskType === 'SLACK') {
      if (!slackChannelId) {
        toast.error('Please select a Slack channel');
        return;
      }
      createChannelMutation.mutate({
        ...rest,
        channelType: 'SLACK',
        emailDeskOpts: { deskType: DeskType.SLACK, slackChannelId },
      });
      return;
    }

    if (deskType === 'APP') {
      if (!installedAppId) {
        toast.error('Please select a Xyne App');
        return;
      }
      createChannelMutation.mutate({
        ...rest,
        channelType: 'APP',
        emailDeskOpts: { deskType: DeskType.APP, installedAppId },
      });
      return;
    }

    if (deskType === 'CHANNELS') {
      if (!installedAppId) {
        toast.error('Please select an app');
        return;
      }
      createChannelMutation.mutate({
        ...rest,
        channelType: 'CHANNELS',
        emailDeskOpts: { deskType: DeskType.CHANNELS, installedAppId },
      });
      return;
    }

    if (deskType === 'CALL') {
      createChannelMutation.mutate({
        ...rest,
        channelType: 'CALL',
        emailDeskOpts: {
          deskType: DeskType.CALL,
          ...(callConnectionId
            ? {
                callConnectionId,
                callRoutingKeys: callRoutingKeys ?? [],
                callIsDefault: callIsDefault === true,
              }
            : {}),
        },
      });
      return;
    }

    if (deskType === 'DL') {
      if (!dlEmail) {
        toast.error('Please select a distribution list');
        return;
      }
      createChannelMutation.mutate({
        ...rest,
        channelType: 'EMAIL',
        emailDeskOpts: { deskType: DeskType.DL, dlEmail },
      });
      return;
    }

    if (connector === 'microsoft') {
      if (isElectron && window.electronAPI?.openExternal) {
        void initDeskChannelOAuth('microsoft', {
          name: rest.name,
          projectId: rest.projectId,
          visibility: rest.visibility,
          ...(rest.description && { description: rest.description }),
          ...(rest.assigneeUserGroupId && { assigneeUserGroupId: rest.assigneeUserGroupId }),
          ...(rest.boardId && { boardId: rest.boardId }),
          platform: 'electron',
        })
          .then(authUrl => {
            window.electronAPI?.openExternal(authUrl);
            setShowCreateChannelModal(false);
          })
          .catch(error => {
            toast.error(error instanceof Error ? error.message : 'Failed to start Microsoft OAuth');
          });
      } else {
        const params = new URLSearchParams({
          name: rest.name,
          projectId: rest.projectId,
          visibility: rest.visibility,
        });
        if (rest.description) {
          params.set('description', rest.description);
        }
        if (rest.assigneeUserGroupId) {
          params.set('assigneeUserGroupId', rest.assigneeUserGroupId);
        }
        if (rest.boardId) {
          params.set('boardId', rest.boardId);
        }
        const microsoftUrl = `${API_BASE_URL}/integrations/microsoft/connect?${params.toString()}`;
        window.location.href = microsoftUrl;
      }
      return;
    }

    if (connector === 'google') {
      if (isElectron && window.electronAPI?.openExternal) {
        void initDeskChannelOAuth('google', {
          name: rest.name,
          projectId: rest.projectId,
          visibility: rest.visibility,
          ...(rest.description && { description: rest.description }),
          ...(rest.assigneeUserGroupId && { assigneeUserGroupId: rest.assigneeUserGroupId }),
          ...(rest.boardId && { boardId: rest.boardId }),
          platform: 'electron',
        })
          .then(authUrl => {
            window.electronAPI?.openExternal(authUrl);
            setShowCreateChannelModal(false);
          })
          .catch(error => {
            toast.error(error instanceof Error ? error.message : 'Failed to start Google OAuth');
          });
      } else {
        const params = new URLSearchParams({
          name: rest.name,
          projectId: rest.projectId,
          visibility: rest.visibility,
        });
        if (rest.description) {
          params.set('description', rest.description);
        }
        if (rest.assigneeUserGroupId) {
          params.set('assigneeUserGroupId', rest.assigneeUserGroupId);
        }
        if (rest.boardId) {
          params.set('boardId', rest.boardId);
        }
        const googleUrl = `${API_BASE_URL}/integrations/google/connect?${params.toString()}`;
        window.location.href = googleUrl;
      }
      return;
    }

    createChannelMutation.mutate(rest);
  };

  // `trackSource` names the surface the open came from (kanban_card, inbox_row,
  // table_row, calendar); SUPPORT_TICKET_VIEWED reads it off the router state.
  // A new tab has no state, so the source rides the URL as ?src= instead.
  const handleTicketClick = useCallback(
    (e: React.MouseEvent | KeyboardEvent, ticket: Ticket, trackSource = 'inbox_row') => {
      const isCmdClick = 'metaKey' in e && (e.metaKey || e.ctrlKey);
      const ticketData = ticket as SupportTicket;
      const ticketUrl = `${supportBase}/${ticketData.channelId}/${ticketData.xyneId}`;

      // Only open in new tab on desktop when Cmd/Ctrl+Click is pressed
      if (!isMobile && isCmdClick) {
        window.open(`${ticketUrl}?src=new_tab`, '_blank');
        return;
      }

      if (dockTicketFromList(ticketData)) {
        return;
      }

      // Pass ticket details via router state for an instant first paint;
      // SupportTicketDetail also falls back to a fetch by xyneId when state
      // is absent (direct URL load / refresh).
      void navigate(ticketUrl, {
        state: {
          conversationId: ticketData.conversationId,
          ticketId: ticketData.id,
          shouldNavigateBack: true,
          trackSource,
        },
      });
    },
    [navigate, isMobile, supportBase, dockTicketFromList],
  );

  // Saved compose drafts for the current channel that aren't currently open as a
  // window — shown in the Drafts banner and the Drafts view. Server-backed (synced).
  const savedDrafts = useMemo<ComposeDraftRecord[]>(() => {
    if (!selectedChannelId) return [];
    const openIds = new Set(composeInstances.map(i => i.id));
    return composeDraftRows
      .filter(d => !openIds.has(d.id))
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [selectedChannelId, composeInstances, composeDraftRows]);

  const toggleDeskExpanded = useCallback((id: string): void => {
    setExpandedDeskIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const lastSelectedDeskRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedChannelId || !isSelectedChannelJoined) {
      lastSelectedDeskRef.current = null;
      return;
    }
    const prev = lastSelectedDeskRef.current;
    lastSelectedDeskRef.current = selectedChannelId;
    if (prev === selectedChannelId) return;
    setExpandedDeskIds(prevSet => {
      const next = new Set(prevSet);
      if (prev) next.delete(prev);
      next.add(selectedChannelId);
      return next;
    });
  }, [selectedChannelId, isSelectedChannelJoined]);

  // Plain desk selection: return to the normal ticket list for the channel.
  const selectDesk = useCallback(
    (id: string): void => {
      setSelectedChannelId(id);
      // Clicking a channel lands on its Inbox (Gmail-style default) and expands its
      // folder subtree if it was collapsed.
      setSelectedFolder({ key: 'inbox', label: 'Inbox' });
      setExpandedDeskIds(prev => {
        if (prev.has(id)) return prev;
        const next = new Set(prev);
        next.add(id);
        return next;
      });
      setSelectedLabel(null);
    },
    [setSelectedChannelId],
  );

  // A label is just another filter dimension on the same ticket list: selecting one opens
  // the normal ticket list (list view) scoped to that label, so it gets the full Inbox
  // experience (rich rows, filters, view toggles, pagination) rather than a bare panel.
  const openLabel = useCallback(
    (channelId: string, labelId: string, labelName: string): void => {
      setSelectedChannelId(channelId);
      setSelectedLabel({ id: labelId, name: labelName });
      setViewMode('list');
      if (filters.conversationLabelId) {
        handleFilterChange('conversationLabelId', undefined);
      }
    },
    [setSelectedChannelId, filters.conversationLabelId, handleFilterChange],
  );

  const handleDeletedLabel = useCallback(
    (labelId: string): void => {
      if (selectedLabel?.id !== labelId) return;
      setSelectedLabel(null);
      setViewMode('list');
    },
    [selectedLabel?.id],
  );

  const openMailbox = useCallback(
    (channelId: string, folder: MailboxFolder, label: string): void => {
      setSelectedChannelId(channelId);
      setSelectedFolder({ key: folder, label });
      setSelectedLabel(null);
      // Folders filter the base ticket LIST in place. The kanban board doesn't apply the
      // folder, so selecting a folder switches to list view to avoid silently ignoring it.
      setViewMode('list');
    },
    [setSelectedChannelId],
  );

  // New activity since the user last looked, on a desk that is neither open nor muted. Its
  // row goes bold, and a closed type group holding it counts it.
  const isDeskUnread = (c: (typeof sortedEmailChannels)[number]): boolean => {
    const status = statusByChannelId.get(c.id);
    return (
      selectedChannelId !== c.id &&
      status?.desktopNotificationLevel !== NotificationLevel.NONE &&
      !!status?.lastViewedAt &&
      !!c.channelStats?.lastActivityAt &&
      c.channelStats.lastActivityAt > status.lastViewedAt
    );
  };

  const renderChannelRow = (
    c: (typeof sortedEmailChannels)[number],
    // Inside a type group, a badge naming that type repeats the group's name, so it is left
    // off. A social desk keeps its Instagram, Facebook or X badge.
    groupLabel?: string,
  ): ReactElement => {
    const isPrivate = c.visibility === ChannelVisibility.PRIVATE;
    // The type's own badge, which its group's header wears too, unless a social desk names
    // its platform.
    const typeGroup = deskTypeGroupOf(c.type);
    const socialSource = c.type === ChannelType.SOCIAL_MEDIA ? socialSourceTypes[c.id] : undefined;
    const deskSource =
      socialSource === 'instagram'
        ? {
            label: 'Instagram',
            className: 'bg-pink-100 text-pink-700 dark:bg-pink-500/20 dark:text-pink-200',
          }
        : socialSource === 'facebook'
          ? {
              label: 'Facebook',
              className: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-200',
            }
          : socialSource === SOCIAL_MEDIA_SOURCE_TYPE.X
            ? {
                label: 'X',
                className: 'bg-zinc-200 text-zinc-800 dark:bg-zinc-500/20 dark:text-zinc-100',
              }
            : { label: typeGroup.label, className: typeGroup.badgeClassName };
    const isJoined = joinedChannelIds.has(c.id);
    // Labels apply to every desk type; mailbox folders come in two forms — the full email
    // set for email desks and a single "All items" entry for Slack, App, Call and social
    // desks. Folders and labels share this one expandable subtree.
    const hasMailboxFolders = c.type === ChannelType.EMAIL;
    const hasBasicFolders = !hasMailboxFolders;
    const canExpandDesk = isJoined;
    const isExpanded = canExpandDesk && expandedDeskIds.has(c.id);
    const isActive = selectedChannelId === c.id;
    const shouldShowBold = isDeskUnread(c);
    return (
      <div key={c.id}>
        <div
          aria-current={isActive ? 'true' : undefined}
          role='button'
          tabIndex={0}
          className={cn(
            'flex items-center gap-3 h-9 mt-px group rounded-[10px] px-3 border border-transparent cursor-pointer transition-colors',
            // The active highlight lives on the selected mailbox folder (Inbox) in the
            // subtree below, not on the channel header — so the channel row only gets text
            // emphasis when active, not a background.
            isActive
              ? 'text-sidebar-accent-foreground font-medium'
              : 'text-sidebar-foreground hover:text-sidebar-accent-foreground hover:bg-sidebar-accent',
          )}
          onClick={() => selectDesk(c.id)}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              selectDesk(c.id);
            }
          }}
          data-track-category='Support'
          data-track-name='SelectEmailChannel'
          data-track-metadata={JSON.stringify({ to: c.id, from: selectedChannelId })}
        >
          <span className='flex items-center gap-1 shrink-0'>
            {canExpandDesk ? (
              <button
                type='button'
                onClick={e => {
                  e.stopPropagation();
                  toggleDeskExpanded(c.id);
                }}
                className='size-4 flex items-center justify-center shrink-0 rounded'
                aria-label={isExpanded ? 'Collapse desk' : 'Expand desk'}
                data-track-category='Support'
                data-track-name='ToggleDeskExpand'
              >
                {isExpanded ? (
                  <ChevronDown size={12} strokeWidth={2.33} />
                ) : (
                  <ChevronRight size={12} strokeWidth={2.33} />
                )}
              </button>
            ) : (
              <span className='size-4 shrink-0' />
            )}
            <span className='size-4 flex items-center justify-center shrink-0'>
              {isPrivate ? <Lock size={14} /> : <Hash size={14} />}
            </span>
          </span>
          <span
            className={cn(
              'text-sm flex-1 truncate min-w-0',
              shouldShowBold && 'font-semibold! text-sidebar-unread-foreground',
            )}
            style={shouldShowBold ? { fontWeight: 700 } : undefined}
          >
            {c.name?.trim() || 'Unnamed Channel'}
          </span>
          {deskSource.label !== groupLabel && (
            <Badge variant='secondary' className={cn(DESK_TYPE_BADGE_CLASS, deskSource.className)}>
              {deskSource.label}
            </Badge>
          )}
        </div>
        {isExpanded && (
          <div className='mt-0.5 ml-3 pl-2 border-l border-border/60 flex flex-col gap-1'>
            {hasMailboxFolders && (
              <>
                <DeskMailboxSidebar
                  activeFolder={
                    selectedChannelId === c.id && viewMode === 'list' && !selectedLabel
                      ? selectedFolder.key
                      : null
                  }
                  onSelectFolder={(folder, label) => openMailbox(c.id, folder, label)}
                />
                <DeskDraftSubtree
                  activeFolder={
                    selectedChannelId === c.id && viewMode === 'list' && !selectedLabel
                      ? selectedFolder.key === 'drafts'
                        ? 'userDrafts'
                        : selectedFolder.key === 'sent'
                          ? 'userSent'
                          : null
                      : null
                  }
                  // Drafts and Sent are both folders on the ticket list (reply drafts / sent
                  // emails roll up to their tickets); route them through openMailbox for the
                  // same rich rows as Inbox. Compose drafts (no ticket) surface via the banner.
                  onOpenUserDrafts={() => openMailbox(c.id, 'drafts', 'Drafts')}
                  onOpenUserSent={() => openMailbox(c.id, 'sent', 'Sent')}
                />
              </>
            )}
            {hasBasicFolders && (
              <DeskMailboxSidebar
                variant='basic'
                // The basic subtree is a single "All items" row — the effective folder
                // for any non-email desk — so it highlights exactly when the channel
                // is selected in list mode with no label selected.
                activeFolder={
                  selectedChannelId === c.id && viewMode === 'list' && !selectedLabel ? 'all' : null
                }
                onSelectFolder={(folder, label) => openMailbox(c.id, folder, label)}
              />
            )}
            <DeskLabelsSidebar
              channelId={c.id}
              isMember={isJoined}
              activeLabelId={selectedChannelId === c.id && selectedLabel ? selectedLabel.id : null}
              onSelectLabel={(labelId, labelName) => openLabel(c.id, labelId, labelName)}
              onDeletedLabel={handleDeletedLabel}
              labelUnreadFilters={labelUnreadFilters}
            />
          </div>
        )}
      </div>
    );
  };

  const visibleComposeInstances =
    isSelectedChannelJoined && !COMPOSE_DISABLED_CHANNEL_TYPES.has(selectedChannelFull?.type)
      ? composeInstances.filter(inst => inst.channelId === selectedChannelId)
      : [];
  const isTicketDockShown = !isMobile && ticketDock.tickets.length > 0;

  return (
    <div
      data-testid='support-page'
      className='h-full flex flex-col relative overflow-hidden'
      // A click or focus anywhere on the page hands the keyboard back from the dock.
      // A docked window's own capture handler runs after this one and takes it.
      {...(ticketDock.tickets.length > 0 && {
        onPointerDownCapture: ticketDock.deactivate,
        onFocusCapture: ticketDock.deactivate,
      })}
    >
      <ResizableGroup
        orientation='horizontal'
        className='flex-1 overflow-hidden'
        autoSaveId='support-panel-layout'
        panelIds={
          ticketId
            ? ['ticket-detail']
            : isSidebarOpen && !isSettingsOpen
              ? ['sidebar', 'main']
              : ['main']
        }
      >
        {isSidebarOpen && !isSettingsOpen && !ticketId && (
          <>
            <Panel
              id='sidebar'
              defaultSize={SUPPORT_SIDEBAR_DEFAULT_WIDTH}
              minSize={SUPPORT_SIDEBAR_MIN_WIDTH}
              maxSize={SUPPORT_SIDEBAR_MAX_WIDTH}
              groupResizeBehavior='preserve-pixel-size'
            >
              <div
                className={cn(
                  'h-full w-full flex flex-col outline-hidden',
                  isMobile && 'bg-sidebar',
                )}
              >
                <div className='w-full h-[52px] shrink-0'>
                  <AppNavigator />
                </div>
                <div className='flex-1 min-h-0 px-3 pt-3 pb-12 sm:pb-0 flex flex-col border-t border-sidebar-border-muted'>
                  {/* Header */}
                  <div className='flex pt-2 pb-3 px-2 h-10 items-center justify-between mb-2'>
                    <h2 className='text-base font-semibold leading-normal text-sidebar-accent-foreground'>
                      Desks
                    </h2>
                    <div className='flex items-center gap-1'>
                      <button
                        onClick={() => setShowCreateChannelModal(true)}
                        className='p-1 rounded-md text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
                        aria-label='Create channel'
                        title='Create channel'
                        data-track-category='Support'
                        data-track-name='CreateChannelOpen'
                      >
                        <Plus className='size-4' />
                      </button>
                      <button
                        onClick={() => setShowDeskIntegrationsModal(true)}
                        className='p-2 hover:bg-muted rounded-md transition-colors'
                        aria-label='Desk Integrations'
                        title='Desk Integrations'
                        data-track-category='Support'
                        data-track-name='OpenDeskIntegrations'
                      >
                        <Plug className='size-4 text-muted-foreground' />
                      </button>
                      <button
                        onClick={() => setIsSidebarOpen(false)}
                        className='p-1 rounded-md text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
                        aria-label='Collapse sidebar'
                        title='Collapse sidebar'
                        data-track-category='Support'
                        data-track-name='CollapseChannelsSidebar'
                      >
                        <ChevronLeft className='size-4' />
                      </button>
                    </div>
                  </div>
                  {/* Tickets shortcut — jumps to the Projects/Tickets board.
                    Replaces the old rail icon; gated on TICKETS READ access or above. */}
                  {canAccessProjects && (
                    <div className='shrink-0'>
                      <button
                        onClick={() => void navigate('/projects')}
                        className='flex items-center justify-start gap-3 w-full px-3 py-2 text-sm font-medium tracking-[-0.14px] rounded-[10px] border border-transparent transition-colors text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
                        aria-label='Go to Tickets'
                        title='Tickets'
                        data-track-category='Support'
                        data-track-name='OpenTicketsFromSupport'
                      >
                        <span className='size-4 flex items-center justify-center shrink-0'>
                          <TicketIcon className='size-4' />
                        </span>
                        <span className='flex-1 min-w-0 text-left truncate block'>My Tickets</span>
                      </button>
                    </div>
                  )}
                  <div className='py-3 w-full' />
                  {/* Scrollable channel list */}
                  <div className='flex-1 min-h-0 overflow-y-scroll no-scrollbar pb-[calc(2.5rem+env(safe-area-inset-bottom))] px-0.5 pt-1 outline-hidden'>
                    {sortedEmailChannels.length === 0 ? (
                      <div className='flex flex-col items-center justify-center h-32 text-sidebar-foreground text-sm px-4 text-center'>
                        No channels available
                      </div>
                    ) : (
                      <div className='space-y-4'>
                        {starredEmailChannels.length > 0 && (
                          <div>
                            <div className='flex items-center h-7 px-3 text-sidebar-foreground text-xs font-medium'>
                              Starred
                            </div>
                            {starredEmailChannels.map(c => renderChannelRow(c))}
                          </div>
                        )}
                        {joinedEmailChannels.length > 0 && (
                          <div>
                            <div className='flex items-center h-7 px-3 text-sidebar-foreground text-xs font-medium'>
                              Joined
                            </div>
                            <DeskTypeGroups
                              scope='joined'
                              desks={joinedEmailChannels}
                              activeDeskId={selectedChannelId}
                              isUnread={isDeskUnread}
                              renderDesk={(c, group) => renderChannelRow(c, group.label)}
                            />
                          </div>
                        )}
                        {notJoinedEmailChannels.length > 0 && (
                          <div>
                            <div className='flex items-center h-7 px-3 text-sidebar-foreground text-xs font-medium'>
                              Not joined
                            </div>
                            <DeskTypeGroups
                              scope='notJoined'
                              desks={notJoinedEmailChannels}
                              activeDeskId={selectedChannelId}
                              isUnread={isDeskUnread}
                              renderDesk={(c, group) => renderChannelRow(c, group.label)}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </Panel>
            <Separator className='w-[2px] transition-colors cursor-col-resize flex items-center justify-center group'>
              <div className='w-[2px] h-full bg-sidebar-divider group-hover:bg-primary group-active:bg-primary'></div>
            </Separator>
          </>
        )}
        {/* `main` has no size constraints — the pixel-pinned sidebar takes its width and
            this panel grows to fill the rest. A percentage min/max here would fight the
            pin and force the sidebar to scale with the window again. */}
        {!ticketId && (
          <Panel id='main'>
            <div className='h-full flex flex-col relative bg-background'>
              <div className='shrink-0 relative border-b border-border'>
                <div
                  className={cn(
                    'flex flex-col w-full transition-opacity duration-150',
                    selectedTicketIds.size > 0 && 'opacity-0 pointer-events-none',
                  )}
                >
                  <div className='flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4 min-w-0'>
                    <div className='flex items-center gap-2 text-foreground min-w-0 flex-1'>
                      {!isSidebarOpen && (
                        <button
                          onClick={() => setIsSidebarOpen(true)}
                          className='p-1.5 rounded hover:bg-muted text-muted-foreground transition-colors mr-1'
                          title='Open Channels'
                          aria-label='Open Channels'
                          data-track-category='Support'
                          data-track-name='OpenChannelsSidebar'
                        >
                          <ChevronRight size={16} />
                        </button>
                      )}
                      {selectedChannelId &&
                        selectedChannelId !== ALL_CHANNELS_ID &&
                        isSelectedChannelJoined && (
                          <Tooltip content={isSelectedChannelStarred ? 'Unstar' : 'Star'}>
                            <Button
                              variant='ghost'
                              size='sm'
                              onClick={e => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleToggleSelectedChannelStar();
                              }}
                              className='h-7 w-7 rounded-lg shrink-0 text-muted-foreground hover:text-foreground'
                              aria-label={isSelectedChannelStarred ? 'Unstar desk' : 'Star desk'}
                              data-track-category='Support'
                              data-track-name='ToggleStarChannel'
                              data-track-metadata={JSON.stringify({
                                channelId: selectedChannelId,
                                isStarred: isSelectedChannelStarred,
                              })}
                            >
                              <Star
                                size={16}
                                variant={isSelectedChannelStarred ? 'Solid' : 'Stroke'}
                                className={isSelectedChannelStarred ? 'text-status-pending' : ''}
                              />
                            </Button>
                          </Tooltip>
                        )}
                      {selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID ? (
                        <Tooltip content='Get channel details' side='bottom' delayDuration={500}>
                          <button
                            onClick={() => {
                              setInfoDefaultTab('about');
                              setIsInfoOpen(true);
                            }}
                            className='text-base font-semibold tracking-[-0.32px] flex items-center gap-2 min-w-0 px-1.5 py-0.5 rounded-md hover:bg-muted transition-colors duration-100'
                            data-track-category='Support'
                            data-track-name='OpenChannelInfo'
                          >
                            <span className='shrink-0 inline-flex items-center leading-none'>
                              {selectedChannelFull ? (
                                <ChannelIcon channel={selectedChannelFull} />
                              ) : (
                                <Hashtag size={16} />
                              )}
                            </span>
                            <span className='truncate'>{selectedChannelName}</span>
                          </button>
                        </Tooltip>
                      ) : (
                        <span className='flex items-center gap-2 min-w-0 px-1.5 py-0.5'>
                          <Hashtag size={16} className='shrink-0' />
                          <span className='truncate'>{selectedChannelName}</span>
                        </span>
                      )}
                      {selectedLabel && (
                        <span className='ml-1 flex shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground'>
                          <TagIcon size={12} className='shrink-0' />
                          <span className='max-w-[160px] truncate'>{selectedLabel.name}</span>
                        </span>
                      )}
                    </div>
                    <div className='flex items-center gap-2 shrink-0'>
                      {selectedChannelId &&
                        selectedChannelId !== ALL_CHANNELS_ID &&
                        isSelectedChannelJoined && (
                          <DeskAppsMenu
                            channelId={selectedChannelId}
                            deskApps={deskApps}
                            canManage={canManageDeskApps}
                            activeAppId={openDeskAppId}
                            onOpenApp={appId => showDeskApp(appId, false)}
                          />
                        )}
                      {selectedChannelId &&
                        selectedChannelId !== ALL_CHANNELS_ID &&
                        selectedChannelFull && (
                          <Button
                            variant='outline'
                            size='sm'
                            className='rounded-[10px] border-border hover:bg-muted text-muted-foreground'
                            onClick={() => {
                              setInfoDefaultTab('members');
                              setIsInfoOpen(true);
                            }}
                            data-track-category='Support'
                            data-track-name='ViewMembers'
                            data-track-metadata={JSON.stringify({ channelId: selectedChannelId })}
                            title='View members'
                          >
                            <Users2 size={16} />
                            <span>{selectedChannelFull.channelStats?.participantCount ?? 0}</span>
                          </Button>
                        )}
                      {canRefetch &&
                        isSelectedChannelJoined &&
                        !isInstagramDesk &&
                        (isDlDesk ||
                          isSocialMediaDesk ||
                          isFetchSourcesLoading ||
                          isFetchSourcesError ||
                          anyFetchSource) &&
                        (isDlDesk ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <span>
                                <Tooltip content={dlMemberSyncTooltip} side='bottom'>
                                  <button
                                    aria-label={dlMemberSyncTooltip}
                                    disabled={isRefetching}
                                    className={cn(
                                      'p-1.5 rounded transition-colors text-muted-foreground hover:text-foreground hover:bg-muted',
                                      isRefetching && 'opacity-60 cursor-not-allowed',
                                    )}
                                    data-track-category='Support'
                                    data-track-name='SyncDropdown'
                                  >
                                    <RefreshCw
                                      size={16}
                                      className={cn(
                                        (isRefetching || isDlMemberSyncing) && 'animate-spin',
                                      )}
                                    />
                                  </button>
                                </Tooltip>
                              </span>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align='end' className='w-80'>
                              <DropdownMenuItem
                                onClick={() => {
                                  setFetchTarget(undefined);
                                  setShowRefetchDialog(true);
                                }}
                                data-track-category='Support'
                                data-track-name='OPEN_EMAIL_REFETCH_DIALOG'
                              >
                                <RefreshCw size={14} className='mr-2 shrink-0' />
                                <span className='flex min-w-0 flex-1 items-center justify-between gap-3'>
                                  <span className='truncate'>
                                    {dlHasApps
                                      ? 'Fetch latest emails & app data'
                                      : 'Fetch latest emails'}
                                  </span>
                                  <Tooltip
                                    content={
                                      dlHasApps
                                        ? 'Fetch recent emails from the connected shared mailbox and history from the connected apps for this desk.'
                                        : 'Fetch recent emails from the connected shared mailbox for this desk.'
                                    }
                                    side='left'
                                    className='max-w-72'
                                  >
                                    <InfoIcon
                                      size={13}
                                      className='shrink-0 text-muted-foreground'
                                      onClick={event => event.stopPropagation()}
                                    />
                                  </Tooltip>
                                </span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => {
                                  if (!isDlMemberSyncing) setShowDlMemberSyncDialog(true);
                                }}
                                data-track-category='Support'
                                data-track-name='OPEN_DL_MEMBER_SYNC_DIALOG'
                                disabled={isDlMemberSyncing}
                              >
                                <UserPlus size={14} className='mr-2 shrink-0' />
                                <span className='flex min-w-0 flex-1 items-center justify-between gap-3'>
                                  <span className='truncate'>
                                    {isDlMemberSyncing
                                      ? 'Older email sync in progress'
                                      : 'Sync older emails'}
                                  </span>
                                  <Tooltip
                                    content='Fetch emails sent to this distribution list before the shared mailbox was added. Sign in with a member mailbox that has the older emails.'
                                    side='left'
                                    className='max-w-72'
                                  >
                                    <InfoIcon
                                      size={13}
                                      className='shrink-0 text-muted-foreground'
                                      onClick={event => event.stopPropagation()}
                                    />
                                  </Tooltip>
                                </span>
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : hasMultipleFetchSources || (isSocialMediaDesk && anyFetchSource) ? (
                          <FetchSourcePicker
                            sources={fetchSources ?? []}
                            leadingAction={
                              isSocialMediaDesk
                                ? {
                                    label: isFacebookDesk
                                      ? 'Fetch from Facebook'
                                      : isXDesk
                                        ? 'Fetch from X'
                                        : 'Fetch reviews',
                                    // No sourceId => the hook routes to the
                                    // review sync; the dialog supplies the range.
                                    onSelect: () => {
                                      setFetchTarget(undefined);
                                      setShowRefetchDialog(true);
                                    },
                                  }
                                : undefined
                            }
                            onSelect={(sourceId, sourceName) => {
                              setFetchTarget(sourceId ? { sourceId, sourceName } : undefined);
                              setShowRefetchDialog(true);
                            }}
                          >
                            <button
                              disabled={isRefetching || isFetchSourcesLoading}
                              aria-label='Fetch data'
                              className={cn(
                                'p-1.5 rounded transition-colors text-muted-foreground hover:text-foreground hover:bg-muted',
                                isRefetching && 'opacity-60 cursor-not-allowed',
                              )}
                              data-track-category='Support'
                              data-track-name='RefetchExternalSource'
                              data-track-metadata={JSON.stringify({
                                channelId: refetchChannelId,
                              })}
                            >
                              <RefreshCw size={16} className={cn(isRefetching && 'animate-spin')} />
                            </button>
                          </FetchSourcePicker>
                        ) : (
                          <Tooltip
                            content={
                              isRefetching
                                ? 'Fetching latest…'
                                : isFacebookDesk
                                  ? 'Fetch from Facebook'
                                  : isXDesk
                                    ? 'Fetch from X'
                                    : isSocialMediaDesk
                                      ? 'Fetch reviews'
                                      : isCallDesk
                                        ? 'Fetch missed calls'
                                        : 'Fetch latest emails'
                            }
                            side='bottom'
                          >
                            <button
                              aria-label={
                                isRefetching
                                  ? 'Fetching latest…'
                                  : isFacebookDesk
                                    ? 'Fetch from Facebook'
                                    : isXDesk
                                      ? 'Fetch from X'
                                      : isSocialMediaDesk
                                        ? 'Fetch reviews'
                                        : isCallDesk
                                          ? 'Fetch missed calls'
                                          : 'Fetch latest emails'
                              }
                              onClick={() => {
                                // Single-source desks skip the picker but still
                                // get a titled dialog (and exact-source fetch).
                                // Review desks land here with no listed source
                                // and fall through to the review sync, which
                                // now takes a range like every other fetch.
                                const only = fetchSources?.[0];
                                setFetchTarget(
                                  fetchSources?.length === 1 && only
                                    ? { sourceId: only.sourceId, sourceName: only.displayName }
                                    : undefined,
                                );
                                setShowRefetchDialog(true);
                              }}
                              disabled={isRefetching || isFetchSourcesLoading}
                              className={cn(
                                'p-1.5 rounded transition-colors text-muted-foreground hover:text-foreground hover:bg-muted',
                                isRefetching && 'opacity-60 cursor-not-allowed',
                              )}
                              data-track-category='Support'
                              data-track-name='RefetchExternalSource'
                              data-track-metadata={JSON.stringify({ channelId: refetchChannelId })}
                            >
                              <RefreshCw size={16} className={cn(isRefetching && 'animate-spin')} />
                            </button>
                          </Tooltip>
                        ))}
                      {isSelectedChannelJoined && selectedChannelId !== ALL_CHANNELS_ID && (
                        <Tooltip content='Ask AI' side='bottom'>
                          <button
                            aria-label='Ask AI'
                            onClick={() => {
                              if (!selectedChannelId) return;
                              xyneAIActor.send({
                                type: 'OPEN',
                                channelId: selectedChannelId,
                                trackSource: 'support_screen',
                              });
                            }}
                            className='p-1.5 rounded transition-colors text-muted-foreground hover:text-foreground hover:bg-accent'
                            data-track-category='Support'
                            data-track-name='OPEN_XYNE_AI'
                            data-track-metadata={JSON.stringify({ channelId: selectedChannelId })}
                          >
                            <XyneAIStar />
                          </button>
                        </Tooltip>
                      )}
                      {insightsSections.length > 0 && (
                        <Tooltip content='Insights' side='bottom'>
                          <button
                            type='button'
                            aria-label='Insights'
                            onClick={() => {
                              if (activeInsightsSection) closeInsights();
                              else showInsights(insightsSections[0] ?? null, false);
                            }}
                            className={cn(
                              'p-1.5 rounded transition-colors',
                              activeInsightsSection
                                ? 'bg-muted text-foreground'
                                : 'text-muted-foreground hover:text-foreground hover:bg-accent',
                            )}
                            data-track-category='Support'
                            data-track-name='OpenDeskInsights'
                            data-track-metadata={JSON.stringify({ channelId: selectedChannelId })}
                          >
                            <BarChart3 size={16} />
                          </button>
                        </Tooltip>
                      )}
                      {isSelectedChannelJoined && selectedChannelId && (
                        <Tooltip content='Canvases' side='bottom'>
                          <button
                            type='button'
                            aria-label='Canvases'
                            onClick={() => goCanvases(showCanvases ? '' : 'canvases')}
                            className={cn(
                              'p-1.5 rounded transition-colors',
                              showCanvases
                                ? 'bg-muted text-foreground'
                                : 'text-muted-foreground hover:text-foreground hover:bg-accent',
                            )}
                            data-track-category='Support'
                            data-track-name='OpenChannelCanvases'
                          >
                            <File02Text size={16} />
                          </button>
                        </Tooltip>
                      )}
                      {isSelectedChannelJoined && (
                        <button
                          onClick={() => {
                            if (isSettingsOpen) {
                              void navigate(-1);
                            } else {
                              const base = selectedChannelId
                                ? `${supportBase}/${selectedChannelId}`
                                : supportBase;
                              void navigate(`${base}?settings=open`);
                            }
                          }}
                          className={cn(
                            'p-1.5 rounded transition-colors',
                            isSettingsOpen
                              ? 'bg-muted text-foreground'
                              : 'text-muted-foreground hover:text-foreground hover:bg-accent',
                          )}
                          title='Inbox settings'
                          aria-label='Inbox settings'
                          data-track-category='Support'
                          data-track-name='ToggleInboxSettings'
                        >
                          <Settings size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div
                    ref={filterRowRef}
                    className={cn(
                      'relative flex h-14 shrink-0 items-center justify-between gap-2 px-4 min-w-0',
                      // Ticket filters mean nothing while a desk app stands in for the list.
                      (openDeskAppId || showCanvases) && 'hidden',
                    )}
                  >
                    {isSelectedChannelJoined && (
                      <div
                        aria-hidden
                        className='pointer-events-none invisible absolute left-0 top-0 -z-10 flex items-center gap-2'
                      >
                        <div ref={filterTwinRef} className='flex items-center gap-2'>
                          <DeskFilterTrigger id='assignee' active={hasAssigneeFilter} />
                          <DeskFilterTrigger id='priority' active={hasPriorityFilter} />
                          <DeskFilterTrigger id='stages' active={hasStagesFilter} />
                        </div>
                        {(viewMode === 'table' || viewMode === 'list') && (
                          <>
                            <div ref={columnsWideTwinRef} className='flex items-center'>
                              <Button
                                variant='outline'
                                size='sm'
                                className='rounded-[10px] border-border text-muted-foreground'
                              >
                                <div className='flex items-center gap-1.5'>
                                  <Columns3 className='w-3.5 h-3.5' />
                                  <span className='font-medium'>Columns</span>
                                </div>
                              </Button>
                            </div>
                            <div ref={columnsNarrowTwinRef} className='flex items-center'>
                              <Button
                                aria-label='Columns'
                                variant='outline'
                                size='sm'
                                className='rounded-[10px] border-border text-muted-foreground'
                              >
                                <div className='flex items-center gap-1.5'>
                                  <Columns3 className='w-3.5 h-3.5' />
                                </div>
                              </Button>
                            </div>
                          </>
                        )}
                        <div ref={filterStaticLeftRef} className='flex items-center gap-2'>
                          {selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID && (
                            <span className='p-1.5'>
                              <Search size={16} />
                            </span>
                          )}
                          <Button
                            variant='outline'
                            size='sm'
                            className='rounded-[10px] border-border text-muted-foreground'
                          >
                            <div className='flex items-center gap-1.5'>
                              <ListFilter className='w-3 h-3 font-medium' />
                              <span className='font-medium'>More Filters</span>
                              <span className='w-1.5 h-1.5 rounded-full' />
                            </div>
                          </Button>
                          {hasAnyFilterActive && (
                            <Button
                              variant='outline'
                              size='sm'
                              className='rounded-[10px] border-border text-muted-foreground'
                            >
                              <div className='flex items-center gap-1.5'>
                                <X className='w-3 h-3' />
                                <span className='font-medium'>Clear</span>
                              </div>
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                    <div className='flex items-center gap-2 min-w-0 flex-1 overflow-hidden'>
                      {selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID && (
                        <Tooltip content='Search emails' side='bottom'>
                          <button
                            aria-label='Search emails'
                            onClick={() => invokeShortcut('mod+f')}
                            className='p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors'
                            data-track-category='Support'
                            data-track-name='OpenDeskSearch'
                            data-track-metadata={JSON.stringify({
                              ...deskClickMetadata,
                              trigger: 'button',
                            })}
                          >
                            <Search size={16} />
                          </button>
                        </Tooltip>
                      )}
                      {isSelectedChannelJoined && (
                        <>
                          {isFilterVisibleOnBar('assignee') && (
                            <Popover.Root open={assigneeOpen} onOpenChange={setAssigneeOpen}>
                              <Popover.Trigger asChild>
                                <DeskFilterTrigger
                                  id='assignee'
                                  active={hasAssigneeFilter}
                                  open={assigneeOpen}
                                />
                              </Popover.Trigger>
                              <Popover.Content
                                side='bottom'
                                align='start'
                                sideOffset={6}
                                className='z-60 min-w-[200px] bg-background border border-border rounded-lg shadow-lg'
                              >
                                <UserSubmenu
                                  key='assignee-popover-submenu'
                                  selectedUsers={filters.assignee || []}
                                  onChange={(users: string[]) =>
                                    handleFilterChange('assignee', users)
                                  }
                                  label='Assignee'
                                  includeUnassigned
                                />
                              </Popover.Content>
                            </Popover.Root>
                          )}

                          {isFilterVisibleOnBar('priority') && (
                            <Popover.Root open={priorityOpen} onOpenChange={setPriorityOpen}>
                              <Popover.Trigger asChild>
                                <DeskFilterTrigger
                                  id='priority'
                                  active={hasPriorityFilter}
                                  open={priorityOpen}
                                />
                              </Popover.Trigger>
                              <Popover.Content
                                side='bottom'
                                align='start'
                                sideOffset={6}
                                className='z-60'
                              >
                                <PrioritySubmenu
                                  selectedPriorities={filters.priority || []}
                                  onChange={(priorities: TicketPriority[]) =>
                                    handleFilterChange('priority', priorities)
                                  }
                                  availablePriorities={availablePriorities}
                                />
                              </Popover.Content>
                            </Popover.Root>
                          )}

                          {isFilterVisibleOnBar('stages') && (
                            <Popover.Root open={stagesOpen} onOpenChange={setStagesOpen}>
                              <Popover.Trigger asChild>
                                <DeskFilterTrigger
                                  id='stages'
                                  active={hasStagesFilter}
                                  open={stagesOpen}
                                />
                              </Popover.Trigger>
                              <Popover.Content
                                side='bottom'
                                align='start'
                                sideOffset={6}
                                className='z-60'
                              >
                                <StagesSubmenu
                                  selectedStages={filters.stages || []}
                                  onChange={(stages: string[]) =>
                                    handleFilterChange('stages', stages)
                                  }
                                  availableStages={availableStages}
                                  isLoading={
                                    !!deskBoardId && channelBoardDetailDetails.type !== 'complete'
                                  }
                                />
                              </Popover.Content>
                            </Popover.Root>
                          )}

                          <Popover.Root open={moreFiltersOpen} onOpenChange={setMoreFiltersOpen}>
                            <Popover.Trigger asChild>
                              <Button
                                variant='outline'
                                size='sm'
                                className={cn(
                                  hasMoreFiltersActive ? 'border-border' : '',
                                  'rounded-[10px] border-border hover:bg-muted text-muted-foreground',
                                )}
                              >
                                <div className='flex items-center gap-1.5'>
                                  <ListFilter className='w-3 h-3 font-medium' />
                                  <span className='font-medium'>
                                    {hasCollapsedFilters ? 'Filters' : 'More Filters'}
                                  </span>
                                  {hasCollapsedFilters ? (
                                    collapsedActiveFilterCount > 0 && (
                                      <span className='ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-500 px-1 text-[10px] font-semibold leading-none text-white'>
                                        {collapsedActiveFilterCount}
                                      </span>
                                    )
                                  ) : hasMoreFiltersActive ? (
                                    <span className='w-1.5 h-1.5 rounded-full bg-blue-500' />
                                  ) : null}
                                </div>
                              </Button>
                            </Popover.Trigger>

                            <Popover.Content
                              side='bottom'
                              align='start'
                              sideOffset={6}
                              className='w-56 bg-background border border-border rounded-lg shadow-lg z-50 max-h-[400px] overflow-y-auto'
                              onInteractOutside={e => {
                                if (e.target === submenuPointerDownTargetRef.current) {
                                  submenuPointerDownTargetRef.current = null;
                                  e.preventDefault();
                                  return;
                                }
                                const target = e.target;
                                if (
                                  target instanceof Element &&
                                  target.closest('[data-filter-submenu="true"]')
                                ) {
                                  e.preventDefault();
                                } else {
                                  setActiveSubmenu(null);
                                }
                              }}
                            >
                              <div className='px-4 py-3 flex flex-col gap-3 border-b border-border'>
                                <button
                                  type='button'
                                  onClick={() => {
                                    setMoreFiltersOpen(false);
                                    setAutoLabelWizardOpen(true);
                                  }}
                                  className='flex w-full items-center gap-2 rounded-md px-0 py-0.5 text-left text-sm text-foreground hover:text-foreground'
                                  data-track-category='Support'
                                  data-track-name='OpenAutoLabelWizard'
                                >
                                  <Tag className='size-3.5 text-muted-foreground' />
                                  <span className='font-medium'>Auto-label…</span>
                                </button>
                                <div
                                  data-track-category='Support'
                                  data-track-name='ToggleMyTickets'
                                  data-track-metadata={JSON.stringify({
                                    ...deskClickMetadata,
                                    filterKey: 'assigned',
                                    assigned: !filters.assigned,
                                  })}
                                >
                                  <Switch
                                    checked={!!filters.assigned}
                                    onCheckedChange={checked =>
                                      handleFilterChange('assigned', checked ? true : undefined)
                                    }
                                    label='My tickets'
                                    aria-label='My tickets'
                                  />
                                </div>
                                <div
                                  data-track-category='Support'
                                  data-track-name='ToggleHasAiDraft'
                                  data-track-metadata={JSON.stringify({
                                    ...deskClickMetadata,
                                    filterKey: 'hasAiDraft',
                                    hasAiDraft: filters.hasAiDraft !== true,
                                  })}
                                >
                                  <Switch
                                    checked={filters.hasAiDraft === true}
                                    onCheckedChange={checked =>
                                      handleFilterChange('hasAiDraft', checked ? true : undefined)
                                    }
                                    label='AI draft'
                                    aria-label='Has AI draft'
                                  />
                                </div>
                                <div
                                  data-track-category='Support'
                                  data-track-name='ToggleHasSubTickets'
                                  data-track-metadata={JSON.stringify({
                                    ...deskClickMetadata,
                                    filterKey: 'hasSubTickets',
                                    hasSubTickets: filters.hasSubTickets !== true,
                                  })}
                                >
                                  <Switch
                                    checked={filters.hasSubTickets === true}
                                    onCheckedChange={checked =>
                                      handleFilterChange(
                                        'hasSubTickets',
                                        checked ? true : undefined,
                                      )
                                    }
                                    label='Has sub-tickets'
                                    aria-label='Has sub-tickets'
                                  />
                                </div>
                              </div>
                              <div className='py-1'>
                                {filterMenuItems.map(item => {
                                  const Icon = item.icon;
                                  const isActive = activeSubmenu === item.id;
                                  const isFilterActive =
                                    (item.id === 'assignee' && hasAssigneeFilter) ||
                                    (item.id === 'priority' && hasPriorityFilter) ||
                                    (item.id === 'stages' && hasStagesFilter) ||
                                    (item.id === 'aiCategory' &&
                                      !!(filters.aiCategory && filters.aiCategory.length > 0)) ||
                                    (item.id === 'generatedTags' &&
                                      !!(
                                        filters.generatedTags && filters.generatedTags.length > 0
                                      )) ||
                                    (item.id === 'userGroups' &&
                                      !!(filters.userGroups && filters.userGroups.length > 0)) ||
                                    (item.id === 'createdBy' &&
                                      !!(filters.createdBy && filters.createdBy.length > 0)) ||
                                    (item.id === 'date' &&
                                      (filters.lastEmailAtStart !== undefined ||
                                        filters.lastEmailAtEnd !== undefined)) ||
                                    (item.id === 'createdDate' &&
                                      (filters.createdDateStart !== undefined ||
                                        filters.createdDateEnd !== undefined)) ||
                                    ('dynamicFieldId' in item &&
                                      !!filters.dynamicFields?.[item.dynamicFieldId]) ||
                                    (item.id === 'conversationLabel' &&
                                      !!filters.conversationLabelId);
                                  const menuButton = (
                                    <button
                                      aria-current={isActive ? 'true' : undefined}
                                      ref={el => {
                                        menuItemRefs.current[item.id] = el;
                                      }}
                                      onClick={() => {
                                        handleMenuItemClick(item.id);
                                      }}
                                      className={cn(
                                        'w-full flex items-center justify-between px-4 py-2 text-sm',
                                        isActive ? 'bg-muted font-medium' : '',
                                        'hover:bg-muted',
                                      )}
                                      data-track-category='Support'
                                      data-track-name='OpenFilterSubmenu'
                                      data-track-metadata={JSON.stringify({
                                        ...deskClickMetadata,
                                        filterKey: item.id,
                                        filterId: item.id,
                                        filterLabel: item.label,
                                      })}
                                    >
                                      <div className='flex items-center gap-3'>
                                        <Icon className='w-4 h-4' />
                                        <span>{item.label}</span>
                                        {isFilterActive && (
                                          <span className='w-1.5 h-1.5 rounded-full bg-blue-500' />
                                        )}
                                      </div>
                                      <ChevronRight className='w-4 h-4 text-muted-foreground' />
                                    </button>
                                  );
                                  return (
                                    <React.Fragment key={item.id}>{menuButton}</React.Fragment>
                                  );
                                })}
                              </div>
                            </Popover.Content>
                            {activeSubmenu && menuItemRefs.current[activeSubmenu] && (
                              <div
                                ref={submenuRef}
                                data-filter-submenu='true'
                                onPointerDownCapture={e => {
                                  submenuPointerDownTargetRef.current = e.target;
                                }}
                                className='fixed z-60'
                                style={{
                                  left:
                                    (menuItemRefs.current[activeSubmenu]?.getBoundingClientRect()
                                      .right || 0) + 4,
                                  top:
                                    menuItemRefs.current[activeSubmenu]?.getBoundingClientRect()
                                      .top || 0,
                                }}
                              >
                                {renderSubmenu()}
                              </div>
                            )}
                          </Popover.Root>

                          {(isDeskViewDirty || (!activeTicketViewId && hasAnyFilterActive)) && (
                            <Button
                              variant='outline'
                              size='sm'
                              className='rounded-[10px] border-border hover:bg-muted text-muted-foreground'
                              onClick={() => {
                                const activeView = deskSavedViews.find(
                                  v => v.id === activeTicketViewId,
                                );
                                if (activeView) {
                                  applyDeskSavedView(activeView);
                                } else {
                                  setFilters({});
                                }
                              }}
                              data-track-category='Support'
                              data-track-name='CLEAR_SUPPORT_FILTERS'
                              data-track-metadata={JSON.stringify(deskClickMetadata)}
                            >
                              <div className='flex items-center gap-1.5'>
                                <X className='w-3 h-3' />
                                <span className='font-medium'>
                                  {activeTicketViewId ? 'Reset view' : 'Clear'}
                                </span>
                              </div>
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                    <div className='flex items-center gap-2 shrink-0'>
                      {(viewMode === 'table' || viewMode === 'list') && (
                        <Popover.Root open={columnsOpen} onOpenChange={setColumnsOpen}>
                          <Popover.Trigger asChild>
                            <Button
                              variant='outline'
                              size='sm'
                              className='rounded-[10px] border-border hover:bg-muted text-muted-foreground'
                              title={isColumnsLabelled ? undefined : 'Columns'}
                              aria-label='Columns'
                            >
                              <div className='flex items-center gap-1.5'>
                                <Columns3 className='w-3.5 h-3.5' />
                                {isColumnsLabelled && <span className='font-medium'>Columns</span>}
                              </div>
                            </Button>
                          </Popover.Trigger>
                          <Popover.Content
                            side='bottom'
                            align='end'
                            sideOffset={6}
                            className='z-60 w-56 bg-background border border-border rounded-lg shadow-lg py-1 max-h-[400px] overflow-y-auto'
                          >
                            {viewMode === 'table' ? (
                              <>
                                {DESK_TABLE_BUILTIN_COLUMNS.map(column => {
                                  const Icon =
                                    column.key === 'assignee'
                                      ? User
                                      : column.key === 'dueDate' || column.key === 'createdAt'
                                        ? CalendarDays
                                        : column.key === 'priority'
                                          ? BarChart4Icon
                                          : column.key === 'tags'
                                            ? Tag
                                            : Circle;
                                  const isSelected = selectedColumnKeys.has(column.key);
                                  return (
                                    <button
                                      key={column.key}
                                      type='button'
                                      onClick={() => toggleColumn(column.key, !isSelected)}
                                      className='w-full flex items-center justify-between px-4 py-2 text-sm hover:bg-muted'
                                      data-track-category='Support'
                                      data-track-name='ToggleTableColumn'
                                      data-track-metadata={JSON.stringify({
                                        column: column.key,
                                        visible: !isSelected,
                                      })}
                                    >
                                      <div className='flex items-center gap-3'>
                                        <Icon className='w-4 h-4' />
                                        <span>{column.label}</span>
                                      </div>
                                      {isSelected && <Check className='w-4 h-4 text-primary' />}
                                    </button>
                                  );
                                })}
                                {SHOW_DESK_CUSTOM_FIELD_COLUMNS && deskDynamicFields.length > 0 && (
                                  <>
                                    <div className='my-1 border-t border-border' />
                                    <div className='px-4 py-1 text-xs font-medium text-muted-foreground'>
                                      Custom fields
                                    </div>
                                    {deskDynamicFields.map(field => {
                                      const key = dynamicColumnKey(field.id);
                                      const Icon = getIconForFieldType(field.fieldType);
                                      const isSelected = selectedColumnKeys.has(key);
                                      return (
                                        <button
                                          key={key}
                                          type='button'
                                          onClick={() => toggleColumn(key, !isSelected)}
                                          className='w-full flex items-center justify-between px-4 py-2 text-sm hover:bg-muted'
                                          data-track-category='Support'
                                          data-track-name='ToggleTableColumn'
                                          data-track-metadata={JSON.stringify({
                                            column: key,
                                            fieldName: field.fieldName,
                                            visible: !isSelected,
                                          })}
                                        >
                                          <div className='flex items-center gap-3'>
                                            <Icon className='w-4 h-4' />
                                            <span className='truncate'>{field.fieldName}</span>
                                          </div>
                                          {isSelected && (
                                            <Check className='w-4 h-4 text-primary shrink-0' />
                                          )}
                                        </button>
                                      );
                                    })}
                                  </>
                                )}
                              </>
                            ) : (
                              <DeskListColumnsMenu
                                columns={listMenuColumns}
                                dynamicFieldByKey={deskDynamicFieldByKey}
                                selectedKeys={listColumnKeys}
                                onToggle={toggleListColumn}
                                onMove={(fromKey, toKey) =>
                                  moveListColumn(
                                    listMenuColumns.map(column => column.key),
                                    fromKey,
                                    toKey,
                                  )
                                }
                              />
                            )}
                          </Popover.Content>
                        </Popover.Root>
                      )}
                      <div ref={actionsRestRef} className='flex items-center gap-2'>
                        {/* Desk saved views — only shown when a specific channel is selected */}
                        {ticketViewsChannelId && (
                          <DeskSavedViewsControls
                            savedViews={deskSavedViews}
                            activeViewId={activeTicketViewId}
                            onActiveViewChange={setActiveTicketViewId}
                            currentUserId={userID}
                            isChannelAdmin={isTicketViewsChannelAdmin}
                            onApply={view => applyDeskSavedView(view)}
                            onSave={handleSaveDeskView}
                            onUpdate={handleUpdateDeskView}
                            onDelete={deleteDeskView}
                            currentFilters={filters}
                            currentColumnKeys={
                              viewMode === 'list' ? listColumnKeys : selectedColumnKeys
                            }
                            validColumnKeysForMode={
                              viewMode === 'list'
                                ? validListColumnKeys
                                : new Set(DESK_TABLE_BUILTIN_COLUMNS.map(c => c.key as string))
                            }
                            dynamicFieldDefs={deskDynamicFields}
                            trackCategory='Support'
                          />
                        )}
                        {/* View Toggle */}
                        <div className='flex items-center border border-border rounded-lg overflow-hidden'>
                          <button
                            onClick={() => setViewMode('kanban')}
                            className={cn(
                              'p-1.5 transition-colors',
                              viewMode === 'kanban'
                                ? 'bg-muted text-foreground'
                                : 'text-muted-foreground hover:text-foreground hover:bg-muted',
                            )}
                            title='Kanban View'
                            aria-label='Kanban View'
                            data-track-category='Support'
                            data-track-name='SetKanbanView'
                            data-track-metadata={JSON.stringify({
                              ...deskClickMetadata,
                              from: viewMode,
                            })}
                          >
                            <LayoutGrid size={16} />
                          </button>
                          <button
                            onClick={() => setViewMode('list')}
                            className={cn(
                              'p-1.5 transition-colors',
                              viewMode === 'list'
                                ? 'bg-muted text-foreground'
                                : 'text-muted-foreground hover:text-foreground hover:bg-muted',
                            )}
                            title='List View'
                            aria-label='List View'
                            data-track-category='Support'
                            data-track-name='SetListView'
                            data-track-metadata={JSON.stringify({
                              ...deskClickMetadata,
                              from: viewMode,
                            })}
                          >
                            <List size={16} />
                          </button>
                          <button
                            onClick={() => setViewMode('table')}
                            className={cn(
                              'p-1.5 transition-colors',
                              viewMode === 'table'
                                ? 'bg-muted text-foreground'
                                : 'text-muted-foreground hover:text-foreground hover:bg-muted',
                            )}
                            title='Table View'
                            aria-label='Table View'
                            data-track-category='Support'
                            data-track-name='SetTableView'
                            data-track-metadata={JSON.stringify({
                              ...deskClickMetadata,
                              from: viewMode,
                            })}
                          >
                            <Table2 size={16} />
                          </button>
                          <button
                            onClick={() => setViewMode('calendar')}
                            className={cn(
                              'p-1.5 transition-colors',
                              viewMode === 'calendar'
                                ? 'bg-muted text-foreground'
                                : 'text-muted-foreground hover:text-foreground hover:bg-muted',
                            )}
                            title='Calendar View'
                            aria-label='Calendar View'
                            data-track-category='Support'
                            data-track-name='SetCalendarView'
                            data-track-metadata={JSON.stringify({
                              ...deskClickMetadata,
                              from: viewMode,
                            })}
                          >
                            <CalendarRange size={16} />
                          </button>
                        </div>
                        {/* Ticket dock: when on, a ticket clicked in the list opens as a card
                            along the bottom instead of replacing the list. */}
                        {!isMobile && (
                          <Tooltip
                            content={
                              ticketDockMode
                                ? `Docking on: tickets open in the dock (up to ${TICKET_DOCK_LIMIT})`
                                : 'Open tickets in the dock'
                            }
                            side='bottom'
                          >
                            <button
                              type='button'
                              onClick={() => ticketDock.setDockMode(!ticketDockMode)}
                              className={cn(
                                'p-1.5 rounded-lg border border-border transition-colors',
                                ticketDockMode
                                  ? 'bg-muted text-foreground'
                                  : 'text-muted-foreground hover:text-foreground hover:bg-muted',
                              )}
                              aria-pressed={ticketDockMode}
                              aria-label='Open tickets in dock'
                              data-track-category='Support'
                              data-track-name='ToggleTicketDock'
                              data-track-metadata={JSON.stringify({
                                ...deskClickMetadata,
                                to: !ticketDockMode,
                              })}
                            >
                              <DockIcon size={16} />
                            </button>
                          </Tooltip>
                        )}
                        {/* Keep desk-specific actions and expose the shared Ozonetel toolbar. */}
                        {isSelectedChannelJoined &&
                          selectedChannelFull &&
                          selectedChannelFull.type !== ChannelType.APP && (
                            <CloudAgentDock
                              buttonBehavior='floating'
                              channelId={selectedChannelId}
                            />
                          )}
                        {isSelectedChannelJoined &&
                          selectedChannelId &&
                          canSendDeskEmail &&
                          !COMPOSE_DISABLED_CHANNEL_TYPES.has(selectedChannelFull?.type) && (
                            <Tooltip content='Compose new email' side='bottom'>
                              <Button
                                variant='default'
                                size='sm'
                                className='rounded-[10px] bg-primary hover:bg-primary/90 text-white'
                                onClick={() => openNewCompose(selectedChannelId)}
                                data-track-category='Support'
                                data-track-name='OpenComposeEmail'
                                data-track-metadata={JSON.stringify({
                                  channelId: selectedChannelId,
                                })}
                              >
                                <Pencil size={14} />
                                <span>Compose</span>
                              </Button>
                            </Tooltip>
                          )}
                        {ticketId && (
                          <Button
                            aria-label='Close ticket panel'
                            size='sm'
                            variant='ghost'
                            onClick={() => {
                              const back = selectedChannelId
                                ? `${supportBase}/${selectedChannelId}`
                                : supportBase;
                              void navigate(back);
                            }}
                            data-track-category='Support'
                            data-track-name='CloseTicketPanel'
                          >
                            <PanelRight size={16} />
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
                <div
                  aria-hidden={selectedTicketIds.size === 0}
                  className={cn(
                    'absolute inset-0 px-4 flex items-center justify-between bg-background transition-opacity duration-150',
                    selectedTicketIds.size > 0 ? 'opacity-100' : 'opacity-0 pointer-events-none',
                  )}
                >
                  <span className='text-sm font-medium text-foreground'>
                    {selectedTicketIds.size} selected
                  </span>
                  <div className='flex items-center gap-2'>
                    <Button
                      type='button'
                      size='sm'
                      variant='default'
                      className='bg-primary hover:bg-primary/90 text-white'
                      onClick={handleMarkSelectedAsRead}
                      data-track-category='Support'
                      data-track-name='MarkSelectedTicketsAsRead'
                      data-track-metadata={JSON.stringify({
                        channelId: refetchChannelId,
                        count: selectedTicketIds.size,
                      })}
                    >
                      <CheckCheck size={14} />
                      Mark as read
                    </Button>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      onClick={handleMarkSelectedAsUnread}
                      data-track-category='Support'
                      data-track-name='MarkSelectedTicketsAsUnread'
                      data-track-metadata={JSON.stringify({
                        channelId: refetchChannelId,
                        count: selectedTicketIds.size,
                      })}
                    >
                      <Mail size={14} />
                      Mark as unread
                    </Button>
                    {selectedTicketIds.size >= 2 && (
                      <Button
                        type='button'
                        size='sm'
                        variant='outline'
                        onClick={() => setShowMergeDialog(true)}
                        data-track-category='Support'
                        data-track-name='MergeTickets'
                        data-track-metadata={JSON.stringify({
                          channelId: refetchChannelId,
                          count: selectedTicketIds.size,
                        })}
                      >
                        <GitMerge size={14} />
                        Merge
                      </Button>
                    )}
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      onClick={clearTicketSelection}
                      data-track-category='Support'
                      data-track-name='ClearTicketSelection'
                    >
                      <X size={14} />
                      Clear
                    </Button>
                  </div>
                </div>
              </div>
              {isSettingsOpen && (
                <DeskSettings
                  open
                  onClose={() => void navigate(-1)}
                  channelId={selectedChannelId}
                  userID={userID}
                />
              )}
              {selectedChannelId && activeInsightsSection && (
                <DeskInsightsPanel
                  onClose={closeInsights}
                  activeSection={activeInsightsSection}
                  availableSections={insightsSections}
                  onSectionChange={section => showInsights(section)}
                >
                  {activeInsightsSection === 'metrics' && (
                    <DeskMetricsDashboard
                      open
                      embedded
                      onClose={closeInsights}
                      channelId={selectedChannelId}
                      channelName={selectedChannelName ?? undefined}
                      availableDesks={metricsSelectableDesks}
                      customFieldDefinitions={deskDynamicFields}
                      availableStages={availableStages}
                      onTicketClick={ticket => {
                        void navigate(`${supportBase}/${ticket.channelId}/${ticket.xyneId}`, {
                          state: { ticketId: ticket.ticketId, shouldNavigateBack: true },
                        });
                      }}
                    />
                  )}
                  {activeInsightsSection === 'topics' && (
                    <TopicsExplorer
                      open
                      embedded
                      onClose={closeInsights}
                      channelId={selectedChannelId}
                      channelName={selectedChannelName ?? undefined}
                      supportBase={supportBase}
                      availableAiCategories={availableAiCategories}
                      availableStages={availableStages}
                    />
                  )}
                  {activeInsightsSection === 'report' && (
                    <DeskReportPanel
                      open
                      embedded
                      onClose={closeInsights}
                      channelId={selectedChannelId}
                      channelName={selectedChannelName ?? undefined}
                    />
                  )}
                </DeskInsightsPanel>
              )}
              {selectedChannelId && showCanvases ? (
                <DeskCanvasesPanel
                  channelId={selectedChannelId}
                  canvasId={routeCanvasId}
                  getCanvasRoute={id => canvasesPath(`canvases/${id}`)}
                  onBack={() => goCanvases(routeCanvasId ? 'canvases' : '')}
                />
              ) : selectedChannelId && openDeskAppId ? (
                // A desk app replaces the ticket list. Keyed on the app so switching
                // apps boots a fresh sandbox; the host's back arrow returns to tickets.
                // Apps see the `channel` surface with this desk, so a channel-scoped
                // app scopes itself to the desk unchanged.
                <div className='flex-1 min-h-0'>
                  <ArtifactAppHost
                    key={openDeskAppId}
                    appId={openDeskAppId}
                    onBack={() => showDeskApp(null)}
                    placement={{
                      surface: 'channel',
                      channel: {
                        id: selectedChannelId,
                        name: selectedChannelFull?.name ?? '',
                        scopeType: selectedChannelFull?.scopeType ?? '',
                      },
                    }}
                  />
                </div>
              ) : (
                <div className='h-full flex-1 min-h-0 overflow-y-auto no-scrollbar'>
                  {!selectedChannelId ? (
                    <div className='h-full flex flex-col items-center justify-center gap-2 text-center text-muted-foreground px-6'>
                      <Inbox size={28} className='text-muted-foreground/70' />
                      <p className='text-sm font-medium text-foreground'>
                        Select a channel to preview tickets
                      </p>
                      <p className='text-xs text-muted-foreground max-w-sm'>
                        Pick a Desk channel from the sidebar to see its tickets here.
                      </p>
                    </div>
                  ) : !isSelectedChannelKnown ? (
                    <div className='h-full flex flex-col items-center justify-center gap-2 text-center text-muted-foreground px-6'>
                      <Inbox size={28} className='text-muted-foreground/70' />
                      <p className='text-sm font-medium text-foreground'>Channel not found</p>
                      <p className='text-xs text-muted-foreground max-w-sm'>
                        This channel either doesn&apos;t exist or is private and you don&apos;t have
                        access. Pick a different channel from the sidebar.
                      </p>
                    </div>
                  ) : !isSelectedChannelJoined ? (
                    <div className='h-full flex items-center justify-center'>
                      <JoinChannel
                        channelId={selectedChannelId}
                        {...(selectedChannelName && selectedChannelName !== 'Xyne Desk'
                          ? { channelTitle: selectedChannelName }
                          : {})}
                      />
                    </div>
                  ) : (
                    <>
                      {/* Drafts banner — visible when there are saved-but-closed drafts */}
                      {savedDrafts.length > 0 && userID && (
                        <div className='shrink-0 border-b border-border'>
                          <div className='px-4 py-2 flex items-center gap-1.5'>
                            <span className='text-xs font-semibold text-muted-foreground uppercase tracking-wide mr-1'>
                              Drafts
                            </span>
                            <div className='flex items-center gap-2 flex-wrap'>
                              {savedDrafts.map(draft => {
                                const label = composeDraftLabel(draft);
                                return (
                                  <div
                                    key={draft.id}
                                    className='flex items-center gap-1 bg-muted/60 border border-border rounded-full pl-3 pr-1 py-0.5 max-w-[280px] group'
                                  >
                                    <button
                                      type='button'
                                      onClick={() => reopenDraft(draft.id)}
                                      className='text-xs text-foreground truncate hover:text-primary transition-colors'
                                      title={`Reopen draft: ${label}`}
                                      data-track-category='Support'
                                      data-track-name='ReopenDraft'
                                    >
                                      {label}
                                    </button>
                                    <button
                                      type='button'
                                      onClick={() => discardDraft(draft.id)}
                                      className='p-0.5 rounded-full text-muted-foreground hover:text-destructive transition-colors shrink-0'
                                      title='Discard draft'
                                      aria-label='Discard draft'
                                      data-track-category='Support'
                                      data-track-name='DiscardDraft'
                                    >
                                      <X size={12} />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}
                      {viewMode === 'kanban' ? (
                        <SupportKanbanBoard
                          channelId={selectedChannelId}
                          boardId={channelBoardId}
                          onBoardIdResolved={handleChannelBoardIdResolved}
                          ticketFilter={ticketFilter}
                          dynamicFieldEntries={dynamicFieldEntries}
                          onTicketClick={(e, ticket) => handleTicketClick(e, ticket, 'kanban_card')}
                          onTicketsLoaded={handleTicketsLoaded}
                          {...(ticketId !== undefined && { activeTicketId: ticketId })}
                        />
                      ) : viewMode === 'calendar' && selectedChannelId ? (
                        <DeskCalendarView
                          channelId={selectedChannelId}
                          isMember={isSelectedChannelJoined}
                          ticketFilter={ticketFilter}
                          onTicketClick={ticket => {
                            if (dockTicketFromList(ticket)) {
                              return;
                            }
                            void navigate(`${supportBase}/${ticket.channelId}/${ticket.xyneId}`, {
                              state: {
                                conversationId: ticket.conversationId,
                                ticketId: ticket.id,
                                shouldNavigateBack: true,
                                trackSource: 'calendar',
                              },
                            });
                          }}
                          onTicketsLoaded={handleTicketsLoaded}
                        />
                      ) : viewMode === 'table' ? (
                        <SupportTicketTable
                          channelId={selectedChannelId}
                          ticketFilter={ticketFilter}
                          dynamicFieldEntries={dynamicFieldEntries}
                          visibleColumns={tableVisibleColumns}
                          dynamicFieldColumns={tableDynamicFieldColumns}
                          onBoardIdResolved={handleChannelBoardIdResolved}
                          onTicketsLoaded={handleTicketsLoaded}
                          selectedIds={selectedTicketIds}
                          onSelectionChange={handleTableSelectionChange}
                          onTicketClick={ticket => {
                            if (dockTicketFromList(ticket)) {
                              return;
                            }
                            void navigate(`${supportBase}/${ticket.channelId}/${ticket.xyneId}`, {
                              state: {
                                conversationId: ticket.conversationId,
                                ticketId: ticket.id,
                                shouldNavigateBack: true,
                                trackSource: 'table_row',
                              },
                            });
                          }}
                        />
                      ) : (
                        <TicketListView
                          isMember={isSelectedChannelJoined}
                          mailboxFolder={
                            selectedLabel || !selectedChannelHasMailboxFolders
                              ? undefined
                              : selectedFolder.key
                          }
                          filter={{
                            channelId: selectedChannelId,
                            ...ticketFilter,
                          }}
                          dynamicFieldEntries={dynamicFieldEntries}
                          showExtraFields={true}
                          activeTicketId={ticketId}
                          {...(channelPreference?.deskType !== undefined && {
                            deskType: channelPreference.deskType,
                          })}
                          selectedIds={selectedTicketIds}
                          onToggleSelect={toggleTicketSelected}
                          onBoardIdReady={handleChannelBoardIdResolved}
                          onPageChange={clearTicketSelection}
                          onToggleSelectAll={handleToggleSelectAll}
                          onTicketsLoaded={handleTicketsLoaded}
                          visibleColumnKeys={listColumnKeys}
                          dynamicFieldColumns={listDynamicFieldColumns}
                          columnOrder={listColumnOrder}
                          initialPageIndex={cachedListPagination?.pageIndex}
                          initialPageCursors={cachedListPagination?.pageCursors}
                          initialFetchLimit={cachedListPagination?.fetchLimit}
                          onPaginationChange={handleListPaginationChange}
                          onTicketClick={ticket => {
                            if (dockTicketFromList(ticket)) {
                              return;
                            }
                            void navigate(`${supportBase}/${ticket.channelId}/${ticket.xyneId}`, {
                              state: {
                                conversationId: ticket.conversationId,
                                ticketId: ticket.id,
                                shouldNavigateBack: true,
                                trackSource: 'inbox_row',
                              },
                            });
                          }}
                        />
                      )}
                    </>
                  )}
                </div>
              )}
              {/* Bulk field actions for the list view — the table view already gets
                  the same bar from TicketTable, driven by its own grid selection. */}
              {viewMode === 'list' && selectedTicketIds.size > 0 && (
                <BulkActionToolbar
                  selectedCount={selectedTicketIds.size}
                  users={deskUsers}
                  stages={deskBulkStages}
                  onAssigneeChange={value =>
                    handleBulkFieldUpdate(assigneeOptionToTicketUpdate(value))
                  }
                  onStatusChange={value => handleBulkFieldUpdate({ statusV2: value })}
                  onPriorityChange={value => {
                    if (value) handleBulkFieldUpdate({ priority: value });
                  }}
                  onStageChange={handleBulkStageChange}
                  onDueDateChange={date => {
                    if (date) handleBulkFieldUpdate({ eta: dueDateToEta(date) });
                  }}
                  onClearSelection={clearTicketSelection}
                  availableTags={deskAvailableTags}
                  onTagsChange={handleBulkTagsChange}
                />
              )}
            </div>
          </Panel>
        )}
        {ticketId && (
          <Panel id='ticket-detail' defaultSize='100%' minSize='100%'>
            <div className='h-full overflow-hidden bg-background'>
              <SupportTicketDetail
                ticketFilter={ticketFilter}
                isMember={isSelectedChannelJoined}
                onMailtoClick={handleMailtoClick}
                navTickets={kanbanTickets}
                channelPreference={channelPreference}
                channelPreferenceLoaded={channelPreferenceDetails?.type === 'complete'}
                // The page gives up its shortcuts while a docked ticket is being worked in.
                shortcutsEnabled={ticketDock.activeId === null}
              />
            </div>
          </Panel>
        )}
      </ResizableGroup>

      {/* Channel Info Modal */}
      {isInfoOpen && selectedChannelId && selectedChannelId !== ALL_CHANNELS_ID && (
        <ChannelInfoModal
          channelId={selectedChannelId}
          isOpen={isInfoOpen}
          defaultTab={infoDefaultTab}
          onClose={() => setIsInfoOpen(false)}
        />
      )}

      {/* Create Channel Modal */}
      <Dialog
        open={showCreateChannelModal}
        onOpenChange={setShowCreateChannelModal}
        title='Create Desk Channel'
      >
        <div className='p-4 overflow-y-auto max-h-[80vh] scrollbar-none'>
          <AddChannelForm
            title='Create Desk Channel'
            hideVisibility={false}
            requireConnector={true}
            onSubmit={data => handleCreateEmailChannel(data)}
            onCancel={() => setShowCreateChannelModal(false)}
            loading={createChannelMutation.isPending || isConnectingReviewDesk}
          />
        </div>
      </Dialog>

      <Dialog
        open={showDeskIntegrationsModal}
        onOpenChange={setShowDeskIntegrationsModal}
        title='Desk Integrations'
        description='Manage workspace connections used by Email and Call Desks'
        className='max-w-3xl overflow-hidden rounded-xl'
        testId='desk-integrations-modal'
      >
        <div className='flex max-h-[85vh] flex-col'>
          <div className='border-b border-border px-6 py-4'>
            <div className='flex items-center justify-between gap-4'>
              <div className='flex items-center gap-2'>
                <Plug className='size-5 text-muted-foreground' />
                <h2 className='text-lg font-semibold text-foreground'>Desk Integrations</h2>
              </div>
              <button
                type='button'
                onClick={() => setShowDeskIntegrationsModal(false)}
                className='rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
                aria-label='Close Desk Integrations'
                title='Close'
                data-track-category='Support'
                data-track-name='CloseDeskIntegrations'
              >
                <X className='size-4' />
              </button>
            </div>
            <p className='mt-1 text-sm text-muted-foreground'>
              Manage workspace connections used by Email and Call Desks
            </p>
          </div>
          <div className='space-y-6 overflow-y-auto p-6'>
            <section className='space-y-3'>
              <div>
                <h3 className='text-base font-semibold text-foreground'>Desk Email</h3>
                <p className='text-sm text-muted-foreground'>
                  Connect the shared mailbox used by distribution-list desks.
                </p>
              </div>
              <WorkspaceDeskEmailCard />
            </section>

            <section className='space-y-3'>
              <div>
                <h3 className='text-base font-semibold text-foreground'>Telephony</h3>
                <p className='text-sm text-muted-foreground'>
                  Connect call providers. Each call desk picks its connection and campaigns in Desk
                  Settings → Telephony.
                </p>
              </div>
              <WorkspaceTelephonyCard />
            </section>
          </div>
        </div>
      </Dialog>

      {/* Fetch Range Dialog */}
      {canRefetch && (
        <RefetchRangeDialog
          open={showRefetchDialog}
          onOpenChange={setShowRefetchDialog}
          isPending={isRefetching}
          {...(fetchTarget?.sourceName
            ? {
                // A named source wins over the desk-type wording: on a review
                // desk the picker can target an app binding, and that fetch is
                // not a review sync.
                title: `Fetch from ${fetchTarget.sourceName}`,
                subtitle: 'Choose how much history to pull from this source.',
              }
            : isXDesk
              ? {
                  title: 'Fetch from X',
                  subtitle:
                    'Pull mentions, replies and DMs (including XChat, when enabled) for a time range. Anything already on the desk is skipped. X counts these reads against your X credits.',
                  summaryLabel: 'Will fetch X activity from',
                }
              : isFacebookDesk
                ? {
                    title: 'Fetch from Facebook',
                    subtitle:
                      'Pull messages, comments and mentions from the connected Pages for a time range. Anything already on the desk is skipped. Messenger returns at most the 20 latest messages per conversation.',
                    summaryLabel: 'Will fetch Facebook activity from',
                  }
                : isSocialMediaDesk
                  ? {
                      title: 'Fetch reviews',
                      subtitle:
                        'Pull new reviews or backfill a specific time range from the connected apps.',
                      summaryLabel: 'Will fetch reviews posted',
                    }
                  : {})}
          {...(isCallDesk && {
            ...(!fetchTarget?.sourceName && {
              title: 'Fetch calls',
              subtitle: 'Pull calls from Ozonetel that did not reach this workspace.',
              summaryLabel: 'Will fetch calls made',
            }),
            maxDays: 15,
            withTime: true,
          })}
          onConfirm={range => {
            setShowRefetchDialog(false);
            handleRefetch(range, fetchTarget);
          }}
        />
      )}

      {/* DL Member Sync Dialog */}
      {canRefetch && isDlDesk && refetchChannelId && (
        <DlMemberSyncDialog
          open={showDlMemberSyncDialog}
          onOpenChange={setShowDlMemberSyncDialog}
          channelId={refetchChannelId}
        />
      )}

      <MergeTicketsDialog
        open={showMergeDialog}
        onOpenChange={setShowMergeDialog}
        tickets={mergeDialogTickets}
        onMerge={handleMergeSelectedTickets}
      />

      {selectedChannelId && (
        <AutoLabelWizard
          open={autoLabelWizardOpen}
          onOpenChange={setAutoLabelWizardOpen}
          channelId={selectedChannelId}
          isMember={isSelectedChannelJoined}
          showKeepInInbox={selectedChannelHasMailboxFolders}
        />
      )}

      {/* Multi-compose scrollable strip — fixed at the bottom, spans full width.
          Windows are laid out right-to-left (flex-row-reverse) so the newest
          window always sits at the right edge. When there are more windows than
          fit on screen, the strip becomes horizontally scrollable; the user
          scrolls left to reveal older windows. pointer-events-none on the strip
          itself prevents it from blocking clicks on the ticket list beneath.
          The ticket dock shares it, left of the compose windows, and can run the
          page's whole width, over the desk sidebar too. */}
      {(visibleComposeInstances.length > 0 || isTicketDockShown) && (
        <DeskDockStrip>
          {visibleComposeInstances.map(inst => (
            <ComposeEmailModal
              key={inst.id}
              open
              channelId={inst.channelId}
              channelName={selectedChannelName}
              channelPreference={channelPreference}
              channelPreferenceLoaded={channelPreferenceDetails?.type === 'complete'}
              composeDrafts={composeDraftRows}
              composeDraftsLoaded={composeDraftRowsLoaded}
              draftId={inst.id}
              resetKey={inst.key}
              minimized={inst.minimized}
              initialTo={inst.initialTo}
              trackSource={inst.trackSource ?? 'header'}
              onMinimizedChange={next => setComposeMinimized(inst.id, next)}
              onClose={() => closeCompose(inst.id)}
              onDiscard={() => discardCompose(inst.id)}
            />
          ))}
          {isTicketDockShown && (
            <TicketDock reveal={ticketDock.reveal}>
              {/* In the order they were opened, so the newest is nearest the right edge. */}
              {ticketDock.tickets.map(ticket => (
                <TicketDockWindow
                  key={ticket.id}
                  ticket={ticket}
                  active={ticketDock.activeId === ticket.id}
                  onActivate={ticketDock.activate}
                  onMinimizedChange={ticketDock.setMinimized}
                  onClose={closeDockedTicket}
                  onOpenFullPage={openDockedTicketFullPage}
                  deskName={deskById.get(ticket.channelId)?.name?.trim() || undefined}
                  isDeskPrivate={
                    deskById.get(ticket.channelId)?.visibility === ChannelVisibility.PRIVATE
                  }
                >
                  <DockedSupportTicket
                    ticket={ticket}
                    workspaceId={workspaceId}
                    shortcutsEnabled={ticketDock.activeId === ticket.id && !ticket.minimized}
                    onClose={closeDockedTicket}
                    onCompose={openNewCompose}
                    onNavigateOut={navigateOutOfDock}
                  />
                </TicketDockWindow>
              ))}
            </TicketDock>
          )}
        </DeskDockStrip>
      )}
      {ticketDock.pendingTicket && (
        <TicketDockLimitDialog
          pending={ticketDock.pendingTicket}
          tickets={ticketDock.tickets}
          onReplace={ticketDock.replaceWithPending}
          onCancel={ticketDock.cancelPending}
        />
      )}
    </div>
  );
};

const TicketMetaRow = ({
  ticket,
}: {
  ticket:
    | {
        id: string;
        priority?: string | null;
        stageName?: string | null;
        assignedTo?: string | null;
        userGroupId?: string | null;
        aiCategory?: string | null;
        channelId?: string | null;
      }
    | undefined
    | null;
}): ReactElement | null => {
  const assignee = resolveAssigneeRef(ticket?.assignedTo, ticket?.userGroupId);
  const onAssign = useTicketAssignee(ticket?.id ?? '', assignee);
  if (!ticket) return null;
  return (
    <div className='flex items-center flex-wrap gap-y-1 min-h-[24px]'>
      <div className='flex items-center gap-1.5 pr-3 mr-1.5 border-r border-border'>
        <PriorityPicker ticketId={ticket.id} priority={ticket.priority} />
      </div>
      <div
        className='flex items-center gap-1.5 pr-3 mr-1.5 border-r border-border'
        title='Assignee'
      >
        <UserSelector
          selectedUserId={assignee.userId}
          assignedGroupId={assignee.groupId}
          onUserSelect={onAssign}
          channelId={ticket.channelId ?? undefined}
          variant='compact'
          showLabel={true}
        />
      </div>
      {ticket.aiCategory && (
        <div className='flex items-center gap-1.5 pr-3 mr-1.5 border-r border-border'>
          <span
            className='inline-flex items-center justify-center h-[18px] px-2 rounded-sm bg-desk-accent-subtle text-[10px] font-medium text-desk-accent whitespace-nowrap'
            title={`AI Category: ${ticket.aiCategory}`}
          >
            {ticket.aiCategory}
          </span>
        </div>
      )}
    </div>
  );
};

type SupportTicketDetailProps = {
  ticketFilter: {
    assignedTo: string[] | undefined;
    createdBy: string[] | undefined;
    priority: TicketPriority[] | undefined;
    stageName: string[] | undefined;
    aiCategory: string[] | undefined;
    conversationIdWhitelist: string[] | undefined;
    hasAiDraft: boolean | undefined;
    hasSubTickets: boolean | undefined;
    userGroups: string[] | undefined;
    lastEmailAtStart: number | undefined;
    lastEmailAtEnd: number | undefined;
    createdAtStart: number | undefined;
    createdAtEnd: number | undefined;
    dynamicFieldFilters?: DynamicFieldQueryFilter[] | undefined;
  };
  isMember: boolean;
  onMailtoClick: (email: string) => void;
  channelPreference: EmailChannelPreference | undefined;
  channelPreferenceLoaded: boolean;
  /**
   * Base path used to build in-detail ticket navigation (e.g. next/prev ticket).
   * Defaults to the Support inbox base (`/{workspaceId}/support`). Embedded
   * surfaces (e.g. the Activity panel) pass their own base so navigation stays
   * within that surface instead of jumping to the Support inbox.
   */
  navBasePath?: string;
  /**
   * Overrides the back-button behaviour. Defaults to navigating to the Support
   * channel ticket list.
   */
  onBack?: () => void;
  navTickets?: ReadonlyArray<{
    id: string;
    xyneId?: string | null;
    channelId?: string | null;
    conversationId: string;
    title: string;
    lastEmailAt?: number | null;
  }>;
  /**
   * Show the prev/next adjacent-ticket controls (chevrons + j/k shortcuts). Defaults to shown;
   * the search-results pane disables them since there's no ticket list to page through there.
   */
  showAdjacentNav?: boolean;
  /**
   * Analytics `source` for SUPPORT_TICKET_VIEWED when the host shows a ticket
   * without a navigation (search side panel). Route-driven hosts leave it unset
   * and the event reads `location.state.trackSource` / `?src=` instead.
   */
  trackSource?: string;
  /** Which surface hosts the detail — `support` (default), `activity`, `search_panel`, `dock`. */
  host?: 'support' | 'activity' | 'search_panel' | 'dock';
  /**
   * Whether this copy's keyboard shortcuts (j/k, e, r, a) are live. Defaults to on. The
   * ticket dock turns them off in every copy but the one being worked in, since several
   * tickets on screen would otherwise all answer the same key.
   */
  shortcutsEnabled?: boolean;
  /** Whether the thread panel starts open. Defaults to open; a docked window is too narrow. */
  defaultRightPanelOpen?: boolean;
};

type TicketReplyKind = 'app' | 'slack' | 'channel';

/**
 * Reply routing is per-ticket, not per-channel: an app-sourced ticket can live in ANY
 * desk channel (e.g. EMAIL intake + a connected app), so channel.type alone can no
 * longer pick the thread/composer. 'channel' = the channel-type chain, unchanged.
 */
const getTicketReplyKind = (ticketMetadata: unknown): TicketReplyKind => {
  const metadata = ticketMetadata as
    | { deskSource?: { type?: string }; source?: string }
    | null
    | undefined;
  if (metadata?.deskSource?.type === 'app') return 'app';
  if (metadata?.source === 'slack') return 'slack';
  return 'channel';
};

export const SupportTicketDetail = ({
  ticketFilter,
  isMember,
  onMailtoClick,
  channelPreference,
  channelPreferenceLoaded,
  navBasePath,
  onBack,
  navTickets,
  showAdjacentNav = true,
  trackSource: trackSourceProp,
  host = 'support',
  shortcutsEnabled = true,
  defaultRightPanelOpen = true,
}: SupportTicketDetailProps): ReactElement => {
  const {
    workspaceId: routeWorkspaceId,
    channelId: channelIdParam,
    ticketId: ticketIdParam,
  } = useParams<{
    workspaceId?: string;
    channelId?: string;
    ticketId?: string;
  }>();
  const supportBase = routeWorkspaceId ? `/${routeWorkspaceId}/support` : '/support';
  const shareableOrigin = useShareableOrigin();
  const { workspaceId } = useAuthContextValues();
  const [isRightPanelOpen, setIsRightPanelOpen] = useState<boolean>(defaultRightPanelOpen);
  // A docked window is too narrow to split, so there the thread takes the conversation's
  // place under the ticket's header, rather than sitting beside it as it does on the full
  // page, and the header's thread button switches between the two. While the thread is up
  // the conversation's shortcuts stand down, so a key cannot open a reply hidden under it.
  const isThreadOverConversation = host === 'dock' && isRightPanelOpen;
  const isThreadBesideConversation = host !== 'dock' && isRightPanelOpen;
  const conversationShortcutsEnabled = shortcutsEnabled && !isThreadOverConversation;
  // The header's height, which is where a docked window's thread starts, and the spot in
  // the header that takes the thread's own tools (Ask AI, call, notes, its menu) in place
  // of the thread's title bar, which would repeat the ticket's ID and title.
  const [ticketHeaderEl, setTicketHeaderEl] = useState<HTMLDivElement | null>(null);
  const [ticketHeaderHeight, setTicketHeaderHeight] = useState(0);
  const [threadToolsEl, setThreadToolsEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (host !== 'dock' || !ticketHeaderEl) return undefined;
    // The observer reports the size it starts with, so there is no read here to force a
    // layout. It runs after layout and before paint; flushing there puts the thread at the
    // header's new height in the same frame, where a plain update would land a frame late
    // and the thread would jump.
    const observer = new ResizeObserver(() =>
      flushSync(() => setTicketHeaderHeight(ticketHeaderEl.offsetHeight)),
    );
    observer.observe(ticketHeaderEl);
    return (): void => observer.disconnect();
  }, [host, ticketHeaderEl]);
  const isAIPanelOpen = useSelector(
    xyneAIActor,
    snapshot => snapshot.context.xyneAIState === 'open',
  );
  const restoreThreadOnSidebarCloseRef = useRef<boolean>(false);
  const prevIsAIPanelOpenRef = useRef<boolean>(isAIPanelOpen);
  useEffect(() => {
    const wasOpen = prevIsAIPanelOpenRef.current;
    const isOpen = isAIPanelOpen;
    prevIsAIPanelOpenRef.current = isOpen;
    if (wasOpen && !isOpen && restoreThreadOnSidebarCloseRef.current) {
      setIsRightPanelOpen(true);
      restoreThreadOnSidebarCloseRef.current = false;
    }
  }, [isAIPanelOpen]);
  const [composerOpen, setComposerOpenState] = useState<boolean>(false);
  // Which gesture opened the reply composer — read by EmailComposer's
  // COMPOSER_OPENED on mount. Set right before setComposerOpen(true).
  const composerOpenSourceRef = useRef<'reply_pill' | 'thread_item' | 'keyboard' | 'reopen_draft'>(
    'reply_pill',
  );
  const [replyToEmailId, setReplyToEmailId] = useState<string | null>(null);
  const [replyMode, setReplyMode] = useState<'reply' | 'replyAll'>('replyAll');
  const [showArchiveConfirmDialog, setShowArchiveConfirmDialog] = useState(false);
  const [isArchivingTicket, setIsArchivingTicket] = useState(false);
  const clearStoredRecipients = useCallback((cid: string | null | undefined): void => {
    if (!cid) return;
    try {
      localStorage.removeItem(`xyne:emailDraft:recipients:${cid}`);
    } catch {
      /* ignore */
    }
  }, []);
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const navigationType = useNavigationType();
  const routerState = location.state as {
    conversationId?: string | null;
    ticketId?: string | null;
    returnToUrl?: string | null;
    shouldNavigateBack?: boolean;
    trackSource?: string;
  };
  // List navigation supplies stable IDs in router state; direct URL loads and
  // new-tab openings fall back to the :ticketId path parameter below.
  const stateConversationId = routerState?.conversationId ?? null;
  const ticketId = routerState?.ticketId ?? null;

  // channelId for ACL + query gating — comes from the URL path. Both ticket
  // fetches below require it; without it we don't run the queries at all.
  const routeChannelId = channelIdParam ?? '';
  // `mail` is set by navigateToMail (mail search-result click) and carries
  // either Postgres email.id or Gmail externalMessageId. We scroll to the
  // matching EmailThreadItem after emails load.
  const targetMailId = searchParams.get('mail');

  // Fetch the ticket metadata needed to resolve the detail view. Emails and drafts use
  // their dedicated conversation-scoped queries below. supportTicketDetailV2 looks up by
  // `id` when list navigation supplied it, else by `xyneId` from the URL path param.
  const [ticket] = useRacedQuery(
    queries.supportTicketDetailV2({
      id: ticketId || undefined,
      xyneId: ticketIdParam || undefined,
      workspaceId,
      channelId: routeChannelId,
      isMember,
    }),
    { enabled: (!!ticketId || !!ticketIdParam) && !!routeChannelId },
  );
  // Phone fields are set per app desk (Desk Settings → Telephony).
  const softphoneChannelId = ticket?.channelId || routeChannelId;
  const { data: softphone } = useQuery({
    queryKey: TELEPHONY_QUERY_KEYS.softphone(softphoneChannelId),
    queryFn: () => getSoftphone(softphoneChannelId),
    enabled: !!softphoneChannelId,
  });
  const phoneFieldNames = useMemo(() => softphone?.phoneFieldNames ?? [], [softphone]);
  const hasPhoneFields = phoneFieldNames.length > 0;
  const [ticketFormValues] = useCachedQuery(
    queries.getFormEntityValuesByEntityId({ entityId: ticket?.id ?? '' }),
    { enabled: !!ticket?.id && hasPhoneFields },
  );
  // Calls link only when they dialled one of these numbers, so other numbers and inbound calls never land here.
  const ticketPhoneNumbers = useMemo(() => {
    if (phoneFieldNames.length === 0) return [];
    const names = new Set(phoneFieldNames);
    return (ticketFormValues ?? [])
      .filter(entry => names.has(entry.globalField?.fieldName ?? entry.formField?.fieldName ?? ''))
      .map(entry => readFormEntityValue(entry))
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map(value => value.trim());
  }, [ticketFormValues, phoneFieldNames]);

  const detailConversationId = ticket?.conversationId ?? stateConversationId;
  const isAppSourcedTicket = getTicketReplyKind(ticket?.metadata) === 'app';
  // Without this a Slack ticket on an EMAIL desk falls through to EmailComposer below.
  const isSlackSourcedTicket = getTicketReplyKind(ticket?.metadata) === 'slack';
  const ticketEmailDrafts = useEmailDrafts(detailConversationId, routeChannelId, isMember);

  // Start the primary email query from router state while ticket metadata loads,
  // then include any merged-ticket conversations once the detail query resolves.
  const allConversationIds = useMemo(() => {
    const ids = new Set<string>();
    if (detailConversationId) ids.add(detailConversationId);
    (ticket?.referencesIn ?? [])
      .filter(ref => ref.relationType === TicketReferenceRelation.MERGED_INTO)
      .forEach(ref => {
        if (ref.sourceTicket?.conversationId) ids.add(ref.sourceTicket.conversationId);
      });
    return Array.from(ids);
  }, [detailConversationId, ticket?.referencesIn]);

  // conversationId -> the manually-merged-in ticket that owns it (needed so its
  // thread-root email uses the ticket-level unmerge action; see mergedRootEmailSource).
  const mergedSourceByConversationId = useMemo(() => {
    const map = new Map<string, { id: string; xyneId?: string | null | undefined }>();
    (ticket?.referencesIn ?? [])
      .filter(ref => ref.relationType === TicketReferenceRelation.MERGED_INTO)
      .forEach(ref => {
        if (ref.sourceTicket?.id && ref.sourceTicket?.conversationId) {
          map.set(ref.sourceTicket.conversationId, {
            id: ref.sourceTicket.id,
            xyneId: ref.sourceTicket.xyneId,
          });
        }
      });
    return map;
  }, [ticket?.referencesIn]);

  const handleUnmergeMergedSource = useCallback(
    async (sourceTicketId: string, sourceTicketXyneId?: string | null): Promise<void> => {
      const toastId = toast.loading('Unmerging ticket...');
      try {
        await apiInstance.post(`/tickets/${sourceTicketId}/unmerge`);
        trackDeskOutcome(
          'EMAIL_DEMERGED',
          ticket,
          { deskType: channelPreference?.deskType ?? null },
          { kind: 'ticket_unmerge', sourceTicketId },
        );
        toast.success('Ticket unmerged successfully', {
          id: toastId,
          description: sourceTicketXyneId
            ? `${sourceTicketXyneId} is now a separate ticket`
            : undefined,
        });
        if (sourceTicketXyneId && channelIdParam) {
          // Same in-place swap as prev/next — the opener stays directly behind us.
          void navigate(`${navBasePath ?? supportBase}/${channelIdParam}/${sourceTicketXyneId}`, {
            replace: true,
            state: {
              ...(routerState?.shouldNavigateBack ? { shouldNavigateBack: true } : {}),
              ...(routerState?.returnToUrl ? { returnToUrl: routerState.returnToUrl } : {}),
            },
          });
        }
      } catch (err) {
        toast.error('Unmerge Failed', {
          id: toastId,
          description: getApiErrorMessage(err, 'Operation failed. Please try again.'),
        });
      }
    },
    [
      channelIdParam,
      navigate,
      navBasePath,
      routerState?.shouldNavigateBack,
      routerState?.returnToUrl,
      supportBase,
    ],
  );

  const [allEmails] = useRacedQuery(
    queries.getEmailsForConversationsV2({
      conversationIds: allConversationIds,
      channelId: routeChannelId,
      isMember,
    }),
    { enabled: allConversationIds.length > 0 },
  );

  const emails = useMemo(() => (allEmails as Email[] | undefined) ?? [], [allEmails]);
  const emailCollapseState = useEmailCollapseState(emails);

  const initiator = useMemo(() => {
    const first = emailCollapseState.sortedEmails[0];
    if (!first?.from) return null;
    return parseFromField(first.from);
  }, [emailCollapseState.sortedEmails]);

  // When arriving via a mail deep-link (`?mail=<id>`), un-collapse the target
  // email so it's visible, then scroll to it with a brief yellow flash.
  const scrolledForTargetRef = useRef<string | null>(null);
  useEffect(() => {
    if (!targetMailId) {
      scrolledForTargetRef.current = null;
      return;
    }
    if (emails.length === 0) return;
    if (scrolledForTargetRef.current === targetMailId) return;
    if (!emails.some(e => e.id === targetMailId)) return;
    scrolledForTargetRef.current = targetMailId;
    emailCollapseState.expandOne(targetMailId);
    const raf = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const target =
          document.getElementById(`mail-${targetMailId}`) ||
          document.querySelector(`[data-external-message-id="${targetMailId}"]`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          target.classList.add('bg-yellow-50');
          setTimeout(() => target.classList.remove('bg-yellow-50'), 2500);
        }
      });
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetMailId, emails]);

  const channelId = ticket?.channelId || routeChannelId;
  const conversationId = ticket?.conversationId ?? stateConversationId;
  // A docked window shows the thread in the conversation's place, so it loads the thread's
  // query ahead, with the arguments the thread builds for itself. The thread then draws
  // whole on its first frame, instead of its reply box alone until the messages arrive.
  const threadMembership = useChannelParticipation(host === 'dock' ? (channelId ?? '') : '');
  const threadQuery = useMemo(
    () =>
      queries.threadConversationV2({
        conversationId: conversationId || ' ',
        ...(channelId ? { channelId, ...(threadMembership ? { isMember: true } : {}) } : {}),
      }),
    [conversationId, channelId, threadMembership],
  );
  useCachedQuery(threadQuery, { enabled: host === 'dock' && !!conversationId });
  const title = ticket?.title ?? null;
  // DB ticket id (not the xyneId) for per-user mailbox actions; router state carries it
  // on list navigation, else it comes from the fetched ticket row.
  const mailboxTicketId = ticket?.id ?? ticketId ?? null;
  const boardId = ticket?.boardId ?? null;

  const draftAgentSlug = channelPreference?.autoDraftAgentSlug || 'draft-agent';
  const { setSelectedAgentSlug } = useSelectedAgent();

  const openDraftAgentSession = useCallback(
    (explicitSessionId?: string): void => {
      if (!conversationId || !channelId) {
        xyneAIActor.send({ type: 'OPEN', trackSource: 'support_screen' });
        return;
      }
      setSelectedAgentSlug(draftAgentSlug);
      window.dispatchEvent(new PopStateEvent('popstate'));

      let sessionId: string | null = explicitSessionId ?? null;
      if (!sessionId) {
        try {
          sessionId = localStorage.getItem(`xd-ai-session:${channelId}_${conversationId}`);
        } catch {
          sessionId = null;
        }
      }

      const threadInfo = { conversationId, previewText: title ?? '' };
      xyneAIActor.send({
        type: 'OPEN',
        trackSource: 'support_screen',
        contextType: 'chat',
        channelId,
        threadInfo,
        focusSessionId: sessionId ?? conversationId,
        deskAutoDraft: { conversationId, channelId },
      });
    },
    [conversationId, channelId, draftAgentSlug, title, setSelectedAgentSlug],
  );

  useEffect(() => {
    if (!conversationId) {
      setComposerOpenState(false);
      return;
    }
    setComposerOpenState(composerOpenByConv.get(conversationId) ?? false);
  }, [conversationId]);

  const setComposerOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    next => {
      setComposerOpenState(prev => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        if (conversationId) {
          if (resolved) composerOpenByConv.set(conversationId, true);
          else composerOpenByConv.delete(conversationId);
        }
        return resolved;
      });
    },
    [conversationId],
  );

  const channelIntegrationInfo = useChannelIntegrationInfo(channelId || null);
  const deskEmail = channelIntegrationInfo.email ?? '';

  useAskAiTicketContext({
    channelId: channelId || null,
    conversationId: conversationId ?? null,
    previewText: title || 'Ticket conversation',
  });
  const ticketDraft = ticketEmailDrafts[0];
  const draftAutoOpenedConversationRef = useRef<string | null>(null);
  useEffect(() => {
    if (!conversationId) return;
    if (draftAutoOpenedConversationRef.current === conversationId) return;
    if (ticketDraft?.draftContent?.trim()) {
      composerOpenSourceRef.current = 'reopen_draft';
      setComposerOpen(true);
      draftAutoOpenedConversationRef.current = conversationId;
      if (ticketDraft.userId === null) {
        setReplyMode('replyAll');
      }
    }
  }, [conversationId, ticketDraft, setComposerOpen, setReplyMode]);

  const cursorStart =
    ticket?.id && typeof ticket.lastEmailAt === 'number'
      ? { id: ticket.id, lastEmailAt: ticket.lastEmailAt }
      : null;

  const goToTicket = (
    t: {
      id: string;
      xyneId?: string | null;
      channelId?: string | null;
      conversationId: string;
      title: string;
    },
    trackSource: 'adjacent_nav' | 'keyboard' = 'adjacent_nav',
  ): void => {
    if (!t.xyneId) return;
    const nextChannelId = t.channelId || channelIdParam;
    if (!nextChannelId) return;
    // Swap the ticket in place: pushing would bury the opener under the ticket chain
    // and leave the back arrow one entry short of it.
    void navigate(`${navBasePath ?? supportBase}/${nextChannelId}/${t.xyneId}`, {
      replace: true,
      state: {
        conversationId: t.conversationId,
        ticketId: t.id,
        trackSource,
        ...(routerState?.shouldNavigateBack ? { shouldNavigateBack: true } : {}),
        ...(routerState?.returnToUrl ? { returnToUrl: routerState.returnToUrl } : {}),
      },
    });
  };

  type DeskNavRow = {
    id: string;
    xyneId?: string | null;
    channelId?: string | null;
    conversationId: string;
    title: string;
    lastEmailAt?: number | null;
  };
  const currentNavRow: DeskNavRow | null = ticket
    ? {
        id: ticket.id,
        xyneId: ticket.xyneId,
        channelId: ticket.channelId,
        conversationId: ticket.conversationId,
        title: ticket.title,
        lastEmailAt: ticket.lastEmailAt,
      }
    : null;
  const { prev: windowPrev, next: windowNext } = useTicketKeysetWindow<
    DeskNavRow,
    { id: string; lastEmailAt: number }
  >({
    currentId: ticket?.id ?? null,
    currentRow: currentNavRow,
    seed: navTickets,
    idOf: r => r.id,
    cursorOf: r => ({ id: r.id, lastEmailAt: r.lastEmailAt ?? 0 }),
    fetchPage: async (start, dir, limit) => {
      if (!channelId) return [];
      const { conversationIdWhitelist: _ciw, ...restTicketFilter } = ticketFilter;
      return (await zero.run(
        queries.supportTicketsPageV4({
          channelId,
          isMember,
          ...restTicketFilter,
          ...(_ciw !== undefined ? { conversationIds: _ciw } : {}),
          limit,
          start,
          dir,
        }),
        { type: 'complete' },
      )) as DeskNavRow[];
    },
    enabled: !!channelId && !!ticket?.id,
  });

  const goBackToTicketList = useCallback((): void => {
    if (onBack) {
      onBack();
      return;
    }
    // Every marker is stamped by the opener (desk list, Kanban, My Tickets, cmd+K,
    // the search results screen) as it pushes this entry, so its page is one Back
    // away — pop it rather than stacking a second copy.
    // returnToUrl is only a signal now; we never navigate to it, so it needs no URL check.
    if (routerState?.shouldNavigateBack || routerState?.returnToUrl) {
      void navigate(-1);
      return;
    }
    const base = navBasePath ?? supportBase;
    const back = channelIdParam ? `${base}/${channelIdParam}` : base;
    void navigate(back, { replace: true });
  }, [
    channelIdParam,
    navBasePath,
    navigate,
    onBack,
    routerState?.shouldNavigateBack,
    routerState?.returnToUrl,
    supportBase,
  ]);

  const navigateAdjacent = async (
    dir: 'forward' | 'backward',
    trackSource: 'adjacent_nav' | 'keyboard' = 'adjacent_nav',
  ): Promise<void> => {
    const windowTarget = dir === 'forward' ? windowNext : windowPrev;
    if (windowTarget) {
      goToTicket(windowTarget, trackSource);
      return;
    }
    if (!cursorStart || !channelId) return;
    try {
      const { conversationIdWhitelist: _ciw, ...restTicketFilter } = ticketFilter;
      const result = (await zero.run(
        queries.supportTicketsPageV4({
          channelId,
          isMember,
          ...restTicketFilter,
          ...(_ciw !== undefined ? { conversationIds: _ciw } : {}),
          limit: 1,
          start: cursorStart,
          dir,
        }),
        { type: 'complete' },
      )) as Array<{
        id: string;
        xyneId?: string | null;
        channelId?: string | null;
        conversationId: string;
        title: string;
      }>;
      const target = result?.[0];
      if (target) goToTicket(target, trackSource);
    } catch (err) {
      logger.error(Event.ZERO_RUN_ERROR, {
        source: 'SupportTicketDetail.navigateAdjacent',
        dir,
        channelId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleArchiveTicket = (): void => {
    if (!ticket || isArchivingTicket) return;

    try {
      if (ticket.isArchived) {
        throw new Error('Ticket is already archived');
      }

      setIsArchivingTicket(true);
      setShowArchiveConfirmDialog(false);
      void surfaceMutationError(
        zero.mutate(
          mutators.ticket.archiveDeskTicket({
            id: ticket.id,
            updatedAt: Date.now(),
          }),
        ),
        'Failed to archive ticket',
      ).then(ok => {
        setIsArchivingTicket(false);
        if (ok) {
          // The desk archive bypasses TicketDetails, so the shared outcome is
          // emitted here; CONFIRM_ARCHIVE_TICKET stays as the click.
          trackTicketOutcome('TICKET_ARCHIVED', ticket, {
            surface: 'desk_detail',
            deskType: channelPreference?.deskType ?? null,
            hasFirstResponse: !!ticket.firstRespondedAt,
          });
          toast.success('Ticket archived successfully');
          goBackToTicketList();
        }
      });
    } catch (err) {
      setIsArchivingTicket(false);
      toast.error('Failed to archive ticket', {
        description: err instanceof Error ? err.message : 'Please try again',
      });
    }
  };

  // Keyboard shortcuts: j = next, k = previous, e = toggle collapse/expand all.
  // A shortcut fires no DOM click, so each one reports itself here; the ticket
  // it lands on reports SUPPORT_TICKET_VIEWED with source 'keyboard'.
  const trackKeyboardNav = (
    action: 'next' | 'prev' | 'collapse_all' | 'reply' | 'reply_all',
  ): void => {
    globalClickTracker.trackManualEvent('Support', 'KEYBOARD_NAV', undefined, {
      action,
      ...(ticket?.id && { ticketId: ticket.id }),
      host,
    });
  };
  useShortcut(
    'j',
    () => {
      trackKeyboardNav('next');
      void navigateAdjacent('forward', 'keyboard');
    },
    {
      scope: 'global',
      description: 'Next ticket',
      category: 'Support',
      enabled: shortcutsEnabled && showAdjacentNav,
    },
  );
  useShortcut(
    'k',
    () => {
      trackKeyboardNav('prev');
      void navigateAdjacent('backward', 'keyboard');
    },
    {
      scope: 'global',
      description: 'Previous ticket',
      category: 'Support',
      enabled: shortcutsEnabled && showAdjacentNav,
    },
  );
  useShortcut(
    'e',
    () => {
      if (emailCollapseState.canToggleAll) {
        trackKeyboardNav('collapse_all');
        emailCollapseState.toggleAll();
      }
    },
    {
      scope: 'global',
      description: 'Collapse / expand all emails',
      category: 'Support',
      enabled: conversationShortcutsEnabled && emailCollapseState.canToggleAll,
    },
  );
  useShortcut(
    'r',
    () => {
      trackKeyboardNav('reply');
      composerOpenSourceRef.current = 'keyboard';
      setReplyToEmailId(null);
      setReplyMode('reply');
      setComposerOpen(true);
    },
    {
      scope: 'global',
      description: 'Reply',
      category: 'Support',
      enabled: conversationShortcutsEnabled && !composerOpen,
    },
  );
  useShortcut(
    'a',
    () => {
      trackKeyboardNav('reply_all');
      composerOpenSourceRef.current = 'keyboard';
      setReplyToEmailId(null);
      setReplyMode('replyAll');
      setComposerOpen(true);
    },
    {
      scope: 'global',
      description: 'Reply all',
      category: 'Support',
      enabled: conversationShortcutsEnabled && !composerOpen,
    },
  );

  // ── Email thread summary ──
  const [emailSummaryState, setEmailSummaryState] = useState<'idle' | 'loading' | 'done' | 'error'>(
    'idle',
  );
  const [emailSummaryPoints, setEmailSummaryPoints] = useState<string[]>([]);
  const [emailSummarySummary, setEmailSummarySummary] = useState('');
  const [emailSummaryError, setEmailSummaryError] = useState('');
  const [showEmailSummary, setShowEmailSummary] = useState(false);
  const emailSummaryAbortRef = useRef<AbortController | null>(null);
  const threadScrollRef = useRef<HTMLDivElement>(null);
  const composerOverlayRef = useRef<HTMLDivElement>(null);
  const [composerOverlayHeight, setComposerOverlayHeight] = useState<number>(96);
  useEffect(() => {
    const el = composerOverlayRef.current;
    if (!el) return undefined;
    const update = (): void => setComposerOverlayHeight(el.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Reset summary when conversation changes or new emails arrive
  const emailCount = emails.length;
  useEffect(() => {
    emailSummaryAbortRef.current?.abort();
    setEmailSummaryState('idle');
    setEmailSummaryPoints([]);
    setEmailSummarySummary('');
    setEmailSummaryError('');
    setShowEmailSummary(false);
  }, [conversationId, emailCount]);

  const fetchEmailSummary = useCallback(
    async (regenerate = false) => {
      if (!conversationId) return;
      emailSummaryAbortRef.current?.abort();
      const controller = new AbortController();
      emailSummaryAbortRef.current = controller;

      setEmailSummaryState('loading');
      setEmailSummaryPoints([]);
      setEmailSummarySummary('');
      setEmailSummaryError('');

      // Outcome of the summary request. Length bucket only, never the text.
      const startedAt = Date.now();
      const summaryOutcome = (
        name: 'EMAIL_SUMMARY_GENERATED' | 'EMAIL_SUMMARY_FAILED',
        extra: Record<string, unknown>,
      ): void => {
        trackDeskOutcome(
          name,
          ticket,
          { deskType: channelPreference?.deskType ?? null, emailCount },
          {
            isRegenerate: regenerate,
            latencyMs: Date.now() - startedAt,
            ...extra,
          },
        );
      };
      await summarizeEmailThread(
        conversationId,
        {
          onComplete: data => {
            setEmailSummarySummary(data.summary);
            setEmailSummaryPoints(data.keypoints);
            setEmailSummaryState('done');
            summaryOutcome('EMAIL_SUMMARY_GENERATED', {
              summaryLengthBucket: lengthBucket(data.summary.length),
              keyPointsCount: data.keypoints.length,
            });
          },
          onError: error => {
            setEmailSummaryError(error);
            setEmailSummaryState('error');
            if (!controller.signal.aborted) {
              summaryOutcome('EMAIL_SUMMARY_FAILED', { errorKind: 'request' });
            }
          },
        },
        controller.signal,
        regenerate,
      );
    },
    [conversationId, ticket, channelPreference?.deskType, emailCount],
  );

  const targetMessageId = searchParams.get('messageId');

  // Get channel info and user status
  const channel = useChannel(channelId);

  const openTicketId = ticket?.id;
  const channelType = channel?.type;
  // Not the open ticket while full-page search covers it, out of sight there, as leaving the page
  // made it not the open one; it is again, the latest one shown, once the route is back on the page
  // — not as a collapse starts, while a ticket in full page's side panel is still the one in view.
  const pageCoverage = usePageCoverage();
  useEffect(() => {
    if (!openTicketId || ticketPhoneNumbers.length === 0 || channelType !== ChannelType.APP) {
      return undefined;
    }
    const ticket = { ticketId: openTicketId, numbers: ticketPhoneNumbers };
    let hide: (() => void) | null = null;
    const show = (): void => {
      hide?.();
      hide = showCloudAgentOpenTicket(ticket);
    };
    const stopShowing = (): void => {
      hide?.();
      hide = null;
    };
    if (!pageCoverage.isCovered()) show();
    const stopWatching = pageCoverage.subscribe(covered => {
      if (covered) stopShowing();
    });
    const stopWatchingReturn = pageCoverage.subscribeReturn(show);
    return (): void => {
      stopWatching();
      stopWatchingReturn();
      stopShowing();
    };
  }, [openTicketId, ticketPhoneNumbers, channelType, pageCoverage]);
  const [mailboxRows] = useCachedQuery(
    queries.myTicketMailboxV2({
      ticketId: mailboxTicketId ?? '',
      channelId: routeChannelId,
      isMember,
    }),
    { enabled: channel?.type === ChannelType.EMAIL && !!mailboxTicketId },
  );
  const mailboxOverlay = mailboxRows?.[0];
  const [conversationLabelMappings] = useCachedQuery(
    queries.conversationLabelMappingsByConversationIdV2({
      conversationId: conversationId || '',
      channelId: routeChannelId,
      isMember,
    }),
    { enabled: !!conversationId },
  );

  // SUPPORT_TICKET_VIEWED: one event per ticket arrival, however the agent got
  // here (inbox row, kanban card, j/k, search, a chat link, a citation, a new
  // tab, the back button). Waits for the ticket row and its emails so the
  // dimensions ride along, then latches on the ticket id so re-renders and
  // composer toggles don't refire. `source` precedence: host prop (side panel)
  // → router state (CHANNEL_VIEWED rule, see readTrackSource) → ?src= (new tab,
  // citation URLs). No label: the subject is user content.
  const viewedTicketIdRef = useRef<string | null>(null);
  const emailsLoaded = allConversationIds.length === 0 || allEmails !== undefined;
  useEffect(() => {
    if (!ticket?.id || !emailsLoaded) return;
    if (viewedTicketIdRef.current === ticket.id) return;
    viewedTicketIdRef.current = ticket.id;
    markDeskTicketViewed(ticket.id);
    const source =
      trackSourceProp ??
      readTrackSource(location.state, navigationType, location.key, searchParams.get('src'));
    globalClickTracker.trackManualEvent('Support', 'SUPPORT_TICKET_VIEWED', undefined, {
      ...deskTicketTrackingMetadata(ticket, {
        deskType: channelPreference?.deskType ?? null,
        mailbox: mailboxOverlay,
        draft: ticketDraft,
        emailCount: emails.length,
        isMerged: mergedSourceByConversationId.size > 0,
        labelCount: conversationLabelMappings?.length ?? 0,
      }),
      source,
      host,
      scrolledToEmail: !!targetMailId,
      msSinceListViewed: msSinceDeskListViewed(),
    });
    // Dimensions are read at fire time; the latch key (ticket.id) is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket?.id, emailsLoaded]);
  // Subscribe to channel for real-time updates
  useChannelSubscription(channelId, conversationId ? [conversationId] : []);

  const zero = useZero();
  const [showParticipantsModal, setShowParticipantsModal] = useState(false);
  const [isScheduleCallModalOpen, setIsScheduleCallModalOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [labelPickerOpen, setLabelPickerOpen] = useState(false);
  useRecheckTicketDuplicates(ticket && !ticket.isArchived ? ticket.id : null);
  const [showAddToCanvasDialog, setShowAddToCanvasDialog] = useState(false);
  if (!ticketIdParam) {
    return (
      <div className='h-full flex items-center justify-center'>
        <div className='text-lg font-semibold text-muted-foreground'>Ticket not found</div>
      </div>
    );
  }

  // The ticket's own message thread, with the dialogs that open from it. A column beside
  // the conversation on the full page; over it in a docked window.
  const threadPanel = (
    <div className='h-full flex flex-col overflow-hidden relative' data-thread-citation-host>
      {conversationId && channelId ? (
        <>
          <ThreadMessages
            channelId={channelId}
            conversationId={conversationId}
            ticketId={ticket?.id ?? null}
            matchedMessageId={targetMessageId}
            skipInputAutoFocus
            headerActionsContainer={host === 'dock' ? threadToolsEl : null}
            onClose={() => setIsRightPanelOpen(false)}
            onAskAI={() => {
              if (isAIPanelOpen) {
                xyneAIActor.send({ type: 'CLOSE' });
              } else {
                void openDraftAgentSession();
              }
            }}
          />
        </>
      ) : (
        <div className='h-full flex items-center justify-center'>
          <div className='text-lg font-semibold text-muted-foreground'>No conversation found</div>
        </div>
      )}
      {/* Call Participants Selection Modal */}
      {conversationId && (
        <CallParticipantsSelectionModal
          isOpen={showParticipantsModal}
          onClose={() => setShowParticipantsModal(false)}
          channelId={channelId}
          conversationId={conversationId}
        />
      )}
      {/* Schedule Call Modal — single modal that always allows guests
          (people outside Xyne) to be invited alongside internal members. */}
      <ScheduleCallModal
        isOpen={isScheduleCallModalOpen}
        onClose={() => setIsScheduleCallModalOpen(false)}
        externalInviteDelivery='conversation_reply'
        {...(channelId ? { channelId } : {})}
        {...(conversationId ? { conversationId } : {})}
      />
      {ticket?.id && (
        <AddThreadToCanvasDialog
          open={showAddToCanvasDialog}
          onOpenChange={setShowAddToCanvasDialog}
          ticket={ticket}
          onSuccess={canvasId => {
            toast.success('Building canvas from this thread');
            void navigate(`${supportBase}/${ticket.channelId}/canvases/${canvasId}`);
          }}
        />
      )}
      {showArchiveConfirmDialog && (
        <Dialog
          open={showArchiveConfirmDialog}
          onOpenChange={setShowArchiveConfirmDialog}
          title='Archive Ticket'
        >
          <div className='p-6'>
            <div className='flex items-center gap-3 mb-4'>
              <div className='p-2 rounded-full bg-destructive/10'>
                <AlertCircle className='w-6 h-6 text-destructive' />
              </div>
              <h3 className='text-lg font-semibold'>This action is irreversible</h3>
            </div>
            <p className='text-sm text-muted-foreground mb-6'>
              {ticket?.isArchived
                ? 'This ticket is already archived. It is hidden from the Desk ticket list, while the existing conversation data stays preserved.'
                : 'Once archived, this ticket cannot be unarchived. It will be hidden from the Desk ticket list, while the existing conversation data stays preserved.'}
            </p>

            <div className='flex justify-end gap-3'>
              <Button
                variant='secondary'
                onClick={() => setShowArchiveConfirmDialog(false)}
                data-track-category='Support'
                data-track-name='CANCEL_ARCHIVE_TICKET'
              >
                Cancel
              </Button>
              <Button
                onClick={() => handleArchiveTicket()}
                data-track-category='Support'
                data-track-name='CONFIRM_ARCHIVE_TICKET'
                disabled={!ticket || !!ticket.isArchived || isArchivingTicket}
                loading={isArchivingTicket}
                className='bg-destructive text-destructive-foreground hover:bg-destructive/90'
              >
                {ticket?.isArchived ? 'Already Archived' : 'Archive Ticket'}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );

  return (
    <div className='h-full flex flex-col overflow-hidden'>
      <ResizableGroup
        orientation='horizontal'
        className='flex-1 overflow-hidden'
        autoSaveId='support-ticket-detail'
        panelIds={
          isThreadBesideConversation ? ['ticket-main', 'ticket-side-panel'] : ['ticket-main']
        }
      >
        <Panel
          id='ticket-main'
          defaultSize={isThreadBesideConversation ? '65%' : '100%'}
          minSize={isThreadBesideConversation ? '30%' : '100%'}
          maxSize={isThreadBesideConversation ? '70%' : '100%'}
        >
          <div className='h-full flex flex-col overflow-hidden relative'>
            <div
              ref={setTicketHeaderEl}
              className='w-full px-6 py-4 flex flex-col gap-2.5 shrink-0 sticky top-0 bg-background z-10 border-b border-border'
            >
              <div className='flex flex-wrap items-center gap-2 min-w-0 overflow-hidden'>
                {/* Hidden in the search-results pane (showAdjacentNav=false): it hosts the ticket
                    with its own close header and has no ticket list to return to. */}
                {showAdjacentNav && (
                  <button
                    type='button'
                    onClick={() => void navigate(-1)}
                    className='p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0'
                    aria-label='Back to ticket list'
                    data-track-category='Support'
                    data-track-name='BackToList'
                    data-track-metadata={JSON.stringify({
                      ...(ticket?.id && { ticketId: ticket.id }),
                      host,
                    })}
                  >
                    <ArrowLeft size={18} />
                  </button>
                )}
                {/* A thread open beside the ticket already carries its ID. */}
                {!isThreadBesideConversation && (
                  <span className='bg-border py-[3px] px-3 flex items-center justify-center text-xs text-foreground rounded-md font-mono shrink-0 whitespace-nowrap'>
                    {ticketIdParam}
                  </span>
                )}
                {channel?.type === ChannelType.EMAIL && mailboxTicketId && channelId && (
                  <MailboxActions
                    ticketId={mailboxTicketId}
                    channelId={channelId}
                    slot='star'
                    mailboxOverlay={mailboxOverlay}
                  />
                )}
                {/* `min-w-32` (rem, so it tracks font scaling) is what makes the
                    row break its flex line instead of crushing the title to nothing. */}
                <TruncatedTooltip content={title || 'Untitled Ticket'} side='bottom'>
                  <span className='font-medium text-foreground flex-1 min-w-32 truncate'>
                    {title || 'Untitled Ticket'}
                  </span>
                </TruncatedTooltip>

                {/* Prev/Next + Status pill + ··· overflow menu */}
                <div className='flex items-center gap-1.5 min-w-0 shrink-0'>
                  {/* Adjacent-ticket paging — hidden in the search-results pane (no ticket list
                      to page through); the status pill + overflow menu below stay visible. */}
                  {showAdjacentNav && (
                    <div className='flex items-center gap-0.5'>
                      <Tooltip
                        side='bottom'
                        delayDuration={300}
                        content={
                          <span className='flex items-center gap-2'>
                            Previous ticket
                            <kbd className='px-1 py-px rounded bg-background/15 border border-background/20 text-[10px] font-mono uppercase'>
                              K
                            </kbd>
                          </span>
                        }
                      >
                        <button
                          type='button'
                          aria-label='Previous ticket'
                          onClick={() => void navigateAdjacent('backward')}
                          className='p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors'
                          data-track-category='Support'
                          data-track-name='PrevTicket'
                          data-track-metadata={JSON.stringify({
                            ...(ticket?.id && { ticketId: ticket.id }),
                            host,
                          })}
                        >
                          <ChevronUp size={16} />
                        </button>
                      </Tooltip>
                      <Tooltip
                        side='bottom'
                        delayDuration={300}
                        content={
                          <span className='flex items-center gap-2'>
                            Next ticket
                            <kbd className='px-1 py-px rounded bg-background/15 border border-background/20 text-[10px] font-mono uppercase'>
                              J
                            </kbd>
                          </span>
                        }
                      >
                        <button
                          type='button'
                          aria-label='Next ticket'
                          onClick={() => void navigateAdjacent('forward')}
                          className='p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors'
                          data-track-category='Support'
                          data-track-name='NextTicket'
                          data-track-metadata={JSON.stringify({
                            ...(ticket?.id && { ticketId: ticket.id }),
                            host,
                          })}
                        >
                          <ChevronDown size={16} />
                        </button>
                      </Tooltip>
                    </div>
                  )}
                  {ticket && channel?.type === ChannelType.APP && (
                    <CallButton channelId={channelId} />
                  )}
                  {/* Status pill */}
                  {ticket && (
                    <div
                      className='border border-border rounded-md overflow-hidden shrink-0'
                      title='Status'
                    >
                      <StagePicker
                        ticketId={ticket.id}
                        stageName={ticket.stageName}
                        stageLabel={ticket.stageName || 'To Do'}
                        statusV2={ticket.statusV2}
                        boardId={boardId}
                      />
                    </div>
                  )}

                  {!isThreadBesideConversation && (
                    <Tooltip
                      content={isThreadOverConversation ? 'Back to conversation' : 'Open thread'}
                      side='bottom'
                    >
                      <button
                        type='button'
                        onClick={() => setIsRightPanelOpen(open => !open)}
                        className={cn(
                          'p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0',
                          isThreadOverConversation && 'bg-muted text-foreground',
                        )}
                        aria-label={
                          isThreadOverConversation ? 'Back to conversation' : 'Open thread'
                        }
                        aria-pressed={host === 'dock' ? isThreadOverConversation : undefined}
                        data-track-category='Support'
                        data-track-name={
                          isThreadOverConversation ? 'CloseThreadPanel' : 'OpenThreadPanel'
                        }
                      >
                        <PanelRight size={18} />
                      </button>
                    </Tooltip>
                  )}

                  {/* ··· overflow menu */}
                  <DropdownMenu
                    open={moreMenuOpen}
                    onOpenChange={open => {
                      setMoreMenuOpen(open);
                      if (!open) setLabelPickerOpen(false);
                    }}
                  >
                    <DropdownMenuTrigger asChild>
                      <button
                        type='button'
                        className='p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0'
                        aria-label='More actions'
                        data-track-category='Support'
                        data-track-name='MoreMenu'
                      >
                        <MoreHorizontal size={18} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='end' className={labelPickerOpen ? 'w-64' : 'w-56'}>
                      {conversationId && channelId && (
                        <>
                          {!labelPickerOpen ? (
                            <DropdownMenuItem
                              onSelect={e => {
                                e.preventDefault();
                                setLabelPickerOpen(true);
                              }}
                              data-track-category='Support'
                              data-track-name='OpenLabelPicker'
                            >
                              <TagIcon size={14} className='shrink-0' />
                              Add label
                            </DropdownMenuItem>
                          ) : (
                            <div className='py-1'>
                              <div className='flex items-center justify-between px-3 py-1 text-xs font-medium text-foreground border-b border-border mb-1'>
                                <span>Labels</span>
                                <button
                                  type='button'
                                  aria-label='Close label picker'
                                  onClick={() => setLabelPickerOpen(false)}
                                  className='text-muted-foreground hover:text-foreground transition-colors'
                                  data-track-category='Support'
                                  data-track-name='CloseLabelPicker'
                                >
                                  <X size={12} />
                                </button>
                              </div>
                              <ConversationLabels
                                conversationId={conversationId}
                                channelId={channelId}
                                isMember={isMember}
                                slot='inline-picker'
                                appliedMappings={conversationLabelMappings ?? []}
                              />
                            </div>
                          )}
                        </>
                      )}
                      <DropdownMenuSeparator />
                      {emailCollapseState.canToggleAll && (
                        <DropdownMenuItem
                          onSelect={emailCollapseState.toggleAll}
                          data-track-category='Support'
                          data-track-name={
                            emailCollapseState.anyExpanded ? 'CollapseAllEmails' : 'ExpandAllEmails'
                          }
                        >
                          {emailCollapseState.anyExpanded ? (
                            <ChevronsDownUp size={14} className='shrink-0' />
                          ) : (
                            <ChevronsUpDown size={14} className='shrink-0' />
                          )}
                          {emailCollapseState.anyExpanded ? 'Collapse all' : 'Expand all'}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        onSelect={() => {
                          if (!channelId || !ticketIdParam) {
                            toast.error('Cannot copy link');
                            return;
                          }
                          const url = `${shareableOrigin}/support/${channelId}/${ticketIdParam}`;
                          void navigator.clipboard
                            .writeText(url)
                            .then(() => toast.success('Link copied'))
                            .catch(() => toast.error('Failed to copy link'));
                        }}
                        data-track-category='Support'
                        data-track-name='CopyTicketLink'
                        data-track-metadata={JSON.stringify(
                          deskTicketTrackingMetadata(ticket, {
                            deskType: channelPreference?.deskType ?? null,
                            emailCount,
                          }),
                        )}
                      >
                        <LinkIcon size={14} className='shrink-0' />
                        Copy link
                      </DropdownMenuItem>
                      {emails.length > 0 &&
                        channel?.type !== ChannelType.SLACK &&
                        channel?.type !== ChannelType.APP && (
                          <DropdownMenuItem
                            onSelect={() => {
                              if (!ticket?.id) return;
                              void zero
                                .mutate(
                                  mutators.emailRead.bulkMarkAsUnread({ ticketIds: [ticket.id] }),
                                )
                                .client.then(() => {
                                  trackDeskOutcome(
                                    'READ_STATE_CHANGED',
                                    ticket,
                                    { deskType: channelPreference?.deskType ?? null, emailCount },
                                    { to: 'unread', trigger: 'manual', bulkCount: 1 },
                                  );
                                });
                              goBackToTicketList();
                            }}
                            data-track-category='Support'
                            data-track-name='MarkTicketUnread'
                            data-track-metadata={JSON.stringify(
                              deskTicketTrackingMetadata(ticket, {
                                deskType: channelPreference?.deskType ?? null,
                              }),
                            )}
                          >
                            <MailOpen size={14} className='shrink-0' />
                            Mark as unread
                          </DropdownMenuItem>
                        )}
                      {channel?.type === ChannelType.EMAIL && mailboxTicketId && channelId && (
                        <>
                          {(mailboxOverlay?.state ?? MailboxState.INBOX) ===
                            MailboxState.ARCHIVED && (
                            <DropdownMenuItem
                              onSelect={() => {
                                void zero
                                  .mutate(
                                    mutators.ticketMailbox.setState({
                                      id: uuidv4(),
                                      ticketId: mailboxTicketId,
                                      channelId,
                                      state: MailboxState.INBOX,
                                      timestamp: Date.now(),
                                    }),
                                  )
                                  .server.then(result => {
                                    if (result.type === 'error') throw new Error();
                                    trackDeskOutcome(
                                      'MAILBOX_STATE_CHANGED',
                                      ticket,
                                      {
                                        deskType: channelPreference?.deskType ?? null,
                                        mailbox: mailboxOverlay,
                                        emailCount,
                                      },
                                      {
                                        to: MailboxState.INBOX,
                                        previous: mailboxOverlay?.state ?? MailboxState.INBOX,
                                        surface: 'detail',
                                      },
                                    );
                                  })
                                  .catch(() => toast.error('Failed to move mail'));
                              }}
                              data-track-category='Support'
                              data-track-name='MailboxToInbox'
                            >
                              <Inbox size={14} className='shrink-0' />
                              Move to Inbox
                            </DropdownMenuItem>
                          )}
                          {(mailboxOverlay?.state ?? MailboxState.INBOX) !== MailboxState.SPAM && (
                            <DropdownMenuItem
                              onSelect={() => {
                                void zero
                                  .mutate(
                                    mutators.ticketMailbox.setState({
                                      id: uuidv4(),
                                      ticketId: mailboxTicketId,
                                      channelId,
                                      state: MailboxState.SPAM,
                                      timestamp: Date.now(),
                                    }),
                                  )
                                  .server.then(result => {
                                    if (result.type === 'error') throw new Error();
                                    trackDeskOutcome(
                                      'MAILBOX_STATE_CHANGED',
                                      ticket,
                                      {
                                        deskType: channelPreference?.deskType ?? null,
                                        mailbox: mailboxOverlay,
                                        emailCount,
                                      },
                                      {
                                        to: MailboxState.SPAM,
                                        previous: mailboxOverlay?.state ?? MailboxState.INBOX,
                                        surface: 'detail',
                                      },
                                    );
                                  })
                                  .catch(() => toast.error('Failed to report spam'));
                              }}
                              data-track-category='Support'
                              data-track-name='MailboxSpam'
                            >
                              <Ban size={14} className='shrink-0' />
                              Report spam
                            </DropdownMenuItem>
                          )}
                        </>
                      )}
                      {channel && channel.type !== ChannelType.APP && (
                        <DropdownMenuItem
                          onSelect={e => e.preventDefault()}
                          className='p-0 focus:bg-transparent'
                        >
                          <CloudAgentDock buttonBehavior='floating' channelId={channelId} />
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => setShowArchiveConfirmDialog(true)}
                        disabled={!ticket || !!ticket.isArchived}
                        data-track-category='Support'
                        data-track-name='ArchiveTicket'
                        className='text-destructive focus:text-destructive'
                      >
                        <Archive size={14} className='shrink-0' />
                        Archive ticket
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
              <div className='flex flex-col gap-1 shrink-0'>
                <div className='pl-9 flex items-center gap-0 flex-wrap'>
                  <TicketMetaRow ticket={ticket} />
                  {initiator && (
                    <div
                      className='flex items-center gap-1.5 pr-3 mr-1.5 border-r border-border'
                      title={
                        initiator.email
                          ? `Initiated by ${initiator.name} <${initiator.email}>`
                          : `Initiated by ${initiator.name}`
                      }
                    >
                      <div className='inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-muted text-xs text-foreground whitespace-nowrap h-[24px]'>
                        <Mail size={12} className='shrink-0 text-muted-foreground' />
                        <span className='truncate max-w-[160px]'>{initiator.name}</span>
                      </div>
                    </div>
                  )}
                  {channel?.type === ChannelType.CHANNELS && emails[0]?.externalThreadId && (
                    <ChannelsDeskSourceChannel sourceConversationId={emails[0].externalThreadId} />
                  )}

                  {/* Mailbox chip + label chips.
                      Only render the row when there is at least one visible
                      chip: MailboxActions returns null for ARCHIVED state, and
                      ConversationLabels chips returns null when there are no labels. */}
                  {channelId &&
                    (() => {
                      const mailboxState = mailboxOverlay?.state ?? MailboxState.INBOX;
                      const hasMailboxChip =
                        channel?.type === ChannelType.EMAIL &&
                        !!mailboxTicketId &&
                        mailboxState !== MailboxState.ARCHIVED;
                      const hasLabelChips =
                        !!conversationId && (conversationLabelMappings?.length ?? 0) > 0;
                      if (!hasMailboxChip && !hasLabelChips) return null;
                      return (
                        <div className='flex items-center gap-1.5 flex-wrap min-h-[24px]'>
                          {hasMailboxChip && mailboxTicketId && (
                            <span className='inline-flex items-center gap-1.5'>
                              <span className='text-xs text-muted-foreground'>Mailbox:</span>
                              <MailboxActions
                                ticketId={mailboxTicketId}
                                channelId={channelId}
                                slot='chip'
                                mailboxOverlay={mailboxOverlay}
                              />
                            </span>
                          )}
                          {hasLabelChips && conversationId && (
                            <span title='Label' className='inline-flex min-w-0'>
                              <ConversationLabels
                                conversationId={conversationId}
                                channelId={channelId}
                                isMember={isMember}
                                slot='chips'
                                appliedMappings={conversationLabelMappings ?? []}
                              />
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  {host === 'dock' && (
                    <div
                      ref={setThreadToolsEl}
                      // As tall as the chips, so the thread's 28px buttons arriving do
                      // not grow the header and move everything under it.
                      className={cn(
                        'ml-auto flex h-6 items-center',
                        !isThreadOverConversation && 'hidden',
                      )}
                    />
                  )}
                </div>
                {ticket && (
                  <div className='pl-9'>
                    <TicketTagsRow ticketId={ticket.id} />
                  </div>
                )}
              </div>
            </div>
            {/* A Channels desk ticket opens the merchant's thread in the regular thread view, composer included. */}
            {channel?.type === ChannelType.CHANNELS && emails[0]?.externalThreadId && (
              <div className='flex-1 min-h-0 flex flex-col' inert={isThreadOverConversation}>
                <ChannelsDeskSourceThread sourceConversationId={emails[0].externalThreadId} />
              </div>
            )}
            <div
              ref={threadScrollRef}
              inert={isThreadOverConversation}
              className={cn(
                'flex-1 overflow-y-auto no-scrollbar px-6 py-4',
                channel?.type === ChannelType.CHANNELS && 'hidden',
              )}
              style={{
                paddingBottom: composerOverlayHeight + 12,
                transition: 'padding-bottom 280ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              {showEmailSummary &&
                (emailSummaryState === 'loading' ||
                  emailSummaryState === 'done' ||
                  emailSummaryState === 'error') && (
                  <div
                    className='absolute right-6 z-10 w-104 max-w-[calc(100%-3rem)] rounded-2xl p-px shadow-xl'
                    style={{
                      bottom: composerOverlayHeight + 68,
                      background:
                        emailSummaryState === 'loading'
                          ? 'linear-gradient(135deg, #FFB3B3, #FFCECE, #FFC0C0, #FFB3B3)'
                          : 'linear-gradient(135deg, rgba(255,179,179,0.3), rgba(255,206,206,0.15), rgba(255,179,179,0.3))',
                      backgroundSize: emailSummaryState === 'loading' ? '300% 300%' : '100% 100%',
                      animation:
                        emailSummaryState === 'loading' ? 'gradient-xy 3s ease infinite' : 'none',
                    }}
                  >
                    <div className='rounded-[calc(1rem-1px)] bg-background/95 dark:bg-background/90 backdrop-blur-xl overflow-hidden'>
                      {/* Header */}
                      <div className='flex items-center justify-between px-4 py-2.5 shrink-0'>
                        <div className='flex items-center gap-2.5'>
                          <div className='relative flex items-center justify-center w-6 h-6'>
                            {emailSummaryState === 'loading' && (
                              <div
                                className='absolute inset-0 rounded-lg opacity-30 blur-[3px]'
                                style={{
                                  background: 'linear-gradient(135deg, #FFB3B3, #FFCECE, #FFC0C0)',
                                  backgroundSize: '200% 200%',
                                  animation: 'gradient-xy 2s ease infinite',
                                }}
                              />
                            )}
                            <div
                              className='relative flex items-center justify-center w-6 h-6 rounded-lg'
                              style={{ background: '#F87171' }}
                            >
                              <Sparkles size={12} className='text-white' />
                            </div>
                          </div>
                          <span className='text-sm font-bold' style={{ color: '#1a1a1a' }}>
                            AI Summary
                          </span>
                        </div>
                        <div className='flex items-center gap-1'>
                          {(emailSummaryState === 'done' || emailSummaryState === 'error') && (
                            <Tooltip
                              side='bottom'
                              delayDuration={300}
                              content={
                                emailSummaryState === 'error' ? 'Retry' : 'Regenerate summary'
                              }
                            >
                              <button
                                type='button'
                                aria-label={
                                  emailSummaryState === 'error' ? 'Retry' : 'Regenerate summary'
                                }
                                onClick={() => void fetchEmailSummary(true)}
                                className='p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors'
                                data-track-category='Support'
                                data-track-name='RegenerateEmailSummary'
                              >
                                <RefreshCw size={13} />
                              </button>
                            </Tooltip>
                          )}
                          <button
                            type='button'
                            aria-label='Dismiss summary'
                            onClick={() => setShowEmailSummary(false)}
                            className='p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors'
                            data-track-category='Support'
                            data-track-name='DismissEmailSummary'
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>

                      {/* Content */}
                      <div className='px-4 pb-3 max-h-[45vh] overflow-y-auto'>
                        {/* Loading state */}
                        {emailSummaryState === 'loading' && (
                          <div className='space-y-3'>
                            <div className='space-y-2'>
                              <div
                                className='h-3 w-full rounded-full'
                                style={{
                                  background:
                                    'linear-gradient(90deg, rgba(255,179,179,0.08), rgba(255,206,206,0.18), rgba(255,179,179,0.08))',
                                  backgroundSize: '200% 100%',
                                  animation: 'gradient-x 2s ease-in-out infinite',
                                }}
                              />
                              <div
                                className='h-3 w-3/4 rounded-full'
                                style={{
                                  background:
                                    'linear-gradient(90deg, rgba(255,179,179,0.08), rgba(255,206,206,0.18), rgba(255,179,179,0.08))',
                                  backgroundSize: '200% 100%',
                                  animation: 'gradient-x 2s ease-in-out infinite 0.15s',
                                }}
                              />
                            </div>
                            <div className='space-y-2.5 pt-1'>
                              {[1, 0.83, 0.66].map((width, idx) => (
                                <div key={idx} className='flex items-center gap-2.5'>
                                  <div
                                    className='h-[5px] w-[5px] rounded-full shrink-0'
                                    style={{
                                      background: '#FFB3B3',
                                      opacity: 0.6,
                                      animation: `pulse 1.5s ease-in-out infinite ${idx * 0.2}s`,
                                    }}
                                  />
                                  <div
                                    className='h-3 rounded-full'
                                    style={{
                                      width: `${width * 100}%`,
                                      background:
                                        'linear-gradient(90deg, rgba(255,179,179,0.06), rgba(255,206,206,0.14), rgba(255,179,179,0.06))',
                                      backgroundSize: '200% 100%',
                                      animation: `gradient-x 2s ease-in-out infinite ${0.1 + idx * 0.15}s`,
                                    }}
                                  />
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Done state */}
                        {emailSummaryState === 'done' && (
                          <div className='space-y-3'>
                            {emailSummarySummary && (
                              <p className='text-[13px] text-muted-foreground leading-relaxed'>
                                {emailSummarySummary}
                              </p>
                            )}
                            {emailSummaryPoints.length > 0 && (
                              <>
                                {emailSummarySummary && (
                                  <div
                                    className='h-px w-full'
                                    style={{
                                      background:
                                        'linear-gradient(to right, transparent, rgba(255,179,179,0.2), transparent)',
                                    }}
                                  />
                                )}
                                <ul className='space-y-2'>
                                  {emailSummaryPoints.map((point, i) => (
                                    <li
                                      key={i}
                                      className='flex items-start gap-2.5 text-[13px] text-foreground leading-relaxed'
                                    >
                                      <span
                                        className='h-[5px] w-[5px] mt-[7px] rounded-full shrink-0'
                                        style={{ background: '#FF9B9B' }}
                                      />
                                      <span>{point}</span>
                                    </li>
                                  ))}
                                </ul>
                              </>
                            )}
                          </div>
                        )}

                        {/* Error state */}
                        {emailSummaryState === 'error' && (
                          <p className='text-sm text-destructive'>{emailSummaryError}</p>
                        )}
                      </div>

                      {/* Footer */}
                      {emailSummaryState === 'done' && (
                        <div
                          className='px-4 py-1.5 shrink-0'
                          style={{ borderTop: '1px solid rgba(255,179,179,0.12)' }}
                        >
                          <p className='text-[11px] text-muted-foreground/50'>
                            AI-generated · may not be fully accurate
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              {/* Left to the full page in a docked window, where they cover the
                  conversation more than they help: Summarize and Add to canvas. */}
              {host !== 'dock' && emails.length > 0 && (
                <Tooltip content='Summarize thread' side='left'>
                  <button
                    type='button'
                    aria-label='Summarize thread'
                    onClick={() => {
                      if (emailSummaryState === 'idle' || emailSummaryState === 'error') {
                        setShowEmailSummary(true);
                        void fetchEmailSummary();
                      } else {
                        setShowEmailSummary(prev => !prev);
                      }
                    }}
                    className='absolute right-6 z-10 flex size-11 items-center justify-center rounded-full bg-desk-accent text-white shadow-lg transition-transform hover:scale-105 hover:bg-desk-accent-hover active:scale-95'
                    style={{ bottom: composerOverlayHeight + 12 }}
                    data-track-category='Support'
                    data-track-name='SummarizeEmailThread'
                  >
                    {emailSummaryState === 'loading' && (
                      <span className='absolute inset-0 rounded-full bg-desk-accent opacity-40 animate-ping' />
                    )}
                    <Sparkles
                      size={20}
                      className={cn(
                        'relative',
                        emailSummaryState !== 'loading' && 'animate-pulse [animation-duration:3s]',
                      )}
                    />
                  </button>
                </Tooltip>
              )}
              {host !== 'dock' && (emails.length > 0 || !!conversationId) && (
                <Tooltip content='Add to canvas' side='left'>
                  <button
                    type='button'
                    aria-label='Add to canvas'
                    onClick={() => setShowAddToCanvasDialog(true)}
                    className='absolute right-20 z-10 flex size-11 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-lg transition-transform hover:scale-105 active:scale-95'
                    style={{ bottom: composerOverlayHeight + 12 }}
                    data-track-category='Support'
                    data-track-name='AddThreadToCanvas'
                  >
                    <File02Plus size={20} />
                  </button>
                </Tooltip>
              )}
              {channel?.type !== ChannelType.CHANNELS && emails && emails.length > 0 && (
                <div className='mb-6'>
                  {isAppSourcedTicket ||
                  isSlackSourcedTicket ||
                  channel?.type === ChannelType.SLACK ||
                  channel?.type === ChannelType.APP ||
                  channel?.type === ChannelType.SOCIAL_MEDIA ? (
                    <SlackThread
                      emails={emails}
                      ticketId={ticket?.id}
                      showRecipient={
                        !isAppSourcedTicket &&
                        !isSlackSourcedTicket &&
                        channel?.type === ChannelType.SOCIAL_MEDIA
                      }
                    />
                  ) : channel?.type === ChannelType.CALL ? (
                    <CallThread emails={emails} ticketId={ticket?.id} />
                  ) : (
                    <EmailThread
                      collapseState={emailCollapseState}
                      ticketId={ticket?.id}
                      onReplyToEmail={(emailId, mode) => {
                        clearStoredRecipients(conversationId);
                        composerOpenSourceRef.current = 'thread_item';
                        setReplyToEmailId(emailId);
                        setReplyMode(mode);
                        setComposerOpen(true);
                      }}
                      deskEmail={deskEmail}
                      onMailtoClick={onMailtoClick}
                      mergedSourceByConversationId={mergedSourceByConversationId}
                      onUnmergeSource={handleUnmergeMergedSource}
                    />
                  )}
                </div>
              )}
            </div>
            {(channelIntegrationInfo.sourceType === 'instagram' ||
              channelIntegrationInfo.sourceType === 'facebook') &&
              channelId &&
              conversationId && (
                <div className='contents' inert={isThreadOverConversation}>
                  <InstagramCustomerHistory
                    channelId={channelId}
                    conversationId={conversationId}
                    onTicketClick={xyneId => {
                      void navigate(`${navBasePath ?? supportBase}/${channelId}/${xyneId}`);
                    }}
                  />
                </div>
              )}
            <div
              className='absolute inset-x-0 bottom-0 z-20 bg-background'
              ref={composerOverlayRef}
              inert={isThreadOverConversation}
            >
              <DuplicateTicketsBanner ticketId={mailboxTicketId} />
              {/* Channels desk tickets reply in the thread view above. */}
              {channel?.type === ChannelType.CHANNELS ? null : isAppSourcedTicket ? (
                conversationId ? (
                  <SlackComposer
                    conversationId={conversationId}
                    channelId={channel?.id ?? null}
                    drafts={ticketEmailDrafts}
                    variant='app'
                    // The ticket is app-sourced whatever the desk type, so the
                    // channel preference alone decides whether the reply reaches
                    // the app — matching appDeskService's outbound gate.
                    recordOnly={channelPreference?.appWebhookDeliveryEnabled === false}
                  />
                ) : null
              ) : !isSlackSourcedTicket && channel?.type === ChannelType.SOCIAL_MEDIA ? (
                conversationId ? (
                  <SocialMediaReplyComposer
                    conversationId={conversationId}
                    channelId={channel?.id ?? null}
                    drafts={ticketEmailDrafts}
                    replyBasePath='/integrations/social-media'
                    placeholder={
                      channelIntegrationInfo.sourceType === 'instagram'
                        ? 'Reply to this DM…'
                        : channelIntegrationInfo.sourceType === 'facebook'
                          ? 'Reply to this message…'
                          : channelIntegrationInfo.sourceType === SOCIAL_MEDIA_SOURCE_TYPE.X
                            ? 'Reply on X… (posts: 280 characters)'
                            : 'Reply to this review…'
                    }
                    // Play caps replies at 350; Apple documents no maximum, so do not invent one.
                    {...(channelIntegrationInfo.sourceType === SOCIAL_MEDIA_SOURCE_TYPE.INSTAGRAM
                      ? { maxLength: 1000 }
                      : channelIntegrationInfo.sourceType === SOCIAL_MEDIA_SOURCE_TYPE.FACEBOOK
                        ? { maxLength: 2000 }
                        : channelIntegrationInfo.sourceType === SOCIAL_MEDIA_SOURCE_TYPE.GOOGLE_PLAY
                          ? { maxLength: 350 }
                          : channelIntegrationInfo.sourceType === SOCIAL_MEDIA_SOURCE_TYPE.X
                            ? // X's DM limit; posts (280, weighted) are checked by the backend per thread.
                              { maxLength: 10_000 }
                            : {})}
                    trackingCategory='social-media-composer'
                  />
                ) : null
              ) : isSlackSourcedTicket ||
                channel?.type === ChannelType.SLACK ||
                channel?.type === ChannelType.APP ? (
                conversationId ? (
                  <SlackComposer
                    conversationId={conversationId}
                    channelId={channel?.id ?? null}
                    drafts={ticketEmailDrafts}
                    variant={
                      !isSlackSourcedTicket && channel?.type === ChannelType.APP ? 'app' : 'slack'
                    }
                    recordOnly={
                      !isSlackSourcedTicket &&
                      channel?.type === ChannelType.APP &&
                      channelPreference?.appWebhookDeliveryEnabled === false
                    }
                  />
                ) : null
              ) : channel?.type === ChannelType.EMAIL ? (
                <AnimatePresence mode='popLayout' initial={false}>
                  {composerOpen ? (
                    <motion.div
                      key='composer'
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 10 }}
                      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                    >
                      <EmailComposer
                        conversationId={conversationId}
                        drafts={ticketEmailDrafts}
                        channelConnectedEmail={deskEmail}
                        emails={emails}
                        onClose={() => {
                          setComposerOpen(false);
                          setReplyToEmailId(null);
                        }}
                        isAIPanelOpen={isAIPanelOpen}
                        onToggleAIPanel={() => {
                          if (isAIPanelOpen) {
                            xyneAIActor.send({ type: 'CLOSE' });
                          } else {
                            xyneAIActor.send({ type: 'OPEN', trackSource: 'support_screen' });
                          }
                        }}
                        onOpenAskAISidebarFresh={() => {
                          xyneAIActor.send({ type: 'OPEN', trackSource: 'support_screen' });
                        }}
                        onSeeSources={sessionId => void openDraftAgentSession(sessionId)}
                        hasAutoDraft={ticketDraft?.autoDraftStatus === AutoDraftStatus.READY}
                        trackSource={composerOpenSourceRef.current}
                        ticket={ticket}
                        channelId={channelId}
                        channelPreference={channelPreference}
                        channelPreferenceLoaded={channelPreferenceLoaded}
                        ticketId={ticketId}
                        replyToEmailId={replyToEmailId}
                        replyMode={replyMode}
                        setReplyMode={mode => {
                          clearStoredRecipients(conversationId);
                          setReplyMode(mode);
                        }}
                        ticketSubject={title}
                      />
                    </motion.div>
                  ) : (
                    <motion.div
                      key='pill'
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 8 }}
                      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                      className='px-6 py-3'
                    >
                      <ReplyPill
                        emails={emails}
                        deskEmail={deskEmail}
                        replyMode={replyMode}
                        setReplyMode={mode => {
                          clearStoredRecipients(conversationId);
                          setReplyMode(mode);
                        }}
                        onOpen={mode => {
                          setReplyToEmailId(null);
                          setReplyMode(mode);
                          setComposerOpen(true);
                        }}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>
              ) : null}
            </div>
            {/* The conversation stays mounted underneath, so a half-written reply survives. */}
            {isThreadOverConversation && (
              <div
                className='absolute inset-x-0 bottom-0 z-30 bg-background'
                style={{ top: ticketHeaderHeight }}
              >
                {threadPanel}
              </div>
            )}
          </div>
        </Panel>
        {isThreadBesideConversation && (
          <>
            {' '}
            <Separator className='w-1 hover:bg-blue-50 active:bg-blue-100 transition-colors duration-200 cursor-col-resize flex items-center justify-center group'>
              <div className='w-px h-full bg-border'></div>
            </Separator>
            <Panel id='ticket-side-panel' defaultSize='35%' minSize='30%' maxSize='70%'>
              {threadPanel}
            </Panel>
          </>
        )}
        {/* Ask AI panel removed — there's now only one Ask AI window globally,
            mounted in AppRoot. SupportScreen tells it which ticket via
            useAskAiTicketContext above; the EmailComposer's Ask AI button
            opens it via xyneAIActor.send('OPEN'). */}
      </ResizableGroup>
    </div>
  );
};

interface EmailCollapseState {
  collapsedIds: Set<string>;
  toggleOne: (id: string) => void;
  /** Force a specific email to be expanded (used for ?mail=X deep links). */
  expandOne: (id: string) => void;
  toggleAll: () => void;
  canToggleAll: boolean;
  anyExpanded: boolean;
  lastEmailId: string | undefined;
  sortedEmails: Email[];
}

const useEmailCollapseState = (emails: Email[]): EmailCollapseState => {
  const sortedEmails = useMemo(() => {
    return [...emails].sort((a, b) => {
      const aTime = a.createdAt || 0;
      const bTime = b.createdAt || 0;
      return aTime - bTime;
    });
  }, [emails]);

  const lastEmailId = sortedEmails[sortedEmails.length - 1]?.id;
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => {
    if (sortedEmails.length <= 1) return new Set();
    return new Set(sortedEmails.slice(0, -1).map(e => e.id));
  });

  const emailIdsKey = useMemo(() => sortedEmails.map(e => e.id).join('|'), [sortedEmails]);
  const prevIdsRef = useRef<Set<string>>(new Set(sortedEmails.map(e => e.id)));
  useEffect(() => {
    setCollapsedIds(prev => {
      const currentIds = new Set(sortedEmails.map(e => e.id));
      const previousIds = prevIdsRef.current;
      const next = new Set(prev);
      for (const id of Array.from(next)) {
        if (!currentIds.has(id)) next.delete(id);
      }
      for (const email of sortedEmails) {
        if (!previousIds.has(email.id) && email.id !== lastEmailId) {
          next.add(email.id);
        }
      }
      if (lastEmailId) next.delete(lastEmailId);
      prevIdsRef.current = currentIds;
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emailIdsKey]);

  const collapsibleEmails = sortedEmails.slice(0, -1);
  const anyExpanded = collapsibleEmails.some(e => !collapsedIds.has(e.id));
  const canToggleAll = sortedEmails.length > 1;

  const toggleOne = (id: string): void => {
    if (id === lastEmailId) return;
    setCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandOne = (id: string): void => {
    setCollapsedIds(prev => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const toggleAll = (): void => {
    if (anyExpanded) {
      setCollapsedIds(new Set(collapsibleEmails.map(e => e.id)));
    } else {
      setCollapsedIds(new Set());
    }
  };

  return {
    collapsedIds,
    toggleOne,
    expandOne,
    toggleAll,
    canToggleAll,
    anyExpanded,
    lastEmailId,
    sortedEmails,
  };
};

/** The dock has no list to page through, so its tickets carry no list filter. */
const DOCKED_TICKET_FILTER: SupportTicketDetailProps['ticketFilter'] = {
  assignedTo: undefined,
  createdBy: undefined,
  priority: undefined,
  stageName: undefined,
  aiCategory: undefined,
  conversationIdWhitelist: undefined,
  hasAiDraft: undefined,
  hasSubTickets: undefined,
  userGroups: undefined,
  lastEmailAtStart: undefined,
  lastEmailAtEnd: undefined,
  createdAtStart: undefined,
  createdAtEnd: undefined,
};

interface DockedSupportTicketProps {
  ticket: DockedTicket;
  workspaceId: string | undefined;
  /** Live only in the window being worked in; see `TicketDock.activeId`. */
  shortcutsEnabled: boolean;
  onClose: (id: string) => void;
  onCompose: (channelId: string, initialTo?: string[], trackSource?: string) => void;
  /** Takes a navigation that leaves this ticket out to the page itself. */
  onNavigateOut: (path: string) => void;
}

/**
 * A ticket in the dock: the desk's own ticket view, under a private router.
 *
 * SupportTicketDetail is URL-driven. It reads its ticket from the route params,
 * and its thread panel keeps `?selectedTab` in the search params, so several
 * copies sharing the page's URL would load the wrong ticket and overwrite each
 * other's tabs. Each window gets a private URL instead, the way a Streams column
 * does. Changes that stay on this ticket stay in the window; anything that leaves
 * it (a merged or linked ticket, a canvas) opens in the page.
 *
 * Memoised: SupportScreen re-renders often and the ticket view is expensive, so a
 * window re-renders only when its own ticket or shortcut state changes.
 */
const DockedSupportTicket = memo(function DockedSupportTicket({
  ticket,
  workspaceId,
  shortcutsEnabled,
  onClose,
  onCompose,
  onNavigateOut,
}: DockedSupportTicketProps): ReactElement {
  const { id, channelId, xyneId } = ticket;
  const ticketPath = `${workspaceId ? `/${workspaceId}` : ''}/support/${channelId}/${xyneId}`;
  const params = useMemo(
    () => ({ ...(workspaceId ? { workspaceId } : {}), channelId, ticketId: xyneId }),
    [workspaceId, channelId, xyneId],
  );
  const onEscape = useCallback(
    (path: string): boolean => {
      const { pathname } = parsePath(path);
      if (!pathname || pathname === ticketPath) {
        return false;
      }
      onNavigateOut(path);
      return true;
    },
    [ticketPath, onNavigateOut],
  );

  const userChannelStatuses = useUserChannelStatuses();
  const isMember = useMemo(
    () => userChannelStatuses.some(status => status.channelId === channelId),
    [userChannelStatuses, channelId],
  );
  const [channelPreferenceRows, channelPreferenceDetails] = useCachedQuery(
    queries.getEmailChannelPreference({ channelId }),
    { enabled: !!channelId },
  );
  const handleBack = useCallback((): void => onClose(id), [onClose, id]);
  const handleMailto = useCallback(
    (email: string): void => onCompose(channelId, [email], 'mailto'),
    [onCompose, channelId],
  );

  return (
    <StreamRouterScope initialPath={ticketPath} params={params} onEscape={onEscape}>
      <SupportTicketDetail
        ticketFilter={DOCKED_TICKET_FILTER}
        isMember={isMember}
        onMailtoClick={handleMailto}
        channelPreference={channelPreferenceRows?.[0]}
        channelPreferenceLoaded={channelPreferenceDetails.type === 'complete'}
        // Archive and mark-unread "go back to the list"; in the dock that closes the window.
        onBack={handleBack}
        showAdjacentNav={false}
        shortcutsEnabled={shortcutsEnabled}
        defaultRightPanelOpen={false}
        host='dock'
        trackSource='dock'
      />
    </StreamRouterScope>
  );
});

const EmailThread = ({
  collapseState,
  ticketId,
  onReplyToEmail,
  deskEmail,
  onMailtoClick,
  mergedSourceByConversationId,
  onUnmergeSource,
}: {
  collapseState: EmailCollapseState;
  ticketId?: string | null | undefined;
  onReplyToEmail?: (emailId: string, mode: 'reply' | 'replyAll') => void;
  deskEmail?: string | null | undefined;
  onMailtoClick: (email: string) => void;
  mergedSourceByConversationId?: ReadonlyMap<
    string,
    { id: string; xyneId?: string | null | undefined }
  >;
  onUnmergeSource?: (
    sourceTicketId: string,
    sourceTicketXyneId?: string | null,
  ) => void | Promise<void>;
}): ReactElement => {
  const { sortedEmails, collapsedIds, toggleOne, lastEmailId } = collapseState;
  useMarkEmailRead(ticketId, lastEmailId ?? null, true);
  const threadAttachments = useMemo(
    () => sortedEmails.flatMap(e => e.attachments ?? []),
    [sortedEmails],
  );
  // The first email (by position in this already-createdAt-sorted list) seen for
  // each conversationId is that conversation's own root. For a foreign
  // conversationId this is a manually-merged-in ticket's thread root, which must
  // use the ticket-level unmerge action — see mergedSourceByConversationId. Root status is
  // tracked per-conversationId (not against the combined thread's overall first
  // email) because auto-merge demerge eligibility is validated per-conversation
  // server-side (EmailDemergeController resolves "root" via
  // findByConversationIdOrdered on that email's own conversationId).
  const { mergedRootEmailSource, conversationRootEmailIds } = useMemo(() => {
    const mergedMap = new Map<string, { id: string; xyneId?: string | null | undefined }>();
    const rootIds = new Set<string>();
    const seenConversationIds = new Set<string>();
    for (const e of sortedEmails) {
      if (!seenConversationIds.has(e.conversationId)) {
        seenConversationIds.add(e.conversationId);
        rootIds.add(e.id);
        const source = mergedSourceByConversationId?.get(e.conversationId);
        if (source) mergedMap.set(e.id, source);
      }
    }
    return { mergedRootEmailSource: mergedMap, conversationRootEmailIds: rootIds };
  }, [sortedEmails, mergedSourceByConversationId]);
  return (
    <div className='divide-y divide-gray-200 relative'>
      {sortedEmails.map((email, emailIndex) => {
        // A call dialled from this ticket is a JSON call record, not mail: show the
        // call card (recording + transcript controls) instead of the raw body.
        if (isCallEmailBody(email.body)) {
          return (
            <CallEmailRow
              key={email.id}
              emailId={email.id}
              body={email.body}
              ticketId={ticketId}
              attachments={email.attachments}
              className='py-4'
            />
          );
        }
        const mergedSource = mergedRootEmailSource.get(email.id);
        return (
          <EmailThreadItem
            key={email.id}
            email={email}
            emailIndex={emailIndex}
            emailCount={sortedEmails.length}
            {...(ticketId && { ticketId })}
            isCollapsed={collapsedIds.has(email.id)}
            canCollapse={email.id !== lastEmailId}
            onToggleCollapse={() => toggleOne(email.id)}
            threadAttachments={threadAttachments}
            {...(onReplyToEmail &&
              email.id !== lastEmailId && {
                // Per-email Reply / Reply all only on older messages — the
                // latest already has the dedicated bar at the thread footer,
                // so showing one here would be a duplicate.
                onReply: (mode: 'reply' | 'replyAll') => onReplyToEmail(email.id, mode),
              })}
            deskEmail={deskEmail}
            isConversationRoot={conversationRootEmailIds.has(email.id)}
            onMailtoClick={onMailtoClick}
            {...(mergedSource && { mergedSource })}
            {...(onUnmergeSource && { onUnmergeSource })}
          />
        );
      })}
    </div>
  );
};

const EmailThreadItem = ({
  email,
  emailIndex = 0,
  emailCount = 1,
  ticketId,
  isCollapsed = false,
  canCollapse = true,
  onToggleCollapse,
  onReply,
  deskEmail,
  isConversationRoot,
  threadAttachments,
  onMailtoClick,
  mergedSource,
  onUnmergeSource,
}: {
  email: Email;
  /** Position in the sorted thread and thread length — click-metadata dimensions. */
  emailIndex?: number;
  emailCount?: number;
  ticketId?: string | null | undefined;
  isCollapsed?: boolean;
  canCollapse?: boolean;
  onToggleCollapse?: () => void;
  onReply?: (mode: 'reply' | 'replyAll') => void;
  deskEmail?: string | null | undefined;
  /** True when this email is the earliest email in its own conversationId —
   * scoped per-conversation (not the combined thread's overall first email) to
   * match the backend's per-conversation root check. See canDemerge below. */
  isConversationRoot: boolean;
  threadAttachments?: NonNullable<Email['attachments']>;
  onMailtoClick: (email: string) => void;
  /** Set when this email is the thread-root of a manually-merged-in ticket and
   * must use the ticket-level unmerge action. */
  mergedSource?: { id: string; xyneId?: string | null | undefined };
  onUnmergeSource?: (
    sourceTicketId: string,
    sourceTicketXyneId?: string | null,
  ) => void | Promise<void>;
}): ReactElement => {
  const { channelId: channelIdParam } = useParams<{ channelId?: string }>();
  const navigate = useNavigate();
  const emailRouterState = useLocation().state as {
    shouldNavigateBack?: boolean;
    returnToUrl?: string | null;
  } | null;
  const { name: fromName, email: fromEmail } = parseFromField(email.from || '');
  const toList = email.to || [];
  const ccList = email.cc || [];
  const bccList = email.bcc || [];
  const replyToList = email.replyTo || [];

  const [isDemerging, setIsDemerging] = useState(false);

  // mergedSource routes to the ticket-level unmerge API; otherwise email-level demerge.
  const handleDemerge = async (): Promise<void> => {
    if (isDemerging) return;
    setIsDemerging(true);

    if (mergedSource) {
      try {
        await onUnmergeSource?.(mergedSource.id, mergedSource.xyneId);
      } finally {
        setIsDemerging(false);
      }
      return;
    }

    const toastId = toast.loading('Unmerging email...', {
      description: 'Creating new ticket from this email',
    });

    try {
      const response = await apiInstance.post<DemergeEmailResponse>('/email/demerge', {
        emailId: email.id,
      });

      if (response.data?.success && response.data.newTicket) {
        toast.success('Unmerge Successful', {
          id: toastId,
          description: `Created new ticket ${response.data.newTicket.xyneId}`,
        });
        trackDeskOutcome(
          'EMAIL_DEMERGED',
          { id: response.data.newTicket.ticketId, channelId: email.channelId },
          {},
          {
            kind: 'email_demerge',
            emailIndex,
            // This branch only runs without a merged-source ticket (that case
            // returned above via the ticket-level unmerge), so there is no id.
            sourceTicketId: null,
            sourceConversationId: email.conversationId,
          },
        );

        if (channelIdParam) {
          // In-place swap like the ticket-level unmerge — the opener stays directly behind.
          void navigate(`/support/${channelIdParam}/${response.data.newTicket.xyneId}`, {
            replace: true,
            state: {
              conversationId: response.data.newTicket.conversationId,
              title: email.subject,
              ticketId: response.data.newTicket.ticketId,
              ...(emailRouterState?.shouldNavigateBack ? { shouldNavigateBack: true } : {}),
              ...(emailRouterState?.returnToUrl
                ? { returnToUrl: emailRouterState.returnToUrl }
                : {}),
            },
          });
        }
      }
    } catch (err) {
      toast.error('Unmerge Failed', {
        id: toastId,
        description: getApiErrorMessage(err, 'Operation failed. Please try again.'),
      });
    } finally {
      setIsDemerging(false);
    }
  };

  const canDemerge =
    !!mergedSource ||
    (email.type === EmailType.DEFAULT &&
      !isConversationRoot &&
      email.externalThreadId === email.externalMessageId);

  const demergeButton = canDemerge ? (
    <button
      onClick={e => {
        e.stopPropagation();
        void handleDemerge();
      }}
      disabled={isDemerging}
      className='flex items-center gap-1 px-2 py-0.5 text-xs font-medium text-orange-600 bg-orange-50 hover:bg-orange-100 rounded-full transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
      title={mergedSource ? 'Unmerge this ticket' : 'Unmerge this email to a new ticket'}
      data-track-category='Support'
      data-track-name={mergedSource ? 'UnmergeTicket' : 'DemergeEmail'}
      data-track-metadata={JSON.stringify({
        emailId: email.id,
        conversationId: email.conversationId,
        ...(mergedSource && { sourceTicketId: mergedSource.id }),
      })}
    >
      <Split size={12} />
      {isDemerging ? 'Unmerging...' : 'Unmerge'}
    </button>
  ) : null;

  const headerClickable = canCollapse && !!onToggleCollapse;
  const preview = useMemo(
    () =>
      stripHtml(email.body || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140),
    [email.body],
  );

  return (
    <div
      id={`mail-${email.id}`}
      data-external-message-id={email.externalMessageId || undefined}
      className={cn(
        'w-full scroll-mt-20 transition-colors',
        '[content-visibility:auto] [contain-intrinsic-size:auto_240px]',
        !isCollapsed && 'py-6',
      )}
    >
      <div
        className={cn(headerClickable && 'cursor-pointer', isCollapsed && 'py-3')}
        data-track-category='Support'
        data-track-name={isCollapsed ? 'ExpandEmail' : 'CollapseEmail'}
        data-track-metadata={JSON.stringify({ ticketId: ticketId ?? null, emailIndex, emailCount })}
        onClick={headerClickable ? onToggleCollapse : undefined}
        role={headerClickable ? 'button' : undefined}
        tabIndex={headerClickable ? 0 : undefined}
        onKeyDown={
          headerClickable
            ? e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onToggleCollapse?.();
                }
              }
            : undefined
        }
      >
        <EmailThreadHeader
          fromName={fromName}
          fromEmail={fromEmail}
          to={toList}
          cc={ccList}
          bcc={bccList}
          replyTo={replyToList}
          createdAt={email.createdAt}
          isCollapsed={isCollapsed}
          previewText={preview}
          deskEmail={deskEmail}
          extras={demergeButton}
          emailId={email.id}
        />
      </div>
      {!isCollapsed && (
        <div className='flex items-start gap-3 mt-4'>
          <div className='size-8 shrink-0' aria-hidden='true' />
          <div className='flex-1 min-w-0'>
            <div className='text-sm text-foreground leading-relaxed'>
              {email.body ? (
                <EmailBodyRenderer
                  body={email.body}
                  emailId={email.id}
                  attachments={threadAttachments ?? email.attachments}
                  onMailtoClick={onMailtoClick}
                  autoScroll={!canCollapse}
                />
              ) : (
                <span className='text-muted-foreground italic'>No content</span>
              )}
            </div>
            {email.attachments && email.attachments.length > 0 && (
              <EmailAttachmentsRow
                attachments={email.attachments}
                conversationId={email.conversationId}
                channelId={email.channelId}
                body={email.body}
                trackContext={{ ticketId: ticketId ?? null, emailIndex, emailCount }}
              />
            )}
            {onReply && (
              <div className='mt-3 flex items-center gap-2'>
                <button
                  type='button'
                  onClick={e => {
                    e.stopPropagation();
                    onReply('reply');
                  }}
                  className='inline-flex items-center gap-1.5 h-7 px-3 rounded-full border border-border text-xs font-medium text-muted-foreground hover:bg-muted active:bg-accent transition-colors cursor-pointer'
                  data-track-category='Support'
                  data-track-name='ReplyToSpecificEmail'
                  data-track-metadata={JSON.stringify({ emailId: email.id })}
                >
                  <ArrowUp size={12} className='-rotate-90' />
                  Reply
                </button>
                <button
                  type='button'
                  onClick={e => {
                    e.stopPropagation();
                    onReply('replyAll');
                  }}
                  className='inline-flex items-center gap-1.5 h-7 px-3 rounded-full border border-border text-xs font-medium text-muted-foreground hover:bg-muted active:bg-accent transition-colors cursor-pointer'
                  data-track-category='Support'
                  data-track-name='ReplyAllToSpecificEmail'
                  data-track-metadata={JSON.stringify({ emailId: email.id })}
                >
                  <ReplyAll size={12} />
                  Reply all
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

SupportScreen.displayName = 'SupportScreen';

export default SupportScreen;
