import { memo, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { getAvatarAccentColor, useUserSnapshot } from '@/src/components/ui/avatar/avatar.utils';
import { AVATAR_GEOMETRY, AvatarFace, type AvatarFallbackUser } from '@/src/ui/avatar';

import { initialsOf, isGeneratedInitialsPicture } from '../model/person-face';

/** The share of the face the initials' font size takes, as `AvatarFace` draws its own. */
const INITIALS_SHARE = 0.36;
const INITIALS_MIN_FONT_SIZE = 10;

type PersonFaceProps = {
  userId: string;
  size: number;
  /** Corner radius; the avatar squircle's by default. */
  radius?: number;
  fallbackUser?: AvatarFallbackUser | undefined;
};

/**
 * One person's face in the conversation screens: `AvatarFace`, except that a
 * picture which is only a drawing of the person's initials gives way to our
 * own initials on the same accent colour (see `isGeneratedInitialsPicture`).
 */
export const PersonFace = memo(function PersonFace({
  userId,
  size,
  radius,
  fallbackUser,
}: PersonFaceProps): ReactElement {
  const user = useUserSnapshot(userId);
  const picture = user ? user.picture : fallbackUser?.picture;

  if (!isGeneratedInitialsPicture(picture)) {
    return (
      <AvatarFace
        userId={userId}
        size={size}
        {...(radius === undefined ? {} : { radius })}
        fallbackUser={fallbackUser}
      />
    );
  }

  const displayName =
    user?.displayName || user?.name || fallbackUser?.displayName || fallbackUser?.name || '';
  return (
    <View
      className='items-center justify-center overflow-hidden'
      style={{
        width: size,
        height: size,
        borderRadius: radius ?? size / AVATAR_GEOMETRY.radiusDivisor,
        backgroundColor: getAvatarAccentColor(userId),
      }}
    >
      {displayName.trim().length > 0 ? (
        <Text
          className='font-semibold text-white'
          style={{
            fontSize: Math.max(INITIALS_MIN_FONT_SIZE, Math.round(size * INITIALS_SHARE)),
            letterSpacing: 0.2,
          }}
        >
          {initialsOf(displayName)}
        </Text>
      ) : null}
    </View>
  );
});
