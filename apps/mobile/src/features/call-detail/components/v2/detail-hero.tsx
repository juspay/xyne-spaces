import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { Avatar, type AvatarFallbackUser } from '@/src/ui/avatar';
import { ChevronRightGlyph, HashGlyph, LockGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

const FACE = 56;

/** Who the call was with: a channel's tile, or the faces of its people. */
export type HeroFace =
  | { kind: 'channel'; isPrivate: boolean }
  | { kind: 'people'; userIds: string[]; fallbackUsers: AvatarFallbackUser[] };

/**
 * The top of Call details: who the call was with, its name, and when it was
 * and how long it ran. The place it happened is named once. A call without
 * a title of its own is named after its place, so the name leads to its
 * message; a titled call names its place on a line under the title instead.
 */
export function DetailHero({
  face,
  title,
  place,
  meta,
  onOpenPost,
}: {
  face: HeroFace;
  title: string;
  /** "#design-review", for a call with a title of its own; null when the title is the place. */
  place: string | null;
  meta: string | null;
  /** Opens the call's message; null when you can't open it. */
  onOpenPost: (() => void) | null;
}): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const ChannelGlyph = face.kind === 'channel' && face.isPrivate ? LockGlyph : HashGlyph;
  const opensFromTitle = onOpenPost !== null && place === null;
  const opensFromPlace = onOpenPost !== null && place !== null;

  const open = (): void => {
    void haptics.buttonTap();
    onOpenPost?.();
  };

  return (
    <View className='flex-row items-center gap-3.5 px-[18px]'>
      {face.kind === 'channel' ? (
        <View className='size-14 items-center justify-center rounded-[18px] bg-spaces-background dark:bg-spaces-surface'>
          <ChannelGlyph size={ICON_SIZE.lg} color={foreground} />
        </View>
      ) : (
        <Avatar userIds={face.userIds} fallbackUsers={face.fallbackUsers} size={FACE} />
      )}
      <View className='min-w-0 flex-1 gap-0.5'>
        <Pressable
          disabled={!opensFromTitle}
          accessibilityRole={opensFromTitle ? 'button' : 'header'}
          accessibilityHint={opensFromTitle ? "Opens the call's message" : undefined}
          onPress={open}
          className='flex-row items-center gap-1 self-start active:opacity-pressed'
        >
          <Text
            numberOfLines={3}
            className='shrink text-h3 font-spaces-semibold text-spaces-foreground'
          >
            {title}
          </Text>
          {opensFromTitle ? <ChevronRightGlyph size={ICON_SIZE.md} color={muted} /> : null}
        </Pressable>
        {place ? (
          <Pressable
            disabled={!opensFromPlace}
            accessibilityRole={opensFromPlace ? 'button' : 'text'}
            accessibilityHint={opensFromPlace ? "Opens the call's message" : undefined}
            hitSlop={{ top: 6, bottom: 6 }}
            onPress={open}
            className='flex-row items-center gap-0.5 self-start active:opacity-pressed'
          >
            <Text
              numberOfLines={1}
              className='shrink text-body-sm font-spaces-medium text-spaces-foreground'
            >
              {place}
            </Text>
            {opensFromPlace ? <ChevronRightGlyph size={ICON_SIZE.sm} color={muted} /> : null}
          </Pressable>
        ) : null}
        {meta ? (
          <Text className='text-body-sm font-spaces-normal text-spaces-muted'>{meta}</Text>
        ) : null}
      </View>
    </View>
  );
}
