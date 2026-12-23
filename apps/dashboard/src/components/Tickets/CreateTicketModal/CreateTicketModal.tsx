import { stripDlpTokens } from '@xyne/shared';
import { TextWithPiiChips } from '../../ui/PiiChip';
import { logger, Event as LogEvent } from '../../../utils/logger';
import {
  isAiOriginatedSource,
  trackTicketCreateFailed,
  trackTicketCreateSucceeded,
} from '../../../services/Analytics/ticketTracking';
import { useCallback, useContext } from 'react';
import { useForm } from '@tanstack/react-form';
import { useStore } from '@tanstack/react-store';
import { useZero } from '../../../hooks/useZero';
import { isTestEnv } from '../../../config';
import {
  AttachmentEntityType,
  BaseTicketType,
  BoardType,
  ChannelScopeType,
  FormContextType,
  FormEntityType,
  FormFieldType,
  LookupType,
  ReleaseTrackingMode,
  TicketPriority,
  TicketReferenceRelation,
  TicketStatusV2,
  isFieldActive,
  orderFieldsWithBranchChildrenAfterParent,
  ticketCreateFieldValues,
  type User as UserType,
} from '@xyne/shared';
import { KanbanBoard as SquareKanban, TicketToken as Ticket, PauseCircle } from '@xyne/icons';
import {
  CheckTickCircle as CircleCheck,
  CircleDashed,
  CircleDot,
  MultipleCrossCancelCircle as CircleX,
  ThreeDotsMenuHorizontal as Ellipsis,
  Hashtag as Hash,
  LinkChainHorizontal as LinkIcon,
  PaperclipSlant as Paperclip,
  ExternalLink as SquareArrowOutUpRight,
  Tag,
  DeleteDustbin01 as Trash2,
  UserDefault as User,
  UserTwo as Users,
  MultipleCrossCancelDefault as X,
} from '@xyne/icons';
import React, { DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { useAuth } from '../../../hooks/useAuth';
import { EntityLinkContext, type EntityLinkScope } from '../../../contexts/EntityLinkContext';
import { useAllVisibleChannels } from '../../../hooks/useChannels';
import { useTitleGenerator } from '../../../hooks/useTitleGenerator';
import { useTicketFieldSuggestions } from '../../../hooks/useTicketFieldSuggestions';
import { useChannelAssignGate } from '../../../hooks/useChannelAssignGate';
import { useChannelBoards } from '../../../hooks/useChannelBoards';
import { useActiveUsers, useUsers, useSelf } from '../../../hooks/useUsers';
import { channelMembersFirst, currentUserFirst } from '../../../utils/channelMembersFirst';
import { useUserGroups } from '../../../hooks/useUserGroup';
import { apiInstance } from '../../../services/clients/apiClient';
import { cn } from '../../../utils/classNames';
import { mutators } from '../../../zero/mutators';
import { surfaceMutationError } from '../../../utils/zeroMutationToast';
import { loadRecentLabels, saveRecentLabels } from '../../../utils/recentLabels';
import {
  useDuplicateTicketCheck,
  type DuplicateSuggestion,
} from '../../../hooks/useDuplicateTicketCheck';
import { DuplicateSuggestions } from './DuplicateSuggestions';
import { queries } from '../../../zero/queries';
import { SubTicketCountIcon } from '../../../assets/icons';
import Avatar from '../../ui/Avatar/Avatar';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { EntitySelector } from '../../ui/EntitySelector/EntitySelector';
import { EntityMultiSelector } from '../../ui/EntitySelector/EntityMultiSelector';
import { repoShortName, repoWebUrl } from '../../Release/repoVisual';
import {
  ReleaseRepositoriesSection,
  type ReleaseRangeKey,
  type ReleaseRepoRow,
} from './ReleaseRepositoriesSection';
import { AttachmentPreview } from '../../ui/files/AttachmentPreview';
import type { UploadedFile } from '../../ui/files/Files.types';
import Input from '../../ui/Input';
import { ConversationWithTicket } from '../../ui/MessageBubble/MessageBubble.types';
import Textarea from '../../ui/Textarea';
import { getFilesDimensions } from '../../ui/utils/files';
import {
  buildCreateTicketShareLink,
  filterActiveDynamicFieldValues,
  getMissingMandatoryFieldMessage,
  getPriorityOptions,
  hasCreateTicketFlag,
  parseAssignee,
  readCreateTicketPrefillFromUrl,
  serializeDynamicFields,
  snapshotTicketForm,
  TAG_COLORS,
  ticketFormSnapshotsEqual,
  writeCreateTicketFields,
  type TicketFormSnapshot,
} from './createTicket.utils';
import { DatePicker } from '../../ui/DatePicker/DatePicker';
import { TextShimmer } from '../../ui/ShimmerText';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import type { BoardMetadata } from '../../Board/BoardTicketFormConfig';
import { isReleaseBoard, isMainReleaseBoard } from '../../../utils/boardUtils';
import { useDraftAttachments } from '../../../hooks/useDraft';
import { usePlatform } from '../../../hooks/usePlatform';
import { openCreateTicketWindow, subscribeCreateTicketResult } from '../../../utils/electronApp';
import { getUserDisplayName, withYouLabel, matchesUserQuery } from '../../../utils/userDisplayName';
import {
  resolveDisplayFormFields,
  type ResolvedDisplayFormField,
} from '../../../utils/board/resolveDisplayFormFields';
import { BoardFieldsPanel, orderFieldsRequiredFirst } from './BoardFieldsPanel';
import { FieldError } from '../../ui/Field/Field';
import { NO_BOARDS_MESSAGE } from './constants';
import { useTicketNoun } from '../../../contexts/TicketNounContext';

interface CreateTicketModalProps {
  isOpen: boolean;
  onClose: () => void;
  standalone?: boolean;
  standaloneSeed?: {
    workflowType?: string;
    excludedChatAttachmentIds?: string[];
  };
  enableUrlSync?: boolean;
  channelId: string;
  initialChannelId?: string | undefined;
  projectId?: string;
  defaultStageId?: string | undefined;
  selectedBoardId?: string | null;
  selectedBoardName?: string | undefined;
  initialTitle?: string;
  initialDescription?: string;
  initialSubTickets?: Array<{ title: string; description?: string }>;
  initialAssignee?: { type: 'assigneeTo' | 'userGroup'; value: string } | null;
  initialEta?: Date | null;
  initialPriority?: TicketPriority | null;
  initialStatus?: TicketStatusV2 | null;
  initialStageName?: string | null;
  initialTags?: string[];
  initialDynamicFields?: Record<string, string | string[]> | undefined;
  initialTicketKind?: 'task' | 'release';
  releaseOnly?: boolean;
  releaseChannelIds?: string[];
  sourceConversation?: ConversationWithTicket | undefined;
  sourceMessageId?: string | undefined;
  entityLinkContext?: EntityLinkScope | undefined;
  isFromSubTicket?: boolean;
  isFromAI?: boolean;
  /** Which surface opened the form — rides on CREATE_TICKET_SUCCEEDED / FAILED. */
  trackSource?: string;
  allowChannelSelection?: boolean;
  useLocalAttachments?: boolean;
  focusDescriptionOnOpen?: boolean;
  ticketSequence?: { current: number; total: number };
  parentTicketId?: string;
  onBeforeCreate?: (description: string, files: File[]) => Promise<void>;
  onTicketCreated?: (ticket: {
    id: string;
    conversationId?: string;
    channelId?: string;
    xyneId?: string;
    workflowType?: string;
  }) => void;
}

export interface CreateTicketFormData {
  title: string;
  description: string;
  priority: TicketPriority | null;
  status: TicketStatusV2;
  assignee: { type: 'assigneeTo' | 'userGroup'; value: string } | null;
  eta: Date | null;
  tags: string[];
  boardId: string;
  channelId: string;
  workflowType: string;
  files: File[];
  dynamicFields: Record<string, string | string[]>;
  ticketType?: string;
}

interface TicketResponse {
  id: string;
  conversationId?: string;
  xyneId?: string;
}

type SubTicketDraft = {
  title: string;
  description?: string;
};

const EMPTY_TAGS: string[] = [];

const PRIMARY_RANGE_FIELD_NAMES = ['branch', 'deployedCommitId', 'newCommitId'];
// Rendered inline in the release repository rows instead of the fields panel.
const RELEASE_INLINE_FIELD_NAMES = [...PRIMARY_RANGE_FIELD_NAMES, 'releaseVersion'];

const withoutRangeFields = (
  fields: Record<string, string | string[]>,
): Record<string, string | string[]> =>
  Object.fromEntries(
    Object.entries(fields).filter(([key]) => !PRIMARY_RANGE_FIELD_NAMES.includes(key)),
  );

const PRIMARY_DF_KEY = {
  branch: 'branch',
  deployedCommit: 'deployedCommitId',
  newCommit: 'newCommitId',
} as const;

const normalizeSubTicketDrafts = (
  value?: Array<{ title: string; description?: string }>,
): SubTicketDraft[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => {
      const title = item?.title?.trim() ?? '';
      const description = item?.description?.trim();
      return description ? { title, description } : { title };
    })
    .filter(item => item.title.length > 0);
};

