import { Plus, Tag, X } from 'lucide-react-native';
import { type ReactElement } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import Avatar from '@/src/components/ui/avatar';
import { useThreadCallPicker } from '@/src/features/chat/thread-header/use-thread-call-picker';
import {
  threadContextCategories,
  threadContextCategoryLabels,
  threadContextItemIcon,
  useThreadContextPicker,
} from '@/src/features/chat/thread-header/use-thread-context-picker';
import { useThreadTagsPicker } from '@/src/features/chat/thread-header/use-thread-tags-picker';
import { Checkbox } from '@/src/ui/checkbox';
import { cn } from '@/src/utils/cn';

import { FIXED_ROW_MAX_FONT_SCALE } from '../../constants/interaction';
import {
  TRAY_LIST_LIMIT,
  TRAY_NOTE_PADDING_X,
  TRAY_PILL_GAP,
  TRAY_PILL_HEIGHT,
  TRAY_PILL_ICON_SIZE,
  TRAY_PILL_PADDING_X,
  TRAY_ROW_AVATAR_SIZE,
} from '../../constants/trays';
import { colorOf } from '../../model/token-color';
import { SearchPill } from '../channel-info/find-field';
import { TrayActionButton } from './tray-action-button';
import { TrayCard, TrayCardSection, useTrayClose } from './tray-card';
import { TrayNote, TrayRowButton } from './tray-row';

type CheckRowProps = Readonly<{
  accessibilityRole: 'checkbox';
  accessibilityState: { checked: boolean };
  trailing: ReactElement;
}>;

/** A multi-select row: a check where the chevron goes. */
function checkRowProps(checked: boolean): CheckRowProps {
  return {
    accessibilityRole: 'checkbox',
    accessibilityState: { checked },
    trailing: <Checkbox checked={checked} />,
  };
}

/** Says the list stops at the tray's limit, so the rest are a search away. */
function TrayLimitNote({ total }: { total: number }): ReactElement | null {
  if (total <= TRAY_LIST_LIMIT) return null;
  return (
    <TrayNote>
      Showing {TRAY_LIST_LIMIT} of {total} — search to find more
    </TrayNote>
  );
}

/** A note that retries what failed when tapped. */
function TrayRetryNote({ label, onPress }: { label: string; onPress: () => void }): ReactElement {
  return (
    <Pressable accessibilityRole='button' onPress={onPress} className='active:opacity-pressed'>
      <TrayNote>{label}</TrayNote>
    </Pressable>
  );
}

type ThreadCallTrayProps = { channelId: string; threadId: string; onClose: () => void };

/**
 * The thread header's "Start thread call": the classic sheet's picker (thread
 * participants picked, other channel members to add) in the "+" tray's card.
 */
export function ThreadCallTray({
  channelId,
  threadId,
  onClose,
}: ThreadCallTrayProps): ReactElement {
  const subtle = colorOf(useCSSVariable('--color-spaces-subtle'));
  const { motion, dismiss } = useTrayClose(onClose, { hidesKeyboard: true });
  const picker = useThreadCallPicker({ channelId, threadId, onDone: dismiss });
  const rows = picker.rows.slice(0, TRAY_LIST_LIMIT);
  return (
    <TrayCard
      motion={motion}
      title='Start thread call'
      // The rows scroll and the field takes the keyboard, so only the scrim and close put it away.
      dragToClose={false}
      avoidKeyboard
      onDismiss={dismiss}
      footer={
        <TrayActionButton
          label='Start'
          tone='primary'
          disabled={!picker.ready}
          onPress={picker.start}
        />
      }
    >
      <TrayNote>
        Thread participants and subscribers are selected. Add other channel members or change who to
        invite.
      </TrayNote>
      <SearchPill
        value={picker.query}
        onChangeText={picker.setQuery}
        placeholder='Search participants'
      />
      <TrayNote>{picker.selectedCount} selected · You will also join</TrayNote>
      {picker.hasCall ? (
        <TrayNote>This thread already has a call or recording.</TrayNote>
      ) : !picker.ready ? (
        <ActivityIndicator color={subtle} accessibilityLabel='Loading thread participants' />
      ) : null}
      {rows.length ? (
        <TrayCardSection last={false}>
          {rows.map(row => (
            <TrayRowButton
              key={row.id}
              row={{
                id: row.id,
                title: row.title,
                subtitle: row.subtitle || null,
                disabled: false,
              }}
              leading={<Avatar userIds={[row.id]} size={TRAY_ROW_AVATAR_SIZE} />}
              {...checkRowProps(picker.selectedIds.has(row.id))}
              onPress={picker.toggle}
            />
          ))}
        </TrayCardSection>
      ) : (
        <TrayNote>
          {picker.query
            ? 'No matching participants'
            : 'No other participants. You can start the call yourself.'}
        </TrayNote>
      )}
      <TrayLimitNote total={picker.rows.length} />
    </TrayCard>
  );
}

