import {
  BoardType,
  deriveEtaManagementView,
  LookupType,
  parseBoardEtaManagement,
  parseTicketEtaManagement,
  parseTicketMd,
} from '@xyne/shared';
import { format } from 'date-fns';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { parseAssigneeRef } from '@/src/features/channel-tickets/utils/parse-assignee-ref';
import { channelScopeParams } from '@/src/features/xyne-ai/model/askAIParams';
import { useBoards } from '@/src/hooks/useBoards';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useChannelById, useChannelDisplayName } from '@/src/hooks/useChannels';
import { useSelf, useUser } from '@/src/hooks/useUsers';
import { useUserGroups } from '@/src/hooks/useUserGroups';
import { useZero } from '@/src/hooks/useZero';
import { getActiveWorkspaceId } from '@/src/utils/activeWorkspace';
import { normalizeWorkspaceIdForLink } from '@/src/utils/deepLinkWorkspace';
import { buildWebTicketLinkFromIds } from '@/src/utils/ticketDeepLink';
import { showMessageToast } from '@/src/utils/toast';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import {
  formatUserGroupDisplayName,
  parseTicketPriority,
  resolveAssigneePickerGroupId,
  resolveTicketUserGroupId,
} from './assignment-utils';
import {
  formatETADisplay,
  getTicketStatusDotClass,
  isStageDeadlineOverdue,
  isTicketDueDateOverdue,
  normalizeTimestamp,
} from './helpers';
import { stageMarks } from '@/src/ui/icons';
import {
  buildBoardOptions,
  buildLabelOptions,
  buildStageStatusOptions,
  buildTicketTypeOptions,
  buildUserGroupOptions,
} from './picker-options';
import { firstNonEmptyId, resolveEffectiveTicketId } from './resolve-ticket-ids';
import { runTicketMutation } from './run-ticket-mutation';
import { mapAppliedLabels } from './ticket-labels';
import type { TicketTab } from './ticket-tab-pager';
import { countThreadUnreadActivities } from './thread-unread';
import { useTicketDetailsEditors } from './use-ticket-details-editors';

/** The ticket route's params, as every ticket skin takes them. */
export type TicketDetailsScreenProps = {
  ticketId: string;
  selectedTab?: TicketTab;
  fallbackChannelId?: string;
  fallbackThreadId?: string;
  targetMessageId?: string;
  from?: string;
  source?: string;
  createdAt?: string;
  openStartedAtMs?: number;
  chatOpenAttemptId?: string;
};

/**
 * Owns the ticket screen's data, editors and handlers, shared by every ticket
 * UI (the classic screen and the `ui.conversation` page).
 */
