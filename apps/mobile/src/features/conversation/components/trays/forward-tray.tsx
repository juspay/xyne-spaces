import { Hash, Lock } from 'lucide-react-native';
import { useCallback, useRef, useState, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import {
  useForwardMessageViewModel,
  type ForwardSearchListItem,
  type ForwardTarget,
} from '@/src/components/chat/message-sheet/views/forward-message-view-model';
import { MAX_FORWARD_RECIPIENTS } from '@/src/components/chat/message-sheet/views/forward-targets';
import Avatar from '@/src/components/ui/avatar';
import { useAuth } from '@/src/contexts/AuthContext';
import {
  toForwardSheetTarget,
  type MessageActionsTarget,
} from '@/src/features/chat/v2/components/message-actions-sheet';
import { useZero } from '@/src/hooks/useZero';
import { Checkbox } from '@/src/ui/checkbox';

import {
  TRAY_LIST_LIMIT,
  TRAY_ROW_AVATAR_SIZE,
  TRAY_ROW_PADDING_X,
  TRAY_ROW_PADDING_Y,
  TRAY_ROW_WORDS_GAP,
} from '../../constants/trays';
import { SearchPill } from '../channel-info/find-field';
import { TrayActionButton } from './tray-action-button';
import { TrayCard, TrayCardSection, useTrayClose } from './tray-card';
import { TrayNote, TrayRowButton, TrayTextField } from './tray-row';

type ForwardTrayProps = {
  target: MessageActionsTarget;
  /** The card has slid away; `afterDismiss` runs once the hold is gone (a forward's navigation). */
  onClose: (afterDismiss?: () => void) => void;
};

/**
 * The hold menu's "Forward message": the classic forward sheet's targets,
 * note and send, in the "+" tray's card. Picks are checked rows; a tap on one
 * takes it back off.
 */
export function ForwardTray({ target, onClose }: ForwardTrayProps): ReactElement {
  const { user } = useAuth();
  const zero = useZero();
  const afterDismiss = useRef<(() => void) | undefined>(undefined);
  const handleClosed = useCallback((): void => onClose(afterDismiss.current), [onClose]);
  const { motion, dismiss } = useTrayClose(handleClosed, { hidesKeyboard: true });
  const closeThen = useCallback(
    (after?: () => void): void => {
      afterDismiss.current = after;
      dismiss();
    },
    [dismiss],
  );
  // The held message, taken once as the sheet takes it when forward opens.
  const [forwardTarget] = useState(() =>
    toForwardSheetTarget(target.message, target.channelId, user?.user_id),
  );
  const vm = useForwardMessageViewModel({ target: forwardTarget, onClose: closeThen, zero });
  const rows = vm.filteredItems.slice(0, TRAY_LIST_LIMIT);
  const forward = (): void => void vm.handleForward();

  return (
    <TrayCard
      motion={motion}
      title='Forward message'
      dragToClose={false}
      avoidKeyboard
      onDismiss={dismiss}
      footer={
        <TrayActionButton
          label='Forward'
          tone='primary'
          disabled={!vm.canSubmit}
          onPress={forward}
        />
      }
    >
      {vm.selectedTargets.length ? (
        <TrayCardSection last={false}>
          {vm.selectedTargets.map(picked => (
            <TrayRowButton
              key={picked.id}
              row={{ id: picked.id, title: picked.name, subtitle: null, disabled: false }}
              {...targetLeading(picked)}
              {...checkRowProps(true)}
              onPress={vm.handleRemoveTarget}
            />
          ))}
        </TrayCardSection>
      ) : null}
      {vm.canAddMoreTargets ? (
        <>
          <SearchPill
            value={vm.searchQuery}
            onChangeText={vm.setSearchQuery}
            placeholder={
              vm.selectionMode === 'none' ? 'Search channels, groups or people' : 'Add more people'
            }
          />
          {rows.length ? (
            <TrayCardSection last={false}>
              {rows.map(item => (
                <TrayRowButton
                  key={`${item.type}-${item.id}`}
                  row={{
                    id: item.id,
                    title: item.name,
                    subtitle: item.description || null,
                    disabled: false,
                  }}
                  {...targetLeading(item)}
                  {...checkRowProps(false)}
                  onPress={() => vm.handleSelectItem(item)}
                />
              ))}
            </TrayCardSection>
          ) : (
            <TrayNote>No results found</TrayNote>
          )}
        </>
      ) : (
        <TrayNote>
          {vm.selectionMode === 'channel'
            ? 'Message will be forwarded to the selected channel'
            : `Maximum ${MAX_FORWARD_RECIPIENTS} recipients reached. Remove someone to add another.`}
        </TrayNote>
      )}
      <TrayCardSection last={false}>
        <TrayTextField
          label='Note'
          value={vm.optionalMessage}
          onChangeText={vm.setOptionalMessage}
          placeholder='Add a note…'
          multiline
        />
      </TrayCardSection>
      <TrayCardSection last={false}>
        <View style={styles.preview}>
          <Text numberOfLines={1} className='text-body-sm font-spaces-normal text-spaces-muted'>
            {vm.sender?.name ?? 'User'}
          </Text>
          {vm.previewText ? (
            <Text numberOfLines={3} className='text-body font-spaces-normal text-spaces-foreground'>
              {vm.previewText}
            </Text>
          ) : null}
          {vm.previewAttachments.length ? (
            <Text className='text-body-sm font-spaces-normal text-spaces-muted'>
              {vm.previewAttachmentViewerItems.length} attachments will be forwarded
            </Text>
          ) : null}
        </View>
      </TrayCardSection>
    </TrayCard>
  );
}

/** A channel's hash or lock; a person's or group's faces. */
function targetLeading(
  item: ForwardSearchListItem | ForwardTarget,
): { icon: typeof Hash } | { leading: ReactElement } {
  if (item.type === 'channel') {
    return { icon: 'isPrivate' in item && item.isPrivate ? Lock : Hash };
  }
  const userIds = item.type === 'group_dm' ? (item.memberIds ?? []) : [item.id];
  return { leading: <Avatar userIds={userIds} size={TRAY_ROW_AVATAR_SIZE} /> };
}

/** A pick row: a check where the chevron goes. */
function checkRowProps(checked: boolean): {
  accessibilityRole: 'checkbox';
  accessibilityState: { checked: boolean };
  trailing: ReactElement;
} {
  return {
    accessibilityRole: 'checkbox',
    accessibilityState: { checked },
    trailing: <Checkbox checked={checked} />,
  };
}

const styles = StyleSheet.create({
  preview: {
    paddingHorizontal: TRAY_ROW_PADDING_X,
    paddingVertical: TRAY_ROW_PADDING_Y,
    rowGap: TRAY_ROW_WORDS_GAP,
  },
});
