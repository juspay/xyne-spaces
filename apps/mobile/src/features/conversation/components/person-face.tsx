import { memo, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { indigo } from '@/src/design-system';
import { getAvatarAccentColor, useUserSnapshot } from '@/src/components/ui/avatar/avatar.utils';
import { AvatarFace, initialsOf, type AvatarFallbackUser } from '@/src/ui/avatar';
import { avatarRadius } from '@/src/ui/avatar/avatar.geometry';

import { isGeneratedInitialsPicture } from '../model/person-face';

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
    <InitialsTile
      name={displayName}
      size={size}
      radius={radius}
      color={getAvatarAccentColor(userId)}
      fontSize={Math.max(INITIALS_MIN_FONT_SIZE, Math.round(size * INITIALS_SHARE))}
      letterSpacing={0.2}
    />
  );
});

type InitialsTileProps = {
  name: string;
  size: number;
  /** Corner radius; the avatar squircle's by default. */
  radius?: number | undefined;
  /** The tile's fill, under white initials; without it, your identity colour. */
  color?: string | undefined;
  fontSize: number;
  letterSpacing?: number | undefined;
};

/** A person's initials on a coloured tile: anyone's accent colour, or your identity colour. */
export function InitialsTile({
  name,
  size,
  radius,
  color,
  fontSize,
  letterSpacing,
}: InitialsTileProps): ReactElement {
  return (
    <View
      className='items-center justify-center overflow-hidden'
      style={{
        width: size,
        height: size,
        borderRadius: radius ?? avatarRadius(size),
        // The viewer's own tile: the same indigo in light and dark.
        backgroundColor: color ?? indigo[500],
      }}
    >
      {/* Someone without a name is the bare colour; you without one read "?". */}
      {!color || name.trim().length > 0 ? (
        <Text
          className={`font-spaces-semibold ${color ? 'text-white' : 'text-spaces-accent-foreground'}`}
          style={{ fontSize, ...(letterSpacing === undefined ? {} : { letterSpacing }) }}
        >
          {initialsOf(name)}
        </Text>
      ) : null}
    </View>
  );
}