type ThreadContextTrayProps = { threadId: string; canEdit: boolean; onClose: () => void };

/**
 * The thread header's "Add context": the classic sheet's search across
 * channels, people, messages, tickets and files, picked across categories and
 * posted as one message, in the "+" tray's card.
 */
export function ThreadContextTray({
  threadId,
  canEdit,
  onClose,
}: ThreadContextTrayProps): ReactElement {
  const subtle = colorOf(useCSSVariable('--color-spaces-subtle'));
  const { motion, dismiss } = useTrayClose(onClose, { hidesKeyboard: true });
  const picker = useThreadContextPicker({ threadId, canEdit, onDone: dismiss });
  const { selected, sending } = picker;
  const rows = picker.rows.slice(0, TRAY_LIST_LIMIT);
  const isSearching = picker.searchStatus === 'loading';
  const add = (): void => void picker.send();
  return (
    <TrayCard
      motion={motion}
      title='Add context'
      dragToClose={false}
      avoidKeyboard
      onDismiss={dismiss}
      footer={
        <TrayActionButton
          label='Add'
          tone='primary'
          disabled={!picker.canSend || !selected.length || sending}
          onPress={add}
        />
      }
    >
      <SearchPill
        value={picker.query}
        onChangeText={picker.setQuery}
        placeholder={`Search ${threadContextCategoryLabels[picker.tab].toLowerCase()}`}
      />
      <View className='flex-row flex-wrap' style={styles.pills} accessibilityRole='tablist'>
        {threadContextCategories.map(category => {
          const isOn = picker.tab === category;
          return (
            <Pressable
              key={category}
              accessibilityRole='tab'
              accessibilityState={{ selected: isOn }}
              onPress={() => picker.setTab(category)}
              className={cn(
                'justify-center rounded-full active:opacity-pressed',
                isOn ? 'bg-spaces-accent' : 'bg-spaces-surface',
              )}
              style={styles.pill}
            >
              <Text
                maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
                className={cn(
                  'text-body-sm font-spaces-normal',
                  isOn
                    ? 'font-spaces-medium text-spaces-accent-foreground'
                    : 'text-spaces-foreground',
                )}
              >
                {threadContextCategoryLabels[category]}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View className='flex-row items-center justify-between'>
        <TrayNote>{selected.length} selected across all categories</TrayNote>
        {selected.length ? (
          <Pressable
            accessibilityRole='button'
            disabled={sending}
            onPress={picker.clear}
            hitSlop={8}
            className='active:opacity-pressed'
            style={styles.note}
          >
            <Text className='text-body-sm font-spaces-normal text-spaces-link'>Clear</Text>
          </Pressable>
        ) : null}
      </View>
      {selected.length ? (
        // Picks from every category, each a pill that takes itself back off.
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps='handled'
          contentContainerStyle={styles.pills}
        >
          {selected.map(item => (
            <Pressable
              key={item.id}
              disabled={sending}
              accessibilityRole='button'
              accessibilityLabel={`Remove ${item.title}`}
              onPress={() => picker.remove(item.id)}
              className='max-w-52 flex-row items-center rounded-full bg-spaces-surface active:opacity-pressed'
              style={[styles.pill, styles.chip]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
                className='shrink text-body-sm font-spaces-normal text-spaces-foreground'
              >
                {item.title}
              </Text>
              <X size={TRAY_PILL_ICON_SIZE} color={subtle} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {sending || isSearching ? (
        <ActivityIndicator
          color={subtle}
          accessibilityLabel={sending ? 'Adding context' : 'Searching'}
        />
      ) : null}
      {picker.searchStatus === 'error' ? (
        <TrayRetryNote label='Search failed. Tap to retry.' onPress={picker.retrySearch} />
      ) : null}
      {rows.length ? (
        <TrayCardSection last={false}>
          {rows.map(item => (
            <TrayRowButton
              key={item.id}
              row={{ id: item.id, title: item.title, subtitle: null, disabled: false }}
              icon={threadContextItemIcon(item.type)}
              {...checkRowProps(picker.isSelected(item.id))}
              onPress={() => picker.toggle(item)}
            />
          ))}
        </TrayCardSection>
      ) : !isSearching ? (
        <TrayNote>{picker.query ? 'No results found' : 'Type to search for context'}</TrayNote>
      ) : null}
      <TrayLimitNote total={picker.rows.length} />
    </TrayCard>
  );
}

type ThreadTagsTrayProps = {
  channelId: string;
  threadId: string;
  canEdit: boolean;
  onClose: () => void;
};

/**
 * The thread header's "Thread tags": the classic sheet's workspace tags and
 * new-tag proposals, saved together, in the "+" tray's card.
 */
export function ThreadTagsTray({
  channelId,
  threadId,
  canEdit: canEditThread,
  onClose,
}: ThreadTagsTrayProps): ReactElement {
  const subtle = colorOf(useCSSVariable('--color-spaces-subtle'));
  const { motion, dismiss } = useTrayClose(onClose, { hidesKeyboard: true });
  const picker = useThreadTagsPicker({
    channelId,
    threadId,
    canEdit: canEditThread,
    onDone: dismiss,
  });
  const { canEdit, saving, isVocabularyPending, isVocabularyError } = picker;
  const rows = picker.visibleRows.slice(0, TRAY_LIST_LIMIT);
  const showCreate = picker.canCreate && !isVocabularyPending && !isVocabularyError;
  const save = (): void => void picker.save();
  return (
    <TrayCard
      motion={motion}
      title='Thread tags'
      dragToClose={false}
      avoidKeyboard
      onDismiss={dismiss}
      footer={
        <TrayActionButton
          label='Save'
          tone='primary'
          disabled={!canEdit || saving}
          onPress={save}
        />
      }
    >
      <SearchPill
        value={picker.search}
        onChangeText={picker.setSearch}
        placeholder='Search or add a tag'
        maxLength={40}
      />
      <TrayNote>{picker.selected.size} selected</TrayNote>
      {saving || !picker.isThreadLoaded || isVocabularyPending ? (
        <ActivityIndicator color={subtle} accessibilityLabel='Loading tags' />
      ) : null}
      {isVocabularyError ? (
        <TrayRetryNote
          label='Could not load workspace tags. Tap to retry.'
          onPress={picker.retryVocabulary}
        />
      ) : null}
      {!canEdit && picker.isThreadLoaded ? (
        <TrayNote>Tags cannot be edited in this thread.</TrayNote>
      ) : null}
      {rows.length || showCreate ? (
        <TrayCardSection last={false}>
          {rows.map(row => (
            <TrayRowButton
              key={row.name}
              row={{
                id: row.name,
                title: row.label,
                subtitle: row.summary || null,
                disabled: !canEdit || saving,
              }}
              icon={Tag}
              {...checkRowProps(picker.selected.has(row.name))}
              onPress={picker.toggle}
            />
          ))}
          {showCreate ? (
            <TrayRowButton
              row={{
                id: 'create',
                title: `Add ${picker.proposed}`,
                subtitle: 'New tags are submitted for workspace review.',
                disabled: !canEdit || saving,
              }}
              icon={Plus}
              onPress={picker.create}
            />
          ) : null}
        </TrayCardSection>
      ) : null}
      <TrayLimitNote total={picker.visibleRows.length} />
      {!picker.rows.length && !isVocabularyPending && !isVocabularyError ? (
        <TrayNote>No tags yet. Type a name to add one.</TrayNote>
      ) : null}
    </TrayCard>
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: TRAY_NOTE_PADDING_X },
  pills: { gap: TRAY_PILL_GAP },
  pill: { height: TRAY_PILL_HEIGHT, paddingHorizontal: TRAY_PILL_PADDING_X },
  chip: { columnGap: TRAY_PILL_GAP / 2 },
});
