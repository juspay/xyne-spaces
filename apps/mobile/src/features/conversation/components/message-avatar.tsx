import { memo, useMemo, type ReactElement, type ReactNode } from 'react';
import { Pressable, type GestureResponderEvent } from 'react-native';

import { getSenderAvatarFallbackUser } from '@/src/features/chat/v2/paint/chatPaintAvatarFallback';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';
import { type AvatarFallbackUser } from '@/src/ui/avatar';

import {
  FACE_HIT_SLOP,
  MESSAGE_AVATAR_SIZE,
  SELF_FACE_INITIALS_SHARE,
} from '../constants/message-rows';
import { useOpenSenderProfile } from '../hooks/use-open-sender-profile';
import { InitialsTile, PersonFace } from './person-face';

type MessageAvatarProps = {
  paintRow: ChatPaintRow;
};

/** The sender's squircle. The current user gets initials on the identity colour. */
export const MessageAvatar = memo(function MessageAvatar({
  paintRow,
}: MessageAvatarProps): ReactElement {
  const sender = paintRow.senderPaintModel;
  const isSelf = sender.isCurrentUser || paintRow.rowKind === 'CURRENT_USER';

  const handlePress = useOpenSenderProfile({
    userId: sender.senderId,
    displayName: sender.displayName,
  });
  // Memoised so SenderFace's memo holds across the row's renders.
  const fallbackUser = useMemo(() => getSenderAvatarFallbackUser(sender), [sender]);

  const face = (
    <SenderFace
      userId={sender.senderId}
      displayName={sender.displayName}
      isSelf={isSelf}
      fallbackUser={fallbackUser}
    />
  );

  if (!handlePress || !sender.senderId) return face;

  return (
    <ProfileFaceButton name={sender.displayName} onPress={handlePress}>
      {face}
    </ProfileFaceButton>
  );
});

/** A face that opens the person's profile actions. */
export function ProfileFaceButton({
  name,
  onPress,
  children,
}: {
  name: string;
  onPress: (event: GestureResponderEvent) => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={`Open ${name} profile actions`}
      hitSlop={FACE_HIT_SLOP}
      onPress={onPress}
    >
      {children}
    </Pressable>
  );
}

type SenderFaceProps = {
  userId: string;
  displayName: string;
  isSelf: boolean;
  fallbackUser?: AvatarFallbackUser | undefined;
  /** The message row's 32 by default; the initials scale with it. */
  size?: number | undefined;
  /** Corner radius; the avatar squircle's by default. */
  radius?: number | undefined;
};

/**
 * A person's face alone, for anything that draws one without a paint row
 * (find results, parked threads, the answer toast), so you look the same
 * everywhere: your initials on the identity colour, anyone else their avatar.
 */
export const SenderFace = memo(function SenderFace({
  userId,
  displayName,
  isSelf,
  fallbackUser,
  size = MESSAGE_AVATAR_SIZE,
  radius,
}: SenderFaceProps): ReactElement {
  if (!isSelf) {
    return (
      <PersonFace
        userId={userId}
        size={size}
        {...(radius === undefined ? {} : { radius })}
        fallbackUser={fallbackUser}
      />
    );
  }
  return (
    <InitialsTile
      name={displayName}
      size={size}
      radius={radius}
      fontSize={size * SELF_FACE_INITIALS_SHARE}
    />
  );
});
