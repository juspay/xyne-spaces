import { Lock, Users } from 'lucide-react-native';
import { type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  Keyframe,
  LayoutAnimationConfig,
  useAnimatedStyle,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';

import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import {
  CHANNEL_INFO_DESCRIPTION_GAP,
  CHANNEL_INFO_DESCRIPTION_INSET_X,
  CHANNEL_INFO_DESCRIPTION_LINE_HEIGHT,
  CHANNEL_INFO_DESCRIPTION_MAX_LINES,
  CHANNEL_INFO_FACE_SIZE,
  CHANNEL_INFO_HASH_SIZE,
  CHANNEL_INFO_NAME_INSET_X,
  CHANNEL_INFO_NAME_LINE_HEIGHT,
  CHANNEL_INFO_PRESENCE_RING,
  CHANNEL_INFO_PRESENCE_SIZE,
  CHANNEL_INFO_SUBTITLE_SWAP_MS,
  CHANNEL_INFO_SUBTITLE_SWAP_SHIFT,
  CHANNEL_INFO_SUBTITLE_LINE_HEIGHT,
  CHANNEL_INFO_TILE_ICON_SIZE,
} from '../../constants/channel-info';
import {
  FACE_OPEN,
  faceFrame,
  nameScale,
  nameTop,
  openNameTop,
  openSubtitleTop,
  subtitleTop,
} from '../../model/channel-info-collapse';
import type { ConversationKind } from '../../model/conversation-title';
import { PersonFace } from '../person-face';

type ChannelInfoIdentityProps = {
  kind: ConversationKind;
  name: string;
  /** The line under the name: what it is, or once the tabs pin, what the current tab holds. */
  subtitle: string;
  /** Which line that is; a new one slides in for the old. */
  subtitleKey: string;
  /** What it is about, under the line; it fades as the name rises. */
  description: string | null;
  /** How much room the description takes under the line, 0 without one. */
  onDescriptionHeight: (height: number) => void;
  isPrivateChannel: boolean;
  dmUserId: string | null;
  isOnline: boolean;
  /** Text/Default, for the tile's icon. */
  color: string;
  /** How open the face is (`faceProgress`): it folds away and lifts the name into the bar. */
  progress: SharedValue<number>;
  /** How far iOS has pulled the content past its top: the header comes down with it. */
  overscroll: SharedValue<number>;
  onOpenAvatar: () => void;
};

/**
 * Who this is, centred: a round face, the name and the line under it. A
 * channel's face is its # (a lock when private) and a group's is people; a
 * person shows their own, which opens the photo as the classic screen's did.
 *
 * It lies over the screen rather than in the scroll content: as the content
 * scrolls, the face shrinks away above the screen and the name and the line
 * rise into the bar between its buttons and stay there. Lay it after the
 * header so the name sits over the bar's backdrop. Touches on its empty space
 * and its text go through to the content under it.
 */
export function ChannelInfoIdentity({
  kind,
  name,
  subtitle,
  subtitleKey,
  description,
  onDescriptionHeight,
  isPrivateChannel,
  dmUserId,
  isOnline,
  color,
  progress,
  overscroll,
  onOpenAvatar,
}: ChannelInfoIdentityProps): ReactElement {
  const background = useCSSVariable(cssVar('grouped-background')) as string;
  const surface = useCSSVariable(cssVar('grouped-surface')) as string;
  const statusBar = useSafeAreaInsets().top;
  const faceCentre = statusBar + FACE_OPEN.top + FACE_OPEN.size / 2;
  const nameOpenTop = openNameTop(statusBar);
  const subtitleOpenTop = openSubtitleTop(statusBar);

  // Each reads how open the face is, which stops changing once it has gone,
  // so none of them runs while the rest of the screen scrolls.
  const faceAnimatedStyle = useAnimatedStyle(() => {
    const frame = faceFrame(progress.get(), statusBar);
    return {
      opacity: frame.opacity,
      transform: [
        { translateY: frame.top + frame.size / 2 - faceCentre + overscroll.get() },
        { scale: frame.size / FACE_OPEN.size },
      ],
    };
  });
  const nameAnimatedStyle = useAnimatedStyle(() => {
    const open = progress.get();
    return {
      transform: [
        { translateY: nameTop(open, statusBar) - nameOpenTop + overscroll.get() },
        { scale: nameScale(open) },
      ],
    };
  });
  const subtitleAnimatedStyle = useAnimatedStyle(() => {
    const open = progress.get();
    return {
      transform: [
        { translateY: subtitleTop(open, statusBar) - subtitleOpenTop + overscroll.get() },
      ],
    };
  });

  // It rises with the line above it, and has faded by the time the plates
  // coming up under it would reach it.
  const descriptionAnimatedStyle = useAnimatedStyle(() => {
    const open = progress.get();
    return {
      opacity: Math.min(
        Math.max((open - DESCRIPTION_FADE_FROM) / (1 - DESCRIPTION_FADE_FROM), 0),
        1,
      ),
      transform: [
        { translateY: subtitleTop(open, statusBar) - subtitleOpenTop + overscroll.get() },
      ],
    };
  });

  const face =
    kind === 'dm' && dmUserId ? (
      <Pressable
        accessibilityRole='button'
        // The presence dot sits inside the button, so its state is read with it.
        accessibilityLabel={`Preview profile photo, ${isOnline ? 'online' : 'offline'}`}
        onPress={() => {
          void haptics.buttonTap();
          onOpenAvatar();
        }}
        className='active:opacity-80'
      >
        <PersonFace
          userId={dmUserId}
          size={CHANNEL_INFO_FACE_SIZE}
          radius={CHANNEL_INFO_FACE_SIZE / 2}
        />
        <View
          className={cn('absolute', isOnline ? 'bg-spaces-indicator-positive' : 'bg-spaces-subtle')}
          style={[styles.presence, { borderColor: background }]}
        />
      </Pressable>
    ) : (
      <View
        className='items-center justify-center'
        style={[styles.face, { backgroundColor: surface }]}
      >
        {kind === 'group' ? (
          <Users size={CHANNEL_INFO_TILE_ICON_SIZE} color={color} />
        ) : isPrivateChannel ? (
          <Lock size={CHANNEL_INFO_TILE_ICON_SIZE} color={color} />
        ) : (
          <Text className='font-semibold text-spaces-foreground' style={styles.hash}>
            #
          </Text>
        )}
      </View>
    );

  return (
    <View pointerEvents='box-none' style={StyleSheet.absoluteFill}>
      <View pointerEvents='box-none' style={[styles.faceSlot, { top: statusBar + FACE_OPEN.top }]}>
        <Animated.View style={faceAnimatedStyle}>{face}</Animated.View>
      </View>
      <Animated.View
        pointerEvents='none'
        style={[styles.line, { top: nameOpenTop }, nameAnimatedStyle]}
      >
        <Text
          accessibilityRole='header'
          numberOfLines={1}
          className='text-[20px] font-bold tracking-[-0.3px] text-spaces-foreground'
          style={styles.name}
        >
          {name}
        </Text>
      </Animated.View>
      <Animated.View
        pointerEvents='none'
        style={[styles.line, styles.subtitleLine, { top: subtitleOpenTop }, subtitleAnimatedStyle]}
      >
        <LayoutAnimationConfig skipEntering>
          <Animated.Text
            key={subtitleKey}
            entering={SUBTITLE_IN}
            exiting={SUBTITLE_OUT}
            numberOfLines={1}
            className='text-[14px] text-spaces-muted'
            style={styles.subtitle}
          >
            {subtitle}
          </Animated.Text>
        </LayoutAnimationConfig>
      </Animated.View>
      {description ? (
        <Animated.View
          pointerEvents='none'
          onLayout={event =>
            onDescriptionHeight(event.nativeEvent.layout.height + CHANNEL_INFO_DESCRIPTION_GAP)
          }
          style={[
            styles.description,
            {
              top:
                subtitleOpenTop + CHANNEL_INFO_SUBTITLE_LINE_HEIGHT + CHANNEL_INFO_DESCRIPTION_GAP,
            },
            descriptionAnimatedStyle,
          ]}
        >
          <Text
            numberOfLines={CHANNEL_INFO_DESCRIPTION_MAX_LINES}
            className='text-[15px] text-spaces-foreground'
            style={styles.descriptionText}
          >
            {description}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The description is gone over the first 20% of the fold. */
const DESCRIPTION_FADE_FROM = 0.8;

const SWAP_EASING = Easing.bezier(0.23, 1, 0.32, 1);
const SUBTITLE_IN = new Keyframe({
  from: { opacity: 0, transform: [{ translateY: CHANNEL_INFO_SUBTITLE_SWAP_SHIFT }] },
  to: { opacity: 1, transform: [{ translateY: 0 }], easing: SWAP_EASING },
}).duration(CHANNEL_INFO_SUBTITLE_SWAP_MS);
const SUBTITLE_OUT = new Keyframe({
  from: { opacity: 1, transform: [{ translateY: 0 }] },
  to: {
    opacity: 0,
    transform: [{ translateY: -CHANNEL_INFO_SUBTITLE_SWAP_SHIFT }],
    easing: SWAP_EASING,
  },
}).duration(CHANNEL_INFO_SUBTITLE_SWAP_MS);

const styles = StyleSheet.create({
  face: {
    width: CHANNEL_INFO_FACE_SIZE,
    height: CHANNEL_INFO_FACE_SIZE,
    borderRadius: CHANNEL_INFO_FACE_SIZE / 2,
  },
  // The ring sits on the face's edge at 45°, where a round face's edge is.
  presence: {
    right: CHANNEL_INFO_FACE_SIZE * 0.146 - CHANNEL_INFO_PRESENCE_SIZE / 2,
    bottom: CHANNEL_INFO_FACE_SIZE * 0.146 - CHANNEL_INFO_PRESENCE_SIZE / 2,
    width: CHANNEL_INFO_PRESENCE_SIZE,
    height: CHANNEL_INFO_PRESENCE_SIZE,
    borderRadius: CHANNEL_INFO_PRESENCE_SIZE / 2,
    borderWidth: CHANNEL_INFO_PRESENCE_RING,
  },
  // Sized by style: one-off arbitrary sizes in a class don't always get generated.
  hash: { fontSize: CHANNEL_INFO_HASH_SIZE, lineHeight: CHANNEL_INFO_HASH_SIZE * 1.15 },
  faceSlot: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  // Clear of the bar's buttons once the name is in the bar.
  line: {
    position: 'absolute',
    left: CHANNEL_INFO_NAME_INSET_X,
    right: CHANNEL_INFO_NAME_INSET_X,
    alignItems: 'center',
  },
  name: { lineHeight: CHANNEL_INFO_NAME_LINE_HEIGHT },
  subtitleLine: { height: CHANNEL_INFO_SUBTITLE_LINE_HEIGHT },
  description: {
    position: 'absolute',
    left: CHANNEL_INFO_DESCRIPTION_INSET_X,
    right: CHANNEL_INFO_DESCRIPTION_INSET_X,
  },
  descriptionText: { textAlign: 'center', lineHeight: CHANNEL_INFO_DESCRIPTION_LINE_HEIGHT },
  // Laid over each other, so the old line leaves as the new one arrives.
  subtitle: {
    position: 'absolute',
    left: 0,
    right: 0,
    textAlign: 'center',
    lineHeight: CHANNEL_INFO_SUBTITLE_LINE_HEIGHT,
  },
});
