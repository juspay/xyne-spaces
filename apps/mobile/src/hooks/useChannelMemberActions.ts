import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, InteractionManager } from 'react-native';
import { v4 as uuidv4 } from 'uuid';
import { ChannelRole } from '@xyne/shared';
import { createMenuDismissScheduler } from '@/src/features/chat/channel-members/present-after-menu-dismiss';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import { enqueueOp } from '@/src/features/chat/v3/local/ops/enqueue';
import { useZero } from '@/src/hooks/useZero';
import { showMessageToast } from '@/src/utils/toast';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';

type RemoveTarget = {
  userId: string;
  name: string;
};

const fail = (title: string, error: unknown): void => {
  const message = error instanceof Error ? error.message : 'Please try again.';
  Alert.alert(title, message);
};

export function useChannelMemberActions(channelId: string) {
  const zero = useZero();
  // Chat V3 (read once per mount): a change is an op, stored and shown at once (offline too) and
  // sent while connected; a rejection reports as V2's does, without the server's reason.
  const isV3 = useChatV3OnMount();
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const presentAfterDismissRef = useRef(
    createMenuDismissScheduler(callback => InteractionManager.runAfterInteractions(callback)),
  );

  useEffect(
    () => (): void => {
      presentAfterDismissRef.current.cancel();
    },
    [channelId],
  );

  const updateRole = useCallback(
    (targetUserId: string, newRole: ChannelRole) => {
      if (!channelId) return;
      const args = {
        channelId,
        targetUserId,
        newRole,
        timestamp: Date.now(),
        conversationId: uuidv4(),
        messageId: uuidv4(),
        conversationParticipantId: uuidv4(),
      };
      const title =
        newRole === ChannelRole.ADMIN ? 'Could not make admin' : 'Could not remove admin';
      const db = isV3 ? currentChatDb() : null;
      if (db) {
        enqueueOp(db, { kind: 'memberRole', ...args }, { onFail: () => fail(title, null) });
        return;
      }
      void awaitMutation(zero.mutate(mutators.channel.updateParticipantRole(args))).catch(error => {
        fail(title, error);
      });
    },
    [channelId, isV3, zero],
  );

  const makeAdmin = useCallback(
    (targetUserId: string) => updateRole(targetUserId, ChannelRole.ADMIN),
    [updateRole],
  );

  const removeAdmin = useCallback(
    (targetUserId: string) => updateRole(targetUserId, ChannelRole.MEMBER),
    [updateRole],
  );

  const requestRemove = useCallback((target: RemoveTarget) => {
    presentAfterDismissRef.current.schedule(() => setRemoveTarget(target));
  }, []);

  const dismissRemove = useCallback(() => {
    if (isRemoving) return;
    setRemoveTarget(null);
  }, [isRemoving]);

  const confirmRemove = useCallback(() => {
    if (!channelId || !removeTarget || isRemoving) return;

    setIsRemoving(true);
    const target = removeTarget;
    const db = isV3 ? currentChatDb() : null;
    if (db) {
      const op = { kind: 'memberRemove', channelId, targetUserId: target.userId } as const;
      enqueueOp(
        db,
        { ...op, timestamp: Date.now() },
        {
          onSent: () => {
            showMessageToast(`Removed ${target.name}`, 'success');
            setRemoveTarget(null);
            setIsRemoving(false);
          },
          onFail: () => {
            fail('Could not remove member', null);
            setIsRemoving(false);
          },
        },
      );
      return;
    }

    // Client removeParticipant deletes the row only. The server helper
    // decrements channel_stats.participantCount; writing it here too would
    // double-count. Header/About derive the displayed count from the live
    // channelParticipants query instead.
    void awaitMutation(
      zero.mutate(
        mutators.channel.removeParticipant({
          channelId,
          targetUserId: removeTarget.userId,
          updatedAt: Date.now(),
        }),
      ),
    )
      .then(() => {
        showMessageToast(`Removed ${removeTarget.name}`, 'success');
        setRemoveTarget(null);
      })
      .catch(error => fail('Could not remove member', error))
      .finally(() => setIsRemoving(false));
  }, [channelId, isRemoving, isV3, removeTarget, zero]);

  return {
    makeAdmin,
    removeAdmin,
    requestRemove,
    dismissRemove,
    confirmRemove,
    removeTarget,
    isRemoving,
  };
}
