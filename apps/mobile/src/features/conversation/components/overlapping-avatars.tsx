import { memo, useMemo, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { AvatarCutout } from '@/src/ui/avatar/avatar-cutout';
import { avatarGap, avatarRadius } from '@/src/ui/avatar/avatar.geometry';

import type { SelfFace } from '../hooks/use-self-face';
import { stackFaceHoles } from '../model/face-stack';
import { SenderFace } from './message-avatar';
import { PersonFace } from './person-face';

/** The "+N" tile fits two digits; a bigger crowd still reads "+99". */
const MAX_MORE_COUNT = 99;

type OverlappingAvatarsProps = {
  userIds: readonly string[];
  size: number;
  overlap: number;
  /**
   * When given, this user is drawn as the conversation draws you (initials on the identity
   * colour).
   */
  self?: SelfFace | null | undefined;
  /** Corner radius; the avatar squircle's by default. */
  radius?: number | undefined;
  /** People past the faces shown, drawn as a "+N" tile at the end of the row. */
  moreCount?: number | undefined;
};

/**
 * A row of faces, each overlapping the last, starting `size - overlap` apart.
 * Each face is cut out under the next with the avatar's own mask and gap
 * (see `stackFaceHoles`), so the gap shows whatever the row sits on.
 */
export const OverlappingAvatars = memo(function OverlappingAvatars({
  userIds,
  size,
  overlap,
  self,
  radius,
  moreCount = 0,
}: OverlappingAvatarsProps): ReactElement {
  const faceRadius = radius ?? avatarRadius(size);
  const hasMore = moreCount > 0;
  const holes = useMemo(
    () => stackFaceHoles(userIds.length, size, overlap, avatarGap(size), faceRadius, hasMore),
    [faceRadius, hasMore, overlap, size, userIds.length],
  );
  const placeStyle = (index: number): { marginLeft: number } => ({
    marginLeft: index === 0 ? 0 : -overlap,
  });

  return (
    <View className='flex-row'>
      {userIds.map((userId, index) => (
        <View key={userId} style={placeStyle(index)}>
          <AvatarCutout width={size} height={size} holes={holes[index] ?? []}>
            {self && userId === self.id ? (
              <SenderFace
                userId={userId}
                displayName={self.name}
                isSelf
                size={size}
                radius={faceRadius}
              />
            ) : (
              <PersonFace userId={userId} size={size} radius={faceRadius} />
            )}
          </AvatarCutout>
        </View>
      ))}
      {hasMore ? (
        // Figma's container-surface-high: the outline grey is the palette's nearest fill.
        <View
          className='items-center justify-center bg-spaces-outline'
          style={[
            placeStyle(userIds.length),
            { width: size, height: size, borderRadius: faceRadius },
          ]}
        >
          <Text className='text-[10px] font-semibold leading-3 text-spaces-muted'>
            +{Math.min(moreCount, MAX_MORE_COUNT)}
          </Text>
        </View>
      ) : null}
    </View>
  );
});
