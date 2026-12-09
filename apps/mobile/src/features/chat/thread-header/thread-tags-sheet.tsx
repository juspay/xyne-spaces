import { useCallback, useRef, type ReactElement } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { BottomSheetScrollView } from '@gorhom/bottom-sheet';

import { AppBottomSheet, type AppBottomSheetRef } from '@/src/components/ui/app-bottom-sheet';
import { InputV2 } from '@/src/components/ui/input-v2';
import { FilterSheetHeader } from '@/src/features/global-search/components/filters/filter-sheet-header';
import {
  useMountWhileOpen,
  type SheetMountProps,
} from '@/src/features/global-search/hooks/use-mount-while-open';
import { useThreadTagsPicker } from './use-thread-tags-picker';

function ThreadTagsBody({
  channelId,
  threadId,
  canEdit: canEditThread,
  ...sheetProps
}: SheetMountProps & { channelId: string; threadId: string; canEdit: boolean }): ReactElement {
  const sheetRef = useRef<AppBottomSheetRef>(null);
  const dismiss = useCallback((): void => sheetRef.current?.dismiss(), []);
  const {
    search,
    setSearch,
    rows,
    visibleRows,
    selected,
    toggle,
    proposed,
    canCreate,
    create,
    canEdit,
    saving,
    isThreadLoaded,
    isVocabularyPending,
    isVocabularyError,
    retryVocabulary,
    save,
  } = useThreadTagsPicker({ channelId, threadId, canEdit: canEditThread, onDone: dismiss });
  return (
    <AppBottomSheet ref={sheetRef} {...sheetProps} mode='fullscreen' keyboardBehavior='extend'>
      <FilterSheetHeader
        title='Thread tags'
        onCancel={dismiss}
        {...(canEdit && !saving
          ? {
              onApply: (): void => {
                void save();
              },
              applyLabel: 'Save',
            }
          : {})}
      />
      <View className='flex-1 px-4 pt-3'>
        <InputV2
          value={search}
          onChangeText={setSearch}
          variant='bottomsheet'
          placeholder='Search or add a tag'
          maxLength={40}
          autoCapitalize='none'
          autoCorrect={false}
        />
        <Text className='py-3 text-bottomsheet-text-muted'>{selected.size} selected</Text>
        {saving || !isThreadLoaded || isVocabularyPending ? (
          <ActivityIndicator accessibilityLabel='Loading tags' />
        ) : null}
        {isVocabularyError ? (
          <Pressable onPress={retryVocabulary} accessibilityRole='button' className='py-3'>
            <Text className='text-bottomsheet-container-foreground'>
              Could not load workspace tags. Tap to retry.
            </Text>
          </Pressable>
        ) : null}
        {!canEdit && isThreadLoaded ? (
          <Text className='text-bottomsheet-text-muted'>Tags cannot be edited in this thread.</Text>
        ) : null}
        <BottomSheetScrollView keyboardShouldPersistTaps='handled'>
          {visibleRows.map(row => (
            <Pressable
              key={row.name}
              accessibilityRole='checkbox'
              accessibilityState={{
                checked: selected.has(row.name),
                disabled: !canEdit || saving,
              }}
              disabled={!canEdit || saving}
              onPress={() => toggle(row.name)}
              className='flex-row items-center gap-3 py-3'
            >
              <Text className='text-bottomsheet-container-foreground'>
                {selected.has(row.name) ? '✓' : '○'}
              </Text>
              <View className='flex-1'>
                <Text className='text-base text-bottomsheet-container-foreground'>{row.label}</Text>
                {row.summary ? (
                  <Text className='text-sm text-bottomsheet-text-muted'>{row.summary}</Text>
                ) : null}
              </View>
            </Pressable>
          ))}
          {canCreate && !isVocabularyPending && !isVocabularyError ? (
            <Pressable
              accessibilityRole='button'
              disabled={!canEdit || saving}
              onPress={create}
              className='py-3'
            >
              <Text className='text-base text-bottomsheet-container-foreground'>
                Add {proposed}
              </Text>
              <Text className='text-sm text-bottomsheet-text-muted'>
                New tags are submitted for workspace review.
              </Text>
            </Pressable>
          ) : null}
          {!rows.length && !isVocabularyPending && !isVocabularyError ? (
            <Text className='text-bottomsheet-text-muted'>
              No tags yet. Type a name to add one.
            </Text>
          ) : null}
        </BottomSheetScrollView>
      </View>
    </AppBottomSheet>
  );
}

export function ThreadTagsSheet({
  isOpen,
  onClose,
  canEdit,
  channelId,
  threadId,
}: {
  canEdit: boolean;
  isOpen: boolean;
  onClose: () => void;
  channelId: string;
  threadId: string;
}): ReactElement | null {
  const { shouldRender, sheetProps } = useMountWhileOpen(isOpen, onClose);
  return shouldRender ? (
    <ThreadTagsBody
      canEdit={canEdit}
      key={threadId}
      {...sheetProps}
      channelId={channelId}
      threadId={threadId}
    />
  ) : null;
}
