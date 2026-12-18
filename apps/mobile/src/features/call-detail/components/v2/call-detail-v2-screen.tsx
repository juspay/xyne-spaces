import * as Clipboard from 'expo-clipboard';
import { Stack, useRouter } from 'expo-router';
import { EllipsisVertical, EyeOff, Share } from 'lucide-react-native';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';
import { ChannelScopeType, ChannelVisibility } from '@xyne/shared';

import { ShareRecordingSheet } from '@/src/components/recordings/ShareRecordingSheet';
import { AppBottomSheet } from '@/src/components/ui/app-bottom-sheet';
import { DASHBOARD_ORIGIN } from '@/src/config';
import { ICON_SIZE, cssVar, useIsDark } from '@/src/design-system';
import { ActionTile } from '@/src/features/calls/components/action-tile';
import { useChannelDisplayName } from '@/src/hooks/useChannels';
import { useIsInCall } from '@/src/hooks/useRoomMachine';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { DropdownMenu } from '@/src/ui/dropdown-menu';
import { CLOSE_DURATION } from '@/src/ui/dropdown-menu/motion';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';
import {
  ChevronLeftGlyph,
  FileTextGlyph,
  LinkGlyph,
  MessageGlyph,
  PhoneGlyph,
  type GlyphProps,
} from '@/src/ui/icons';
import { toast } from '@/src/ui/toast';
import { haptics } from '@/src/utils/haptics';

import { useCallDetailData } from '../../hooks/use-call-detail-data';
import { useCallLabels } from '../../hooks/use-call-labels';
import { useCallSharedWith } from '../../hooks/use-call-shared-with';
import { useCallSummaryGeneration } from '../../hooks/use-call-summary-generation';
import { useCallTimeline } from '../../hooks/use-call-timeline';
import { recordingIndexAt } from '../../model/recording-track';
import { callDetailService, type CallShareTarget } from '../../services/call-detail-service';
import {
  formatCallHeldOn,
  formatCallLength,
  parseTranscriptTimestamp,
  type MarkedItem,
  type RecordedSpan,
} from '../../utils/call-detail-format';
import type { CitationTarget } from '../canvas-document-view';
import { GoogleDocSheet } from '../google-doc-sheet';
import { RecordingPlayerSheet } from '../recording-player-sheet';
import { TemplatePickerSheet, useSummaryTemplateOptions } from '../template-picker-sheet';
import type { TranscriptTarget } from '../transcript-sheet';
import { DetailHero, type HeroFace } from './detail-hero';
import { LabelsTray } from './labels-tray';
import { NotesSection } from './notes-section';
import { PeopleLabelsCard } from './people-labels-card';
import { PeopleTray } from './people-tray';
import { RecordingCard } from './recording-card';
import { TranscriptTray } from './transcript-tray';

type Sheet = 'participants' | 'labels' | 'templates' | 'share' | 'google-doc' | 'transcript' | null;

/** How long a tray takes to animate out, before the next screen opens. */
const TRAY_CLOSE_MS = 250;

/** A menu row opens its sheet once the menu has shrunk back into its button. */
const afterMenuCloses = (run: () => void): void => {
  setTimeout(run, CLOSE_DURATION * 1000);
};

/**
 * Call details, redesigned: a finished call on the Calls screen's grey page.
 * Who it was with and when, the call's actions as tiles, its recording and
 * marks on one track, its people and labels, and its notes. Rarer actions
 * sit in the header's menu. Every sheet is the one the classic screen uses.
 */
