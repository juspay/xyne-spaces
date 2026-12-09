import { useCallback, useRef, type ReactElement } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { BottomSheetFlatList } from '@gorhom/bottom-sheet';
import Avatar from '@/src/components/ui/avatar';
import { AppBottomSheet, type AppBottomSheetRef } from '@/src/components/ui/app-bottom-sheet';
import { InputV2 } from '@/src/components/ui/input-v2';
import { FilterSheetHeader } from '@/src/features/global-search/components/filters/filter-sheet-header';
import { FilterOptionRow } from '@/src/features/global-search/components/filters/filter-option-row';
import {
  useMountWhileOpen,
  type SheetMountProps,
} from '@/src/features/global-search/hooks/use-mount-while-open';
import { useThreadCallPicker } from './use-thread-call-picker';

type Props = { channelId: string; threadId: string; isOpen: boolean; onClose: () => void };
export function ThreadCallSheet({ isOpen, onClose, ...ids }: Props): ReactElement | null {
  const { shouldRender, sheetProps } = useMountWhileOpen(isOpen, onClose);
  return shouldRender ? <ThreadCallSheetBody key={ids.threadId} {...ids} {...sheetProps} /> : null;
}

function ThreadCallSheetBody({
  channelId,
  threadId,
  ...sheet
}: SheetMountProps & Pick<Props, 'channelId' | 'threadId'>): ReactElement | null {
  const ref = useRef<AppBottomSheetRef>(null);
  const dismiss = useCallback((): void => ref.current?.dismiss(), []);
  const { query, setQuery, rows, selectedIds, selectedCount, toggle, ready, hasCall, start } =
    useThreadCallPicker({ channelId, threadId, onDone: dismiss });
  return (
    <AppBottomSheet ref={ref} {...sheet} mode='fullscreen' keyboardBehavior='extend'>
      <FilterSheetHeader
        title='Start thread call'
        onCancel={dismiss}
        {...(ready ? { onApply: start, applyLabel: 'Start' } : {})}
      />
      <View className='flex-1 px-4 pt-3' style={{ minHeight: 0 }}>
        <Text className='mb-3 text-sm text-bottomsheet-text-muted'>
          Thread participants and subscribers are selected. Add other channel members or change who
          to invite.
        </Text>
        <InputV2
          variant='bottomsheet'
          value={query}
          onChangeText={setQuery}
          placeholder='Search participants'
          autoCapitalize='none'
          autoCorrect={false}
        />
        <Text className='py-3 text-sm text-bottomsheet-text-muted'>
          {selectedCount} selected · You will also join
        </Text>
        {hasCall ? (
          <Text className='py-3 text-bottomsheet-text-muted'>
            This thread already has a call or recording.
          </Text>
        ) : !ready ? (
          <ActivityIndicator accessibilityLabel='Loading thread participants' />
        ) : null}
        <BottomSheetFlatList
          style={{ flex: 1 }}
          data={rows}
          keyExtractor={item => item.id}
          keyboardShouldPersistTaps='handled'
          contentContainerStyle={{ paddingBottom: 32 }}
          renderItem={({ item }) => (
            <FilterOptionRow
              leading={<Avatar userIds={[item.id]} size={36} />}
              title={item.title}
              subtitle={item.subtitle}
              query={query}
              isSelected={selectedIds.has(item.id)}
              onPress={() => toggle(item.id)}
            />
          )}
          ListEmptyComponent={
            <Text className='py-6 text-center text-bottomsheet-text-muted'>
              {query
                ? 'No matching participants'
                : 'No other participants. You can start the call yourself.'}
            </Text>
          }
        />
      </View>
    </AppBottomSheet>
  );
}