const newLocalFileId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `file-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
};

export const CreateTicketModal: React.FC<CreateTicketModalProps> = ({
  isOpen,
  onClose,
  channelId,
  initialChannelId,
  projectId,
  selectedBoardId,
  initialTitle = '',
  initialDescription: seedDescription = '',
  initialSubTickets,
  initialAssignee = null,
  initialEta = null,
  initialPriority = null,
  initialStatus = null,
  initialStageName = null,
  initialTags = EMPTY_TAGS,
  initialDynamicFields,
  initialTicketKind = 'task',
  releaseOnly = false,
  releaseChannelIds,
  isFromSubTicket = false,
  isFromAI = false,
  trackSource = 'unknown',
  allowChannelSelection = false,
  useLocalAttachments = false,
  focusDescriptionOnOpen = false,
  ticketSequence,
  parentTicketId,
  sourceConversation,
  sourceMessageId,
  entityLinkContext: entityLinkContextProp,
  onBeforeCreate,
  onTicketCreated,
  standalone = false,
  standaloneSeed,
  enableUrlSync = false,
}) => {
  // The description starts as plain text in a textarea: a hidden value in the seed (a copied
  // sub-ticket or message) is shown as its placeholder, never as a token string.
  const initialDescription = stripDlpTokens(seedDescription);
  const noun = useTicketNoun();
  const zero = useZero();
  const { user } = useAuth();
  const inheritedEntityLinkScope = useContext(EntityLinkContext);
  const entityLinkScope = entityLinkContextProp ?? inheritedEntityLinkScope;
  const {
    addDroppedFiles: providerAddDroppedFiles,
    removeDroppedFile: providerRemoveDroppedFile,
    clearDroppedFiles: providerClearDroppedFiles,
    getDroppedFilesForEntity,
  } = useDraftAttachments();

  const [searchParams, setSearchParams] = useSearchParams();
  // For msSinceOpened on the create outcome — time-to-create per source.
  const openedAtRef = useRef<number>(Date.now());
  useEffect(() => {
    if (isOpen) openedAtRef.current = Date.now();
  }, [isOpen]);
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  const setSearchParamsRef = useRef(setSearchParams);
  setSearchParamsRef.current = setSearchParams;

  const tab = searchParams.get('tab');

  const displayConversation = useMemo(
    () => (sourceConversation && isOpen ? sourceConversation : undefined),
    [sourceConversation, isOpen],
  );

  // Determine if we're creating from conversation or tickets tab
  const isFromTicketsTab = tab === 'tickets' && !sourceConversation;
  const canSelectChannel = isFromSubTicket || isFromAI || releaseOnly || allowChannelSelection;
  const usesLocalAttachments = isFromTicketsTab || useLocalAttachments;
  // Fetch existing CHAT attachments from INITIAL MESSAGE ONLY using Zero

  const messageIdForQuery =
    sourceConversation && isOpen && displayConversation?.initialMessageId
      ? displayConversation.initialMessageId
      : undefined;

  const [chatAttachments] = useCachedQuery(
    queries.attachmentsByInitialMessage({ initialMessageId: messageIdForQuery || 'nonexistent' }),
    { enabled: !!messageIdForQuery },
  );

  // Track which chat attachments to exclude from the ticket
  const [excludedChatAttachmentIds, setExcludedChatAttachmentIds] = useState<Set<string>>(
    () => new Set(standaloneSeed?.excludedChatAttachmentIds ?? []),
  );

  // Track assignee search
  const [assigneeSearchValue, setAssigneeSearchValue] = useState('');
  // Persist the selected option so the pill stays visible after search resets on close
  const [selectedAssigneeOption, setSelectedAssigneeOption] = useState<{
    value: string;
    label: string;
    icon: React.ReactNode;
  } | null>(null);

  // Track dynamic field errors
  const [dynamicFieldErrors, setDynamicFieldErrors] = useState<Record<string, string>>({});

  const hasPopulatedDeployedCommitId = useRef(false);
  const [selectedRepoBoardIds, setSelectedRepoBoardIds] = useState<string[]>([]);
  const [repoRanges, setRepoRanges] = useState<
    Record<string, { branch: string; deployedCommit: string; newCommit: string }>
  >({});
  const hasPopulatedRepoDeployed = useRef<Set<string>>(new Set());
  const [ticketKind, setTicketKind] = useState<'task' | 'release'>(initialTicketKind);
  const seedSnapshotRef = useRef<TicketFormSnapshot | null>(null);
  const baselineAttachmentCountRef = useRef<number | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [showContextError, setShowContextError] = useState(false);

  const markAutoApplied = useCallback((patch: Partial<TicketFormSnapshot>): void => {
    if (!seedSnapshotRef.current) return;
    seedSnapshotRef.current = { ...seedSnapshotRef.current, ...patch };
  }, []);
  // Prefilled subtickets (used by proactive nudge review flow)
  const [subTickets, setSubTickets] = useState<SubTicketDraft[]>([]);
  const [editingSubTicketIndex, setEditingSubTicketIndex] = useState<number | null>(null);
  const [editingSubTicketTitle, setEditingSubTicketTitle] = useState('');
  const [editingSubTicketDescription, setEditingSubTicketDescription] = useState('');

  // File handling state
  const [isDraggingOverModal, setIsDraggingOverModal] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const descriptionTextareaRef = useRef<HTMLTextAreaElement>(null);
  const boardFieldsScrollRef = useRef<HTMLDivElement | null>(null);
  const dynamicFieldRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const registerDynamicFieldRef = useCallback(
    (fieldName: string, el: HTMLDivElement | null): void => {
      dynamicFieldRefs.current[fieldName] = el;
    },
    [],
  );
  const { isMobile } = usePlatform();

  // Dynamic field USER search state
  const [dynamicFieldSearchQueries, setDynamicFieldSearchQueries] = useState<
    Record<string, string>
  >({});
  const [dynamicFieldOpenStates, setDynamicFieldOpenStates] = useState<Record<string, boolean>>({});

  const [ticketLocalFiles, setTicketLocalFiles] = useState<Array<{ id: string; file: File }>>([]);

  // Load attachments from DraftProvider (conversation case) or use local state (tickets tab)
  const [attachmentsMap, setAttachmentsMap] = useState<Map<string, File | UploadedFile>>(new Map());

  // Load attachments based on source
  useEffect(() => {
    const loadAttachments = () => {
      if (!isOpen) {
        baselineAttachmentCountRef.current = null;
        return;
      }

      if (!usesLocalAttachments) {
        // Load from DraftProvider (DB-backed)
        try {
          const map = getDroppedFilesForEntity(
            channelId,
            sourceConversation?.conversationId ?? null,
          );
          setAttachmentsMap(map);
          if (baselineAttachmentCountRef.current === null) {
            baselineAttachmentCountRef.current = map.size;
          }
        } catch (error) {
          logger.error(LogEvent.FRONTEND_ERROR, {
            type: 'migrated_console_error',
            message: String('Failed to load attachments:'),
            error: error,
          });
        }
      } else {
        // For tickets tab, local state only
        setAttachmentsMap(new Map());
        if (baselineAttachmentCountRef.current === null) {
          baselineAttachmentCountRef.current = 0;
        }
      }
    };

    void loadAttachments();
  }, [isOpen, usesLocalAttachments, sourceConversation, channelId, getDroppedFilesForEntity]);

  // Unified add file handler
  const addFile = useCallback(
    async (file: File): Promise<void> => {
      if (!usesLocalAttachments) {
        // Use DraftProvider (DB-backed)
        await providerAddDroppedFiles(file, channelId, sourceConversation?.conversationId);
      } else {
        // Use local state (memory only)
        setTicketLocalFiles(prev => [...prev, { id: newLocalFileId(), file }]);
      }
    },
    [usesLocalAttachments, providerAddDroppedFiles, channelId, sourceConversation],
  );

  // Unified remove file handler
  const removeFile = useCallback(
    async (attachmentId: string, _file: File): Promise<void> => {
      if (!usesLocalAttachments) {
        // Use DraftProvider
        await providerRemoveDroppedFile(attachmentId);
      } else {
        // Use local state — remove only the entry matching the stable random id
        setTicketLocalFiles(prev => prev.filter(entry => entry.id !== attachmentId));
      }
    },
    [usesLocalAttachments, providerRemoveDroppedFile],
  );

  // Clear all files handler
  const clearFiles = useCallback(async () => {
    if (!usesLocalAttachments) {
      await providerClearDroppedFiles(channelId, sourceConversation?.conversationId ?? null);
    } else {
      setTicketLocalFiles([]);
    }
  }, [usesLocalAttachments, providerClearDroppedFiles, channelId, sourceConversation]);

  // Not filtered by whether the channel has boards: that lives in
  // channel_board_mappings and cannot be evaluated cheaply for every channel.
  // Picking a channel with no linked boards falls through to the "no boards are
  // configured" empty state on the board field instead.
  const channels = useAllVisibleChannels().filter(
    channel =>
      channel.scopeType === ChannelScopeType.DEFAULT &&
      (!allowChannelSelection || !channel.isArchived),
  );

  // Track if title has been auto-generated for this modal session
  const [hasTitleBeenGenerated, setHasTitleBeenGenerated] = useState(false);

  const [newTags, setNewTags] = useState<string[]>([]);

  // Title generator hook
  const {
    title: generatedTitle,
    ticketType: generatedTicketType,
    isGenerating: isTitleGenerating,
    generateFromDescription,
    cancelGeneration,
  } = useTitleGenerator({
    maxLength: 100,
    onError: error => {
      logger.error(LogEvent.FRONTEND_ERROR, {
        type: 'migrated_console_error',
        message: String('Title generation error:'),
        error: error,
      });
    },
  });

  // While the title is being AI-generated the title input is replaced by a shimmer,
  // so the Dialog's open-autofocus can't land on it. Once generation finishes, focus
  // the title input (desktop only) — unless the user has already moved into another field.
  const prevIsTitleGenerating = useRef(isTitleGenerating);
  useEffect(() => {
    const finishedGenerating = prevIsTitleGenerating.current && !isTitleGenerating;
    prevIsTitleGenerating.current = isTitleGenerating;
    if (!finishedGenerating || isMobile || !isOpen) return;
    if (document.activeElement === descriptionTextareaRef.current) return;
    requestAnimationFrame(() => titleInputRef.current?.focus());
  }, [isTitleGenerating, isMobile, isOpen]);

  // Form state
  const form = useForm({
    defaultValues: {
      title: initialTitle,
      description: initialDescription,
      priority: initialPriority,
      status: initialStatus ?? TicketStatusV2.TODO,
      eta: initialEta,
      tags: initialTags,
      assignee: initialAssignee,
      userGroupId: null,
      boardId: selectedBoardId || '',
      channelId: initialChannelId || channelId,
      workflowType: standaloneSeed?.workflowType ?? '',
      files: [],
      dynamicFields: initialDynamicFields ?? {},
      ticketType: BaseTicketType.Fix,
    } as CreateTicketFormData,
    onSubmit: async ({ value }) => {
      if (!user) return;
      await handleCreateTicket(value);
    },
  });

  const formValues = useStore(form.store, state => state.values);
  const selectedChannelId = formValues?.channelId;

  // Channel-membership gate for assignee selection (badge + add-to-channel snackbar).
  const {
    shouldGate: assigneeShouldGate,
    memberIds: assigneeMemberIds,
    gatedAssign: gatedAssignUser,
  } = useChannelAssignGate(selectedChannelId);

  const effectiveChannelId = canSelectChannel ? (selectedChannelId ?? channelId) : channelId;
  // Boards for ticket creation are the boards LINKED to the selected channel
  // (channel_board_mappings), which may span projects. A channel with no linked
  // boards yields none, and the board field renders an empty state instead.
  const { boards, isSynced: boardsSynced } = useChannelBoards(effectiveChannelId);

  // Read by the open-reset effect without adding `boards` to its deps.
  const boardsRef = useRef(boards);
  boardsRef.current = boards;

  // Get selected board's metadata for ticket form configuration
  const selectedBoard = useMemo(
    () => boards?.find(b => b.id === formValues.boardId),
    [boards, formValues.boardId],
  );
  const isFlowRootTicket = selectedBoard?.boardType === BoardType.FLOW && !parentTicketId;
  const isReleaseLine = ticketKind === 'release';
  // Only main release boards are selectable (repos); services show as chips below.
  // Keep the currently-primary board even if it lacks a provider.
  const linkedReleaseBoards = useMemo(
    () =>
      (boards ?? [])
        .filter(b => isMainReleaseBoard(b) || b.id === formValues.boardId)
        .filter(b => isReleaseBoard(b.boardType)),
    [boards, formValues.boardId],
  );

  // Services are looked up per repo, so only the RELEASE boards' projects matter —
  // not every project the channel's linked boards happen to span. A channel's boards
  // can cross projects now, so this is a set rather than the channel's own
  // (deprecated) projectId, but it stays as narrow as the repos on screen.
  const releaseProjectIds = useMemo(() => {
    const ids = new Set<string>();
    for (const board of linkedReleaseBoards) {
      if (board.projectId) ids.add(board.projectId);
    }
    return Array.from(ids).sort();
  }, [linkedReleaseBoards]);

  // Services grouped by main release board → read-only chips under each repo.
  const [releaseApplications] = useCachedQuery(
    queries.applicationsByProjectIds({ projectIds: releaseProjectIds }),
    { enabled: isReleaseLine && releaseProjectIds.length > 0 },
  );
  const { servicesByMainBoard, repoUrlByMainBoard, otherHubBoardIds } = useMemo(() => {
    const services = new Map<string, string[]>();
    const repoUrls = new Map<string, string>();
    const ownedElsewhere = new Set<string>();
    const list =
      !releaseApplications || releaseApplications instanceof Error ? [] : releaseApplications;
    for (const app of list) {
      if (!app.mainReleaseBoardId) continue;
      const names = services.get(app.mainReleaseBoardId) ?? [];
      names.push(app.name);
      services.set(app.mainReleaseBoardId, names);
      const repoUrl = repoWebUrl(app.repo);
      if (repoUrl) repoUrls.set(app.mainReleaseBoardId, repoUrl);
      // A release config takes releases only from its own release channel.
      if (app.channelId && app.channelId !== effectiveChannelId) {
        ownedElsewhere.add(app.mainReleaseBoardId);
      }
    }
    return {
      servicesByMainBoard: services,
      repoUrlByMainBoard: repoUrls,
      otherHubBoardIds: ownedElsewhere,
    };
  }, [releaseApplications, effectiveChannelId]);
  const releaseBoards = useMemo(
    () => linkedReleaseBoards.filter(b => !otherHubBoardIds.has(b.id)),
    [linkedReleaseBoards, otherHubBoardIds],
  );
  // A selected board whose release config creates releases in another channel is hidden
  // above; drop it, primary or extra repo, so submit doesn't target it. Re-runs when the
  // primary changes, since a prefill can set it after the configs have loaded.
  useEffect(() => {
    if (!isReleaseLine) return;
    if (formValues.boardId && otherHubBoardIds.has(formValues.boardId)) {
      form.setFieldValue('boardId', '');
      markAutoApplied({ boardId: '' });
    }
    if (selectedRepoBoardIds.some(id => otherHubBoardIds.has(id))) {
      setSelectedRepoBoardIds(prev => prev.filter(id => !otherHubBoardIds.has(id)));
    }
  }, [
    isReleaseLine,
    otherHubBoardIds,
    formValues.boardId,
    selectedRepoBoardIds,
    form,
    markAutoApplied,
  ]);

  const isVersionBoard = (board: { releaseTrackingMode?: string | null } | undefined): boolean =>
    board?.releaseTrackingMode === ReleaseTrackingMode.VERSION;
  const primaryReleaseBoard = releaseBoards.find(b => b.id === formValues.boardId);
  // The backend runs a release by its primary board's mode, and a version release
  // records only that board, so every selected repo shares the primary's mode.
  const isVersionRelease = isReleaseLine && isVersionBoard(primaryReleaseBoard);

  const boardMetadata = selectedBoard?.metadata as BoardMetadata | null;

  const ticketFormConfig = boardMetadata?.ticketFormConfig;

  // Determine which fields to show based on board configuration
  const showUserGroupsOnly = ticketFormConfig?.userGroupsOnly?.enabled ?? false;
  const showAssignee = ticketFormConfig?.assignedTo?.enabled ?? true;
  const showDueDate = ticketFormConfig?.dueDate?.enabled ?? true;
  const showTodo = ticketFormConfig?.todo?.enabled ?? true;
  const showLabels = ticketFormConfig?.labels?.enabled ?? true;
  const showTicketType = ticketFormConfig?.ticketType?.enabled ?? true;

  // Determine which fields are mandatory
  const mandatoryUserGroupsOnly = ticketFormConfig?.userGroupsOnly?.mandatory ?? false;
  const mandatoryAssignee = ticketFormConfig?.assignedTo?.mandatory ?? false;
  const mandatoryDueDate = ticketFormConfig?.dueDate?.mandatory ?? false;
  const mandatoryTodo = ticketFormConfig?.todo?.mandatory ?? false;
  const mandatoryLabels = ticketFormConfig?.labels?.mandatory ?? false;
  const mandatoryTicketType = ticketFormConfig?.ticketType?.mandatory ?? false;

  // Fetch form mapping for the selected board (TICKET entity type)
  const [formMapping] = useCachedQuery(
    queries.getFormMappingByContextId({
      contextId: formValues.boardId || 'nonexistent',
      contextType: FormContextType.BOARD,
      entityType: FormEntityType.TICKET,
    }),
    { enabled: !!formValues.boardId },
  );

  const resolvedFormFields = useMemo(
    (): ResolvedDisplayFormField[] =>
      formMapping?.formFields
        ? resolveDisplayFormFields(formMapping.formId, [...formMapping.formFields])
        : [],
    [formMapping?.formFields, formMapping?.formId],
  );

  // Reset dynamic fields when board changes
  useEffect(() => {
    if (ticketKind === 'release') return;
    if (formValues.boardId) {
      const seeded = formValues.boardId === selectedBoardId ? (initialDynamicFields ?? {}) : {};
      form.setFieldValue('dynamicFields', seeded);
      markAutoApplied({ dynamicFields: serializeDynamicFields(seeded) });
    }
    setSelectedRepoBoardIds([]);
    setRepoRanges({});
    hasPopulatedRepoDeployed.current = new Set();
  }, [
    formValues.boardId,
    form,
    markAutoApplied,
    ticketKind,
    selectedBoardId,
    initialDynamicFields,
  ]);

  useEffect(() => {
    if (!isOpen) {
      setSelectedRepoBoardIds([]);
      setRepoRanges({});
      hasPopulatedRepoDeployed.current = new Set();
    }
  }, [isOpen]);

  useEffect(() => {
    if (ticketKind === 'release') {
      form.setFieldValue('ticketType', BaseTicketType.Release);
      markAutoApplied({ ticketType: BaseTicketType.Release });
      return;
    }
    if (!selectedBoard) return;

    const ticketType = isFlowRootTicket
      ? BaseTicketType.Epic
      : isReleaseBoard(selectedBoard.boardType)
        ? BaseTicketType.Release
        : BaseTicketType.Fix;
    form.setFieldValue('ticketType', ticketType);
    markAutoApplied({ ticketType });
  }, [ticketKind, selectedBoard, isFlowRootTicket, form, markAutoApplied]);

  useEffect(() => {
    if (!isOpen || resolvedFormFields.length === 0) return;
    if (!selectedBoard || !isReleaseBoard(selectedBoard.boardType)) return;

    const hasDeployedCommitField = resolvedFormFields.some(
      field => field.fieldName === 'deployedCommitId',
    );
    if (!hasDeployedCommitField) return;

    const currentDeployedCommitId = getSingleStringValue(
      formValues?.dynamicFields?.['deployedCommitId'] || '',
    );

    if (currentDeployedCommitId || hasPopulatedDeployedCommitId.current) return;

    const fetchLatestDeployedCommitId = async () => {
      try {
        const response = await apiInstance.get<{ latestCommitId: string }>(
          '/commits/analyze/latest-deployed-commit',
          { params: { mainReleaseBoardId: selectedBoard.id } },
        );

        if (response.data?.latestCommitId) {
          const nextDynamicFields = {
            ...formValues?.dynamicFields,
            deployedCommitId: response.data.latestCommitId,
          };
          form.setFieldValue('dynamicFields', nextDynamicFields);
          markAutoApplied({ dynamicFields: serializeDynamicFields(nextDynamicFields) });
          hasPopulatedDeployedCommitId.current = true;
        }
      } catch (error) {
        logger.error(LogEvent.FRONTEND_ERROR, {
          type: 'migrated_console_error',
          message: String('Failed to fetch latest deployed commit ID:'),
          error: error,
        });
      }
    };

    void fetchLatestDeployedCommitId();
  }, [isOpen, resolvedFormFields, selectedBoard, form, formValues?.dynamicFields, markAutoApplied]);

  useEffect(() => {
    if (!isOpen || !isReleaseLine) return;
    for (const boardId of selectedRepoBoardIds) {
      if (hasPopulatedRepoDeployed.current.has(boardId)) continue;
      if (repoRanges[boardId]?.deployedCommit) continue;
      hasPopulatedRepoDeployed.current.add(boardId);
      void apiInstance
        .get<{ latestCommitId: string }>('/commits/analyze/latest-deployed-commit', {
          params: { mainReleaseBoardId: boardId },
        })
        .then(response => {
          const latest = response.data?.latestCommitId;
          if (!latest) return;
          setRepoRanges(prev =>
            prev[boardId]?.deployedCommit
              ? prev
              : {
                  ...prev,
                  [boardId]: {
                    branch: prev[boardId]?.branch ?? '',
                    deployedCommit: latest,
                    newCommit: prev[boardId]?.newCommit ?? '',
                  },
                },
          );
        })
        .catch(() => {});
    }
  }, [isOpen, isReleaseLine, selectedRepoBoardIds, repoRanges]);

  const [boardSelectorOpen, setBoardSelectorOpen] = useState(false);

  // Reset board selector when modal closes
  useEffect(() => {
    if (!isOpen) {
      setBoardSelectorOpen(false);
    }
  }, [isOpen]);

  const {
    likely: likelyDuplicates,
    similar: similarDuplicates,
    checkId: duplicateCheckId,
    duplicateCheck,
    isCheckingDuplicate,
    isDuplicateCheckInFlight,
  } = useDuplicateTicketCheck({
    title: formValues.title ?? '',
    description: formValues.description ?? '',
    projectId: selectedBoard?.projectId ?? '',
    ...(formValues.boardId ? { boardId: formValues.boardId } : {}),
    isOpen: isOpen && !isReleaseLine,
  });
  const duplicateProjectId = selectedBoard?.projectId ?? '';
  const [duplicateChoice, setDuplicateChoice] = useState<{
    suggestion: DuplicateSuggestion;
    projectId: string;
  } | null>(null);
  const [duplicateNotSame, setDuplicateNotSame] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!isOpen) {
      setDuplicateChoice(null);
      setDuplicateNotSame(new Set());
    }
  }, [isOpen]);
  const duplicateSameAs =
    duplicateChoice &&
    duplicateChoice.projectId === duplicateProjectId &&
    duplicateCheck?.candidates?.some(
      candidate => candidate.id === duplicateChoice.suggestion.candidate.id,
    )
      ? duplicateChoice.suggestion
      : null;
  const duplicateDecisions =
    duplicateSameAs || duplicateNotSame.size > 0
      ? {
          ...(duplicateSameAs ? { sameAs: duplicateSameAs.candidate.id } : {}),
          ...(duplicateNotSame.size > 0 ? { notSame: [...duplicateNotSame] } : {}),
        }
      : undefined;

  // Project-level tags — lazy-loaded when the label dropdown is first opened
  const [tagsQueried, setTagsQueried] = useState(false);
  const [tagSearch, setTagSearch] = useState('');
  const debouncedTagSearch = useDebouncedValue(tagSearch.trim(), 200);
  const [projectTags] = useCachedQuery(
    queries.projectTagsByProjectId({
      projectId: selectedBoard?.projectId ?? '',
      search: debouncedTagSearch,
    }),
    { enabled: tagsQueried && !!selectedBoard?.projectId },
  );

  const userGroupOptions = useUserGroups();

  const [ticketTypeOptions] = useCachedQuery(
    queries.lookupValuesByType({ type: LookupType.TICKET_TYPE }),
  );
  // Full active-user list; we filter and rank it below so channel members are
  // actually present to float to the top (a pre-sliced top-N search would drop
  // them before we could rank).
  const activeUsers = useActiveUsers();
  const selfId = useSelf()?.id;

  // Fetch all users for dynamic USER fields
  const allUsers = useUsers();

  // Create a map for O(1) user lookups by ID
  const userMap = useMemo<Map<string, UserType>>(() => {
    if (!allUsers) return new Map();
    return new Map(allUsers.map(user => [user.id, user]));
  }, [allUsers]);

  useEffect(() => {
    const assignee = formValues.assignee;
    if (!assignee?.value) return;
    const expectedValue =
      assignee.type === 'assigneeTo' ? `user:${assignee.value}` : `userGroup:${assignee.value}`;
    if (selectedAssigneeOption?.value === expectedValue) return;
    if (assignee.type === 'assigneeTo') {
      const u = userMap.get(assignee.value);
      if (u) {
        setSelectedAssigneeOption({
          value: expectedValue,
          label: u.name || u.email,
          icon: (
            <Avatar
              userId={u.id}
              size='sm'
              showActiveStatus={false}
              className='rounded-md size-4 flex items-center justify-center'
            />
          ),
        });
      }
    } else {
      const group = userGroupOptions?.find(g => g.id === assignee.value);
      if (group) {
        setSelectedAssigneeOption({
          value: expectedValue,
          label: group.name,
          icon: <Users className='size-3.5' />,
        });
      }
    }
  }, [formValues.assignee, userMap, userGroupOptions, selectedAssigneeOption]);

  // Combine chat attachments and newly uploaded files for display
  const allAttachments = useMemo(() => {
    const result: Array<{
      id?: string;
      name?: string;
      originalFilename?: string;
      mimetype?: string;
      size?: number;
      url?: string;
      thumbnailUrl?: string | undefined;
      isFromChat?: boolean;
      file?: File | UploadedFile;
    }> = [];

    // Add chat attachments only if creating from a conversation (draft)
    // Exclude any that the user has chosen to remove
    if (sourceConversation && chatAttachments) {
      const chatAtts = chatAttachments
        .filter(
          a => a.entityType === AttachmentEntityType.CHAT && !excludedChatAttachmentIds.has(a.id),
        )
        .map(a => ({
          id: a.id,
          originalFilename: a.originalFilename,
          mimetype: a.mimetype,
          size: a.size,
          url: a.url,
          thumbnailUrl: a.thumbnailUrl ?? undefined,
          isFromChat: true,
        }));
      result.push(...chatAtts);
    }

    // Add newly uploaded files (from DraftProvider or local state)
    if (!usesLocalAttachments) {
      // From DraftProvider (DB)
      const draftFiles = Array.from(attachmentsMap.entries()).map(([attachmentId, file]) => ({
        attachmentId,
        file,
      }));
      draftFiles.forEach(({ attachmentId, file }) => {
        result.push({
          id: attachmentId,
          name: file instanceof File ? file.name : file.originalName,
          file,
          isFromChat: false,
        });
      });
    } else {
      // From local state (memory only)
      ticketLocalFiles.forEach(({ id, file }) => {
        result.push({
          id,
          name: file.name,
          file,
          isFromChat: false,
        });
      });
    }

    return result;
  }, [
    chatAttachments,
    attachmentsMap,
    sourceConversation,
    excludedChatAttachmentIds,
    usesLocalAttachments,
    ticketLocalFiles,
  ]);

  // Reset form when modal opens/closes, and set initial values
  useEffect(() => {
    if (isOpen) {
      form.reset();
      setTicketKind(initialTicketKind);
      setHasTitleBeenGenerated(false); // Reset flag when modal opens
      hasPopulatedDeployedCommitId.current = false;
      seedSnapshotRef.current = null;
      setShowDiscardConfirm(false);
      setShowContextError(false);
      setSubTickets(normalizeSubTicketDrafts(initialSubTickets));
      setEditingSubTicketIndex(null);
      setEditingSubTicketTitle('');
      setEditingSubTicketDescription('');
      // Set initial values after reset to ensure they are applied
      if (initialTitle) {
        form.setFieldValue('title', initialTitle);
      }
      if (initialDescription) {
        form.setFieldValue('description', initialDescription);
      }
      if (descriptionTextareaRef.current) {
        descriptionTextareaRef.current.value = initialDescription;
      }
      if (initialPriority) {
        form.setFieldValue('priority', initialPriority);
      }
      if (initialStatus) {
        form.setFieldValue('status', initialStatus);
      }
      form.setFieldValue('tags', initialTags);
      // Release boards are created only via the Release Manager; don't preselect one here.
      const preselectedBoard = selectedBoardId
        ? boardsRef.current?.find(b => b.id === selectedBoardId)
        : undefined;
      if (selectedBoardId && !(preselectedBoard && isReleaseBoard(preselectedBoard.boardType))) {
        form.setFieldValue('boardId', selectedBoardId);
      }
      if (enableUrlSync && hasCreateTicketFlag(searchParamsRef.current)) {
        const prefill = readCreateTicketPrefillFromUrl(searchParamsRef.current);
        if (prefill.priority !== undefined) form.setFieldValue('priority', prefill.priority);
        if (prefill.status !== undefined) form.setFieldValue('status', prefill.status);
        if (prefill.boardId !== undefined) form.setFieldValue('boardId', prefill.boardId);
        if (prefill.assignee !== undefined) form.setFieldValue('assignee', prefill.assignee);
        if (prefill.eta !== undefined) form.setFieldValue('eta', prefill.eta);
        if (prefill.tags !== undefined) form.setFieldValue('tags', prefill.tags);
        if (prefill.workflowType !== undefined) {
          form.setFieldValue('workflowType', prefill.workflowType);
        }
      }
      seedSnapshotRef.current = snapshotTicketForm(form.state.values);
    }
  }, [
    isOpen,
    form,
    enableUrlSync,
    initialTitle,
    initialDescription,
    initialPriority,
    initialStatus,
    initialSubTickets,
    initialTags,
    initialTicketKind,
    selectedBoardId,
  ]);

  useEffect(() => {
    if (!enableUrlSync || !isOpen) return;
    const handle = setTimeout(() => {
      setSearchParamsRef.current(
        prev =>
          writeCreateTicketFields(new URLSearchParams(prev), {
            priority: formValues.priority,
            status: formValues.status,
            boardId: formValues.boardId,
            assignee: formValues.assignee,
            eta: formValues.eta,
            tags: formValues.tags,
            workflowType: formValues.workflowType,
          }),
        { replace: true },
      );
    }, 250);
    return () => clearTimeout(handle);
  }, [enableUrlSync, isOpen, formValues]);

  // If a board is currently set but no longer exists in the list, clear it so AI can re-suggest
  useEffect(() => {
    if (boards && boards.length > 0) {
      const currentBoardId = form.getFieldValue('boardId');
      if (currentBoardId && !boards.some(board => board.id === currentBoardId)) {
        form.setFieldValue('boardId', '');
        markAutoApplied({ boardId: '' });
      }
    }
  }, [boards, form, markAutoApplied]);

  // Auto-select first board in test env when no board is selected
  useEffect(() => {
    if (!isTestEnv) return;
    if (form.getFieldValue('boardId')) return;
    const firstBoard = boards?.[0];
    if (firstBoard) {
      form.setFieldValue('boardId', firstBoard.id);
      markAutoApplied({ boardId: firstBoard.id });
    }
  }, [boards, form, markAutoApplied]);

  // Auto-generate title when modal opens with a description but no title
  useEffect(() => {
    if (
      isOpen &&
      initialDescription &&
      !initialTitle &&
      !hasTitleBeenGenerated &&
      !isTitleGenerating
    ) {
      // Generate title from description
      setHasTitleBeenGenerated(true); // Set flag to prevent re-triggering
      void generateFromDescription(initialDescription);
    }

    return () => {
      if (isTitleGenerating) {
        cancelGeneration();
      }
    };
  }, [isOpen, initialDescription, initialTitle, hasTitleBeenGenerated, isTitleGenerating]);

  // Update form title and ticket type when generated values are ready
  useEffect(() => {
    if (generatedTitle && !form.getFieldValue('title')) {
      form.setFieldValue('title', generatedTitle);
      markAutoApplied({ title: generatedTitle.trim() });
    }
    // FLOW root tickets are always Epic and release lines are always Release;
    // AI classification only applies elsewhere.
    if (
      generatedTicketType &&
      !isFlowRootTicket &&
      ticketKind !== 'release' &&
      !isReleaseBoard(selectedBoard?.boardType)
    ) {
      form.setFieldValue('ticketType', generatedTicketType);
      markAutoApplied({ ticketType: generatedTicketType });
    }
  }, [
    form,
    generatedTitle,
    generatedTicketType,
    isFlowRootTicket,
    ticketKind,
    selectedBoard?.boardType,
    markAutoApplied,
  ]);

  // File handling functions
  const handleModalDragOver = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOverModal(true);
  };

  const handleModalDragEnter = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOverModal(true);
  };

  const handleModalDragLeave = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    // Only set to false if we're leaving the modal content itself
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX;
    const y = e.clientY;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      setIsDraggingOverModal(false);
    }
  };

  const handleModalDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOverModal(false);

    const droppedFiles = Array.from(e.dataTransfer.files);
    droppedFiles.forEach(file => void addFile(file));
  };

  const handlePaperclipClick = (): void => {
    fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const selectedFiles = Array.from(e.target.files || []);
    selectedFiles.forEach(file => void addFile(file));

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handlePreviewFile = (_file: File): void => {
    // File preview handled by Attachments component
  };

  const beginEditSubTicket = (index: number): void => {
    const target = subTickets[index];
    if (!target) return;
    setEditingSubTicketIndex(index);
    setEditingSubTicketTitle(target.title);
    setEditingSubTicketDescription(target.description || '');
  };

  const saveEditedSubTicket = (): void => {
    if (editingSubTicketIndex === null) return;
    const title = editingSubTicketTitle.trim();
    if (!title) {
      toast.error(`Sub-${noun.singular} title cannot be empty`);
      return;
    }

    setSubTickets(prev => {
      const next = [...prev];
      next[editingSubTicketIndex] = {
        title,
        ...(editingSubTicketDescription.trim()
          ? { description: editingSubTicketDescription.trim() }
          : {}),
      };
      return next;
    });
    setEditingSubTicketIndex(null);
    setEditingSubTicketTitle('');
    setEditingSubTicketDescription('');
  };

  const deleteSubTicket = (index: number): void => {
    setSubTickets(prev => prev.filter((_, currentIndex) => currentIndex !== index));
    if (editingSubTicketIndex === index) {
      setEditingSubTicketIndex(null);
      setEditingSubTicketTitle('');
      setEditingSubTicketDescription('');
      return;
    }
    if (editingSubTicketIndex !== null && index < editingSubTicketIndex) {
      setEditingSubTicketIndex(editingSubTicketIndex - 1);
    }
  };

  // Helper function to process ticket creation response
  const processTicketCreationResponse = (
    response: { data?: TicketResponse },
    workflowType: string,
    channelId?: string,
  ): void => {
    if (onTicketCreated && response.data?.id) {
      const ticketData: {
        id: string;
        conversationId: string;
        channelId?: string;
        xyneId?: string;
        workflowType?: string;
      } = {
        id: response.data.id,
        conversationId: response.data.conversationId || '',
        ...(channelId && { channelId }),
        ...(response.data.xyneId && { xyneId: response.data.xyneId }),
      };

      if (workflowType) {
        ticketData.workflowType = workflowType;
      }

      onTicketCreated(ticketData);
    }
  };

  const getMandatoryFieldMessage = useCallback(
    (valuesSnapshot: CreateTicketFormData): string | null =>
      getMissingMandatoryFieldMessage({
        formValues: valuesSnapshot,
        boards,
        formMapping: { formFields: resolvedFormFields },
        showUserGroupsOnly,
        showAssignee,
        showTodo,
        showDueDate,
        showLabels,
        showTicketType,
        mandatoryUserGroupsOnly,
        mandatoryAssignee,
        mandatoryTodo,
        mandatoryDueDate,
        mandatoryLabels,
        mandatoryTicketType,
        isRelease: ticketKind === 'release',
        releaseOnly,
      }),
    [
      boards,
      resolvedFormFields,
      ticketKind,
      releaseOnly,
      showUserGroupsOnly,
      showAssignee,
      showTodo,
      showDueDate,
      showLabels,
      showTicketType,
      mandatoryUserGroupsOnly,
      mandatoryAssignee,
      mandatoryTodo,
      mandatoryDueDate,
      mandatoryLabels,
      mandatoryTicketType,
    ],
  );

  const releaseVersionValue = formValues?.dynamicFields?.['releaseVersion'];
  const releaseVersion = (
    Array.isArray(releaseVersionValue)
      ? (releaseVersionValue[0] ?? '')
      : (releaseVersionValue ?? '')
  ).trim();

  const releaseRanges = useMemo(() => {
    const df = formValues?.dynamicFields ?? {};
    const one = (v: string | string[] | undefined): string =>
      (Array.isArray(v) ? (v[0] ?? '') : (v ?? '')).trim();
    return [
      {
        branch: one(df['branch']),
        deployed: one(df['deployedCommitId']),
        next: one(df['newCommitId']),
      },
      ...selectedRepoBoardIds.map(id => ({
        branch: (repoRanges[id]?.branch ?? '').trim(),
        deployed: (repoRanges[id]?.deployedCommit ?? '').trim(),
        next: (repoRanges[id]?.newCommit ?? '').trim(),
      })),
    ];
  }, [formValues?.dynamicFields, selectedRepoBoardIds, repoRanges]);
  const releaseNeedsRepo = !formValues?.boardId;
  const releaseNeedsVersion = !releaseNeedsRepo && isVersionRelease && !releaseVersion;
  const releaseNeedsRange =
    !releaseNeedsRepo &&
    !isVersionRelease &&
    releaseRanges.some(r => !r.branch || !r.deployed || !r.next);

  const releaseGateMessage = useMemo(() => {
    if (ticketKind !== 'release') return null;
    if (releaseNeedsRepo) return 'Select at least one repository';
    if (releaseNeedsVersion) return 'Enter the release version';
    if (isVersionRelease) return null;
    const isSha = (v: string): boolean => /^[0-9a-f]{7,40}$/i.test(v);
    if (releaseNeedsRange) {
      return 'Enter the branch and deployed → new commit range for every selected repository';
    }
    if (releaseRanges.some(r => !isSha(r.deployed) || !isSha(r.next))) {
      return 'Commit values must be valid hashes (7–40 hex characters)';
    }
    if (releaseRanges.some(r => r.deployed === r.next)) {
      return 'Deployed and new commit must be different';
    }
    return null;
  }, [
    ticketKind,
    releaseNeedsRepo,
    releaseNeedsVersion,
    releaseNeedsRange,
    isVersionRelease,
    releaseRanges,
  ]);

  const releaseHint = ((): string | null => {
    if (ticketKind !== 'release') return null;
    const missing = [
      !formValues?.title?.trim() && 'a title',
      (formValues?.description ?? '').trim().length < 5 && 'a description',
      releaseNeedsRepo && 'a repository',
      releaseNeedsVersion && 'a version',
      releaseNeedsRange && 'branch & commits',
    ].filter(Boolean);
    return missing.length > 0 ? `Add ${missing.join(', ')}` : null;
  })();

  // CREATE_TICKET_SUCCEEDED: the "it exists now" row. SUBMIT_CREATE_TICKET_MODAL is
  // the click; this fires only after POST /tickets returned an id, with the shape
  // of what was created and the surface that opened the form. Counts and
  // booleans only — the title and description never leave through tracking.
  const trackCreateSucceeded = (
    formData: CreateTicketFormData,
    created: TicketResponse | undefined,
    effectiveChannelId: string | undefined,
  ): void => {
    if (!created?.id) return;
    const dynamicFieldsFilledCount = Object.values(formData.dynamicFields ?? {}).filter(value =>
      Array.isArray(value) ? value.length > 0 : !!value?.trim(),
    ).length;
    trackTicketCreateSucceeded(
      {
        id: created.id,
        xyneId: created.xyneId ?? null,
        ticketType: formData.ticketType ?? null,
        priority: formData.priority,
        statusV2: formData.status,
        boardId: formData.boardId || null,
        projectId: selectedBoard?.projectId ?? projectId ?? null,
        channelId: effectiveChannelId ?? null,
      },
      {
        source: trackSource,
        aiOriginated: isAiOriginatedSource(trackSource) || isFromAI,
        fromSourceMessage: !!sourceMessageId,
        fromSourceConversation: !!sourceConversation,
        prefilledFromShareLink: enableUrlSync && hasCreateTicketFlag(searchParamsRef.current),
        isSubTicket: !!parentTicketId,
        isRelease: formData.workflowType === 'release' || releaseOnly,
        hasAssignee: formData.assignee?.type === 'assigneeTo',
        hasUserGroup: formData.assignee?.type === 'userGroup',
        hasDueDate: !!formData.eta,
        attachmentsCount: formData.files?.length ?? 0,
        subTicketsCount: normalizeSubTicketDrafts(subTickets).length,
        tagsCount: formData.tags?.length ?? 0,
        dynamicFieldsFilledCount,
        standalone,
        msSinceOpened: Date.now() - openedAtRef.current,
      },
    );
  };

  const handleCreateTicket = async (formData: CreateTicketFormData) => {
    if (!user) return;
    try {
      // Validate mandatory board-configured fields
      const mandatoryFieldErrors: string[] = [];

      if (canSelectChannel && !formData.channelId.trim()) {
        mandatoryFieldErrors.push(
          releaseOnly ? 'Release channel is required' : 'Channel is required',
        );
      }
      if (
        !releaseOnly &&
        showUserGroupsOnly &&
        mandatoryUserGroupsOnly &&
        !formData.assignee?.value
      ) {
        mandatoryFieldErrors.push('User Group is required');
      }
      if (
        !releaseOnly &&
        !showUserGroupsOnly &&
        showAssignee &&
        mandatoryAssignee &&
        !formData.assignee?.value
      ) {
        mandatoryFieldErrors.push('Assignee is required');
      }
      if (!releaseOnly && showDueDate && mandatoryDueDate && !formData.eta) {
        mandatoryFieldErrors.push('Due Date is required');
      }
      if (showTodo && mandatoryTodo && !formData.status) {
        mandatoryFieldErrors.push('Todo/Status is required');
      }
      if (
        !releaseOnly &&
        showLabels &&
        mandatoryLabels &&
        (!formData.tags || formData.tags.length === 0)
      ) {
        mandatoryFieldErrors.push('Labels are required');
      }

      if (mandatoryFieldErrors.length > 0) {
        toast.error('Missing Required Fields', {
          description: mandatoryFieldErrors.join(', '),
        });
        return;
      }

      // Validate dynamic fields if form mapping exists
      if (resolvedFormFields.length > 0) {
        const allFields = resolvedFormFields;
        const getFieldEffectiveValue = (fieldId: string): string | undefined => {
          const parentField = allFields.find(f => f.id === fieldId);
          const parentRaw = parentField
            ? formData.dynamicFields?.[parentField.fieldName]
            : undefined;
          return typeof parentRaw === 'string' ? parentRaw : undefined;
        };

        const errors: Record<string, string> = {};
        let hasErrors = false;

        for (const field of allFields) {
          // Only validate required fields (isOptional must be true to skip, otherwise validate)
          if (field.isOptional === true) continue;
          if (field.fieldType === FormFieldType.DOC) continue;
          // Inactive branch fields were never shown to fill in — same rule the backend uses.
          if (!isFieldActive(field, allFields, getFieldEffectiveValue)) continue;

          const fieldName = field.fieldName;
          const value = formData.dynamicFields[fieldName];

          if (
            !value ||
            (typeof value === 'string' && !value.trim()) ||
            (Array.isArray(value) && value.length === 0)
          ) {
            errors[fieldName] = `${fieldName} is required`;
            hasErrors = true;
          }
        }

        if (hasErrors) {
          setDynamicFieldErrors(errors);
          return;
        }
      }

      // Drop any stale value left over for a field switched out of its active branch — the
      // backend rejects the whole ticket if a value is present for an inactive field.
      const filteredDynamicFields =
        resolvedFormFields.length > 0
          ? filterActiveDynamicFieldValues(resolvedFormFields, formData.dynamicFields)
          : formData.dynamicFields;

      const submitDynamicFields: Record<string, string | string[]> = !(
        isReleaseLine && !!formData.boardId
      )
        ? filteredDynamicFields
        : isVersionRelease
          ? withoutRangeFields(filteredDynamicFields)
          : {
              ...filteredDynamicFields,
              releaseRepos: JSON.stringify([
                {
                  mainReleaseBoardId: formData.boardId,
                  branch: getSingleStringValue(formData.dynamicFields?.['branch'] || ''),
                  deployedCommit: getSingleStringValue(
                    formData.dynamicFields?.['deployedCommitId'] || '',
                  ),
                  newCommit: getSingleStringValue(formData.dynamicFields?.['newCommitId'] || ''),
                },
                ...selectedRepoBoardIds.map(id => ({
                  mainReleaseBoardId: id,
                  branch: repoRanges[id]?.branch ?? '',
                  deployedCommit: repoRanges[id]?.deployedCommit ?? '',
                  newCommit: repoRanges[id]?.newCommit ?? '',
                })),
              ]),
            };

      const createFieldValues = ticketCreateFieldValues(resolvedFormFields, submitDynamicFields);

      // Split assignee into assignedTo and userGroupId
      const assignedTo = formData.assignee?.type === 'assigneeTo' ? formData.assignee.value : null;
      const userGroupId = formData.assignee?.type === 'userGroup' ? formData.assignee.value : null;
      let createdTicketResponse: TicketResponse | null = null;

      // 1. EXECUTE MESSAGE SENDING FIRST (if handler provided)
      if (onBeforeCreate) {
        // Send the text description as a message immediately
        // Note: We are passing [] for files here so files are only attached to the ticket
        // Change to `sharedAttachments` if you want files on the message instead
        await onBeforeCreate(formData.description, []);
      }

      // Collect draft attachment IDs from DraftProvider (for conversation case)
      const draftAttachmentIds = !usesLocalAttachments ? Array.from(attachmentsMap.keys()) : [];

      // Get files to send - combine both sources
      const draftFiles = !usesLocalAttachments
        ? Array.from(attachmentsMap.values()).filter((f): f is File => f instanceof File)
        : ticketLocalFiles.map(entry => entry.file);

      // 2. PROCEED WITH TICKET CREATION
      let response;
      if (draftFiles.length > 0) {
        const formDataPayload = new FormData();

        // Add text fields
        formDataPayload.append('title', formData.title.trim());
        formDataPayload.append('description', formData.description.trim());
        formDataPayload.append('boardId', formData.boardId);
        // Channel-selecting flows use the value picked in the form; regular flows
        // remain tied to the channel supplied by their caller.
        formDataPayload.append('channelId', canSelectChannel ? formData.channelId : channelId);
        if (selectedBoard?.projectId) {
          formDataPayload.append('projectId', selectedBoard.projectId);
        }

        if (assignedTo) {
          formDataPayload.append('assignedTo', assignedTo);
        }
        if (formData.priority) {
          formDataPayload.append('priority', formData.priority);
        }
        if (userGroupId) {
          formDataPayload.append('userGroupId', userGroupId);
        }
        if (formData.status) {
          formDataPayload.append('statusV2', formData.status);
        }
        if (initialStageName) {
          formDataPayload.append('stageName', initialStageName);
        }
        if (formData.workflowType) {
          formDataPayload.append('workflowType', formData.workflowType);
        }
        if (formData.eta) {
          formDataPayload.append('eta', formData.eta.toISOString());
        }
        // List fields are repeated plain keys (the manifest rule names fields as sent; the backend
        // reads one or several as a list).
        if (formData.tags && formData.tags.length > 0) {
          formData.tags.forEach(tag => {
            formDataPayload.append('tags', tag);
          });
        }
        if (parentTicketId) {
          formDataPayload.append('parentTicketId', parentTicketId);
        }
        if (formData.ticketType) {
          formDataPayload.append('ticketType', formData.ticketType);
        }

        // Send dynamicFields on the multipart path too, else releaseRepos/commit
        // range are dropped when a release ticket has an attachment.
        formDataPayload.append('dynamicFields', JSON.stringify(createFieldValues.dynamicFields));
        if (createFieldValues.textFields) {
          formDataPayload.append('textFields', createFieldValues.textFields);
        }

        // Add draft attachment IDs if creating from conversation
        if (draftAttachmentIds.length > 0) {
          draftAttachmentIds.forEach(id => {
            formDataPayload.append('draftAttachmentIds', id);
          });
        }

        if (sourceMessageId) {
          formDataPayload.append('sourceMessageId', sourceMessageId);
        }

        if (entityLinkScope) {
          formDataPayload.append('entityLinkContext', JSON.stringify(entityLinkScope));
        }

        if (sourceConversation) {
          formDataPayload.append('sourceConversationId', sourceConversation.conversationId);
          if (excludedChatAttachmentIds.size > 0) {
            excludedChatAttachmentIds.forEach(id => {
              formDataPayload.append('excludedChatAttachmentIds', id);
            });
          }
        }

        // Extract dimensions for all files (images/videos only)
        const dimensionsMap = await getFilesDimensions(draftFiles);

        // Build file metadata with dimensions
        const fileMetadata: Array<{
          fileIndex: number;
          hasThumbnail: boolean;
          width?: number;
          height?: number;
        }> = [];

        // Add shared attachments (files added via conversation)
        if (draftFiles.length > 0) {
          draftFiles.forEach((file: File, fileIndex: number) => {
            formDataPayload.append('files', file);

            // Get dimensions for this file (null for non-media files)
            const dimensions = dimensionsMap.get(file);
            fileMetadata.push({
              fileIndex,
              hasThumbnail: false,
              ...(dimensions && { width: dimensions.width, height: dimensions.height }),
            });
          });

          // Add file metadata as JSON
          formDataPayload.append('fileMetadata', JSON.stringify(fileMetadata));
        }

        formDataPayload.append('fromTicketsTab', String(isFromTicketsTab));
        if (duplicateDecisions) {
          formDataPayload.append('duplicateDecisions', JSON.stringify(duplicateDecisions));
        }
        response = await apiInstance.post<TicketResponse>('/tickets', formDataPayload);
        createdTicketResponse = response.data;
        processTicketCreationResponse(response, formData.workflowType, effectiveChannelId);
        trackCreateSucceeded(formData, response.data, effectiveChannelId);
      } else {
        // No files, use JSON
        response = await apiInstance.post<TicketResponse>('/tickets', {
          title: formData.title.trim(),
          description: formData.description.trim(),
          priority: formData.priority,
          statusV2: formData.status,
          ...(initialStageName ? { stageName: initialStageName } : {}),
          assignedTo: assignedTo || undefined,
          userGroupId: userGroupId || undefined,
          boardId: formData.boardId,
          // Keep JSON and multipart channel resolution identical.
          channelId: canSelectChannel ? formData.channelId : channelId,
          fromTicketsTab: isFromTicketsTab,
          ...(selectedBoard?.projectId && { projectId: selectedBoard.projectId }),
          ticketType: formData.ticketType,
          ...(draftAttachmentIds.length > 0 && { draftAttachmentIds }),
          ...(sourceConversation && { eta: formData.eta?.toISOString() }),
          ...(formData.tags && formData.tags.length > 0 && { tags: formData.tags }),
          ...(sourceConversation && { sourceConversationId: sourceConversation.conversationId }),
          ...(sourceMessageId && { sourceMessageId }),
          ...(entityLinkScope && { entityLinkContext: entityLinkScope }),
          ...(formData.workflowType && { workflowType: formData.workflowType }),
          ...(sourceConversation &&
            excludedChatAttachmentIds.size > 0 && {
              excludedChatAttachmentIds: Array.from(excludedChatAttachmentIds),
            }),
          ...(parentTicketId && { parentTicketId }),
          // Include dynamic fields (pruned of any now-inactive branch field's stale value)
          ...createFieldValues,
          ...(duplicateDecisions && { duplicateDecisions }),
        });

        createdTicketResponse = response.data;
        processTicketCreationResponse(response, formData.workflowType, effectiveChannelId);
        trackCreateSucceeded(formData, response.data, effectiveChannelId);
      }
      if (formData.tags && formData.tags.length > 0) {
        saveRecentLabels(user.id, formData.boardId, formData.tags);
      }
      const subticketsToCreate = normalizeSubTicketDrafts(subTickets);
      if (createdTicketResponse?.id && subticketsToCreate.length > 0) {
        const baseTimestamp = Date.now();
        const masterTicketId = createdTicketResponse.id;
        const masterConversationId = createdTicketResponse.conversationId;
        subticketsToCreate.forEach((subTicket, index) => {
          void surfaceMutationError(
            zero.mutate(
              mutators.subTicket.create({
                subTicketId: uuidv4(),
                mappingId: uuidv4(),
                timestamp: baseTimestamp + index,
                title: subTicket.title,
                ...(subTicket.description ? { description: subTicket.description } : {}),
                ticketId: masterTicketId,
                ...(masterConversationId ? { conversationId: masterConversationId } : {}),
              }),
            ),
            `Failed to create sub-${noun.singular} "${stripDlpTokens(subTicket.title)}"`,
          );
        });
      }

      if (createdTicketResponse?.id && duplicateSameAs) {
        void surfaceMutationError(
          zero.mutate(
            mutators.ticketReference.create({
              sourceTicketId: createdTicketResponse.id,
              targetTicketId: duplicateSameAs.candidate.id,
              relationType: TicketReferenceRelation.DUPLICATE_CONFIRMED,
              timestamp: Date.now(),
              referenceId: uuidv4(),
            }),
          ),
          `Failed to link the duplicate ${noun.singular}`,
        );
      }

      // Don't auto-close if part of a sequence - let the parent handle it
      if (!ticketSequence || ticketSequence.current === ticketSequence.total) {
        onClose();
      }
    } catch (error) {
      // Handle file upload failures and other API errors
      logger.error(LogEvent.FRONTEND_ERROR, {
        type: 'migrated_console_error',
        message: String('Failed to create ticket:'),
        error: error,
      });

      toast.error(`${noun.singularTitle} Creation Failed`, {
        description:
          error instanceof Error
            ? error.message
            : `Failed to create ${noun.singular}. Please try again.`,
      });
      trackTicketCreateFailed(error, {
        source: trackSource,
        msSinceOpened: Date.now() - openedAtRef.current,
      });
    }
  };

  const handleClose = (): void => {
    if (usesLocalAttachments) {
      void clearFiles();
    }
    setExcludedChatAttachmentIds(new Set());
    setEditingSubTicketIndex(null);
    setEditingSubTicketTitle('');
    setEditingSubTicketDescription('');
    onClose();
  };

  const hasUnsavedChanges = (): boolean => {
    const seed = seedSnapshotRef.current;
    if (!seed) return false;

    const currentValues = {
      ...form.state.values,
      description: descriptionTextareaRef.current?.value ?? form.state.values.description,
    };
    if (!ticketFormSnapshotsEqual(snapshotTicketForm(currentValues), seed)) return true;

    const seededSubTickets = normalizeSubTicketDrafts(initialSubTickets);
    if (JSON.stringify(normalizeSubTicketDrafts(subTickets)) !== JSON.stringify(seededSubTickets)) {
      return true;
    }

    if (editingSubTicketIndex !== null) {
      const editing = subTickets[editingSubTicketIndex];
      if (
        editingSubTicketTitle.trim() !== (editing?.title ?? '').trim() ||
        editingSubTicketDescription.trim() !== (editing?.description ?? '').trim()
      ) {
        return true;
      }
    }

    if (usesLocalAttachments) {
      if (ticketLocalFiles.length > 0) return true;
    } else if (attachmentsMap.size > (baselineAttachmentCountRef.current ?? 0)) {
      return true;
    }
    const seededExclusions = standaloneSeed?.excludedChatAttachmentIds?.length ?? 0;
    if (excludedChatAttachmentIds.size !== seededExclusions) return true;

    return false;
  };

  const requestClose = (): void => {
    if (hasUnsavedChanges()) {
      setShowDiscardConfirm(true);
      return;
    }
    handleClose();
  };

  const handleConfirmDiscard = (): void => {
    setShowDiscardConfirm(false);
    handleClose();
  };

  const canPopOut = !standalone && !ticketSequence && !allowChannelSelection;

  const handlePopOut = (): void => {
    const popoutId = uuidv4();

    const disposeResultListener = onTicketCreated
      ? subscribeCreateTicketResult(popoutId, onTicketCreated)
      : undefined;

    const values = form.state.values;
    const opened = openCreateTicketWindow({
      popoutId,
      workspaceId: user?.workspaceId,
      channelId,
      ...(projectId ? { projectId } : {}),
      tab: tab || undefined,
      sourceConversationId: sourceConversation?.conversationId,
      sourceMessageId,
      entityLinkContext: entityLinkScope ?? undefined,
      initialMessageId: sourceConversation?.initialMessageId,
      parentTicketId,
      isFromSubTicket,
      isFromAI,
      trackSource,
      subTickets: subTickets.length > 0 ? subTickets : undefined,
      excludedChatAttachmentIds:
        excludedChatAttachmentIds.size > 0 ? Array.from(excludedChatAttachmentIds) : undefined,
      form: {
        title: values.title || undefined,
        description: descriptionTextareaRef.current?.value || values.description || undefined,
        priority: values.priority ?? undefined,
        status: values.status,
        assignee: values.assignee ?? undefined,
        eta: values.eta ? values.eta.toISOString() : undefined,
        tags: values.tags,
        boardId: values.boardId || selectedBoardId || undefined,
        workflowType: values.workflowType || undefined,
        ticketType: values.ticketType,
        dynamicFields: values.dynamicFields,
      },
    });

    if (opened) {
      onClose();
    } else {
      disposeResultListener?.();
    }
  };

  const hasShareableContent = Boolean(
    formValues.boardId ||
    formValues.assignee?.value ||
    formValues.priority ||
    formValues.eta ||
    (formValues.tags && formValues.tags.length > 0) ||
    formValues.workflowType ||
    (formValues.status && formValues.status !== TicketStatusV2.TODO),
  );

  const handleShareCreateTicketLink = (): void => {
    const link = buildCreateTicketShareLink(searchParams, {
      priority: formValues.priority,
      status: formValues.status,
      boardId: formValues.boardId,
      assignee: formValues.assignee,
      eta: formValues.eta,
      tags: formValues.tags,
      workflowType: formValues.workflowType,
    });

    navigator.clipboard
      .writeText(link)
      .then(() => {
        toast.success('Link Copied', {
          description: `A prefilled create-${noun.singular} link was copied to your clipboard.`,
          duration: 2000,
        });
      })
      .catch(() => {
        toast.error('Link Copy Failed', {
          description: 'Failed to copy the link to your clipboard.',
          duration: 2000,
        });
      });
  };

  // get unique tags from project_tags
  const availableTags = useMemo(() => {
    if (!projectTags) return [];

    const tagSet = new Set<string>();
    projectTags.forEach(t => {
      if (t?.name) {
        tagSet.add(t.name);
      }
    });

    return Array.from(tagSet).sort();
  }, [projectTags]);

  // Helper functions for dynamic field value normalization
  const getSingleStringValue = (value: string | string[]): string => {
    if (Array.isArray(value)) {
      return value[0] || '';
    }
    return value;
  };

  const getRepoRange = (
    id: string,
  ): { branch: string; deployedCommit: string; newCommit: string } => {
    if (id === formValues?.boardId) {
      return {
        branch: getSingleStringValue(formValues?.dynamicFields?.['branch'] ?? ''),
        deployedCommit: getSingleStringValue(formValues?.dynamicFields?.['deployedCommitId'] ?? ''),
        newCommit: getSingleStringValue(formValues?.dynamicFields?.['newCommitId'] ?? ''),
      };
    }
    return repoRanges[id] ?? { branch: '', deployedCommit: '', newCommit: '' };
  };

  const setRepoRangeField = (
    id: string,
    key: 'branch' | 'deployedCommit' | 'newCommit',
    value: string,
  ): void => {
    if (id === formValues?.boardId) {
      form.setFieldValue('dynamicFields', {
        ...formValues?.dynamicFields,
        [PRIMARY_DF_KEY[key]]: value,
      });
      return;
    }
    setRepoRanges(prev => ({
      ...prev,
      [id]: { branch: '', deployedCommit: '', newCommit: '', ...prev[id], [key]: value },
    }));
  };

  const toggleRepoBoard = (id: string): void => {
    if (id === formValues?.boardId) {
      const [next, ...rest] = selectedRepoBoardIds;
      if (next) {
        const range = repoRanges[next] ?? { branch: '', deployedCommit: '', newCommit: '' };
        form.setFieldValue('boardId', next);
        form.setFieldValue('dynamicFields', {
          ...formValues?.dynamicFields,
          branch: range.branch,
          deployedCommitId: range.deployedCommit,
          newCommitId: range.newCommit,
        });
        setSelectedRepoBoardIds(rest);
      } else {
        const nextFields = { ...formValues?.dynamicFields };
        delete nextFields['branch'];
        delete nextFields['deployedCommitId'];
        delete nextFields['newCommitId'];
        form.setFieldValue('boardId', '');
        form.setFieldValue('dynamicFields', nextFields);
      }
      return;
    }
    if (selectedRepoBoardIds.includes(id)) {
      setSelectedRepoBoardIds(prev => prev.filter(x => x !== id));
      return;
    }
    if (!formValues?.boardId) {
      form.setFieldValue('boardId', id);
      const df = formValues?.dynamicFields ?? {};
      const board = releaseBoards.find(b => b.id === id);
      if (!isVersionBoard(board) && !getSingleStringValue(df['branch'] ?? '').trim()) {
        form.setFieldValue('dynamicFields', { ...df, branch: 'main' });
      }
    } else {
      setSelectedRepoBoardIds(prev => [...prev, id]);
      setRepoRanges(prev => ({
        ...prev,
        [id]: prev[id] ?? { branch: 'main', deployedCommit: '', newCommit: '' },
      }));
    }
  };

  const makePrimaryRepo = (id: string): void => {
    const previousPrimary = formValues?.boardId;
    if (!previousPrimary || !selectedRepoBoardIds.includes(id)) return;
    const previousRange = getRepoRange(previousPrimary);
    const nextRange = repoRanges[id] ?? { branch: 'main', deployedCommit: '', newCommit: '' };
    form.setFieldValue('boardId', id);
    form.setFieldValue('dynamicFields', {
      ...formValues?.dynamicFields,
      branch: nextRange.branch,
      deployedCommitId: nextRange.deployedCommit,
      newCommitId: nextRange.newCommit,
    });
    setSelectedRepoBoardIds(prev => [previousPrimary, ...prev.filter(x => x !== id)]);
    setRepoRanges(prev => ({ ...prev, [previousPrimary]: previousRange }));
  };

  const releaseRepoDisabledReason = (board: (typeof releaseBoards)[number]): string | null => {
    if (!primaryReleaseBoard || board.id === primaryReleaseBoard.id) return null;
    if (isVersionRelease) return 'A version release covers one repository';
    return isVersionBoard(board) ? 'Uses version tracking — release it separately' : null;
  };

  const clearRepos = useCallback((): void => {
    form.setFieldValue('boardId', '');
    form.setFieldValue(
      'dynamicFields',
      withoutRangeFields(form.getFieldValue('dynamicFields') ?? {}),
    );
    setSelectedRepoBoardIds([]);
    setRepoRanges({});
    hasPopulatedRepoDeployed.current = new Set();
    hasPopulatedDeployedCommitId.current = false;
  }, [form]);

  const releaseRepoRows: ReleaseRepoRow[] = releaseBoards.map(board => {
    const repoUrl = repoUrlByMainBoard.get(board.id);
    return {
      id: board.id,
      name: repoUrl ? repoShortName(repoUrl) : board.name,
      isVersion: isVersionBoard(board),
      services: servicesByMainBoard.get(board.id) ?? [],
      selected: board.id === formValues?.boardId || selectedRepoBoardIds.includes(board.id),
      primary: board.id === formValues?.boardId,
      disabledReason: releaseRepoDisabledReason(board),
      range: getRepoRange(board.id),
    };
  });

  // A different release channel lists different repositories, so start the pick over.
  const releaseChannelRef = useRef(effectiveChannelId);
  useEffect(() => {
    if (!isReleaseLine || releaseChannelRef.current === effectiveChannelId) return;
    releaseChannelRef.current = effectiveChannelId;
    clearRepos();
  }, [isReleaseLine, effectiveChannelId, clearRepos]);

  const taskBoards = useMemo(
    () => boards?.filter(board => !isReleaseBoard(board.boardType)) ?? [],
    [boards],
  );
  const boardOptions = useMemo(
    () =>
      taskBoards.map(board => ({
        label: board.name,
        value: board.id,
        icon: (
          <span className='bg-primary text-primary-foreground text-xs aspect-square size-4 rounded text-center'>
            {board.name.charAt(0)}
          </span>
        ),
      })),
    [taskBoards],
  );

  const contextRowRef = useRef<HTMLDivElement>(null);
  const hasNoBoards = !!effectiveChannelId && boardsSynced && boardOptions.length === 0;
  const contextError = ((): string | undefined => {
    if (ticketKind === 'release') return undefined;
    if (canSelectChannel && !effectiveChannelId) return 'Select a channel';
    if (hasNoBoards) return NO_BOARDS_MESSAGE;
    return selectedBoard ? undefined : 'Select a board';
  })();

  const boardTouchedRef = useRef(false);
  const ticketTypeTouchedRef = useRef(false);
  // The description box writes to the form only on submit, so suggestions read it here.
  const [typedDescription, setTypedDescription] = useState<string | null>(null);
  const typedDescriptionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (isOpen) {
      boardTouchedRef.current = false;
      ticketTypeTouchedRef.current = false;
    } else {
      setTypedDescription(null);
    }
    return (): void => {
      if (typedDescriptionTimerRef.current) clearTimeout(typedDescriptionTimerRef.current);
    };
  }, [isOpen]);
  useEffect(() => {
    if (ticketKind !== 'task' || boardOptions.length !== 1) return;
    // Setting a board resets the type.
    if (boardTouchedRef.current || ticketTypeTouchedRef.current || form.getFieldValue('boardId')) {
      return;
    }
    const boardId = boardOptions[0]!.value;
    form.setFieldValue('boardId', boardId);
    markAutoApplied({ boardId });
  }, [ticketKind, boardOptions, form, markAutoApplied]);
  const suggestionBoards = useMemo(
    () =>
      taskBoards.map(board => {
        const description = board.description?.trim();
        return { id: board.id, name: board.name, ...(description ? { description } : {}) };
      }),
    [taskBoards],
  );
  const fieldSuggestions = useTicketFieldSuggestions({
    title: formValues.title ?? '',
    description: typedDescription ?? formValues.description ?? '',
    boards: suggestionBoards,
    enabled: isOpen && ticketKind === 'task',
  });
  useEffect(() => {
    const boardId = fieldSuggestions.board?.id;
    // Only an empty board: switching one resets the type and custom fields.
    if (!boardId || boardTouchedRef.current || form.getFieldValue('boardId')) return;
    if (!suggestionBoards.some(board => board.id === boardId)) return;
    form.setFieldValue('boardId', boardId);
    markAutoApplied({ boardId });
  }, [fieldSuggestions.board?.id, suggestionBoards, form, markAutoApplied]);
  // Must run after the board effect, which resets the type.
  useEffect(() => {
    const type = fieldSuggestions.ticketType?.type;
    if (!type || ticketTypeTouchedRef.current || generatedTicketType) return;
    if (isFlowRootTicket || ticketKind === 'release' || isReleaseBoard(selectedBoard?.boardType))
      return;
    if (!ticketTypeOptions?.some(option => option.value === type)) return;
    form.setFieldValue('ticketType', type);
    markAutoApplied({ ticketType: type });
  }, [
    fieldSuggestions.ticketType?.type,
    generatedTicketType,
    isFlowRootTicket,
    ticketKind,
    selectedBoard,
    ticketTypeOptions,
    form,
    markAutoApplied,
  ]);

  // Get status options and memomize them
  const statusOptions = [
    {
      label: 'Todo',
      value: 'TODO',
      icon: <CircleDashed strokeWidth={2.5} className='size-3.5 text-orange-500' />,
    },
    {
      label: 'Started',
      value: 'STARTED',
      icon: <CircleDot strokeWidth={2.5} className='size-3.5 text-blue-500' />,
    },
    {
      label: 'Paused',
      value: 'PAUSED',
      icon: <PauseCircle strokeWidth={2.5} className='size-3.5 text-teal-500' />,
    },
    {
      label: 'Cancelled',
      value: 'CANCELLED',
      icon: <CircleX strokeWidth={2.5} className='size-3.5 text-red-500' />,
    },
    {
      label: 'Completed',
      value: 'COMPLETED',
      icon: <CircleCheck strokeWidth={2.5} className='size-3.5 text-green-500' />,
    },
  ];

  // Channel options for subticket creation
  const channelOptions = useMemo(
    () =>
      channels?.map(channel => ({
        ...channel,
        label: channel.name,
        value: channel.id,
        icon: <Hash className='size-3.5' strokeWidth={2.33} />,
      })) ?? [],
    [channels],
  );

  const [allChannels] = useCachedQuery(queries.userAllChannels({}), { enabled: releaseOnly });
  const releaseChannelOptions = useMemo(() => {
    const ids = new Set(releaseChannelIds ?? []);
    if (ids.size === 0) return channelOptions;
    return (allChannels ?? [])
      .filter(ch => ids.has(ch.id))
      .map(ch => ({
        ...ch,
        label: ch.name,
        value: ch.id,
        icon: <Hash className='size-3.5' strokeWidth={2.33} />,
      }));
  }, [channelOptions, releaseChannelIds, allChannels]);

  const assigneeOptions = useMemo(() => {
    const query = assigneeSearchValue.trim().toLowerCase();
    const matchedUsers = !query
      ? activeUsers
      : activeUsers.filter(user => matchesUserQuery(user, assigneeSearchValue));
    // You first, then channel members, then cap the rows (this list isn't
    // virtualized). Deactivated users aren't shown here — the source is active-only.
    const membersFirst = channelMembersFirst(matchedUsers, user => user.id, assigneeMemberIds);
    const rankedUsers = currentUserFirst(membersFirst, user => user.id, selfId).slice(0, 25);
    const userOptions = rankedUsers.map(user => ({
      ...user,
      label: withYouLabel(getUserDisplayName(user), user.id === selfId),
      value: `user:${user.id}`,
      icon: (
        <Avatar
          userId={user.id}
          size={'sm'}
          showActiveStatus={false}
          className='rounded-md size-4 flex items-center justify-center'
        />
      ),
      type: 'user' as const,
      badge: assigneeShouldGate && !assigneeMemberIds.has(user.id) ? 'Not in channel' : undefined,
    }));

    const filteredGroups = assigneeSearchValue.trim()
      ? userGroupOptions
          ?.filter(group => group.isActive !== false)
          .filter(group => group.name.toLowerCase().includes(assigneeSearchValue.toLowerCase()))
      : userGroupOptions?.filter(group => group.isActive !== false);

    const groupOptions =
      filteredGroups?.map(userGroup => ({
        ...userGroup,
        label: userGroup.name,
        value: `userGroup:${userGroup.id}`,
        icon: <Users className='size-3.5' />,
        type: 'userGroup' as const,
      })) || [];

    // Users keep their channel-members-first rank; groups follow, alphabetical.
    const sortedGroups = [...groupOptions].sort((a, b) => a.label.localeCompare(b.label));

    // Always include the selected option so the pill stays visible when it
    // falls outside the current search result window (e.g. after close resets the query).
    const options = showUserGroupsOnly ? sortedGroups : [...userOptions, ...sortedGroups];

    if (selectedAssigneeOption && !options.some(o => o.value === selectedAssigneeOption.value)) {
      return [selectedAssigneeOption as (typeof options)[number], ...options];
    }
    return options;
  }, [
    activeUsers,
    userGroupOptions,
    assigneeSearchValue,
    showUserGroupsOnly,
    selectedAssigneeOption,
    assigneeShouldGate,
    assigneeMemberIds,
    selfId,
  ]);

  const recentTags = useMemo(() => {
    if (!isOpen || !user?.id || !formValues.boardId) return EMPTY_TAGS;
    return loadRecentLabels(user.id, [formValues.boardId]);
  }, [isOpen, user?.id, formValues.boardId]);

  // Get tag options
  const tagOptions = useMemo(() => {
    const selectedTags = formValues.tags ?? [];
    const allTags = [
      ...new Set([...availableTags, ...newTags, ...initialTags, ...selectedTags, ...recentTags]),
    ];
    const recentRank = new Map(recentTags.map((tag, index) => [tag, index]));
    const rankOf = (tag: string): number => recentRank.get(tag) ?? recentTags.length;

    return allTags
      .filter(tag => typeof tag === 'string' && tag.trim().length > 0)
      .map((tag, index) => ({
        label: tag,
        value: tag,
        icon: <span className={cn('size-2 rounded-full', TAG_COLORS[index % TAG_COLORS.length])} />,
      }))
      .sort((a, b) => rankOf(a.value) - rankOf(b.value));
  }, [availableTags, newTags, initialTags, formValues.tags, recentTags]);

  const requiredDynamicFields = useMemo(() => {
    const visibilityMap = boardMetadata?.customFieldVisibility;
    const allFields = visibilityMap
      ? resolvedFormFields.filter(f => visibilityMap[f.id] !== false)
      : resolvedFormFields;
    const bySequence = [...allFields].sort(
      (a, b) => (a.sequenceNumber ?? 0) - (b.sequenceNumber ?? 0),
    );
    return orderFieldsWithBranchChildrenAfterParent(bySequence);
  }, [resolvedFormFields, boardMetadata]);

  // Of those, only the ones currently active given the parent values selected so far.
  const activeDynamicFields = useMemo(() => {
    const allFields = resolvedFormFields;
    const getFieldEffectiveValue = (fieldId: string): string | undefined => {
      const parentField = allFields.find(f => f.id === fieldId);
      const parentRaw = parentField
        ? formValues?.dynamicFields?.[parentField.fieldName]
        : undefined;
      return typeof parentRaw === 'string' ? parentRaw : undefined;
    };
    return requiredDynamicFields.filter(field =>
      isFieldActive(field, allFields, getFieldEffectiveValue),
    );
  }, [requiredDynamicFields, resolvedFormFields, formValues?.dynamicFields]);

  const visibleDynamicFields = useMemo(
    () =>
      isReleaseLine
        ? activeDynamicFields.filter(f => !RELEASE_INLINE_FIELD_NAMES.includes(f.fieldName))
        : activeDynamicFields,
    [activeDynamicFields, isReleaseLine],
  );

  const handleDynamicFieldChange = useCallback(
    (fieldName: string, value: string | string[]): void => {
      form.setFieldValue('dynamicFields', {
        ...form.state.values.dynamicFields,
        [fieldName]: value,
      });
      const filled = Array.isArray(value) ? value.length > 0 : !!value.trim();
      if (!filled) return;
      setDynamicFieldErrors(prev => {
        if (!(fieldName in prev)) return prev;
        const next = { ...prev };
        delete next[fieldName];
        return next;
      });
    },
    [form],
  );

  const stableAllUsers = useMemo(() => allUsers ?? [], [allUsers]);

  const handleDynamicSearchChange = useCallback((fieldName: string, q: string): void => {
    setDynamicFieldSearchQueries(prev => ({ ...prev, [fieldName]: q }));
  }, []);

  const handleDynamicOpenChange = useCallback((fieldName: string, open: boolean): void => {
    setDynamicFieldOpenStates(prev => ({ ...prev, [fieldName]: open }));
  }, []);

  const handleSubmitAttempt = useCallback((): void => {
    // Uncontrolled textarea — sync DOM value into form store before validating/submitting.
    const currentDescription = descriptionTextareaRef.current?.value ?? '';
    form.setFieldValue('description', currentDescription);

    const values = form.state.values;

    const missing: Record<string, string> = {};
    for (const field of visibleDynamicFields) {
      if (field.isOptional === true) continue;
      if (field.fieldType === FormFieldType.DOC) continue;
      const value = values.dynamicFields?.[field.fieldName];
      const empty =
        !value ||
        (typeof value === 'string' && !value.trim()) ||
        (Array.isArray(value) && value.length === 0);
      if (empty) missing[field.fieldName] = `Required to create this ${noun.singular}`;
    }
    setDynamicFieldErrors(missing);
    setShowContextError(true);

    if (!values.title?.trim()) {
      void form.validateAllFields('submit');
      titleInputRef.current?.focus();
      return;
    }
    if (!currentDescription || currentDescription.trim().length < 5) {
      void form.validateAllFields('submit');
      descriptionTextareaRef.current?.focus();
      return;
    }
    if (contextError) {
      const pickers = contextRowRef.current?.querySelectorAll<HTMLElement>('button');
      pickers?.[contextError === 'Select a board' ? pickers.length - 1 : 0]?.focus();
      return;
    }

    const firstMissing = orderFieldsRequiredFirst(visibleDynamicFields).find(
      field => missing[field.fieldName] !== undefined,
    );
    if (firstMissing) {
      const el = dynamicFieldRefs.current[firstMissing.fieldName];
      const pane = boardFieldsScrollRef.current;
      if (el && pane) {
        const delta = el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
        pane.scrollTop = Math.max(0, pane.scrollTop + delta);
      }
      el?.querySelector<HTMLElement>('input, textarea, button')?.focus();
      return;
    }

    const gateMessage =
      getMandatoryFieldMessage({ ...values, description: currentDescription }) ??
      releaseGateMessage;
    if (gateMessage) {
      toast.error(gateMessage, { id: 'create-ticket-gate' });
      return;
    }

    void form.handleSubmit();
  }, [
    form,
    visibleDynamicFields,
    getMandatoryFieldMessage,
    releaseGateMessage,
    noun,
    contextError,
  ]);

  // Field error

  if (!isOpen) {
    return null;
  }

  const modalContent = (
    <div
      onDragOver={handleModalDragOver}
      onDragEnter={handleModalDragEnter}
      onDragLeave={handleModalDragLeave}
      onDrop={handleModalDrop}
      className={cn('relative', standalone ? '' : 'flex min-h-0 flex-1 flex-col overflow-hidden')}
    >
      {/* Drag overlay */}
      {isDraggingOverModal && (
        <div className='absolute inset-0 bg-blue-50/90 rounded-lg flex items-center justify-center z-50 pointer-events-none'>
          <div className='text-center'>
            <Paperclip className='w-12 h-12 text-blue-500 mx-auto mb-2' />
            <p className='text-blue-700 font-medium'>Drop files to attach</p>
          </div>
        </div>
      )}

      <div className='flex w-full shrink-0 items-center justify-between border-b border-border/60 px-[18px] pb-3.5 pt-[15px]'>
        <h2 className='select-none text-[13.5px] font-medium leading-5 text-foreground/90'>
          {ticketSequence
            ? `${ticketKind === 'release' ? 'New Release' : `New ${noun.singularTitle}`} (${ticketSequence.current}/${ticketSequence.total})`
            : ticketKind === 'release'
              ? 'New Release'
              : `New ${noun.singularTitle}`}
        </h2>
        <div className='flex items-center gap-1'>
          {enableUrlSync && (
            <Button
              variant='ghost'
              size='icon'
              onClick={handleShareCreateTicketLink}
              disabled={form.state.isSubmitting || !hasShareableContent}
              className='size-6'
              aria-label='Copy shareable link'
              title={
                hasShareableContent
                  ? 'Copy shareable link'
                  : 'Fill in a field to share a prefilled link'
              }
              data-track-category='Tickets'
              data-track-name='ShareCreateTicketModal'
              data-track-metadata={JSON.stringify({
                source: trackSource,
                channelId,
                ...(projectId && { projectId }),
                hasShareableContent,
              })}
            >
              <LinkIcon strokeWidth={2.33} className='size-3.5' />
            </Button>
          )}
          <Button
            type='button'
            onClick={handlePaperclipClick}
            variant='ghost'
            size='icon'
            title='Attach a file'
            aria-label='Attach a file'
            disabled={form.state.isSubmitting}
            className='size-6'
            data-testid='ticket-attachment-button'
            data-track-category='Tickets'
            data-track-name='ATTACH_FILE'
            data-track-metadata={JSON.stringify({
              boardId: selectedBoardId,
              channelId,
              fileCount: allAttachments.length,
            })}
          >
            <Paperclip strokeWidth={2.33} className='size-3.5 text-muted-foreground' />
          </Button>
          {canPopOut && (
            <Button
              variant='ghost'
              size='icon'
              onClick={handlePopOut}
              disabled={form.state.isSubmitting}
              className='size-6'
              aria-label='Open in new window'
              title='Open in new window'
              data-track-category='Tickets'
              data-track-name='PopOutCreateTicketModal'
            >
              <SquareArrowOutUpRight strokeWidth={2.33} className='size-3.5' />
            </Button>
          )}{' '}
          <Button
            aria-label='Close create ticket dialog'
            variant='ghost'
            size='icon'
            onClick={requestClose}
            disabled={form.state.isSubmitting}
            className='size-6 '
            data-track-category='Tickets'
            data-track-name='CloseCreateTicketModal'
          >
            <X strokeWidth={2.33} className='size-3.5' />
          </Button>
        </div>
      </div>

      <form
        onSubmit={e => {
          e.preventDefault();
          e.stopPropagation();
          handleSubmitAttempt();
        }}
        className={cn('px-5 pt-1.5', standalone ? '' : 'flex min-h-0 flex-1 flex-col')}
      >
        <div className='flex min-h-0 flex-1 gap-5'>
          <div
            className={cn(
              'flex min-w-0 flex-1 flex-col',
              standalone ? '' : 'overflow-y-auto no-scrollbar pr-1',
            )}
          >
            {/* Title Field */}
            <form.Field
              name='title'
              validators={{
                onChange: ({ value }) => {
                  if (!value?.trim()) return 'Title is required';
                  if (value.length < 3) return 'Title must be at least 3 characters';
                  if (value.length > 100) return 'Title must be 100 characters or less';
                  return undefined;
                },
              }}
            >
              {field => (
                <div className='flex flex-col gap-1'>
                  {isTitleGenerating ? (
                    <div className='flex h-8 items-center'>
                      <TextShimmer
                        glassEffect={false}
                        className='text-left leading-tight font-bold text-[20px]'
                      >
                        Adding AI generated title
                      </TextShimmer>
                    </div>
                  ) : (
                    <div className='relative'>
                      <Input
                        ref={titleInputRef}
                        value={field.state.value}
                        aria-required='true'
                        aria-invalid={field.state.meta.errors.length > 0}
                        onChange={e => {
                          // If user starts typing, cancel the ongoing generation
                          if (isTitleGenerating) {
                            cancelGeneration();
                          }
                          field.handleChange(e.target.value);
                        }}
                        aria-label={`${noun.singularTitle} Title`}
                        placeholder={
                          ticketKind === 'release'
                            ? 'Enter Release Title...'
                            : `Enter ${noun.singularTitle} Title...`
                        }
                        data-testid='ticket-title-input'
                        data-track-category='Tickets'
                        data-track-name='EDIT_TICKET_TITLE'
                        data-track-metadata={JSON.stringify({
                          boardId: selectedBoardId,
                          channelId,
                        })}
                        className={cn(
                          'text-[21px]! leading-tight! truncate tracking-[-0.4px]',
                          'rounded-none border-0 border-b-[1.5px] px-0 pb-0.5 focus-visible:ring-0',
                          'font-semibold text-foreground placeholder:text-[21px] placeholder:text-muted-foreground/50',
                          'transition-colors duration-150',
                          field.state.meta.errors.length > 0
                            ? 'border-b-destructive!'
                            : 'border-b-transparent!',
                        )}
                      />
                      <div
                        aria-hidden
                        className='xyne-duplicate-scan'
                        data-active={isDuplicateCheckInFlight ? 'true' : undefined}
                      >
                        <span className='xyne-duplicate-scan-track' />
                        <span className='shrink-0 text-[11px] leading-3 text-muted-foreground'>
                          Checking for duplicates
                        </span>
                      </div>
                    </div>
                  )}
                  <FieldError error={field.state.meta.errors[0]} />
                </div>
              )}
            </form.Field>

            <DuplicateSuggestions
              likely={likelyDuplicates.filter(
                suggestion => suggestion.candidate.id !== parentTicketId,
              )}
              similar={similarDuplicates.filter(
                suggestion => suggestion.candidate.id !== parentTicketId,
              )}
              checkId={duplicateCheckId}
              checking={isCheckingDuplicate}
              sameAs={duplicateSameAs}
              notSame={duplicateNotSame}
              onSame={suggestion =>
                setDuplicateChoice({ suggestion, projectId: duplicateProjectId })
              }
              onUndoSame={() => setDuplicateChoice(null)}
              onNotSame={suggestion =>
                setDuplicateNotSame(current => new Set([...current, suggestion.candidate.id]))
              }
            />

            {/* Description Field */}
            <form.Field
              name='description'
              validators={{
                onSubmit: ({ value }) => {
                  if (!value?.trim()) return 'Description is required';
                  if (value.length < 5) return 'Description must be at least 5 characters';
                  return undefined;
                },
              }}
            >
              {field => (
                <div className='flex flex-col gap-1'>
                  <Textarea
                    ref={descriptionTextareaRef}
                    rows={2}
                    aria-required='true'
                    id='ticket-description'
                    defaultValue={field.state.value || ''}
                    aria-invalid={field.state.meta.errors.length > 0}
                    placeholder={`Enter ${noun.singularTitle} Description...`}
                    aria-label={`${noun.singularTitle} Description`}
                    data-testid='ticket-description-input'
                    data-track-category='Tickets'
                    data-track-name='EDIT_TICKET_DESCRIPTION'
                    data-track-metadata={JSON.stringify({ boardId: selectedBoardId, channelId })}
                    onChange={e => {
                      const target = e.target;
                      target.style.height = 'auto';
                      target.style.height = `${target.scrollHeight}px`;
                      if (typedDescriptionTimerRef.current) {
                        clearTimeout(typedDescriptionTimerRef.current);
                      }
                      typedDescriptionTimerRef.current = setTimeout(
                        () => setTypedDescription(target.value),
                        500,
                      );
                      // Validation runs at submit time only. While an error is
                      // showing, re-evaluate it live against the typed value so
                      // it clears as soon as the text is fixed — without writing
                      // the value into the form store (which is what made typing
                      // laggy). Mirrors the onSubmit validator's rules.
                      if (field.state.meta.errors.length > 0) {
                        const nextError = !target.value.trim()
                          ? 'Description is required'
                          : target.value.length < 5
                            ? 'Description must be at least 5 characters'
                            : undefined;
                        field.setErrorMap({ onSubmit: nextError });
                      }
                    }}
                    className={cn(
                      'rounded-[10px] border px-0 py-1 focus-visible:ring-0 min-h-[150px] transition-colors duration-150',
                      'max-h-[280px] text-[14px] leading-[22.4px]! font-normal text-foreground',
                      field.state.meta.errors.length > 0
                        ? 'border-destructive! bg-destructive/5 px-2'
                        : 'border-transparent!',
                      'resize-none overflow-y-auto',
                      'placeholder:text-muted-foreground/50 text-foreground',
                    )}
                  />
                  <FieldError error={field.state.meta.errors[0]} />
                </div>
              )}
            </form.Field>

            {subTickets.length > 0 && (
              <div className='mt-2 rounded-md border border-border bg-muted p-3'>
                <div className='mb-2 flex items-center gap-1.5 text-sm font-semibold text-foreground'>
                  <SubTicketCountIcon className='shrink-0 text-foreground' />
                  <span>{subTickets.length} Sub-tickets</span>
                </div>
                <div className='space-y-2'>
                  {subTickets.map((subTicket, index) => {
                    const isEditing = editingSubTicketIndex === index;
                    return (
                      <div
                        key={`subticket-${index}`}
                        className='rounded-lg border border-border bg-background p-[11px]'
                      >
                        {isEditing ? (
                          <div className='flex flex-col gap-2'>
                            <div className='flex items-center justify-between gap-2'>
                              <div className='flex min-w-0 items-center gap-2'>
                                <span className='font-mono text-[12px] font-medium leading-[1.1] text-muted-foreground'>
                                  {index + 1}
                                </span>
                                <Input
                                  value={editingSubTicketTitle}
                                  onChange={e => setEditingSubTicketTitle(e.target.value)}
                                  placeholder={`Sub-${noun.singular} title`}
                                  className='h-auto border-none p-0 text-[14px] font-medium leading-[18px] text-foreground focus-visible:ring-0'
                                />
                              </div>
                              <button
                                type='button'
                                onClick={saveEditedSubTicket}
                                className='text-[14px] leading-[18px] text-muted-foreground hover:text-muted-foreground'
                                data-track-category='Tickets'
                                data-track-name='SaveEditedSubTicket'
                                data-track-metadata={JSON.stringify({
                                  subTicketId: subTicket.title,
                                })}
                              >
                                Done
                              </button>
                            </div>
                            <Textarea
                              value={editingSubTicketDescription}
                              onChange={e => setEditingSubTicketDescription(e.target.value)}
                              placeholder={`Sub-${noun.singular} description (optional)`}
                              rows={2}
                              className='min-h-0 resize-none border-none p-0 text-[14px] leading-[18px] text-muted-foreground focus-visible:ring-0'
                            />
                          </div>
                        ) : (
                          <div className='flex items-start justify-between gap-3'>
                            <div className='min-w-0 flex-1'>
                              <div className='flex min-w-0 items-center gap-2'>
                                <span className='font-mono text-[12px] font-medium leading-[1.1] text-muted-foreground'>
                                  {index + 1}
                                </span>
                                <div className='truncate text-[14px] font-medium leading-[18px] text-foreground'>
                                  <TextWithPiiChips text={subTicket.title} />
                                </div>
                              </div>
                              {subTicket.description && (
                                <div className='mt-1 text-[14px] leading-[18px] text-muted-foreground'>
                                  {subTicket.description}
                                </div>
                              )}
                            </div>
                            <div className='flex shrink-0 items-center gap-4'>
                              <button
                                type='button'
                                onClick={() => beginEditSubTicket(index)}
                                className='text-[14px] leading-[18px] text-muted-foreground hover:text-muted-foreground'
                                data-track-category='Tickets'
                                data-track-name='EditSubTicket'
                                data-track-metadata={JSON.stringify({
                                  subTicketId: subTicket.title,
                                })}
                              >
                                Edit
                              </button>
                              <button
                                type='button'
                                onClick={() => deleteSubTicket(index)}
                                aria-label={`Delete subticket ${index + 1}`}
                                className='text-muted-foreground hover:text-muted-foreground'
                                data-track-category='Tickets'
                                data-track-name='DeleteSubTicket'
                                data-track-metadata={JSON.stringify({
                                  subTicketId: subTicket.title,
                                })}
                              >
                                <Trash2 className='size-[14px]' />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Channel and Board Selection */}
            <div
              ref={contextRowRef}
              data-ticket-context-row
              className={cn(
                'mt-auto flex shrink-0 items-center gap-2.5 pb-2 pt-3',
                subTickets.length > 0 && 'pt-4',
              )}
            >
              {/* Optional channel selection for subtickets, AI, and context-free entry points. */}
              {canSelectChannel && (
                <form.Field
                  name='channelId'
                  validators={{
                    onChange: ({ value }) => {
                      if (!value?.trim())
                        return releaseOnly ? 'Release channel is required' : 'Channel is required';
                      return undefined;
                    },
                  }}
                >
                  {field => (
                    <EntitySelector
                      options={releaseOnly ? releaseChannelOptions : channelOptions}
                      selectedValue={field.state.value || ''}
                      onSelect={(value: string | null) => {
                        field.handleChange(value as CreateTicketFormData['channelId']);
                        if (allowChannelSelection) form.setFieldValue('boardId', '');
                      }}
                      allowDeselect={false}
                      searchPlaceholder='Search channels'
                      placeholder={releaseOnly ? 'Select release channel' : 'Select a channel'}
                      inputIcon={<Hash className='size-3.5' strokeWidth={2.33} />}
                      inputClassName='h-8! rounded-lg'
                    />
                  )}
                </form.Field>
              )}

              {/* Board Selection */}
              <form.Field
                name='boardId'
                validators={{
                  onChange: ({ value }) => {
                    if (ticketKind === 'release') return undefined;
                    if (!value?.trim()) return 'Board is required';
                    return undefined;
                  },
                }}
              >
                {field => {
                  if (ticketKind === 'release') return null;
                  // A channel with no linked boards would otherwise render an empty
                  // picker and only explain itself via "Board is required" on submit.
                  // Guarded on a channel actually being chosen — in the pick-a-channel
                  // variant there is none yet, and the boards are empty for that reason.
                  if (hasNoBoards) {
                    return showContextError ? (
                      <FieldError error={NO_BOARDS_MESSAGE} className='mt-0' />
                    ) : (
                      <p className='text-xs text-muted-foreground'>{NO_BOARDS_MESSAGE}</p>
                    );
                  }
                  return (
                    <EntitySelector
                      options={boardOptions}
                      selectedValue={field.state.value || ''}
                      onSelect={(value: string | null) => {
                        boardTouchedRef.current = true;
                        field.handleChange(value as CreateTicketFormData['boardId']);
                        setBoardSelectorOpen(false);
                      }}
                      showSearch={!!effectiveChannelId}
                      isLoading={!boardsSynced && boardOptions.length === 0}
                      emptyMessage={
                        effectiveChannelId
                          ? undefined
                          : 'No channel selected. Select a channel first.'
                      }
                      searchPlaceholder='Search boards'
                      placeholder='Select a board'
                      inputIcon={<SquareKanban className='size-3.5' strokeWidth={2.33} />}
                      inputClassName='h-8! rounded-lg'
                      showIndicator={true}
                      testId='ticket-board-selector'
                      isOpen={boardSelectorOpen}
                      onOpenChange={setBoardSelectorOpen}
                    />
                  );
                }}
              </form.Field>
            </div>
            <FieldError
              error={showContextError && boardsSynced && !hasNoBoards ? contextError : undefined}
              className='mb-2 mt-0'
            />

            {isReleaseLine && (
              <ReleaseRepositoriesSection
                repos={releaseRepoRows}
                version={getSingleStringValue(formValues?.dynamicFields?.['releaseVersion'] ?? '')}
                versionError={dynamicFieldErrors['releaseVersion']}
                onToggle={toggleRepoBoard}
                onMakePrimary={makePrimaryRepo}
                onClear={clearRepos}
                onRangeChange={(id: string, key: ReleaseRangeKey, value: string) =>
                  setRepoRangeField(id, key, value)
                }
                onVersionChange={value => handleDynamicFieldChange('releaseVersion', value)}
              />
            )}
          </div>

          {visibleDynamicFields.length > 0 && (
            <div className='-mr-5 -mt-1.5 flex min-h-0 w-[348px] shrink-0 flex-col border-l border-border bg-muted'>
              <BoardFieldsPanel
                fields={visibleDynamicFields}
                values={formValues?.dynamicFields ?? {}}
                errors={dynamicFieldErrors}
                onFieldChange={handleDynamicFieldChange}
                registerFieldRef={registerDynamicFieldRef}
                scrollRef={boardFieldsScrollRef}
                {...(projectId !== undefined && { projectId })}
                allUsers={stableAllUsers}
                userMap={userMap}
                searchQueries={dynamicFieldSearchQueries}
                onSearchQueryChange={handleDynamicSearchChange}
                openStates={dynamicFieldOpenStates}
                onOpenStateChange={handleDynamicOpenChange}
              />
            </div>
          )}
        </div>

        {allAttachments.length > 0 && (
          <div
            className={cn(
              allAttachments.length === 1
                ? 'flex flex-col'
                : allAttachments.length === 2
                  ? 'flex flex-row'
                  : 'grid grid-cols-2',
              'gap-2 py-3',
            )}
          >
            {allAttachments.map(attachment => {
              if (attachment.isFromChat) {
                if (!attachment.id) return null;
                const attachmentId = attachment.id;
                return (
                  <AttachmentPreview
                    key={`chat-${attachmentId}`}
                    file={{
                      id: attachmentId,
                      originalName: attachment.originalFilename || 'Unknown',
                      fileName: attachment.originalFilename || 'Unknown',
                      fileSize: attachment.size || 0,
                      mimeType: attachment.mimetype || 'application/octet-stream',
                      fileUrl: attachment.url || '',
                      thumbnailUrl: attachment.thumbnailUrl ?? '',
                    }}
                    onRemove={() => {
                      // Exclude this chat attachment from the ticket
                      setExcludedChatAttachmentIds(prev => new Set([...prev, attachmentId]));
                    }}
                    onPreview={() => undefined}
                    isUploading={form.state.isSubmitting}
                    variant='detailed'
                  />
                );
              }

              // Handle new uploaded files (removable)
              if (attachment.file) {
                const isFileObject = attachment.file instanceof File;
                let fileKey: string;
                if (isFileObject) {
                  const fileObj = attachment.file as File;
                  fileKey =
                    attachment.id || `file-${fileObj.name}-${fileObj.size}-${fileObj.lastModified}`;
                } else {
                  const uploadedFile = attachment.file as UploadedFile;
                  fileKey =
                    attachment.id ||
                    `file-${uploadedFile.originalName}-${uploadedFile.fileSize}-${Date.now()}`;
                }
                const fileId = attachment.id || '';
                return (
                  <AttachmentPreview
                    key={fileKey}
                    file={attachment.file}
                    onRemove={() => {
                      if (fileId) {
                        void removeFile(fileId, {} as File);
                      }
                    }}
                    onPreview={() => {
                      if (isFileObject) {
                        handlePreviewFile(attachment.file as File);
                      }
                    }}
                    isUploading={form.state.isSubmitting}
                    variant='detailed'
                  />
                );
              }

              return null;
            })}
          </div>
        )}

        <div className='-mx-5 mt-auto flex shrink-0 items-center gap-3 border-t border-border/60 px-5 pb-4 pt-3.5'>
          <div
            data-ticket-chip-row
            className='no-scrollbar flex min-w-0 flex-1 items-center gap-[9px] overflow-x-auto *:shrink-0 [&>*:first-child]:min-w-0 [&>*:first-child]:max-w-[220px] **:whitespace-nowrap'
          >
            {/* Assignee Selection */}
            {!releaseOnly && (
              <form.Field name='assignee'>
                {field => (
                  <EntitySelector
                    options={assigneeOptions}
                    selectedValue={
                      field.state.value
                        ? field.state.value.type === 'assigneeTo'
                          ? `user:${field.state.value.value}`
                          : `${field.state.value.type}:${field.state.value.value}`
                        : null
                    }
                    onSelect={(value: string | null) => {
                      const applyAssignee = (val: string | null): void => {
                        field.handleChange(parseAssignee(val));
                        if (val) {
                          const picked = assigneeOptions.find(o => o.value === val);
                          setSelectedAssigneeOption(
                            picked
                              ? { value: picked.value, label: picked.label, icon: picked.icon }
                              : null,
                          );
                        } else {
                          setSelectedAssigneeOption(null);
                        }
                      };
                      // Gate individual users by channel membership; groups pass through.
                      if (value && value.startsWith('user:')) {
                        const uid = value.slice('user:'.length);
                        const name =
                          assigneeOptions.find(o => o.value === value)?.label ?? 'This user';
                        gatedAssignUser({
                          userId: uid,
                          userName: name,
                          assign: () => applyAssignee(value),
                        });
                      } else {
                        applyAssignee(value);
                      }
                    }}
                    onSearchChange={setAssigneeSearchValue}
                    searchPlaceholder={
                      showUserGroupsOnly
                        ? `User Groups${mandatoryUserGroupsOnly ? ' *' : ''}`
                        : `Select assignee${mandatoryAssignee ? ' *' : ''}`
                    }
                    placeholder={
                      showUserGroupsOnly
                        ? `User Groups${mandatoryUserGroupsOnly ? ' *' : ''}`
                        : `Assignee${mandatoryAssignee ? ' *' : ''}`
                    }
                    inputIcon={
                      showUserGroupsOnly ? (
                        <Users className='size-3.5' strokeWidth={2.33} />
                      ) : (
                        <User className='size-3.5' strokeWidth={2.33} />
                      )
                    }
                    inputClassName='rounded-md h-7'
                    disableClientFiltering={true}
                    showIndicator={false}
                    testId='ticket-assignee-selector'
                  />
                )}
              </form.Field>
            )}

            {/* Status Selection (Todo) - conditionally rendered */}
            {showTodo && (
              <form.Field name='status'>
                {field => (
                  <EntitySelector
                    showSearch={false}
                    options={statusOptions}
                    selectedValue={field.state.value}
                    onSelect={(value: string | null) =>
                      field.handleChange(value as CreateTicketFormData['status'])
                    }
                    searchPlaceholder={`Status${mandatoryTodo ? ' *' : ''}`}
                    placeholder={`Status${mandatoryTodo ? ' *' : ''}`}
                    inputIcon={<Ellipsis className='size-3.5' strokeWidth={2.33} />}
                    inputClassName='rounded-md h-7'
                    showClearButton={true}
                    showIndicator={false}
                    testId='ticket-status-selector'
                  />
                )}
              </form.Field>
            )}

            {/* Due Date - conditionally rendered */}
            {showDueDate && !releaseOnly && (
              <form.Field name='eta'>
                {field => {
                  const yesterday = new Date(new Date().setDate(new Date().getDate() - 1));
                  return (
                    <DatePicker
                      selectedDate={field.state.value}
                      onSelect={date => field.handleChange(date)}
                      placeholder={`Due Date${mandatoryDueDate ? ' *' : ''}`}
                      minDate={yesterday}
                      showClearButton
                    />
                  );
                }}
              </form.Field>
            )}

            {/* Priority Selection */}
            {!releaseOnly && (
              <form.Field name='priority'>
                {field => {
                  return (
                    <EntitySelector
                      showSearch={false}
                      options={getPriorityOptions()}
                      selectedValue={field.state.value}
                      onSelect={(value: string | null) =>
                        field.handleChange(value as CreateTicketFormData['priority'])
                      }
                      searchPlaceholder='Priority'
                      placeholder='Priority'
                      inputIcon={<Ellipsis className='size-3.5' strokeWidth={2.33} />}
                      inputClassName='rounded-md h-7'
                      showClearButton={true}
                      showIndicator={false}
                      testId='ticket-priority-selector'
                    />
                  );
                }}
              </form.Field>
            )}

            {/* Tags Selection - conditionally rendered */}
            {showLabels && !releaseOnly && (
              <form.Field name='tags'>
                {field => (
                  <EntityMultiSelector
                    options={tagOptions}
                    selectedValues={field.state.value}
                    onMultiSelect={(tags: string[]) => field.handleChange(tags)}
                    allowCreate={true}
                    onCreateOption={(value: string) => {
                      setNewTags(prev => [...prev, value]);
                      field.handleChange([...field.state.value, value]);
                    }}
                    onSearchChange={setTagSearch}
                    onOpenChange={open => {
                      if (open && !tagsQueried) setTagsQueried(true);
                      if (!open) setTagSearch('');
                    }}
                    placeholder={`Label${mandatoryLabels ? ' *' : ''}`}
                    searchPlaceholder='Search labels'
                    showSearch={true}
                    collapseSelectedAfter={0}
                    previewIcons={3}
                    collapsedLabel='label'
                    inputIcon={<Tag strokeWidth={2.33} className='size-3.5' />}
                  />
                )}
              </form.Field>
            )}

            {/* Ticket Type Selection - conditionally rendered */}
            {showTicketType && !releaseOnly && (
              <form.Field name='ticketType'>
                {field => {
                  const typeOptions = isFlowRootTicket
                    ? [
                        {
                          label: BaseTicketType.Epic,
                          value: BaseTicketType.Epic,
                          icon: <Ticket className='size-3.5' strokeWidth={2.33} />,
                        },
                      ]
                    : (ticketTypeOptions?.map(type => ({
                        label: type.value,
                        value: type.value,
                        icon: <Ticket className='size-3.5' strokeWidth={2.33} />,
                      })) ?? []);

                  return (
                    <EntitySelector
                      showSearch={false}
                      options={typeOptions}
                      selectedValue={field.state.value || ''}
                      onSelect={(value: string | null) => {
                        ticketTypeTouchedRef.current = true;
                        field.handleChange(value as CreateTicketFormData['ticketType']);
                      }}
                      searchPlaceholder={`${noun.singularTitle} Type`}
                      placeholder={`${noun.singularTitle} Type${mandatoryTicketType ? ' *' : ''}`}
                      inputIcon={<Ticket className='size-3.5' strokeWidth={2.33} />}
                      inputClassName='rounded-md h-7'
                      showClearButton={!isFlowRootTicket}
                      showIndicator={false}
                    />
                  );
                }}
              </form.Field>
            )}
          </div>

          <div className='flex items-center gap-3'>
            {releaseHint && (
              <span className='text-[12.5px] text-muted-foreground'>{releaseHint}</span>
            )}
            <Button
              type='submit'
              loading={form.state.isSubmitting}
              disabled={form.state.isSubmitting}
              className='h-[38px] rounded-[9px] px-[18px] text-[13.5px] font-semibold'
              data-testid='ticket-submit-button'
              data-track-category='Tickets'
              data-track-name='SUBMIT_CREATE_TICKET_MODAL'
              data-track-metadata={JSON.stringify({
                boardId: selectedBoardId,
                channelId,
                hasAttachments: allAttachments.length > 0,
                isFromAI,
              })}
            >
              {form.state.isSubmitting
                ? 'Creating...'
                : ticketKind === 'release'
                  ? 'Create Release'
                  : `Create ${noun.singularTitle}`}
            </Button>
            {/* Hidden file input */}
            <input
              ref={fileInputRef}
              type='file'
              multiple
              onChange={handleFileInputChange}
              className='hidden'
              data-testid='ticket-attachment-input'
            />
          </div>
        </div>
      </form>

      {showDiscardConfirm && (
        <Dialog
          open={true}
          onOpenChange={open => {
            if (!open) setShowDiscardConfirm(false);
          }}
          title={`Discard this ${noun.singular}?`}
          description='The details you have filled in will be lost.'
          zIndexClassName='z-60'
          className='max-w-sm rounded-xl border border-border'
          testId='discard-ticket-confirm'
        >
          <div className='p-5'>
            <h2 className='text-[15px] font-semibold text-foreground mb-1.5'>
              Discard this {noun.singular}?
            </h2>
            <p className='text-[13px] leading-5 text-muted-foreground mb-5'>
              You have unsaved details. Closing now will lose everything you have filled in.
            </p>
            <div className='flex justify-end gap-2'>
              <Button
                type='button'
                variant='secondary'
                onClick={() => setShowDiscardConfirm(false)}
                data-track-category='Tickets'
                data-track-name='KeepEditingCreateTicket'
              >
                Keep editing
              </Button>
              <Button
                type='button'
                variant='destructive'
                onClick={handleConfirmDiscard}
                data-track-category='Tickets'
                data-track-name='DiscardCreateTicket'
              >
                Discard
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );

  if (standalone) {
    return (
      <div className='h-screen w-full overflow-y-auto bg-background'>
        <div className='mx-auto w-full max-w-(--breakpoint-md)'>{modalContent}</div>
      </div>
    );
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={open => {
        if (!open) requestClose();
      }}
      onInteractOutside={event => {
        if (event.detail.originalEvent.type === 'focusin') return;
        event.preventDefault();
        requestClose();
      }}
      onEscapeKeyDown={event => {
        event.preventDefault();
        requestClose();
      }}
      title={`Create ${noun.singularTitle}`}
      description={`Create and edit ${noun.singular} details before submitting.`}
      {...(!isMobile
        ? { focusRef: focusDescriptionOnOpen ? descriptionTextareaRef : titleInputRef }
        : {})}
      data-testid='create-ticket-modal'
      className={cn(
        'flex max-h-[85vh] w-full flex-col overflow-hidden rounded-2xl border border-border p-0',
        visibleDynamicFields.length > 0 ? 'max-w-[1060px]' : 'max-w-[880px]',
        'top-1/3 -translate-y-1/3!',
      )}
    >
      {modalContent}
    </Dialog>
  );
};
