import { Copy } from 'lucide-react-native';
import { useMemo, useRef, type ReactElement } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from '@/src/components/ui/safe-area-view';
import { useCSSVariable } from 'uniwind';

import { ChatThread } from '@/src/features/chat/v2/components/chat/chat-thread';
import { HeaderBackButton, HeaderIconButton } from '@/src/components/ui/header-icon-button';
import { XyneAIStarIcon } from '@/src/components/icons';
import { UnreadCountBadge } from '@/src/components/ui/unread-count-badge';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { buildOverviewMetaRows } from './ticket-details/overview-meta-rows';
import { isChatV3Enabled } from '@/src/features/chat/v3/flag';
import { TicketThreadPane } from '@/src/features/chat/v3/screens/TicketThreadPane';
import { TicketCustomFieldsSection } from '@/src/features/xyne-desks/detail/custom-fields';
import { OverviewTab } from './ticket-details/tabs/OverviewTab';
import { TicketDetailsPickers } from './ticket-details/ticket-details-pickers';
import { TicketTabPager } from './ticket-details/ticket-tab-pager';
import {
  useTicketDetailsController,
  type TicketDetailsScreenProps,
} from './ticket-details/use-ticket-details-controller';

export function TicketDetailsScreen({
  ticketId,
  selectedTab = 'overview',
  fallbackChannelId,
  fallbackThreadId,
  targetMessageId,
  from,
  source,
  createdAt,
  openStartedAtMs,
  chatOpenAttemptId,
}: TicketDetailsScreenProps): ReactElement {
  const useV3 = useRef(isChatV3Enabled()).current;
  const foregroundColor = useCSSVariable('--color-foreground') as string;
  const ticketMetaIconColor = useCSSVariable('--color-ticket-meta-right-text') as string;
  const destructiveColor = (useCSSVariable('--color-destructive') as string) || '#FF4F4F';
  const dueDateTextColor =
    (useCSSVariable('--color-ticket-overview-due-text') as string) || '#c2410c';
  const {
    ticket,
    effectiveTicketId,
    activeTab,
    setActiveTab,
    editors,
    assigneeRef,
    assigneeUserId,
    assigneeDisplayName,
    assigneePickerGroupId,
    reporter,
    ticketUserGroupId,
    userGroupDisplayName,
    userGroupOptions,
    projectId,
    selectedBoardId,
    boardName,
    boardOptions,
    isBoardsLoading,
    channelId,
    channelName,
    conversationId,
    parentTicketMd,
    workspaceId,
    isArchived,
    title,
    description,
    ticketShortId,
    statusLabel,
    ticketStatusV2,
    statusMarks,
    statusOptions,
    selectedStageName,
    priorityLabel,
    selectedPriority,
    selectedTicketType,
    typeOptions,
    labels,
    labelOptions,
    selectedLabelValues,
    createdAtLabel,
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
    handleSaveTitle,
    handleSaveDescription,
    handleParentTicketPress,
    ticketShareLink,
    handleAskAI,
    handleCopyTicketLink,
    threadUnreadCount,
    handleBack,
  } = useTicketDetailsController({ ticketId, selectedTab, fallbackChannelId, fallbackThreadId });

  const tabs = useMemo(
    () => [
      { id: 'overview' as const, label: 'Overview', count: null },
      { id: 'thread' as const, label: 'Thread', count: threadUnreadCount },
    ],
    [threadUnreadCount],
  );

  const metaRows = buildOverviewMetaRows({
    ticketMetaIconColor,
    destructiveColor,
    assigneeDisplayName,
    assigneeUserId,
    isAssigneeUpdating: editors.isAssigneeUpdating,
    userGroupDisplayName,
    ticketUserGroupId,
    isUserGroupUpdating: editors.isUserGroupUpdating,
    createdAtLabel,
    boardName,
    labels,
    statusLabel,
    createdByUserId: ticket?.createdBy,
    reporterName: reporter?.name ?? 'Unknown',
    priorityLabel,
    selectedTicketType,
    channelName,
    dueDateLabel,
    dueDateTextColor,
    isDueDateOverdue,
    etaManagementView,
    showStatusDeadline,
    statusDeadlineLabel,
    isStatusDeadlineOverdue,
    onOpenAssignee: editors.handleOpenAssigneePicker,
    onOpenUserGroup: editors.handleOpenUserGroupPicker,
    onOpenBoard: editors.handleOpenBoardPicker,
    onOpenLabels: editors.handleOpenLabelsPicker,
    onOpenStatus: editors.handleOpenStatusPicker,
    onOpenPriority: editors.handleOpenPriorityPicker,
    onOpenType: editors.handleOpenTypePicker,
    onOpenDueDate: editors.handleOpenDueDatePicker,
    onOpenStatusDeadline: editors.handleOpenStatusDeadlinePicker,
    onAcknowledgeEtaRisk: editors.handleAcknowledgeEtaRisk,
  });

  return (
    <View className='flex-1 bg-primary-bg'>
      <SafeAreaView style={{ flex: 1 }} edges={['top']}>
        <View className='flex-row items-center gap-2 px-3 h-14'>
          <HeaderBackButton liquidGlass iconColor={foregroundColor} onPress={handleBack} />
          <Text className='flex-1 text-foreground text-[17px] font-semibold'>Ticket Details</Text>
          <HeaderIconButton
            liquidGlass
            accessibilityLabel='Copy ticket link'
            disabled={!ticketShareLink}
            onPress={handleCopyTicketLink}
          >
            <Copy size={20} color={foregroundColor} />
          </HeaderIconButton>
          <HeaderIconButton
            liquidGlass
            accessibilityLabel='Ask AI'
            disabled={!conversationId}
            onPress={handleAskAI}
          >
            <XyneAIStarIcon />
          </HeaderIconButton>
        </View>

        <View className='border-b border-ticket-header-accessory'>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ height: 44, paddingHorizontal: 12 }}
          >
            {tabs.map(tab => (
              <Pressable
                key={tab.id}
                onPress={() => {
                  if (activeTab !== tab.id) void haptics.selection();
                  setActiveTab(tab.id);
                }}
                className={cn(
                  'items-center justify-center border-b-2 px-4',
                  activeTab === tab.id ? 'border-tab-active-text' : 'border-transparent',
                )}
              >
                <View className='flex-row items-center gap-1'>
                  <Text
                    className={cn(
                      'text-sm',
                      activeTab === tab.id
                        ? 'text-foreground font-semibold'
                        : 'text-secondary-foreground font-medium',
                    )}
                  >
                    {tab.label}
                  </Text>
                  {tab.count !== null && tab.count > 0 ? (
                    <UnreadCountBadge count={tab.count} size='sm' />
                  ) : null}
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </View>

        <TicketTabPager
          activeTab={activeTab}
          onTabChange={setActiveTab}
          overview={
            <OverviewTab
              boardName={boardName}
              ticketShortId={ticketShortId}
              title={title}
              statusV2={ticketStatusV2}
              statusProgress={statusMarks[selectedStageName ?? '']?.progress}
              statusLabel={statusLabel}
              assigneeName={assigneeDisplayName}
              assigneeId={assigneeUserId ?? ''}
              dueDateShort={dueDateShort}
              description={description}
              metaRows={metaRows}
              onSaveTitle={handleSaveTitle}
              onSaveDescription={handleSaveDescription}
              customFields={
                <TicketCustomFieldsSection
                  ticketId={effectiveTicketId}
                  boardId={selectedBoardId}
                  workspaceId={workspaceId}
                  isArchived={isArchived}
                />
              }
            />
          }
          thread={
            useV3 ? (
              <TicketThreadPane
                channelId={channelId}
                threadId={conversationId}
                ticketId={effectiveTicketId}
                parentTicketMd={parentTicketMd}
                parentTicketId={effectiveTicketId}
                onParentTicketPress={handleParentTicketPress}
                {...(targetMessageId ? { messageId: targetMessageId } : {})}
                {...(from ? { from } : {})}
                {...(source ? { source } : {})}
                {...(createdAt ? { createdAt } : {})}
              />
            ) : (
              <ChatThread
                channelId={channelId}
                threadId={conversationId}
                composerInsetMode='screen'
                parentTicketMd={parentTicketMd}
                parentTicketId={effectiveTicketId}
                onParentTicketPress={handleParentTicketPress}
                {...(targetMessageId ? { messageId: targetMessageId } : {})}
                {...(from ? { from } : {})}
                {...(openStartedAtMs !== undefined ? { openStartedAtMs } : {})}
                {...(chatOpenAttemptId ? { chatOpenAttemptId } : {})}
                hideHeader
              />
            )
          }
        />
      </SafeAreaView>

      <TicketDetailsPickers
        editors={editors}
        channelId={channelId}
        assigneePickerGroupId={assigneePickerGroupId}
        ticketUserGroupId={ticketUserGroupId}
        userGroupOptions={userGroupOptions}
        ticketMetaIconColor={ticketMetaIconColor}
        assigneeUserId={assigneeUserId}
        isUnassigned={assigneeRef === null}
        selectedPriority={selectedPriority}
        boardOptions={boardOptions}
        selectedBoardId={selectedBoardId}
        projectId={projectId}
        isBoardsLoading={isBoardsLoading}
        statusOptions={statusOptions}
        selectedStageName={selectedStageName}
        typeOptions={typeOptions}
        selectedTicketType={selectedTicketType}
        labelOptions={labelOptions}
        selectedLabelValues={selectedLabelValues}
        etaMs={etaMs}
        dueDateMin={dueDateMin}
        statusDeadlineMs={statusDeadlineMs}
        statusDeadlineMin={statusDeadlineMin}
        isStatusDeadlinePickerEnabled={showStatusDeadline}
      />
    </View>
  );
}