export function CallDetailV2Screen({ callId }: { callId: string }): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const isDark = useIsDark();
  const pageColor = useCSSVariable(
    cssVar(isDark ? 'background' : 'background-secondary'),
  ) as string;
  const glass = useGlassColors();
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll } = useGlassHeaderReveal(0);
  const isInCall = useIsInCall();

  const data = useCallDetailData(callId);
  const { call } = data;
  const timeline = useCallTimeline(call, data.currentUserId);
  const labels = useCallLabels(call?.externalId, call?.labels);
  const summary = useCallSummaryGeneration(call);

  const [sheet, setSheet] = useState<Sheet>(null);
  const [transcriptTarget, setTranscriptTarget] = useState<TranscriptTarget | null>(null);
  const [playing, setPlaying] = useState<{ span: RecordedSpan; index: number } | null>(null);
  const closeSheet = useCallback((): void => setSheet(null), []);
  // Revoking is optimistic: the row leaves the list at once, and Zero catches up.
  const [revokedShareIds, setRevokedShareIds] = useState<ReadonlySet<string>>(new Set());
  const sharedWith = useCallSharedWith(call, revokedShareIds);

  const templates = useSummaryTemplateOptions(summary.selectedTemplateId, sheet === 'templates');
  const channelDisplayName = useChannelDisplayName(data.messageChannel, data.currentUserId ?? '');
  const markedMomentSeconds = useMemo(
    () => timeline.markedItems.filter(i => i.type === 'moment').map(i => i.timestampSeconds),
    [timeline.markedItems],
  );
  const actionItems = useMemo(
    () => timeline.markedItems.filter(i => i.type === 'action'),
    [timeline.markedItems],
  );

  const channel = data.messageChannel;
  const isChannelCall = channel?.scopeType === ChannelScopeType.DEFAULT;
  const others = useMemo(
    () => timeline.participants.filter(p => !p.isSelf),
    [timeline.participants],
  );
  const canOpenThread = Boolean(
    data.messageChannelId && data.conversationId && data.isChannelMember,
  );
  const hasMessageLink = Boolean(data.messageChannelId && data.conversationId);
  const hasSummary = data.tabs.some(tab => tab.kind === 'detailed-summary');

  // ── Navigation ────────────────────────────────────────────────────────────

  const openThread = useCallback(
    (extra: { isTranscript?: boolean }): void => {
      if (!data.messageChannelId || !data.conversationId) return;
      setSheet(null);
      router.push({
        pathname: '/chat/[channelId]/[threadId]',
        params: {
          channelId: data.messageChannelId,
          threadId: data.conversationId,
          isTranscript: extra.isTranscript ? 'true' : 'false',
        },
      });
    },
    [data.conversationId, data.messageChannelId, router],
  );

  const openTranscriptAt = useCallback((target: Omit<TranscriptTarget, 'nonce'>): void => {
    setTranscriptTarget({ ...target, nonce: Date.now() });
    setSheet('transcript');
  }, []);

  const openMark = useCallback(
    (item: MarkedItem): void => {
      openTranscriptAt({
        timestampSeconds: item.timestampSeconds,
        tone: item.type === 'moment' ? 'citation' : 'marker',
      });
    },
    [openTranscriptAt],
  );

  const handleCitationPress = useCallback(
    (citation: CitationTarget): void => {
      openTranscriptAt({
        segment: citation.segment,
        timestampSeconds: citation.timestamp ? parseTranscriptTimestamp(citation.timestamp) : null,
        tone: 'citation',
      });
    },
    [openTranscriptAt],
  );

  const callAgain = useCallback((): void => {
    if (!call) return;
    if (isInCall) {
      Alert.alert('Already in a call', 'Please leave your current call first.');
      return;
    }
    router.push({
      pathname: '/native-call',
      params: {
        channelId: call.channelId || call.externalId,
        callType: call.callType,
        initiateCall: 'true',
      },
    });
  }, [call, isInCall, router]);

  const openChat = useCallback((): void => {
    if (!data.messageChannelId) return;
    router.push({ pathname: '/chat/[channelId]', params: { channelId: data.messageChannelId } });
  }, [data.messageChannelId, router]);

  const playFrom = useCallback(
    (seconds: number): void => {
      const index = recordingIndexAt(timeline.recordedSpans, seconds);
      const span = index === null ? undefined : timeline.recordedSpans[index];
      if (index !== null && span) setPlaying({ span, index });
    },
    [timeline.recordedSpans],
  );

  // ── Menu actions ──────────────────────────────────────────────────────────

  const copyNotesLink = useCallback(async (): Promise<void> => {
    if (!call) return;
    await Clipboard.setStringAsync(`${DASHBOARD_ORIGIN}/recordings/${call.externalId}`);
    void haptics.success();
    toast.success({ id: 'call-detail-link', title: 'Link copied' });
  }, [call]);

  const hideCall = useCallback((): void => {
    if (!call) return;
    Alert.alert('Hide this call?', 'It leaves your calls. Everyone else on it still has it.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Hide',
        style: 'destructive',
        onPress: (): void => {
          void (async (): Promise<void> => {
            try {
              await callDetailService.hideCall(call.externalId);
              void haptics.success();
              toast.success({ id: 'call-detail-hidden', title: 'Hidden from your calls' });
              router.back();
            } catch {
              toast.error({
                id: 'call-detail-hide-failed',
                title: "Couldn't hide this call",
                description: 'Check your connection and try again.',
              });
            }
          })();
        },
      },
    ]);
  }, [call, router]);

  // ── Render ────────────────────────────────────────────────────────────────

  const title =
    call?.title?.trim() ||
    (isChannelCall && channel ? `#${channel.name}` : null) ||
    others
      .map(p => p.name)
      .slice(0, 3)
      .join(', ') ||
    'Call';
  const durationMs =
    call?.startedAt && call?.endedAt && call.endedAt > call.startedAt
      ? call.endedAt - call.startedAt
      : null;
  const meta =
    [formatCallHeldOn(call?.startedAt), formatCallLength(durationMs)].filter(Boolean).join(' · ') ||
    null;
  // A titled call names its place under the title; an untitled one is named after it.
  const hasOwnTitle = Boolean(call?.title?.trim());
  const placeName =
    channelDisplayName && channelDisplayName !== 'Unknown'
      ? `${isChannelCall ? '#' : ''}${channelDisplayName}`
      : null;
  const face: HeroFace =
    isChannelCall || others.length === 0
      ? { kind: 'channel', isPrivate: channel?.visibility === ChannelVisibility.PRIVATE }
      : {
          kind: 'people',
          userIds: others.map(p => p.userId),
          fallbackUsers: others.map(p => ({ id: p.userId, name: p.name, picture: p.picture })),
        };
  const showRecording =
    timeline.spanSeconds !== null &&
    (timeline.recordedSpans.length > 0 || timeline.markedItems.length > 0);

  return (
    <View className='flex-1 bg-spaces-background-secondary dark:bg-spaces-background'>
      <Stack.Screen options={{ headerShown: false }} />
      {/* The header blurs the content, so the content sits in a target and the header outside it. */}
      <BlurTarget style={{ flex: 1 }}>
        {call ? (
          <Animated.ScrollView
            onScroll={onScroll}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              paddingTop: headerHeight + 8,
              paddingBottom: insets.bottom + 32,
              gap: 14,
            }}
          >
            <DetailHero
              face={face}
              title={title}
              meta={meta}
              place={hasOwnTitle ? placeName : null}
              onOpenPost={canOpenThread ? (): void => openThread({}) : null}
            />

            <View className='mx-4 flex-row gap-2'>
              <ActionTile icon={PhoneGlyph} label='Call again' primary onPress={callAgain} />
              {canOpenThread ? (
                <ActionTile icon={MessageGlyph} label='Message' onPress={openChat} />
              ) : null}
              {call.transcript || hasMessageLink ? (
                <ActionTile
                  icon={FileTextGlyph}
                  label='Transcript'
                  onPress={() => {
                    setTranscriptTarget(null);
                    setSheet('transcript');
                  }}
                />
              ) : null}
              {data.isCallAudience && hasSummary ? (
                <ActionTile icon={ShareTileIcon} label='Share' onPress={() => setSheet('share')} />
              ) : null}
            </View>

            {showRecording && timeline.spanSeconds !== null ? (
              <RecordingCard
                spanSeconds={timeline.spanSeconds}
                spans={timeline.recordedSpans}
                items={timeline.markedItems}
                isPlaying={playing !== null}
                onPlay={playFrom}
                onOpenMark={openMark}
              />
            ) : null}

            <PeopleLabelsCard
              people={timeline.participants}
              labels={labels.labels}
              suggestions={labels.suggestions}
              pendingCount={labels.pendingCount}
              canEditLabels={data.isCallAudience}
              onOpenPeople={() => setSheet('participants')}
              onEditLabels={() => setSheet('labels')}
              onKeepSuggestion={id => void labels.confirmSuggestion(id)}
              onDismissSuggestion={id => void labels.dismissSuggestion(id)}
            />

            <NotesSection
              tabs={data.tabs}
              isLoading={data.isTabContentLoading}
              aiSummary={call.aiSummary ?? null}
              canvasNonce={summary.canvasNonce}
              actionItems={actionItems}
              templateName={templates.selected.name}
              canChangeTemplate={data.isCallAudience && hasSummary}
              isGenerating={summary.isGenerating}
              generatingName={summary.request?.templateName ?? null}
              onChangeTemplate={() => setSheet('templates')}
              onCitationPress={handleCitationPress}
              onOpenActionItem={openMark}
            />
          </Animated.ScrollView>
        ) : (
          <View
            className='flex-1 items-center justify-center gap-3 px-8'
            style={{ paddingTop: headerHeight }}
          >
            {data.isResolvingCall ? (
              <ActivityIndicator size='large' />
            ) : (
              <Text className='text-center text-body-sm font-spaces-normal text-spaces-muted'>
                {"This call isn't here, or you don't have access to it."}
              </Text>
            )}
          </View>
        )}
      </BlurTarget>

      <GlassHeader reveal={reveal} backgroundColor={pageColor}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeftGlyph size={ICON_SIZE.lg} color={glass.foreground} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title alwaysVisible>Call details</GlassHeader.Title>
        {call ? (
          <GlassHeader.Trailing>
            <DropdownMenu>
              <DropdownMenu.Trigger accessibilityLabel='More actions'>
                <EllipsisVertical size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2} />
              </DropdownMenu.Trigger>
              <DropdownMenu.Content>
                <DropdownMenu.Item icon={LinkGlyph} onSelect={() => void copyNotesLink()}>
                  Copy link to notes
                </DropdownMenu.Item>
                {data.isOwner && hasSummary ? (
                  <DropdownMenu.Item
                    icon={FileTextGlyph}
                    onSelect={() => afterMenuCloses(() => setSheet('google-doc'))}
                  >
                    Export to Google Docs
                  </DropdownMenu.Item>
                ) : null}
                {data.isOwner ? null : (
                  <>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item
                      icon={EyeOff}
                      destructive
                      onSelect={() => afterMenuCloses(hideCall)}
                    >
                      Hide from my calls
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu>
          </GlassHeader.Trailing>
        ) : null}
      </GlassHeader>

      {call ? (
        <>
          <PeopleTray
            people={timeline.participants}
            open={sheet === 'participants'}
            onOpenChange={(open): void => {
              if (!open) closeSheet();
            }}
          />
          <LabelsTray
            open={sheet === 'labels'}
            onOpenChange={(open): void => {
              if (!open) closeSheet();
            }}
            labels={labels.labels}
            suggestions={labels.suggestions}
            onChange={(next): void => void labels.setLabels(next)}
            onKeepSuggestion={(id): void => void labels.confirmSuggestion(id)}
            onDismissSuggestion={(id): void => void labels.dismissSuggestion(id)}
          />
          <TemplatePickerSheet
            isOpen={sheet === 'templates'}
            onClose={closeSheet}
            options={templates.options}
            selectedId={templates.selected.id}
            isLoading={templates.isLoading}
            isGenerating={summary.isGenerating}
            generatingTemplateId={summary.request?.templateId}
            onPick={(option): void => {
              setSheet(null);
              summary.regenerate(option.id, option.name);
            }}
          />
          <TranscriptTray
            open={sheet === 'transcript'}
            onOpenChange={(open): void => {
              if (!open) closeSheet();
            }}
            callExternalId={call.externalId}
            title={title}
            target={transcriptTarget}
            markedMomentSeconds={markedMomentSeconds}
            onOpenThread={
              canOpenThread
                ? (): void => {
                    // The tray animates out first; the thread then opens over Call details.
                    setSheet(null);
                    setTimeout(() => openThread({ isTranscript: true }), TRAY_CLOSE_MS);
                  }
                : null
            }
          />
          {data.isOwner ? (
            <GoogleDocSheet
              isOpen={sheet === 'google-doc'}
              onClose={closeSheet}
              callExternalId={call.externalId}
              title={title}
              webReturnPath={`/calls/${call.externalId}/detail`}
            />
          ) : null}
          <AppBottomSheet
            isOpen={sheet === 'share'}
            onOpenChange={(open): void => {
              if (!open) closeSheet();
            }}
            mode='fullscreen'
            keyboardBehavior='extend'
          >
            <ShareRecordingSheet
              callId={call.externalId}
              isOpen={sheet === 'share'}
              onClose={closeSheet}
              title='Post to channel'
              errorMessage='Failed to post the call summary.'
              onShare={(targets): Promise<void> =>
                callDetailService.grantCallAccess(call.externalId, targets)
              }
              sharedWith={sharedWith}
              onRevoke={async (entry): Promise<void> => {
                if (entry.kind === 'owner') return;
                const target: CallShareTarget = { type: entry.kind, id: entry.targetId };
                setRevokedShareIds(prev => new Set(prev).add(entry.key));
                try {
                  await callDetailService.revokeCallAccess(call.externalId, [target]);
                } catch (err) {
                  setRevokedShareIds(prev => {
                    const next = new Set(prev);
                    next.delete(entry.key);
                    return next;
                  });
                  throw err;
                }
              }}
              onOpenSharedPost={(entry): void => {
                if (!entry.post) return;
                setSheet(null);
                router.push({
                  pathname: '/chat/[channelId]/[threadId]',
                  params: { channelId: entry.post.channelId, threadId: entry.post.conversationId },
                });
              }}
            />
          </AppBottomSheet>
          <RecordingPlayerSheet
            span={playing?.span ?? null}
            index={playing?.index ?? 0}
            callExternalId={call.externalId}
            onClose={(): void => setPlaying(null)}
          />
        </>
      ) : null}
    </View>
  );
}

/** Share has no glyph of the app's own yet; lucide's, at the tile's size and weight. */
function ShareTileIcon({ size = ICON_SIZE.md, color }: GlyphProps): ReactElement {
  return <Share size={size} {...(color ? { color } : {})} strokeWidth={1.6} />;
}