export function useTicketDetailsController({
  ticketId,
  selectedTab = 'overview',
  fallbackChannelId,
  fallbackThreadId,
}: {
  ticketId: string;
  selectedTab?: TicketTab | undefined;
  fallbackChannelId?: string | undefined;
  fallbackThreadId?: string | undefined;
}) {
  const router = useRouter();
  const zero = useZero();
  const [activeTab, setActiveTab] = useState<TicketTab>(selectedTab);

  const [fallbackConversation] = useCachedQuery(
    queries.getConversationById({ conversationId: fallbackThreadId ?? '' }),
    { enabled: !!fallbackThreadId },
  );
  const fallbackTicketMd = useMemo(
    () => parseTicketMd(fallbackConversation?.ticket_md ?? null),
    [fallbackConversation?.ticket_md],
  );
  const fallbackTicket = fallbackConversation?.ticket;

  const effectiveTicketId = resolveEffectiveTicketId({
    ticketId,
    fallbackTicketId: fallbackTicket?.id,
    fallbackConversationTicketId: fallbackConversation?.ticketId,
    fallbackTicketMdId: fallbackTicketMd?.id,
  });

  // Label add/remove only mutates related `tagMappings` and does not bump
  // ticket.updatedAt — do not gate this query on updatedAtEnabled.
  const [ticket] = useCachedQuery(queries.ticketDetailsByIdV2({ ticketId: effectiveTicketId }), {
    enabled: !!effectiveTicketId,
  });
  useCachedQuery(queries.attachmentsByTicket({ ticketId: effectiveTicketId }), {
    enabled: !!effectiveTicketId,
  });
  const [unreadActivities] = useCachedQuery(queries.userUnreadActivities());

  const self = useSelf();
  const reporter = useUser(
    ticket?.createdBy ?? fallbackTicket?.createdBy ?? fallbackTicketMd?.createdBy ?? '',
  );

  const rawAssignedTo = ticket
    ? (ticket.assignedTo ?? null)
    : (fallbackTicket?.assignedTo ?? fallbackTicketMd?.assignedTo ?? null);
  const assigneeRef = parseAssigneeRef(rawAssignedTo);
  const assigneeUserId = assigneeRef?.kind === 'user' ? assigneeRef.id : null;
  const assigneeGroupId = assigneeRef?.kind === 'group' ? assigneeRef.id : null;
  const assignee = useUser(assigneeUserId ?? '');
  const userGroups = useUserGroups();
  const assigneeGroupName = useMemo(() => {
    if (!assigneeGroupId) return null;
    return userGroups.find(group => group.id === assigneeGroupId)?.name ?? null;
  }, [assigneeGroupId, userGroups]);
  const assigneeDisplayName =
    assigneeRef?.kind === 'user'
      ? (assignee?.name ?? 'Unknown')
      : assigneeRef?.kind === 'group'
        ? (assigneeGroupName ?? 'Group')
        : 'Unassigned';

  // Authoritative ticket field once hydrated (do not fall through to assignee group).
  const ticketUserGroupId = resolveTicketUserGroupId(
    Boolean(ticket),
    (ticket as { userGroupId?: string | null } | undefined)?.userGroupId,
    (fallbackTicket as { userGroupId?: string | null } | undefined)?.userGroupId,
  );
  // Assignee picker scopes candidates to ticket group, else assignee-as-group.
  const assigneePickerGroupId = resolveAssigneePickerGroupId(ticketUserGroupId, assigneeGroupId);
  const ticketUserGroupName = useMemo(() => {
    if (!ticketUserGroupId) return null;
    return userGroups.find(group => group.id === ticketUserGroupId)?.name ?? null;
  }, [ticketUserGroupId, userGroups]);
  const userGroupDisplayName = formatUserGroupDisplayName(ticketUserGroupName, ticketUserGroupId);
  const userGroupOptions = useMemo(() => buildUserGroupOptions(userGroups), [userGroups]);
  const rawProjectName =
    (ticket as { project?: { name?: string } })?.project?.name ??
    (fallbackTicket as { project?: { name?: string } } | undefined)?.project?.name ??
    null;
  const projectName = rawProjectName ?? '—';
  const projectId =
    ticket?.projectId ??
    (fallbackTicket as { projectId?: string | null } | undefined)?.projectId ??
    '';
  const selectedBoardId =
    ticket?.boardId ?? (fallbackTicket as { boardId?: string | null } | undefined)?.boardId ?? null;

  const [boardDetail] = useCachedQuery(
    queries.boardFullDetailById({ boardId: selectedBoardId ?? '' }),
    { enabled: !!selectedBoardId },
  );
  const { boards, isLoading: isBoardsLoading } = useBoards(projectId || undefined);
  const [boardStages] = useCachedQuery(queries.stagesByBoard({ boardId: selectedBoardId ?? '' }), {
    enabled: !!selectedBoardId,
  });

  const statusOptions = useMemo(() => buildStageStatusOptions(boardStages), [boardStages]);
  const statusMarks = useMemo(() => stageMarks(boardStages), [boardStages]);

  const selectedStageName =
    ticket?.stageName ?? fallbackTicket?.stageName ?? fallbackTicketMd?.stageName ?? null;
  const selectedTicketType =
    ticket?.ticketType ??
    (fallbackTicket as { ticketType?: string | null } | undefined)?.ticketType ??
    (fallbackTicketMd as { ticketType?: string | null } | null)?.ticketType ??
    null;
  const selectedPriority = parseTicketPriority(
    ticket?.priority ?? fallbackTicket?.priority ?? fallbackTicketMd?.priority ?? null,
  );
  const appliedLabels = useMemo(() => mapAppliedLabels(ticket?.tagMappings), [ticket?.tagMappings]);
  const labels = appliedLabels.map(label => label.name);
  const selectedLabelValues = useMemo(
    () => appliedLabels.map(label => label.name),
    [appliedLabels],
  );

  const currentStageInfo = useMemo(
    () => (boardStages ?? []).find(stage => stage.name === selectedStageName) ?? null,
    [boardStages, selectedStageName],
  );
  const currentStageEntry = useMemo(
    () => ticket?.stageEtaEntries?.find(entry => entry.stageLeftAt === null) ?? null,
    [ticket?.stageEtaEntries],
  );
  const statusDeadlineMs = normalizeTimestamp(currentStageEntry?.stageEta);

  const editors = useTicketDetailsEditors({
    ticket: ticket
      ? {
          id: ticket.id,
          eta: ticket.eta,
          metadata: ticket.metadata,
          stageEtaEntries: ticket.stageEtaEntries,
        }
      : null,
    rawAssignedTo,
    assigneeUserId,
    assigneeGroupId,
    ticketUserGroupId,
    selectedPriority,
    selectedBoardId,
    selectedStageName,
    selectedTicketType,
    projectId,
    isBoardsLoading,
    boardStages,
    appliedLabels,
    currentStageInfo,
    currentStageEntry,
    statusDeadlineMs,
  });

  const [ticketTypeLookups] = useCachedQuery(
    queries.lookupValuesByType({ type: LookupType.TICKET_TYPE }),
    { enabled: editors.isTypePickerOpen },
  );
  const typeOptions = useMemo(
    () => buildTicketTypeOptions(ticketTypeLookups, selectedTicketType),
    [selectedTicketType, ticketTypeLookups],
  );
  const boardOptions = useMemo(() => buildBoardOptions(boards), [boards]);

  const [projectTags] = useCachedQuery(
    queries.projectTagsByProjectId({ projectId: projectId || '' }),
    { enabled: editors.isLabelsPickerOpen && !!projectId },
  );
  const labelOptions = useMemo(() => buildLabelOptions(projectTags, labels), [labels, projectTags]);

  const channelId = firstNonEmptyId(
    ticket?.channelId,
    fallbackTicket?.channelId,
    fallbackTicketMd?.channelId,
    fallbackConversation?.channelId,
    fallbackChannelId,
  );
  const channel = useChannelById(channelId);
  const channelDisplayName = useChannelDisplayName(channel, self?.id ?? '');
  const channelName = channel ? channelDisplayName : '—';
  const conversationId = firstNonEmptyId(
    ticket?.conversationId,
    fallbackTicket?.conversationId,
    fallbackTicketMd?.conversationId,
    fallbackConversation?.conversationId,
    fallbackThreadId,
  );

  useEffect(() => {
    setActiveTab(selectedTab);
  }, [selectedTab, ticketId]);

  const statusLabel =
    ticket?.stageName ||
    fallbackTicket?.stageName ||
    fallbackTicketMd?.stageName ||
    ticket?.statusV2 ||
    fallbackTicket?.statusV2 ||
    fallbackTicketMd?.statusV2 ||
    'In Progress';
  const priorityLabel =
    ticket?.priority || fallbackTicket?.priority || fallbackTicketMd?.priority || 'High';
  const etaMs = normalizeTimestamp(ticket?.eta ?? fallbackTicket?.eta ?? fallbackTicketMd?.eta);
  const dueDateShort = etaMs ? format(new Date(etaMs), 'MMM d') : '—';
  const dueDateLabel = etaMs ? formatETADisplay(etaMs) : 'Set Due Date';
  const ticketStatusV2 =
    ticket?.statusV2 ?? fallbackTicket?.statusV2 ?? fallbackTicketMd?.statusV2 ?? '';
  const isDueDateOverdue = isTicketDueDateOverdue(etaMs, ticketStatusV2);
  const etaManagementView = useMemo(() => {
    if (!ticket) return null;
    return deriveEtaManagementView({
      ticketEtaManagement: parseTicketEtaManagement(ticket.metadata),
      boardEtaManagement: parseBoardEtaManagement(
        boardDetail?.metadata ?? null,
        boardDetail?.boardType ?? BoardType.DEFAULT,
      ),
      ticketEta: etaMs,
      ticketStatus: ticketStatusV2,
      now: Date.now(),
    });
  }, [boardDetail?.boardType, boardDetail?.metadata, etaMs, ticket, ticketStatusV2]);

  const dueDateMin = useMemo(() => new Date(), [editors.isDueDatePickerOpen]);
  const showStatusDeadline = !!currentStageInfo?.eta;
  const statusDeadlineLabel = statusDeadlineMs
    ? formatETADisplay(statusDeadlineMs)
    : 'Set Stage Deadline';
  const isStatusDeadlineOverdue = isStageDeadlineOverdue(statusDeadlineMs, ticketStatusV2);
  const statusDeadlineMin = useMemo(() => new Date(), [editors.isStatusDeadlinePickerOpen]);

  const createdAtMs = normalizeTimestamp(
    ticket?.createdAt ??
      fallbackTicket?.createdAt ??
      (fallbackTicketMd as { createdAt?: number | null } | null)?.createdAt,
  );
  const createdAtLabel = createdAtMs ? format(new Date(createdAtMs), 'MMM d, yyyy') : '—';
  const fallbackDescription = fallbackTicket?.description ?? fallbackTicketMd?.description ?? null;
  const title =
    ticket?.title ?? fallbackTicket?.title ?? fallbackTicketMd?.title ?? 'Untitled ticket';
  /** The ticket's own description, else the conversation's copy; null when neither has text. */
  const descriptionText = ticket?.description?.trim()
    ? ticket.description
    : fallbackDescription?.trim()
      ? fallbackDescription
      : null;
  const description = descriptionText ?? 'No description';
  /** The board's own name, without the classic row's fall back to the project. */
  const boardOnlyName =
    boardDetail?.name?.trim() ||
    boards.find(board => board.id === selectedBoardId)?.name?.trim() ||
    (ticket as { board?: { name?: string }; boardName?: string })?.board?.name ||
    (ticket as { board?: { name?: string }; boardName?: string })?.boardName ||
    null;
  const boardName = boardOnlyName || projectName;
  const ticketShortId =
    ticket?.xyneId ??
    fallbackTicket?.xyneId ??
    fallbackTicketMd?.xyneId ??
    effectiveTicketId?.slice(0, 8) ??
    '—';
  const statusDotClass = getTicketStatusDotClass(statusLabel, ticket?.statusV2);
  const workspaceId =
    (ticket as { workspaceId?: string | null } | undefined)?.workspaceId ?? getActiveWorkspaceId();
  const isArchived = Boolean((ticket as { isArchived?: boolean | null } | undefined)?.isArchived);

  const handleSaveTitle = (nextTitle: string): void => {
    if (!ticket?.id) return;
    const trimmed = nextTitle.trim();
    if (!trimmed || trimmed === title) return;
    void runTicketMutation(
      zero.mutate(
        mutators.ticket.update({
          id: ticket.id,
          title: trimmed,
          updatedAt: Date.now(),
        }),
      ),
      'Failed to update title',
    );
  };

  const handleSaveDescription = (nextDescription: string): void => {
    if (!ticket?.id) return;
    const trimmed = nextDescription.trim();
    if (!trimmed || trimmed === description) return;
    void runTicketMutation(
      zero.mutate(
        mutators.ticket.update({
          id: ticket.id,
          description: trimmed,
          updatedAt: Date.now(),
        }),
      ),
      'Failed to update description',
    );
  };

  const handleParentTicketPress = useCallback((): void => {
    setActiveTab('overview');
  }, []);

  const ticketShareLink = useMemo(() => {
    const linkWorkspaceId = normalizeWorkspaceIdForLink(getActiveWorkspaceId());
    return buildWebTicketLinkFromIds({
      channelId,
      conversationId,
      ticketId: effectiveTicketId,
      selectedTab: activeTab,
      ...(linkWorkspaceId ? { workspaceId: linkWorkspaceId } : {}),
    });
  }, [activeTab, channelId, conversationId, effectiveTicketId]);

  // Same scope as the dashboard's ticket Ask AI: the ticket's channel and conversation.
  const handleAskAI = useCallback((): void => {
    if (!conversationId) return;
    router.push({
      pathname: '/xyne-ai',
      params: { ...channelScopeParams(channel), conversationId, previewText: title },
    });
  }, [channel, conversationId, router, title]);

  const handleCopyTicketLink = useCallback((): void => {
    if (!ticketShareLink) {
      showMessageToast('This ticket does not have a link yet.', 'warning');
      return;
    }
    void Clipboard.setStringAsync(ticketShareLink)
      .then(() => showMessageToast('Link copied', 'success'))
      .catch(() => showMessageToast('Unable to copy link', 'error'));
  }, [ticketShareLink]);

  const threadUnreadCount = useMemo(
    () =>
      countThreadUnreadActivities(unreadActivities, {
        ticketId: effectiveTicketId,
        conversationId,
      }),
    [unreadActivities, effectiveTicketId, conversationId],
  );

  const handleBack = (): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  return {
    /** The ticket's own row; undefined until it has loaded. */
    ticket,
    effectiveTicketId,
    activeTab,
    setActiveTab,
    editors,
    // Who
    assigneeRef,
    assigneeUserId,
    assigneeDisplayName,
    assigneePickerGroupId,
    reporter,
    ticketUserGroupId,
    userGroupDisplayName,
    userGroupOptions,
    // Where
    rawProjectName,
    projectId,
    selectedBoardId,
    boardName,
    boardOnlyName,
    boardOptions,
    isBoardsLoading,
    channelId,
    channel,
    channelDisplayName,
    channelName,
    conversationId,
    parentTicketMd: fallbackConversation?.ticket_md ?? null,
    workspaceId,
    isArchived,
    // What
    title,
    description,
    descriptionText,
    ticketShortId,
    statusLabel,
    statusDotClass,
    ticketStatusV2,
    statusOptions,
    /** Each stage's status and place on the board, for its progress mark. */
    statusMarks,
    selectedStageName,
    priorityLabel,
    selectedPriority,
    selectedTicketType,
    typeOptions,
    labels,
    labelOptions,
    selectedLabelValues,
    createdAtMs,
    createdAtLabel,
    // When
    etaMs,
    dueDateShort,
    dueDateLabel,
    dueDateMin,
    isDueDateOverdue,
    etaManagementView,
    showStatusDeadline,
    statusDeadlineMs,
    statusDeadlineLabel,
    statusDeadlineMin,
    isStatusDeadlineOverdue,
    // Handlers
    handleSaveTitle,
    handleSaveDescription,
    handleParentTicketPress,
    ticketShareLink,
    handleAskAI,
    handleCopyTicketLink,
    threadUnreadCount,
    handleBack,
  };
}

export type TicketDetailsController = ReturnType<typeof useTicketDetailsController>;
