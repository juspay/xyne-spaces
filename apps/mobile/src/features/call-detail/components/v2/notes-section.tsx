import { RotateCw, Sparkles } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { PillTabs } from '@/src/features/calls/components/pill-tabs';
import { ArrowUpRightGlyph } from '@/src/ui/icons';
import { openDashboardCanvas } from '@/src/utils/canvasUrl';
import { haptics } from '@/src/utils/haptics';

import type { CallSummaryTab } from '../../hooks/use-call-detail-data';
import { useCanvasDocument } from '../../hooks/use-canvas-document';
import { formatOffset, type MarkedItem } from '../../utils/call-detail-format';
import { CanvasDocumentView, type CitationTarget } from '../canvas-document-view';
import { MarkdownSummary } from '../markdown-summary';

const TODO_TAB = 'todo';
const TEXT_SUMMARY_TAB = 'text-summary';

/**
 * The call's notes: its summary and any PRDs, on the Calls screen's tabs,
 * with the action items marked in the call as a to-do list beside them.
 * Under them, the template the summary was written with, to change it.
 */
export function NotesSection({
  tabs,
  isLoading,
  aiSummary,
  canvasNonce,
  actionItems,
  templateName,
  canChangeTemplate,
  isGenerating,
  generatingName,
  onChangeTemplate,
  onCitationPress,
  onOpenActionItem,
}: {
  tabs: readonly CallSummaryTab[];
  isLoading: boolean;
  aiSummary: string | null;
  canvasNonce: number;
  actionItems: readonly MarkedItem[];
  templateName: string;
  canChangeTemplate: boolean;
  isGenerating: boolean;
  generatingName: string | null;
  onChangeTemplate: () => void;
  onCitationPress: (citation: CitationTarget) => void;
  onOpenActionItem: (item: MarkedItem) => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;

  const options = useMemo(() => {
    const list: { value: string; label: string }[] = tabs.map(tab => ({
      value: tab.id,
      label: tab.kind === 'detailed-summary' ? 'Summary' : tab.title,
    }));
    if (list.length === 0 && aiSummary) list.push({ value: TEXT_SUMMARY_TAB, label: 'Summary' });
    if (actionItems.length > 0)
      list.push({ value: TODO_TAB, label: `To do ${actionItems.length}` });
    return list;
  }, [actionItems.length, aiSummary, tabs]);

  const [chosen, setChosen] = useState<string | null>(null);
  const active = options.find(option => option.value === chosen) ?? options[0] ?? null;
  useEffect(() => {
    if (chosen && !options.some(option => option.value === chosen)) setChosen(null);
  }, [chosen, options]);
  const activeTab = tabs.find(tab => tab.id === active?.value) ?? null;

  return (
    <View className='gap-2'>
      <View className='min-h-10 flex-row items-center gap-3 pl-8 pr-4'>
        <Text
          accessibilityRole='header'
          className='flex-1 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'
        >
          Notes
        </Text>
        {options.length > 1 && active ? (
          <PillTabs
            options={options}
            value={active.value}
            onValueChange={setChosen}
            accessibilityLabel='Notes'
          />
        ) : null}
      </View>

      {active?.value === TODO_TAB ? (
        <View className='mx-4 overflow-hidden rounded-2xl bg-spaces-background dark:bg-spaces-surface'>
          {actionItems.map((item, index) => (
            <Pressable
              key={`${item.timestampSeconds}:${index}`}
              accessibilityRole='button'
              accessibilityHint='Opens the transcript where this came up'
              onPress={() => {
                void haptics.buttonTap();
                onOpenActionItem(item);
              }}
              className='min-h-[56px] flex-row items-center gap-3 px-4 py-3 active:opacity-pressed'
            >
              <View className='size-2 rounded-[3px] bg-spaces-warning' />
              <Text className='min-w-0 flex-1 text-body font-spaces-normal text-spaces-foreground'>
                {item.text || 'An action item without words yet'}
              </Text>
              <Text className='text-body-xs tabular-nums text-spaces-muted'>
                {formatOffset(item.timestampSeconds)}
              </Text>
              {index > 0 ? (
                <View className='absolute left-4 right-0 top-0 h-px bg-spaces-separator' />
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : (
        <View className='mx-4 rounded-2xl bg-spaces-background p-4 dark:bg-spaces-surface'>
          {isLoading ? (
            <NotesShimmer />
          ) : activeTab ? (
            <CanvasNotes
              key={`${activeTab.canvasId}:${activeTab.kind === 'detailed-summary' ? canvasNonce : 0}`}
              tab={activeTab}
              nonce={activeTab.kind === 'detailed-summary' ? canvasNonce : 0}
              aiSummary={aiSummary}
              onCitationPress={onCitationPress}
            />
          ) : aiSummary ? (
            <MarkdownSummary summary={aiSummary} />
          ) : (
            <Text className='text-body-sm font-spaces-normal text-spaces-muted'>
              {isGenerating
                ? 'The notes are being written. They appear here when they are ready.'
                : 'No notes for this call. Notes are written for calls that were recorded or transcribed.'}
            </Text>
          )}
        </View>
      )}

      {canChangeTemplate || isGenerating ? (
        <View className='min-h-10 flex-row items-center gap-2 px-5'>
          {isGenerating ? (
            <ActivityIndicator size='small' color={muted} />
          ) : (
            <Sparkles size={ICON_SIZE.xs} color={muted} />
          )}
          <Text
            numberOfLines={1}
            className='flex-1 text-body-xs font-spaces-normal text-spaces-muted'
          >
            {isGenerating
              ? `Writing with the ${generatingName ?? templateName} template…`
              : `Written with the ${templateName} template`}
          </Text>
          {canChangeTemplate && !isGenerating ? (
            <Pressable
              accessibilityRole='button'
              accessibilityLabel='Change the notes template'
              hitSlop={8}
              onPress={() => {
                void haptics.buttonTap();
                onChangeTemplate();
              }}
              className='h-8 justify-center px-1 active:opacity-pressed'
            >
              <Text className='text-body-xs font-spaces-semibold text-spaces-accent-soft-foreground'>
                Change
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function NotesShimmer(): ReactElement {
  const widths = ['92%', '78%', '85%', '60%'] as const;
  return (
    <View className='gap-3' accessibilityLabel='Loading the notes'>
      <View className='h-4 w-1/2 rounded-md bg-spaces-fill' />
      {widths.map((width, index) => (
        <View key={index} className='h-3 rounded-md bg-spaces-fill' style={{ width }} />
      ))}
    </View>
  );
}

/** A summary or PRD canvas, read natively, with a way out to the whole of it. */
function CanvasNotes({
  tab,
  nonce,
  aiSummary,
  onCitationPress,
}: {
  tab: CallSummaryTab;
  nonce: number;
  aiSummary: string | null;
  onCitationPress: (citation: CitationTarget) => void;
}): ReactElement {
  const router = useRouter();
  const document = useCanvasDocument(tab.canvasId, nonce);
  const isSummary = tab.kind === 'detailed-summary';

  const openFull = (
    <NotesButton
      icon='open'
      label={isSummary ? 'Open the full notes' : 'Open the full PRD'}
      onPress={() => openDashboardCanvas(router, tab.canvasId)}
    />
  );

  if (document.status === 'loading') return <NotesShimmer />;
  if (document.status === 'denied') {
    return (
      <Text className='text-body-sm font-spaces-normal text-spaces-muted'>
        {"You don't have access to these notes."}
      </Text>
    );
  }
  if (document.status === 'ready') {
    return (
      <View className='gap-4'>
        <CanvasDocumentView blocks={document.blocks} onCitationPress={onCitationPress} />
        {openFull}
      </View>
    );
  }
  // The canvas server is unreachable, or the canvas is still empty: show what the call row has.
  return (
    <View className='gap-4'>
      {isSummary && aiSummary ? (
        <MarkdownSummary summary={aiSummary} />
      ) : (
        <Text className='text-body-sm font-spaces-normal text-spaces-muted'>
          {document.status === 'empty'
            ? isSummary
              ? 'The summary is still being written. Check back in a moment.'
              : 'This PRD is still being written.'
            : "Couldn't load these notes here."}
        </Text>
      )}
      <View className='flex-row flex-wrap gap-2'>
        {openFull}
        <NotesButton icon='retry' label='Try again' onPress={document.reload} />
      </View>
    </View>
  );
}

function NotesButton({
  icon,
  label,
  onPress,
}: {
  icon: 'open' | 'retry';
  label: string;
  onPress: () => void;
}): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  return (
    <Pressable
      accessibilityRole='button'
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className='h-9 flex-row items-center gap-1.5 self-start rounded-full bg-spaces-fill px-3.5 active:opacity-pressed'
    >
      {icon === 'open' ? (
        <ArrowUpRightGlyph size={ICON_SIZE.sm} color={foreground} />
      ) : (
        <RotateCw size={ICON_SIZE.sm} color={foreground} />
      )}
      <Text className='text-body-xs font-spaces-medium text-spaces-foreground'>{label}</Text>
    </Pressable>
  );
}
