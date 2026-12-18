import { FilterOptionRow } from '@/src/features/global-search/components/filters/filter-option-row';
import { useBubbleAccent } from '@/src/theme/useBubbleAccent';
import { Search } from 'lucide-react-native';
import { useCallback, useRef, type ReactElement } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { BottomSheetFlatList } from '@gorhom/bottom-sheet';
import { AppBottomSheet, type AppBottomSheetRef } from '@/src/components/ui/app-bottom-sheet';
import { InputV2 } from '@/src/components/ui/input-v2';
import { FilterSheetHeader } from '@/src/features/global-search/components/filters/filter-sheet-header';
import {
  useMountWhileOpen,
  type SheetMountProps,
} from '@/src/features/global-search/hooks/use-mount-while-open';
import {
  threadContextCategories,
  threadContextCategoryLabels,
  threadContextItemIcon,
  useThreadContextPicker,
} from './use-thread-context-picker';

function ContextBody({
  canEdit,
  threadId,
  ...sheet
}: SheetMountProps & { threadId: string; canEdit: boolean }): ReactElement {
  const { accentText } = useBubbleAccent();
  const ref = useRef<AppBottomSheetRef>(null);
  const dismiss = useCallback((): void => ref.current?.dismiss(), []);
  const {
    tab,
    setTab,
    query,
    setQuery,
    rows,
    selected,
    isSelected,
    toggle,
    remove,
    clear,
    sending,
    canSend,
    searchStatus,
    retrySearch,
    send,
  } = useThreadContextPicker({ threadId, canEdit, onDone: dismiss });
  return (
    <AppBottomSheet ref={ref} {...sheet} mode='fullscreen' keyboardBehavior='extend'>
      <FilterSheetHeader
        title='Add context'
        onCancel={dismiss}
        {...(canSend && selected.length && !sending
          ? {
              applyLabel: 'Add',
              onApply: (): void => {
                void send();
              },
            }
          : {})}
      />
      <View className='flex-1 px-4 pt-3' style={{ minHeight: 0 }}>
        <InputV2
          variant='bottomsheet'
          value={query}
          onChangeText={setQuery}
          placeholder={`Search ${threadContextCategoryLabels[tab].toLowerCase()}`}
          leftIcon={<Search size={18} color={accentText} />}
          autoCorrect={false}
          autoCapitalize='none'
        />
        <View className='flex-row flex-wrap gap-2 py-3'>
          {threadContextCategories.map(category => (
            <Pressable
              key={threadContextCategoryLabels[category]}
              className='rounded-full border border-foreground/10 px-3 py-2'
              style={tab === category ? { borderColor: accentText } : undefined}
              accessibilityRole='tab'
              accessibilityState={{ selected: tab === category }}
              onPress={() => setTab(category)}
            >
              <Text
                style={tab === category ? { color: accentText } : undefined}
                className={
                  tab === category
                    ? 'font-bold text-bottomsheet-container-foreground'
                    : 'text-bottomsheet-text-muted'
                }
              >
                {threadContextCategoryLabels[category]}
              </Text>
            </Pressable>
          ))}
        </View>
        <View className='flex-row items-center justify-between pb-2'>
          <Text className='text-sm text-bottomsheet-text-muted'>
            {selected.length} selected across all categories
          </Text>
          {selected.length ? (
            <Pressable disabled={sending} onPress={clear} accessibilityRole='button' hitSlop={8}>
              <Text style={{ color: accentText }}>Clear</Text>
            </Pressable>
          ) : null}
        </View>
        {selected.length ? (
          <View style={{ height: 42 }}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps='handled'
              contentContainerStyle={{ gap: 8 }}
            >
              {selected.map(item => (
                <Pressable
                  key={item.id}
                  disabled={sending}
                  accessibilityRole='button'
                  accessibilityLabel={`Remove ${item.title}`}
                  onPress={() => remove(item.id)}
                  className='mb-2 max-w-52 rounded-full bg-foreground/5 px-3 py-2'
                >
                  <Text numberOfLines={1} className='text-sm text-bottomsheet-container-foreground'>
                    {item.title} ×
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}
        {sending || searchStatus === 'loading' ? <ActivityIndicator /> : null}
        {searchStatus === 'error' ? (
          <Pressable onPress={retrySearch}>
            <Text className='text-bottomsheet-container-foreground'>
              Search failed. Tap to retry.
            </Text>
          </Pressable>
        ) : null}
        <BottomSheetFlatList
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ paddingBottom: 32 }}
          keyboardShouldPersistTaps='handled'
          keyboardDismissMode='on-drag'
          data={rows}
          keyExtractor={item => item.id}
          extraData={selected}
          renderItem={({ item }) => {
            const checked = isSelected(item.id);
            const Icon = threadContextItemIcon(item.type);
            return (
              <FilterOptionRow
                leading={
                  <View className='size-9 items-center justify-center rounded-xl bg-foreground/5'>
                    <Icon size={18} color={accentText} />
                  </View>
                }
                title={item.title}
                query={query}
                isSelected={checked}
                onPress={() => toggle(item)}
              />
            );
          }}
          ListEmptyComponent={
            searchStatus !== 'loading' ? (
              <Text className='py-8 text-center text-bottomsheet-text-muted'>
                {query ? 'No results found' : 'Type to search for context'}
              </Text>
            ) : undefined
          }
        />
      </View>
    </AppBottomSheet>
  );
}
export function ThreadContextSheet({
  isOpen,
  onClose,
  ...ids
}: {
  canEdit: boolean;
  isOpen: boolean;
  onClose: () => void;
  threadId: string;
}): ReactElement | null {
  const { shouldRender, sheetProps } = useMountWhileOpen(isOpen, onClose);
  return shouldRender ? <ContextBody key={ids.threadId} {...sheetProps} {...ids} /> : null;
}
